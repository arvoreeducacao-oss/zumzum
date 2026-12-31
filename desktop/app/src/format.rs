use chrono::{DateTime, Local, TimeZone};

pub fn clock(milliseconds: i64) -> String {
    let seconds = (milliseconds / 1000).max(0);
    let hours = seconds / 3600;
    let minutes = (seconds % 3600) / 60;
    let rest = seconds % 60;
    if hours > 0 {
        format!("{hours}:{minutes:02}:{rest:02}")
    } else {
        format!("{minutes:02}:{rest:02}")
    }
}

pub fn minutes_label(milliseconds: i64) -> String {
    let minutes = milliseconds.max(0) / 60_000;
    if minutes < 1 {
        "menos de 1 min".to_string()
    } else if minutes < 60 {
        format!("{minutes} min")
    } else {
        format!("{}h{:02}", minutes / 60, minutes % 60)
    }
}

fn parse_local(iso: &str) -> Option<DateTime<Local>> {
    DateTime::parse_from_rfc3339(iso).ok().map(|moment| moment.with_timezone(&Local))
}

pub fn instant_of(iso: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(iso).ok().map(|moment| moment.timestamp_millis())
}

pub fn sort_by_start<T>(items: &mut [T], start: impl Fn(&T) -> &str) {
    items.sort_by_key(|item| instant_of(start(item)).unwrap_or(i64::MAX));
}

pub fn hour_of(iso: &str) -> String {
    parse_local(iso).map(|moment| moment.format("%H:%M").to_string()).unwrap_or_default()
}

pub fn line_time(millis: i64) -> String {
    Local.timestamp_millis_opt(millis).single().map(|moment| moment.format("%H:%M:%S").to_string()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_clock_grows_to_hours() {
        assert_eq!(clock(0), "00:00");
        assert_eq!(clock(65_000), "01:05");
        assert_eq!(clock(3_725_000), "1:02:05");
        assert_eq!(clock(-5), "00:00");
    }

    #[test]
    fn agenda_items_are_ordered_by_start_time_across_offsets() {
        let mut items = vec!["2026-10-21T14:00:00Z", "2026-10-21T10:50:00-03:00", "sem data", "2026-10-21T11:00:00-03:00"];
        sort_by_start(&mut items, |item| item);
        assert_eq!(items, vec!["2026-10-21T10:50:00-03:00", "2026-10-21T14:00:00Z", "2026-10-21T11:00:00-03:00", "sem data"]);
    }

    #[test]
    fn the_hour_is_read_in_local_time() {
        let today = Local.with_ymd_and_hms(2026, 10, 21, 9, 30, 0).unwrap().to_rfc3339();
        assert_eq!(hour_of(&today), "09:30");
        assert_eq!(hour_of("lixo"), "");
    }
}
