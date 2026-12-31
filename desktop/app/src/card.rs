use crate::{format, handle_tray, notice, on_ui, shared, start_meeting_recording, window, MeetingCard, DETECTOR};
use aveia_core::api::AgendaItem;
use crate::tray::TrayAction;
use slint::ComponentHandle;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::time::Duration;

const COUNTDOWN_SECS: u32 = 10;
const IDLE_HIDE_SECS: u32 = 60;
const SNOOZE_MS: i64 = 2 * 60_000;
const REMIND_BEFORE_MS: i64 = 60_000;
const REMIND_LATE_MS: i64 = 5 * 60_000;

#[derive(Clone, Debug, PartialEq)]
enum Shown {
    Detected { app: String, app_label: String, name: String, calendar_event_id: Option<String>, countdown: Option<u32> },
    Reminder { key: String, title: String, join_url: String, event_id: String },
    Question { tag: &'static str, title: String, body: String, actions: Vec<(String, String)> },
}

struct Cards {
    window: MeetingCard,
    shown: Option<Shown>,
    answer: Option<notice::OnChoice>,
    idle_secs: u32,
    ticker: slint::Timer,
    reminded: HashSet<String>,
    snoozed: HashMap<String, i64>,
}

thread_local! {
    static CARDS: RefCell<Option<Cards>> = const { RefCell::new(None) };
}

fn with<T>(work: impl FnOnce(&mut Cards) -> T) -> Option<T> {
    CARDS.with(|slot| slot.borrow_mut().as_mut().map(work))
}

pub fn install(window: MeetingCard) {
    window.on_primary(|| choose(Choice::Primary));
    window.on_secondary(|| choose(Choice::Secondary));
    window.on_tertiary(|| choose(Choice::Tertiary));
    window.on_link(|| choose(Choice::Link));
    window.on_dismiss(|| choose(Choice::Dismiss));
    window.window().on_close_requested(|| slint::CloseRequestResponse::KeepWindowShown);
    CARDS.with(|slot| *slot.borrow_mut() = Some(Cards { window, shown: None, answer: None, idle_secs: 0, ticker: slint::Timer::default(), reminded: HashSet::new(), snoozed: HashMap::new() }));
}

fn floats() -> bool {
    !(cfg!(target_os = "linux") && std::env::var_os("WAYLAND_DISPLAY").is_some())
}

fn present(cards: &mut Cards, shown: Shown) -> bool {
    if !floats() {
        return false;
    }
    let window = &cards.window;
    window.set_wraps(matches!(shown, Shown::Question { .. }));
    match &shown {
        Shown::Question { title, body, actions, .. } => {
            let label = |index: usize| shared(actions.get(index).map(|(_, label)| label.as_str()).unwrap_or_default());
            window.set_eyebrow(shared("ZumZum"));
            window.set_heading(shared(title));
            window.set_detail(shared(body));
            window.set_primary_label(label(0));
            window.set_secondary_label(label(1));
            window.set_tertiary_label(label(2));
            window.set_link_label(shared(""));
            window.set_live(false);
        }
        Shown::Detected { app, app_label, name, countdown, .. } => {
            let generic = app == crate::GENERIC_MIC_APP;
            window.set_eyebrow(shared("Reunião detectada"));
            window.set_heading(shared(name));
            window.set_detail(shared(detected_detail(*countdown)));
            window.set_primary_label(shared("Gravar"));
            window.set_secondary_label(shared("Agora não"));
            window.set_tertiary_label(shared(""));
            window.set_link_label(shared(if generic { "Não avisar sem app conhecido".to_string() } else { format!("Não avisar no {app_label}") }));
            window.set_live(true);
        }
        Shown::Reminder { title, .. } => {
            window.set_eyebrow(shared("Já vai começar"));
            window.set_heading(shared(title));
            window.set_primary_label(shared("Entrar e gravar"));
            window.set_secondary_label(shared("Só gravar"));
            window.set_tertiary_label(shared("Adiar 2 min"));
            window.set_link_label(shared(""));
            window.set_live(false);
        }
    }
    if !window.window().is_visible() {
        if let Err(error) = window.show() {
            log::warn!("card de reunião: {error}");
            return false;
        }
        window::place_top_right(window.window());
        window::protect_and_float(window.window());
        window::follow_spaces(window.window());
    }
    cards.shown = Some(shown);
    cards.idle_secs = 0;
    cards.ticker.start(slint::TimerMode::Repeated, Duration::from_secs(1), tick);
    true
}

fn detected_detail(countdown: Option<u32>) -> String {
    match countdown {
        Some(seconds) => format!("Começa a gravar em {seconds}s"),
        None => "Quer gravar esta reunião no ZumZum?".to_string(),
    }
}

fn close(cards: &mut Cards) {
    cards.shown = None;
    cards.answer = None;
    cards.ticker.stop();
    if cards.window.window().is_visible() {
        let _ = cards.window.hide();
    }
}

pub fn detected(app: &str, app_label: &str, title: Option<String>, calendar_event_id: Option<String>, auto_start: bool) -> bool {
    let name = title.unwrap_or_else(|| if app == crate::GENERIC_MIC_APP { "Reunião".to_string() } else { format!("Reunião no {app_label}") });
    let shown = Shown::Detected { app: app.to_string(), app_label: app_label.to_string(), name, calendar_event_id, countdown: auto_start.then_some(COUNTDOWN_SECS) };
    with(|cards| present(cards, shown)).unwrap_or(false)
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
pub fn ask(question: &notice::Question<'_>, on_choice: notice::OnChoice) {
    let shown = Shown::Question {
        tag: question.tag,
        title: question.title.to_string(),
        body: question.body.to_string(),
        actions: question.actions.iter().map(|(key, label)| (key.to_string(), label.to_string())).collect(),
    };
    with(|cards| {
        if let Some(Shown::Reminder { key, .. }) = &cards.shown {
            cards.reminded.remove(key);
        }
        if present(cards, shown) {
            cards.answer = Some(on_choice);
        }
    });
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
pub fn dismiss(tag: &str) {
    with(|cards| {
        if matches!(&cards.shown, Some(Shown::Question { tag: shown, .. }) if *shown == tag) {
            close(cards);
        }
    });
}

pub fn recording_started() {
    with(close);
}

fn tick() {
    let fire = with(|cards| {
        if cards.window.get_hovering() {
            cards.idle_secs = 0;
            return None;
        }
        if matches!(cards.shown, Some(Shown::Question { .. })) {
            return None;
        }
        cards.idle_secs += 1;
        if cards.idle_secs >= IDLE_HIDE_SECS {
            close(cards);
            return None;
        }
        if let Some(Shown::Detected { name, calendar_event_id, countdown: Some(left), .. }) = cards.shown.as_mut() {
            *left = left.saturating_sub(1);
            let (left, name, calendar_event_id) = (*left, name.clone(), calendar_event_id.clone());
            cards.window.set_detail(shared(detected_detail(Some(left))));
            if left == 0 {
                close(cards);
                return Some((name, calendar_event_id));
            }
        }
        None
    })
    .flatten();
    if let Some((name, calendar_event_id)) = fire {
        start_meeting_recording(name, calendar_event_id);
    }
}

enum Choice {
    Primary,
    Secondary,
    Tertiary,
    Link,
    Dismiss,
}

fn choose(choice: Choice) {
    let Some((shown, answer)) = with(|cards| {
        let shown = cards.shown.clone();
        let answer = cards.answer.take();
        if let (Choice::Tertiary, Some(Shown::Reminder { key, .. })) = (&choice, &shown) {
            cards.snoozed.insert(key.clone(), aveia_core::api::now_millis() + SNOOZE_MS);
        }
        close(cards);
        shown.map(|shown| (shown, answer))
    })
    .flatten() else {
        return;
    };
    if let Shown::Question { actions, .. } = &shown {
        let index = match choice {
            Choice::Primary => Some(0),
            Choice::Secondary => Some(1),
            Choice::Tertiary => Some(2),
            Choice::Link | Choice::Dismiss => None,
        };
        if let Some(answer) = answer {
            answer(index.and_then(|index| actions.get(index)).map(|(key, _)| key.as_str()).unwrap_or_default());
        }
        return;
    }
    match (choice, shown) {
        (Choice::Primary, Shown::Detected { name, calendar_event_id, .. }) => start_meeting_recording(name, calendar_event_id),
        (Choice::Link, Shown::Detected { app, .. }) => {
            if let Some(detector) = DETECTOR.get() {
                detector.mute_app(&app);
            }
        }
        (Choice::Primary, Shown::Reminder { title, join_url, event_id, .. }) => handle_tray(TrayAction::Join { url: join_url, title, event_id }),
        (Choice::Secondary, Shown::Reminder { title, event_id, .. }) => start_meeting_recording(title, Some(event_id)),
        _ => {}
    }
}

fn snooze(key: String) {
    with(|cards| {
        cards.snoozed.insert(key, aveia_core::api::now_millis() + SNOOZE_MS);
    });
}

fn ask_in_notification(shown: Shown, detail: &str) {
    let Shown::Reminder { key, title, join_url, event_id } = shown else { return };
    notice::ask(
        notice::Question { tag: "agenda", title: &format!("Já vai começar: {title}"), body: detail, actions: &[("entrar", "Entrar e gravar"), ("gravar", "Só gravar"), ("adiar", "Adiar 2 min")], on_click: None },
        move |chosen| match chosen {
            "entrar" => handle_tray(TrayAction::Join { url: join_url, title, event_id }),
            "gravar" => start_meeting_recording(title, Some(event_id)),
            "adiar" => on_ui(move |_| snooze(key)),
            _ => {}
        },
    );
}

pub fn reminder_key(item: &AgendaItem) -> String {
    format!("{}@{}", item.id, item.starts_at)
}

pub fn due_reminder<'a>(items: &'a [AgendaItem], now: i64, reminded: &HashSet<String>, snoozed: &HashMap<String, i64>) -> Option<&'a AgendaItem> {
    items.iter().find(|item| {
        let Some(start) = format::instant_of(&item.starts_at) else { return false };
        if item.join_url.is_empty() || start - now > REMIND_BEFORE_MS || now - start > REMIND_LATE_MS {
            return false;
        }
        let key = reminder_key(item);
        match snoozed.get(&key) {
            Some(until) => now >= *until,
            None => !reminded.contains(&key),
        }
    })
}

pub fn remind(items: &[AgendaItem]) {
    let now = aveia_core::api::now_millis();
    let unshown = with(|cards| {
        if cards.shown.is_some() {
            return None;
        }
        let item = due_reminder(items, now, &cards.reminded, &cards.snoozed)?;
        let key = reminder_key(item);
        let starts = format::hour_of(&item.starts_at);
        let started = format::instant_of(&item.starts_at).is_some_and(|start| start <= now);
        let detail = if started { format!("Começou às {starts}") } else { format!("Começa às {starts}") };
        let shown = Shown::Reminder { key: key.clone(), title: item.title.clone(), join_url: item.join_url.clone(), event_id: item.id.clone() };
        cards.reminded.insert(key.clone());
        cards.snoozed.remove(&key);
        cards.window.set_detail(shared(&detail));
        (!present(cards, shown.clone())).then_some((shown, detail))
    })
    .flatten();
    if let Some((shown, detail)) = unshown {
        ask_in_notification(shown, &detail);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, starts_at: &str, join_url: &str) -> AgendaItem {
        AgendaItem { id: id.into(), title: format!("Reunião {id}"), starts_at: starts_at.into(), ends_at: String::new(), join_url: join_url.into(), ..AgendaItem::default() }
    }

    fn at(iso: &str) -> i64 {
        format::instant_of(iso).unwrap()
    }

    #[test]
    fn a_meeting_with_a_link_is_reminded_one_minute_before_and_only_once() {
        let items = vec![item("a", "2026-10-27T14:00:00Z", "https://meet.google.com/abc"), item("b", "2026-10-27T14:00:00Z", "")];
        let none = HashSet::new();
        let snoozed = HashMap::new();
        assert!(due_reminder(&items, at("2026-10-27T13:58:30Z"), &none, &snoozed).is_none());
        assert_eq!(due_reminder(&items, at("2026-10-27T13:59:10Z"), &none, &snoozed).map(|item| item.id.as_str()), Some("a"));
        assert_eq!(due_reminder(&items, at("2026-10-27T14:04:00Z"), &none, &snoozed).map(|item| item.id.as_str()), Some("a"));
        assert!(due_reminder(&items, at("2026-10-27T14:06:00Z"), &none, &snoozed).is_none());
        let reminded: HashSet<String> = [reminder_key(&items[0])].into();
        assert!(due_reminder(&items, at("2026-10-27T13:59:30Z"), &reminded, &snoozed).is_none());
    }

    #[test]
    fn a_snoozed_reminder_comes_back_after_two_minutes() {
        let items = vec![item("a", "2026-10-27T14:00:00Z", "https://zoom.us/j/1")];
        let reminded: HashSet<String> = [reminder_key(&items[0])].into();
        let snoozed: HashMap<String, i64> = [(reminder_key(&items[0]), at("2026-10-27T14:01:00Z"))].into();
        assert!(due_reminder(&items, at("2026-10-27T14:00:30Z"), &reminded, &snoozed).is_none());
        assert!(due_reminder(&items, at("2026-10-27T14:01:00Z"), &reminded, &snoozed).is_some());
    }

    #[test]
    fn the_countdown_counts_in_seconds() {
        assert_eq!(detected_detail(Some(9)), "Começa a gravar em 9s");
        assert_eq!(detected_detail(None), "Quer gravar esta reunião no ZumZum?");
    }
}
