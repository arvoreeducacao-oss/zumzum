use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const FOLDER: &str = "held-captures";
const FIRST_WAIT_SECS: i64 = 60;
const LONGEST_WAIT_SECS: i64 = 3600;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldFile {
    pub path: PathBuf,
    pub started_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "message", rename_all = "camelCase")]
pub enum HeldReason {
    Connection,
    Service,
    SignedOut,
    Said(String),
    #[serde(other)]
    Unknown,
}

impl HeldReason {
    pub fn of(error: &anyhow::Error) -> Self {
        if let Some(refused) = error.downcast_ref::<crate::library::ApiError>() {
            return match refused.status {
                401 => HeldReason::SignedOut,
                status if (400..500).contains(&status) && status != 408 && status != 429 => HeldReason::Said(refused.message.clone()),
                _ => HeldReason::Service,
            };
        }
        if error.downcast_ref::<crate::transcribe::ProviderRefused>().is_some() {
            return HeldReason::Service;
        }
        match error.chain().find_map(|cause| cause.downcast_ref::<reqwest::Error>()) {
            Some(failure) if failure.is_decode() || failure.is_status() => HeldReason::Service,
            Some(_) => HeldReason::Connection,
            None => HeldReason::Unknown,
        }
    }

    pub fn of_send(failure: &crate::api::SendError) -> Self {
        match failure {
            crate::api::SendError::Unauthorized => HeldReason::SignedOut,
            crate::api::SendError::Offline(detail) if detail.starts_with("http ") => HeldReason::Service,
            crate::api::SendError::Offline(_) => HeldReason::Connection,
            crate::api::SendError::Rejected(detail) if detail.starts_with("http ") => HeldReason::Unknown,
            crate::api::SendError::Rejected(message) => HeldReason::Said(message.clone()),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldCapture {
    pub meeting_id: String,
    pub session: String,
    pub started_at: i64,
    pub title: String,
    pub call: Option<HeldFile>,
    pub mic: Option<HeldFile>,
    #[serde(default)]
    pub attempts: u32,
    #[serde(default)]
    pub next_at: i64,
    #[serde(default = "stopped_by_default")]
    pub stopped: bool,
    #[serde(default)]
    pub reason: Option<HeldReason>,
}

fn stopped_by_default() -> bool {
    true
}

fn recording_now() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static ACTIVE: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> = std::sync::OnceLock::new();
    ACTIVE.get_or_init(Default::default)
}

pub fn mark_recording(meeting_id: &str, recording: bool) {
    let mut active = recording_now().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if recording {
        active.insert(meeting_id.to_lowercase());
    } else {
        active.remove(&meeting_id.to_lowercase());
    }
}

pub fn is_recording(meeting_id: &str) -> bool {
    recording_now().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).contains(&meeting_id.to_lowercase())
}

impl HeldCapture {
    pub fn while_recording(meeting_id: &str, session: &str, started_at: i64, title: &str, call: Option<PathBuf>, mic: Option<PathBuf>) -> Self {
        let file = |path: PathBuf| HeldFile { path, started_at };
        HeldCapture { meeting_id: meeting_id.to_string(), session: session.to_string(), started_at, title: title.to_string(), call: call.map(file), mic: mic.map(file), attempts: 0, next_at: 0, stopped: false, reason: None }
    }

    pub fn has_audio(&self) -> bool {
        self.call.iter().chain(self.mic.iter()).any(|file| file.path.exists())
    }

    pub fn due(&self, now: i64) -> bool {
        now >= self.next_at
    }

    pub fn failed_again(&mut self, now: i64) {
        self.attempts = self.attempts.saturating_add(1);
        self.next_at = now + wait_after(self.attempts);
    }

    pub fn drop_audio(&self) {
        for file in self.call.iter().chain(self.mic.iter()) {
            let _ = std::fs::remove_file(&file.path);
        }
    }
}

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|elapsed| elapsed.as_secs() as i64).unwrap_or_default()
}

pub fn wait_after(attempts: u32) -> i64 {
    FIRST_WAIT_SECS.saturating_mul(1_i64 << attempts.saturating_sub(1).min(20)).min(LONGEST_WAIT_SECS)
}

fn folder() -> Result<PathBuf> {
    Ok(crate::settings::data_dir()?.join(FOLDER))
}

fn file_name(meeting_id: &str) -> Option<String> {
    let clean = meeting_id.to_lowercase();
    (!clean.is_empty() && clean.len() <= 64 && clean.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')).then(|| format!("{clean}.json"))
}

pub fn keep_in(folder: &Path, capture: &HeldCapture) -> Result<()> {
    let name = file_name(&capture.meeting_id).ok_or_else(|| anyhow::anyhow!("reunião com um nome que não guardo"))?;
    std::fs::create_dir_all(folder)?;
    let path = folder.join(name);
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, serde_json::to_vec(capture)?)?;
    std::fs::rename(temporary, path)?;
    Ok(())
}

pub fn all_in(folder: &Path) -> Vec<HeldCapture> {
    let Ok(entries) = std::fs::read_dir(folder) else { return Vec::new() };
    let mut found: Vec<HeldCapture> = entries
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|extension| extension == "json"))
        .filter_map(|entry| std::fs::read(entry.path()).ok())
        .filter_map(|bytes| serde_json::from_slice(&bytes).ok())
        .collect();
    found.sort_by_key(|capture| capture.started_at);
    found
}

pub fn forget_in(folder: &Path, meeting_id: &str) {
    if let Some(name) = file_name(meeting_id) {
        let _ = std::fs::remove_file(folder.join(name));
    }
}

pub fn held_in(folder: &Path, meeting_id: &str) -> bool {
    file_name(meeting_id).is_some_and(|name| folder.join(name).exists())
}

pub fn keep(capture: &HeldCapture) -> Result<()> {
    keep_in(&folder()?, capture)
}

pub fn all() -> Vec<HeldCapture> {
    folder().map(|found| all_in(&found)).unwrap_or_default()
}

pub fn forget(meeting_id: &str) {
    if let Ok(found) = folder() {
        forget_in(&found, meeting_id);
    }
}

pub fn find(meeting_id: &str) -> Option<HeldCapture> {
    let path = folder().ok()?.join(file_name(meeting_id)?);
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

pub fn is_held(meeting_id: &str) -> bool {
    !is_recording(meeting_id) && folder().is_ok_and(|found| held_in(&found, meeting_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn capture(folder: &Path, meeting_id: &str) -> HeldCapture {
        let call = folder.join(format!("{meeting_id}-call.wav"));
        std::fs::write(&call, b"RIFF").unwrap();
        HeldCapture { meeting_id: meeting_id.to_string(), session: "a".repeat(32), started_at: 1_000, title: "Conversa".into(), call: Some(HeldFile { path: call, started_at: 1_200 }), mic: None, attempts: 0, next_at: 0, stopped: true, reason: None }
    }

    #[test]
    fn a_held_capture_survives_on_disk_until_it_is_forgotten() {
        let folder = std::env::temp_dir().join(format!("held-captures-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&folder).unwrap();
        let held = capture(&folder, "Reuniao-1");
        keep_in(&folder, &held).unwrap();
        assert!(held_in(&folder, "reuniao-1"));
        assert_eq!(all_in(&folder), vec![held.clone()]);
        assert!(held.has_audio());
        forget_in(&folder, "reuniao-1");
        assert!(!held_in(&folder, "reuniao-1"));
        assert!(all_in(&folder).is_empty());
        held.drop_audio();
        assert!(!held.has_audio());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_meeting_id_that_is_not_a_plain_name_is_not_written() {
        let folder = std::env::temp_dir().join(format!("held-captures-{}", uuid::Uuid::new_v4().simple()));
        let mut held = HeldCapture { meeting_id: "../fora".into(), session: String::new(), started_at: 0, title: String::new(), call: None, mic: None, attempts: 0, next_at: 0, stopped: true, reason: None };
        assert!(keep_in(&folder, &held).is_err());
        held.meeting_id = String::new();
        assert!(keep_in(&folder, &held).is_err());
        assert!(!held_in(&folder, "../fora"));
    }

    #[test]
    fn a_recording_in_progress_is_not_shown_as_pending_and_older_records_count_as_stopped() {
        mark_recording("Ao-Vivo", true);
        assert!(is_recording("ao-vivo"));
        assert!(!is_held("ao-vivo"));
        mark_recording("ao-vivo", false);
        assert!(!is_recording("ao-vivo"));
        let old: HeldCapture = serde_json::from_str(r#"{"meetingId":"m","session":"s","startedAt":1,"title":"","call":null,"mic":null}"#).unwrap();
        assert!(old.stopped);
        assert_eq!(old.reason, None);
        let live = HeldCapture::while_recording("m", "s", 5, "t", None, Some("/tmp/x-mic.wav".into()));
        assert!(!live.stopped);
        assert_eq!(live.mic.map(|file| file.started_at), Some(5));
    }

    #[test]
    fn each_failed_try_waits_longer_up_to_an_hour() {
        assert_eq!(wait_after(1), 60);
        assert_eq!(wait_after(2), 120);
        assert_eq!(wait_after(3), 240);
        assert_eq!(wait_after(7), 3600);
        assert_eq!(wait_after(500), 3600);
        let mut held = HeldCapture { meeting_id: "m".into(), session: String::new(), started_at: 0, title: String::new(), call: None, mic: None, attempts: 0, next_at: 0, stopped: true, reason: None };
        assert!(held.due(0));
        held.failed_again(1_000);
        assert_eq!((held.attempts, held.next_at), (1, 1_060));
        assert!(!held.due(1_059));
        assert!(held.due(1_060));
    }

    #[test]
    fn a_failed_try_keeps_the_reason_a_person_can_act_on() {
        let refused = |status: u16| anyhow::Error::from(crate::library::ApiError { status, code: "code".into(), message: "Atualize o ZumZum.".into() }).context("a receita não chegou");
        assert_eq!(HeldReason::of(&refused(409)), HeldReason::Said("Atualize o ZumZum.".into()));
        assert_eq!(HeldReason::of(&refused(401)), HeldReason::SignedOut);
        assert_eq!(HeldReason::of(&refused(503)), HeldReason::Service);
        assert_eq!(HeldReason::of(&crate::transcribe::ProviderRefused { status: 429, detail: String::new() }.into()), HeldReason::Service);
        assert_eq!(HeldReason::of(&anyhow::anyhow!("não consegui ler o áudio guardado")), HeldReason::Unknown);
        assert_eq!(HeldReason::of_send(&crate::api::SendError::Offline("error sending request".into())), HeldReason::Connection);
        assert_eq!(HeldReason::of_send(&crate::api::SendError::Offline("http 503".into())), HeldReason::Service);
        assert_eq!(HeldReason::of_send(&crate::api::SendError::Rejected("http 400 {}".into())), HeldReason::Unknown);
        assert_eq!(HeldReason::of_send(&crate::api::SendError::Rejected("Atualize o ZumZum.".into())), HeldReason::Said("Atualize o ZumZum.".into()));
        let folder = std::env::temp_dir().join(format!("held-captures-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&folder).unwrap();
        let mut held = capture(&folder, "reuniao-2");
        held.reason = Some(HeldReason::Said("Atualize o ZumZum.".into()));
        keep_in(&folder, &held).unwrap();
        assert_eq!(all_in(&folder), vec![held]);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
