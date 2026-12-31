use crate::api::MeetingSummary;
use anyhow::Result;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

pub const SCAN_LIMIT: usize = 30;
const KEPT: usize = 500;
const FILE: &str = "sealed-summary-tries.json";
const READY: &str = "ready";

fn path() -> Result<PathBuf> {
    Ok(crate::settings::data_dir()?.join(FILE))
}

fn read(path: &Path) -> Vec<String> {
    std::fs::read_to_string(path).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

fn add(path: &Path, meeting_id: &str) -> Result<()> {
    let id = meeting_id.to_lowercase();
    let mut ids: Vec<String> = read(path).into_iter().filter(|known| *known != id).collect();
    ids.push(id);
    let skip = ids.len().saturating_sub(KEPT);
    let kept: Vec<String> = ids.into_iter().skip(skip).collect();
    std::fs::write(path, serde_json::to_string(&kept)?)?;
    Ok(())
}

pub fn tried() -> HashSet<String> {
    path().map(|path| read(&path).into_iter().collect()).unwrap_or_default()
}

pub fn remember(meeting_id: &str) -> Result<()> {
    add(&path()?, meeting_id)
}

pub fn wanted(meeting: &MeetingSummary, tried: &HashSet<String>) -> bool {
    meeting.sealed && meeting.mine && meeting.state == READY && meeting.summary.is_none() && !tried.contains(&meeting.id.to_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meeting(id: &str) -> MeetingSummary {
        MeetingSummary { id: id.to_string(), sealed: true, mine: true, state: "ready".to_string(), ..MeetingSummary::default() }
    }

    #[test]
    fn only_own_stopped_sealed_meetings_not_tried_yet_are_wanted() {
        let tried = HashSet::from(["m2".to_string()]);
        assert!(wanted(&meeting("M1"), &tried));
        assert!(!wanted(&meeting("M2"), &tried));
        assert!(!wanted(&MeetingSummary { sealed: false, ..meeting("m3") }, &tried));
        assert!(!wanted(&MeetingSummary { mine: false, ..meeting("m4") }, &tried));
        assert!(!wanted(&MeetingSummary { state: "recording".to_string(), ..meeting("m5") }, &tried));
        assert!(!wanted(&MeetingSummary { summary: Some("pronto".to_string()), ..meeting("m6") }, &tried));
    }

    #[test]
    fn each_meeting_is_tried_once_and_the_list_keeps_the_newest() {
        let dir = std::env::temp_dir().join(format!("aveia-notes-retry-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(FILE);
        add(&file, "M1").unwrap();
        add(&file, "m1").unwrap();
        assert_eq!(read(&file), vec!["m1".to_string()]);
        for index in 0..KEPT + 5 {
            add(&file, &format!("x{index}")).unwrap();
        }
        let kept = read(&file);
        assert_eq!(kept.len(), KEPT);
        assert_eq!(kept.last().map(String::as_str), Some(format!("x{}", KEPT + 4).as_str()));
        assert!(!kept.contains(&"m1".to_string()));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
