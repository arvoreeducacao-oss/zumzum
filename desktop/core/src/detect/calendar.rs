use chrono::DateTime;
use serde::Deserialize;

const EARLY_START_MS: i64 = 5 * 60_000;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgendaItem {
    pub id: String,
    pub title: String,
    pub starts_at: String,
    pub ends_at: String,
}

pub const AGENDA_PATH: &str = "/api/app/agenda";

#[derive(Debug, Deserialize)]
struct AgendaAnswer {
    #[serde(default)]
    items: Vec<AgendaItem>,
}

fn millis(raw: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(raw).ok().map(|value| value.timestamp_millis())
}

pub fn current_event(items: &[AgendaItem], now: i64) -> Option<&AgendaItem> {
    items
        .iter()
        .filter_map(|item| Some((item, millis(&item.starts_at)?, millis(&item.ends_at)?)))
        .filter(|(_, starts, ends)| now >= starts - EARLY_START_MS && now < *ends)
        .min_by_key(|(_, starts, _)| (starts - now).abs())
        .map(|(item, _, _)| item)
}

pub fn parse(body: &[u8]) -> serde_json::Result<Vec<AgendaItem>> {
    Ok(serde_json::from_slice::<AgendaAnswer>(body)?.items)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, starts: &str, ends: &str) -> AgendaItem {
        AgendaItem { id: id.into(), title: format!("reunião {id}"), starts_at: starts.into(), ends_at: ends.into() }
    }

    fn at(raw: &str) -> i64 {
        millis(raw).unwrap()
    }

    #[test]
    fn the_event_happening_now_names_the_meeting() {
        let items = vec![item("a", "2026-10-21T13:00:00.000Z", "2026-10-21T13:30:00.000Z"), item("b", "2026-10-21T14:00:00.000Z", "2026-10-21T15:00:00.000Z")];
        assert_eq!(current_event(&items, at("2026-10-21T14:10:00Z")).map(|item| item.id.as_str()), Some("b"));
        assert_eq!(current_event(&items, at("2026-10-21T13:57:00Z")).map(|item| item.id.as_str()), Some("b"));
        assert_eq!(current_event(&items, at("2026-10-21T13:40:00Z")), None);
    }

    #[test]
    fn back_to_back_events_pick_the_closest_start() {
        let items = vec![item("a", "2026-10-21T13:00:00.000Z", "2026-10-21T14:00:00.000Z"), item("b", "2026-10-21T14:00:00.000Z", "2026-10-21T15:00:00.000Z")];
        assert_eq!(current_event(&items, at("2026-10-21T13:58:00Z")).map(|item| item.id.as_str()), Some("b"));
        assert_eq!(current_event(&items, at("2026-10-21T13:20:00Z")).map(|item| item.id.as_str()), Some("a"));
    }

    #[test]
    fn the_server_answer_is_parsed_even_with_extra_fields() {
        let raw = r#"{"state":"ready","googleEmail":"x@y.z","items":[{"id":"1","title":"Daily","startsAt":"2026-10-21T13:00:00.000Z","endsAt":"2026-10-21T13:15:00.000Z","joinUrl":"https://meet.google.com/abc","joinKind":"meet","others":3,"moment":"now"}]}"#;
        let parsed = parse(raw.as_bytes()).unwrap();
        assert_eq!(parsed[0].title, "Daily");
        let disconnected = parse(br#"{"state":"disconnected"}"#).unwrap();
        assert!(disconnected.is_empty());
    }
}
