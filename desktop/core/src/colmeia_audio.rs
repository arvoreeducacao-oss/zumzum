use crate::api::AveiaClient;
use anyhow::{bail, Context, Result};
use aveia_e2e::channel::{fingerprint, is_canonical_uuid, seal_audio, CHANNEL_KEY_BYTES};
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

pub const KEPT_HOURS: i64 = 72;
const SEND_TIMEOUT_SECS: u64 = 20 * 60;

#[derive(Debug, Deserialize)]
struct KeyAnswer {
    #[serde(rename = "keyId")]
    key_id: Option<String>,
    #[serde(rename = "publicKey")]
    public_key: Option<String>,
    fingerprint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultKey {
    pub key_id: String,
    pub public_key: [u8; CHANNEL_KEY_BYTES],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KeptAudio {
    pub meeting_id: String,
    pub audio_id: String,
    pub key_id: String,
    pub envelope: String,
    pub at: i64,
    pub bytes: u64,
    pub sha256: String,
    pub mime: String,
    pub kept_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Sent {
    Done,
    Again,
}

fn vault_key() -> &'static Mutex<Option<VaultKey>> {
    static KEY: Mutex<Option<VaultKey>> = Mutex::new(None);
    &KEY
}

pub fn set_vault_key(key: Option<VaultKey>) {
    *vault_key().lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = key;
}

pub fn current_vault_key() -> Option<VaultKey> {
    vault_key().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
}

fn parse_key(answer: KeyAnswer) -> Option<VaultKey> {
    let key_id = answer.key_id?.to_lowercase();
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(answer.public_key?.trim()).ok()?;
    let public_key: [u8; CHANNEL_KEY_BYTES] = raw.try_into().ok()?;
    if !is_canonical_uuid(&key_id) || answer.fingerprint.as_deref() != Some(fingerprint(&public_key).as_str()) {
        return None;
    }
    Some(VaultKey { key_id, public_key })
}

pub fn folder() -> Result<PathBuf> {
    Ok(crate::settings::data_dir()?.join("enxame-audio"))
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn audio_stem(kept: &KeptAudio) -> String {
    format!("{}-{}", kept.meeting_id, kept.audio_id)
}

fn new_audio_id() -> String {
    uuid::Uuid::new_v4().hyphenated().to_string()
}

pub fn keep_meeting_in(dir: &Path, key: &VaultKey, meeting_id: &str, mic: Option<(&Path, i64)>, call: Option<(&Path, i64)>, now: i64) -> Result<Option<KeptAudio>> {
    if !crate::library::valid_id(meeting_id) {
        bail!("invalid meeting");
    }
    let meeting_id = meeting_id.to_lowercase();
    if mic.is_none() && call.is_none() {
        return Ok(None);
    }
    if kept_audio(dir).iter().any(|kept| kept.meeting_id == meeting_id) {
        return Ok(None);
    }
    let at = [mic, call].iter().flatten().map(|(_, at)| *at).min().unwrap_or(1).max(1);
    let joined = crate::audio::meeting_opus(mic, call, crate::api::CALL_AUDIO_MAX_BYTES).context("could not join the meeting audio")?;
    let audio_id = new_audio_id();
    let sealed = seal_audio(&joined, &audio_id, &key.key_id, &key.public_key).map_err(|error| anyhow::anyhow!("{error}"))?;
    drop(joined);
    let kept = KeptAudio {
        meeting_id,
        audio_id,
        key_id: key.key_id.clone(),
        envelope: base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sealed.envelope),
        at,
        bytes: sealed.ciphertext.len() as u64,
        sha256: sha256_hex(&sealed.ciphertext),
        mime: crate::audio::MEETING_OPUS_MIME.to_string(),
        kept_at: now,
    };
    std::fs::create_dir_all(dir)?;
    let stem = audio_stem(&kept);
    std::fs::write(dir.join(format!("{stem}.sealed")), &sealed.ciphertext)?;
    std::fs::write(dir.join(format!("{stem}.json")), serde_json::to_vec(&kept)?)?;
    Ok(Some(kept))
}

pub fn keep_before_drop(meeting_id: Option<&str>, mic: Option<(&Path, i64)>, call: Option<(&Path, i64)>) {
    let (Some(meeting_id), Some(key)) = (meeting_id, current_vault_key()) else { return };
    let Ok(dir) = folder() else { return };
    if let Err(error) = keep_meeting_in(&dir, &key, meeting_id, mic, call, crate::api::now_millis()) {
        log::warn!("the sealed copy of {meeting_id} for the vault was not kept: {error:#}");
    }
}

pub fn kept_audio(dir: &Path) -> Vec<KeptAudio> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut kept: Vec<KeptAudio> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|extension| extension == "json"))
        .filter_map(|path| std::fs::read(path).ok())
        .filter_map(|bytes| serde_json::from_slice::<KeptAudio>(&bytes).ok())
        .collect();
    kept.sort_by_key(|item| item.kept_at);
    kept
}

pub fn forget(dir: &Path, kept: &KeptAudio) {
    let stem = audio_stem(kept);
    let _ = std::fs::remove_file(dir.join(format!("{stem}.sealed")));
    let _ = std::fs::remove_file(dir.join(format!("{stem}.json")));
}

pub fn forget_stale(dir: &Path, now: i64) {
    let limit = Duration::from_secs((KEPT_HOURS * 3600) as u64);
    for kept in kept_audio(dir) {
        if now - kept.kept_at > KEPT_HOURS * 3_600_000 {
            forget(dir, &kept);
        }
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let old = entry.metadata().and_then(|metadata| metadata.modified()).ok().and_then(|modified| modified.elapsed().ok()).is_some_and(|age| age > limit);
        if old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

impl AveiaClient {
    pub async fn colmeia_audio_key(&self) -> Result<Option<VaultKey>> {
        let answer: KeyAnswer = self.read("/api/app/colmeia/audio-key", &[]).await?;
        Ok(parse_key(answer))
    }

    pub async fn send_colmeia_audio(&self, kept: &KeptAudio, sealed: Vec<u8>) -> Sent {
        let query = [
            ("audioId", kept.audio_id.clone()),
            ("keyId", kept.key_id.clone()),
            ("envelope", kept.envelope.clone()),
            ("bytes", kept.bytes.to_string()),
            ("sha256", kept.sha256.clone()),
            ("mime", kept.mime.clone()),
        ];
        let sent = self
            .http()
            .post(format!("{}/api/app/meetings/{}/colmeia-audio", self.base(), kept.meeting_id))
            .query(&query)
            .bearer_auth(self.token())
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .timeout(Duration::from_secs(SEND_TIMEOUT_SECS))
            .body(sealed)
            .send()
            .await;
        match sent {
            Ok(response) if response.status().is_success() => Sent::Done,
            Ok(response) if matches!(response.status().as_u16(), 400 | 403 | 404 | 409 | 413) => Sent::Done,
            _ => Sent::Again,
        }
    }
}

pub async fn send_kept_in(client: &AveiaClient, dir: &Path, now: i64) -> usize {
    forget_stale(dir, now);
    let mut sent = 0;
    for kept in kept_audio(dir) {
        let Ok(sealed) = std::fs::read(dir.join(format!("{}.sealed", audio_stem(&kept)))) else {
            forget(dir, &kept);
            continue;
        };
        match client.send_colmeia_audio(&kept, sealed).await {
            Sent::Done => {
                forget(dir, &kept);
                sent += 1;
            }
            Sent::Again => break,
        }
    }
    sent
}

#[cfg(test)]
mod tests {
    use super::*;
    use aveia_e2e::channel::{open_audio, public_key_of};
    use std::io::{Read, Write};
    use std::sync::Arc;

    const HOUR_MS: i64 = 3_600_000;
    fn secret() -> [u8; 32] {
        static SECRET: std::sync::OnceLock<[u8; 32]> = std::sync::OnceLock::new();
        *SECRET.get_or_init(|| *aveia_e2e::wrap::BoxKeyPair::generate().secret_bytes())
    }

    fn vault() -> VaultKey {
        let public_key = public_key_of(&secret());
        VaultKey { key_id: "0b6f2d5e-8f0c-4c0e-9d36-5a4d4a7f0c11".into(), public_key }
    }

    fn wav_file(dir: &Path, name: &str, seconds: f32, frequency: f32) -> PathBuf {
        let path = dir.join(name);
        let samples: Vec<f32> = (0..(seconds * crate::audio::SAMPLE_RATE as f32) as usize).map(|index| (index as f32 * frequency * std::f32::consts::TAU / crate::audio::SAMPLE_RATE as f32).sin() * 0.3).collect();
        std::fs::write(&path, crate::audio::wav_bytes(&samples).unwrap()).unwrap();
        path
    }

    fn open_kept(dir: &Path, kept: &KeptAudio) -> Vec<u8> {
        let sealed = std::fs::read(dir.join(format!("{}.sealed", audio_stem(kept)))).unwrap();
        let envelope = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(&kept.envelope).unwrap();
        open_audio(&sealed, &envelope, &kept.audio_id, &kept.key_id, &secret()).unwrap().to_vec()
    }

    #[test]
    fn the_microphone_and_the_call_are_joined_into_one_sealed_file() {
        let folder = tempfile::tempdir().unwrap();
        let kept_dir = folder.path().join("kept");
        let mic = wav_file(folder.path(), "mic.wav", 2.0, 220.0);
        let call = wav_file(folder.path(), "call.wav", 1.0, 440.0);
        let kept = keep_meeting_in(&kept_dir, &vault(), "AbC123", Some((&mic, 5_000)), Some((&call, 5_500)), 10).unwrap().unwrap();
        assert_eq!(kept.meeting_id, "abc123");
        assert_eq!(kept.at, 5_000);
        assert_eq!(kept.mime, "audio/ogg");
        assert!(is_canonical_uuid(&kept.audio_id));
        let sealed = std::fs::read(kept_dir.join(format!("{}.sealed", audio_stem(&kept)))).unwrap();
        assert_eq!(kept.bytes, sealed.len() as u64);
        assert_eq!(kept.sha256, sha256_hex(&sealed));
        assert!(!sealed.windows(4).any(|window| window == b"OggS"));
        let joined = open_kept(&kept_dir, &kept);
        assert!(joined.starts_with(b"OggS"));
        let head = joined.windows(8).position(|window| window == b"OpusHead").unwrap();
        assert_eq!(joined[head + 9], 2);
        assert_eq!(kept_audio(&kept_dir), vec![kept.clone()]);
        assert_eq!(keep_meeting_in(&kept_dir, &vault(), "abc123", Some((&mic, 1)), None, 11).unwrap(), None);
        assert!(keep_meeting_in(&kept_dir, &vault(), "../x", Some((&mic, 1)), None, 1).is_err());
    }

    #[test]
    fn one_source_alone_is_still_kept() {
        let folder = tempfile::tempdir().unwrap();
        let call = wav_file(folder.path(), "call.wav", 1.0, 440.0);
        let kept = keep_meeting_in(folder.path(), &vault(), "def456", None, Some((&call, 7_000)), 1).unwrap().unwrap();
        assert!(open_kept(folder.path(), &kept).starts_with(b"OggS"));
        assert_eq!(keep_meeting_in(folder.path(), &vault(), "ghi789", None, None, 1).unwrap(), None);
    }

    #[test]
    fn nothing_is_kept_without_the_vault_key() {
        let folder = tempfile::tempdir().unwrap();
        let audio = wav_file(folder.path(), "call.wav", 0.5, 440.0);
        set_vault_key(None);
        keep_before_drop(Some("abc123"), None, Some((&audio, 1)));
        assert!(audio.exists());
    }

    #[test]
    fn the_key_is_taken_only_when_its_fingerprint_matches() {
        let key = vault();
        let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(key.public_key);
        let answer = |fingerprint: Option<String>| KeyAnswer { key_id: Some(key.key_id.to_uppercase()), public_key: Some(encoded.clone()), fingerprint };
        assert_eq!(parse_key(answer(Some(fingerprint(&key.public_key)))), Some(key.clone()));
        assert_eq!(parse_key(answer(Some("0000-0000-0000-0000-0000".into()))), None);
        assert_eq!(parse_key(KeyAnswer { key_id: None, public_key: None, fingerprint: None }), None);
    }

    #[test]
    fn kept_audio_older_than_three_days_is_deleted() {
        let folder = tempfile::tempdir().unwrap();
        let audio = wav_file(folder.path(), "call.wav", 0.5, 440.0);
        keep_meeting_in(folder.path(), &vault(), "abc123", None, Some((&audio, 1)), 0).unwrap();
        keep_meeting_in(folder.path(), &vault(), "def456", None, Some((&audio, 1)), 70 * HOUR_MS).unwrap();
        forget_stale(folder.path(), 73 * HOUR_MS);
        let left: Vec<String> = kept_audio(folder.path()).into_iter().map(|kept| kept.meeting_id).collect();
        assert_eq!(left, vec!["def456".to_string()]);
    }

    fn server(statuses: Vec<u16>) -> (String, Arc<Mutex<Vec<Vec<u8>>>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for status in statuses {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = Vec::new();
                let mut buffer = [0u8; 65536];
                loop {
                    let read = stream.read(&mut buffer).unwrap();
                    request.extend_from_slice(&buffer[..read]);
                    let text = String::from_utf8_lossy(&request).to_string();
                    if let Some(split) = text.find("\r\n\r\n") {
                        let length = text[..split].lines().find_map(|line| line.to_lowercase().strip_prefix("content-length:").map(|value| value.trim().parse::<usize>().unwrap())).unwrap_or(0);
                        if request.len() >= split + 4 + length {
                            break;
                        }
                    }
                }
                log.lock().unwrap().push(request);
                let body = r#"{"status":"kept"}"#;
                let reply = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                stream.write_all(reply.as_bytes()).unwrap();
            }
        });
        (base, seen)
    }

    #[tokio::test]
    async fn kept_audio_goes_to_the_server_and_is_deleted_when_it_is_settled() {
        let folder = tempfile::tempdir().unwrap();
        let audio = wav_file(folder.path(), "call.wav", 0.5, 440.0);
        let first = keep_meeting_in(folder.path(), &vault(), "abc123", None, Some((&audio, 2_000)), 1).unwrap().unwrap();
        keep_meeting_in(folder.path(), &vault(), "bcd234", Some((&audio, 2_000)), None, 2).unwrap();
        keep_meeting_in(folder.path(), &vault(), "def456", Some((&audio, 2_000)), None, 3).unwrap();
        let (base, seen) = server(vec![200, 409, 503]);
        let client = AveiaClient::new(&base, "aveia_app_token").unwrap();
        assert_eq!(send_kept_in(&client, folder.path(), 10).await, 2);
        let left: Vec<String> = kept_audio(folder.path()).into_iter().map(|kept| kept.meeting_id).collect();
        assert_eq!(left, vec!["def456".to_string()]);
        let requests = seen.lock().unwrap().clone();
        let head = String::from_utf8_lossy(&requests[0]).to_string();
        assert!(head.starts_with(&format!(
            "POST /api/app/meetings/abc123/colmeia-audio?audioId={}&keyId={}&envelope={}&bytes={}&sha256={}&mime=audio%2Fogg HTTP/1.1",
            first.audio_id, first.key_id, first.envelope, first.bytes, first.sha256
        )));
        assert!(head.to_lowercase().contains("authorization: bearer aveia_app_token"));
        let split = requests[0].windows(4).position(|window| window == b"\r\n\r\n").unwrap() + 4;
        let envelope = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(&first.envelope).unwrap();
        assert!(open_audio(&requests[0][split..], &envelope, &first.audio_id, &first.key_id, &secret()).unwrap().starts_with(b"OggS"));
    }
}
