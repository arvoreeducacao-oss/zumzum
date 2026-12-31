use crate::format;
use aveia_core::api::AgendaItem;
use std::sync::Arc;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(not(target_os = "linux"))]
mod native;

#[cfg(target_os = "linux")]
pub use linux::Tray;
#[cfg(not(target_os = "linux"))]
pub use native::Tray;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Moment {
    Now,
    Next,
    Later,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrayMeeting {
    pub moment: Moment,
    pub label: String,
    pub title: String,
    pub join_url: String,
    pub event_id: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TrayModel {
    pub connected: bool,
    pub recording: bool,
    pub paused: bool,
    pub clock: String,
    pub meetings: Vec<TrayMeeting>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TrayAction {
    Show,
    Record,
    RecordMeeting { title: String, event_id: String },
    Join { url: String, title: String, event_id: String },
    Pause,
    Resume,
    Stop,
    Quit,
}

pub type TrayHandler = Arc<dyn Fn(TrayAction) + Send + Sync>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Entry {
    Item { label: String, action: Option<TrayAction> },
    Separator,
    Group { label: String, entries: Vec<Entry> },
}

fn item(label: impl Into<String>, action: TrayAction) -> Entry {
    Entry::Item { label: label.into(), action: Some(action) }
}

fn caption(label: impl Into<String>) -> Entry {
    Entry::Item { label: label.into(), action: None }
}

pub fn entries(model: &TrayModel) -> Vec<Entry> {
    let mut out = vec![item("Abrir o ZumZum", TrayAction::Show), Entry::Separator];
    if model.recording {
        out.push(caption(if model.paused { format!("Pausado · {}", model.clock) } else { format!("Gravando · {}", model.clock) }));
        out.push(if model.paused { item("Retomar", TrayAction::Resume) } else { item("Pausar", TrayAction::Pause) });
        out.push(item("Parar a gravação", TrayAction::Stop));
    } else if model.connected {
        out.push(item("Gravar agora", TrayAction::Record));
    } else {
        out.push(caption("Conecte sua conta para gravar"));
    }
    if model.connected {
        out.push(Entry::Separator);
        if model.meetings.is_empty() {
            out.push(caption("Nenhuma reunião hoje"));
        } else {
            let mut section = None;
            for meeting in &model.meetings {
                if section != Some(meeting.moment) {
                    section = Some(meeting.moment);
                    out.push(caption(heading(meeting.moment)));
                }
                let mut actions = Vec::new();
                if !meeting.join_url.is_empty() {
                    actions.push(item("Entrar na reunião e gravar", TrayAction::Join { url: meeting.join_url.clone(), title: meeting.title.clone(), event_id: meeting.event_id.clone() }));
                }
                if !model.recording {
                    actions.push(item("Gravar", TrayAction::RecordMeeting { title: meeting.title.clone(), event_id: meeting.event_id.clone() }));
                }
                let label = meeting.label.clone();
                if actions.is_empty() {
                    out.push(caption(label));
                } else {
                    out.push(Entry::Group { label, entries: actions });
                }
            }
            if model.meetings.iter().all(|meeting| meeting.moment == Moment::Now) {
                out.push(caption("Nenhuma outra reunião hoje"));
            }
        }
    }
    out.push(Entry::Separator);
    out.push(item("Sair do ZumZum", TrayAction::Quit));
    out
}

fn heading(moment: Moment) -> &'static str {
    match moment {
        Moment::Now => "Agora",
        Moment::Next => "Próxima",
        Moment::Later => "Depois",
    }
}

const HEADLINE_TITLE_CHARS: usize = 24;
const HEADLINE_COUNTDOWN_MS: i64 = 60 * 60_000;
const HEADLINE_HANDOFF_MS: i64 = 5 * 60_000;

fn shorten(title: &str) -> String {
    let title = display_title(title);
    if title.chars().count() <= HEADLINE_TITLE_CHARS {
        return title.to_string();
    }
    let cut: String = title.chars().take(HEADLINE_TITLE_CHARS - 1).collect();
    format!("{}…", cut.trim_end())
}

fn minutes_up(milliseconds: i64) -> i64 {
    (milliseconds + 59_999) / 60_000
}

fn countdown(wait: i64) -> String {
    format!("em {} min", minutes_up(wait))
}

fn remaining(left: i64) -> String {
    let minutes = minutes_up(left);
    let amount = if minutes < 60 {
        format!("{minutes} min")
    } else if minutes % 60 == 0 {
        format!("{}h", minutes / 60)
    } else {
        format!("{}h{:02}", minutes / 60, minutes % 60)
    };
    let verb = if minutes == 1 || minutes == 60 { "falta" } else { "faltam" };
    format!("{verb} {amount}")
}

fn spans(items: &[AgendaItem], now: i64) -> Vec<(&AgendaItem, i64, i64)> {
    let mut spans: Vec<(&AgendaItem, i64, i64)> = items
        .iter()
        .filter_map(|item| Some((item, format::instant_of(&item.starts_at)?, format::instant_of(&item.ends_at)?)))
        .filter(|(_, _, ends)| *ends > now)
        .collect();
    spans.sort_by_key(|(_, starts, _)| *starts);
    spans
}

fn display_title(title: &str) -> &str {
    let title = title.trim();
    if title.is_empty() { "Reunião" } else { title }
}

pub fn meetings(items: &[AgendaItem], now: i64) -> Vec<TrayMeeting> {
    let mut next_taken = false;
    spans(items, now)
        .into_iter()
        .map(|(item, starts, ends)| {
            let name = display_title(&item.title);
            let hour = format::hour_of(&item.starts_at);
            let (moment, label) = if starts <= now {
                (Moment::Now, format!("{name} · {}", remaining(ends - now)))
            } else if next_taken {
                (Moment::Later, format!("{hour}  {name}"))
            } else {
                next_taken = true;
                let wait = starts - now;
                let label = if wait <= HEADLINE_COUNTDOWN_MS { format!("{hour}  {name} · {}", countdown(wait)) } else { format!("{hour}  {name}") };
                (Moment::Next, label)
            };
            TrayMeeting { moment, label, title: item.title.clone(), join_url: item.join_url.clone(), event_id: item.id.clone() }
        })
        .collect()
}

pub fn headline(items: &[AgendaItem], now: i64) -> Option<String> {
    let spans = spans(items, now);
    let ongoing = spans.iter().filter(|(_, starts, _)| *starts <= now).last();
    let upcoming = spans.iter().find(|(_, starts, _)| *starts > now);
    let (item, starts, ends) = match (ongoing, upcoming) {
        (Some(_), Some(next)) if next.1 - now <= HEADLINE_HANDOFF_MS => *next,
        (Some(current), _) => *current,
        (None, Some(next)) => *next,
        (None, None) => return None,
    };
    let when = if starts <= now {
        remaining(ends - now)
    } else if starts - now <= HEADLINE_COUNTDOWN_MS {
        countdown(starts - now)
    } else {
        format::hour_of(&item.starts_at)
    };
    Some(format!("{} · {when}", shorten(&item.title)))
}

#[cfg(not(target_os = "macos"))]
pub fn icon_rgba() -> (Vec<u8>, u32, u32) {
    decode(include_bytes!("../../packaging/icons/32x32.png"))
}

#[cfg(target_os = "macos")]
pub fn template_rgba() -> (Vec<u8>, u32, u32) {
    decode(include_bytes!("../../assets/tray-template.png"))
}

fn decode(bytes: &[u8]) -> (Vec<u8>, u32, u32) {
    let image = image::load_from_memory_with_format(bytes, image::ImageFormat::Png).expect("ícone da bandeja").into_rgba8();
    let (width, height) = image.dimensions();
    (image.into_raw(), width, height)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meeting(title: &str, url: &str) -> TrayMeeting {
        TrayMeeting { moment: Moment::Next, label: format!("10:00  {title}"), title: title.to_string(), join_url: url.to_string(), event_id: format!("evt_{title}") }
    }

    #[test]
    fn idle_menu_offers_record_and_the_meetings_of_the_day() {
        let model = TrayModel { connected: true, meetings: vec![meeting("Daily", "https://meet.google.com/a"), meeting("Almoço", "")], ..TrayModel::default() };
        let menu = entries(&model);
        assert!(menu.contains(&item("Gravar agora", TrayAction::Record)));
        let Some(Entry::Group { entries: daily, .. }) = menu.iter().find(|entry| matches!(entry, Entry::Group { label, .. } if label.contains("Daily"))) else { panic!("sem a Daily") };
        assert_eq!(daily[0], item("Entrar na reunião e gravar", TrayAction::Join { url: "https://meet.google.com/a".to_string(), title: "Daily".to_string(), event_id: "evt_Daily".to_string() }));
        let Some(Entry::Group { entries: lunch, .. }) = menu.iter().find(|entry| matches!(entry, Entry::Group { label, .. } if label.contains("Almoço"))) else { panic!("sem o almoço") };
        assert_eq!(lunch, &vec![item("Gravar", TrayAction::RecordMeeting { title: "Almoço".to_string(), event_id: "evt_Almoço".to_string() })]);
        assert_eq!(menu.last(), Some(&item("Sair do ZumZum", TrayAction::Quit)));
    }

    #[test]
    fn recording_menu_offers_pause_and_stop() {
        let model = TrayModel { connected: true, recording: true, clock: "03:10".to_string(), ..TrayModel::default() };
        let menu = entries(&model);
        assert!(menu.contains(&caption("Gravando · 03:10")));
        assert!(menu.contains(&item("Pausar", TrayAction::Pause)));
        assert!(menu.contains(&item("Parar a gravação", TrayAction::Stop)));
        assert!(!menu.contains(&item("Gravar agora", TrayAction::Record)));
        let paused = entries(&TrayModel { paused: true, ..model });
        assert!(paused.contains(&item("Retomar", TrayAction::Resume)));
    }

    fn agenda(title: &str, starts: &str, ends: &str) -> AgendaItem {
        AgendaItem { id: title.to_string(), title: title.to_string(), starts_at: starts.to_string(), ends_at: ends.to_string(), ..AgendaItem::default() }
    }

    fn at(iso: &str) -> i64 {
        format::instant_of(iso).unwrap()
    }

    fn labels(menu: &[Entry]) -> Vec<String> {
        menu.iter()
            .filter_map(|entry| match entry {
                Entry::Item { label, action: None } => Some(label.clone()),
                Entry::Group { label, .. } => Some(label.clone()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn menu_tells_how_long_the_current_meeting_has_left_and_which_comes_next() {
        let items = vec![
            agenda("Plano de abertura das lojas", "2026-11-03T21:00:00Z", "2026-11-03T22:00:00Z"),
            agenda("Daily", "2026-11-03T22:00:00Z", "2026-11-03T22:15:00Z"),
            agenda("1:1", "2026-11-03T23:30:00Z", "2026-11-03T23:45:00Z"),
            agenda("Já foi", "2026-11-03T19:00:00Z", "2026-11-03T19:30:00Z"),
        ];
        let model = TrayModel { connected: true, meetings: meetings(&items, at("2026-11-03T21:45:00Z")), ..TrayModel::default() };
        let daily = format!("{}  Daily · em 15 min", format::hour_of("2026-11-03T22:00:00Z"));
        let later = format!("{}  1:1", format::hour_of("2026-11-03T23:30:00Z"));
        assert_eq!(labels(&entries(&model)), vec!["Agora", "Plano de abertura das lojas · faltam 15 min", "Próxima", daily.as_str(), "Depois", later.as_str()]);
    }

    #[test]
    fn menu_says_when_nothing_comes_after_the_current_meeting() {
        let items = vec![agenda("Plano de abertura das lojas", "2026-11-03T21:00:00Z", "2026-11-03T22:00:00Z")];
        let model = TrayModel { connected: true, meetings: meetings(&items, at("2026-11-03T21:59:10Z")), ..TrayModel::default() };
        assert_eq!(labels(&entries(&model)), vec!["Agora", "Plano de abertura das lojas · falta 1 min", "Nenhuma outra reunião hoje"]);
    }

    #[test]
    fn a_far_next_meeting_shows_only_its_hour() {
        let items = vec![agenda("  ", "2026-11-03T23:00:00Z", "2026-11-03T23:30:00Z")];
        let hour = format::hour_of("2026-11-03T23:00:00Z");
        assert_eq!(meetings(&items, at("2026-11-03T20:00:00Z")), vec![TrayMeeting { moment: Moment::Next, label: format!("{hour}  Reunião"), title: "  ".to_string(), join_url: String::new(), event_id: "  ".to_string() }]);
    }

    #[test]
    fn time_left_reads_in_minutes_then_hours() {
        assert_eq!(remaining(30_000), "falta 1 min");
        assert_eq!(remaining(14 * 60_000 + 1), "faltam 15 min");
        assert_eq!(remaining(60 * 60_000), "falta 1h");
        assert_eq!(remaining(100 * 60_000), "faltam 1h40");
        assert_eq!(remaining(120 * 60_000), "faltam 2h");
    }

    #[test]
    fn headline_names_the_meeting_happening_now_with_its_time_left() {
        let items = vec![agenda("30 min with Lia", "2026-11-03T18:30:00Z", "2026-11-03T19:00:00Z"), agenda("Rui <> Northwind", "2026-11-03T19:00:00Z", "2026-11-03T20:00:00Z")];
        assert_eq!(headline(&items, at("2026-11-03T18:40:00Z")).as_deref(), Some("30 min with Lia · faltam 20 min"));
    }

    #[test]
    fn headline_counts_down_the_next_meeting_within_the_hour() {
        let items = vec![agenda("Rui <> Northwind", "2026-11-03T19:00:00Z", "2026-11-03T20:00:00Z")];
        assert_eq!(headline(&items, at("2026-11-03T18:35:00Z")).as_deref(), Some("Rui <> Northwind · em 25 min"));
        assert_eq!(headline(&items, at("2026-11-03T18:59:30Z")).as_deref(), Some("Rui <> Northwind · em 1 min"));
        assert_eq!(headline(&items, at("2026-11-03T19:00:00Z")).as_deref(), Some("Rui <> Northwind · falta 1h"));
    }

    #[test]
    fn headline_shows_the_hour_of_a_later_meeting() {
        let items = vec![agenda("Bia <> Rui", "2026-11-03T20:00:00Z", "2026-11-03T20:30:00Z")];
        let expected = format!("Bia <> Rui · {}", format::hour_of("2026-11-03T20:00:00Z"));
        assert_eq!(headline(&items, at("2026-11-03T15:00:00Z")), Some(expected));
    }

    #[test]
    fn headline_hands_over_to_the_next_meeting_five_minutes_before() {
        let items = vec![agenda("Bloco longo", "2026-11-03T17:00:00Z", "2026-11-03T20:00:00Z"), agenda("Daily", "2026-11-03T18:00:00Z", "2026-11-03T18:15:00Z")];
        assert_eq!(headline(&items, at("2026-11-03T17:50:00Z")).as_deref(), Some("Bloco longo · faltam 2h10"));
        assert_eq!(headline(&items, at("2026-11-03T17:56:00Z")).as_deref(), Some("Daily · em 4 min"));
        assert_eq!(headline(&items, at("2026-11-03T18:05:00Z")).as_deref(), Some("Daily · faltam 10 min"));
        assert_eq!(headline(&items, at("2026-11-03T18:20:00Z")).as_deref(), Some("Bloco longo · faltam 1h40"));
    }

    #[test]
    fn headline_disappears_when_the_day_is_over_and_shortens_long_titles() {
        let items = vec![agenda("Plano de abertura das lojas novas", "2026-11-03T21:00:00Z", "2026-11-03T21:30:00Z")];
        assert_eq!(headline(&items, at("2026-11-03T21:30:00Z")), None);
        assert_eq!(headline(&items, at("2026-11-03T20:45:00Z")).as_deref(), Some("Plano de abertura das l… · em 15 min"));
        assert_eq!(headline(&[agenda("  ", "2026-11-03T21:00:00Z", "2026-11-03T21:30:00Z")], at("2026-11-03T21:00:00Z")).as_deref(), Some("Reunião · faltam 30 min"));
        assert_eq!(headline(&[], at("2026-11-03T21:00:00Z")), None);
    }

    #[test]
    fn disconnected_menu_asks_to_connect() {
        let menu = entries(&TrayModel::default());
        assert!(menu.contains(&caption("Conecte sua conta para gravar")));
    }
}
