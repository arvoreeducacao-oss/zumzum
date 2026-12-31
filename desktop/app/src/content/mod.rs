mod agenda;
mod ai_key;
mod answer;
mod assistant;
mod dictations;
mod folders;
mod granola;
mod keys;
mod note;
mod notes_format;
mod recording;
mod sealed_note;
mod site;
mod tasks;
mod team;
mod templates;
mod text;
mod usage;

pub use sealed_note::{fill_search_titles, fill_titles as fill_sealed_titles};

pub(crate) use recording::notice_parts;
use crate::{Answer, ContentNav, MainWindow};
use aveia_core::{AveiaClient, Aveia, LevelEvent, LineEvent, StatusEvent};
use slint::{ComponentHandle, SharedString};
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::{Arc, OnceLock};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Route {
    Agenda(String),
    Note(String),
    Recording,
    Tasks,
    Dictations,
    Team(String),
    Teams,
}

impl Route {
    pub fn of_page(page: &str, arg: &str) -> Option<Route> {
        match page {
            "nota" if aveia_core::library::valid_id(arg) => Some(Route::Note(arg.to_string())),
            "agenda" if aveia_core::api::is_calendar_event_id(arg) => Some(Route::Agenda(arg.to_string())),
            "gravacao" => Some(Route::Recording),
            "tarefas" => Some(Route::Tasks),
            "ditado" => Some(Route::Dictations),
            "time" if aveia_core::library::valid_id(arg) => Some(Route::Team(arg.to_string())),
            "times" => Some(Route::Teams),
            _ => None,
        }
    }
}

pub fn reopens(page: &str, arg: &str) -> bool {
    Route::of_page(page, arg).is_some_and(|route| route != Route::Recording)
}

pub struct Host {
    pub core: Arc<Aveia>,
    pub runtime: tokio::runtime::Handle,
    pub navigate: fn(&str, &str),
    pub pause_recording: Rc<dyn Fn(bool)>,
    pub stop_recording: Rc<dyn Fn()>,
    pub continue_recording: fn(String, String),
    pub record_agenda_event: fn(String, String),
    pub open_url: fn(&str),
    pub refresh_folders: fn(),
    pub refresh_preferences: fn(),
    pub refresh_agenda: fn(),
    pub show_window: fn(),
    pub refresh_meetings: fn(),
}

struct Pages {
    window: slint::Weak<MainWindow>,
    host: Host,
    route: RefCell<Option<Route>>,
    note: note::NotePage,
    agenda: agenda::AgendaPage,
    recording: recording::RecordingPage,
    tasks: tasks::TasksPage,
    dictations: dictations::DictationsPage,
    folders: folders::FolderState,
    team: team::TeamPage,
    site: site::SitePage,
    assistant: assistant::AssistantPage,
    ai_key: ai_key::AiKeyPage,
    keys: keys::KeysPage,
    usage: usage::UsagePage,
    granola: granola::GranolaPage,
}

thread_local! {
    static PAGES: RefCell<Option<Rc<Pages>>> = const { RefCell::new(None) };
}

static RUNTIME: OnceLock<tokio::runtime::Handle> = OnceLock::new();
static CORE: OnceLock<Arc<Aveia>> = OnceLock::new();

fn spawn<F>(future: F)
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    if let Some(runtime) = RUNTIME.get() {
        runtime.spawn(future);
    }
}

fn sealed_progress(meeting_id: &str) -> Option<Vec<aveia_core::library::ProgressStep>> {
    CORE.get().and_then(|core| core.sealed_progress(meeting_id))
}

fn retry_detail(meeting_id: &str) -> Option<String> {
    let (reason, next_at) = CORE.get()?.held_reason(meeting_id)?;
    Some(text::retry_detail(reason.as_ref(), next_at, chrono::Local::now()))
}

async fn retry_held_capture(meeting_id: &str) {
    if let Some(core) = CORE.get() {
        core.retry_held_capture_now(meeting_id).await;
    }
}

fn keep_sealed_notes(meeting_id: &str, text: &str) {
    if let Some(core) = CORE.get() {
        core.keep_sealed_notes(meeting_id, text);
    }
}

async fn client() -> Result<AveiaClient, String> {
    match CORE.get() {
        Some(core) => core.client().await.ok_or_else(|| "Conecte sua conta em Ajustes.".to_string()),
        None => Err("O app ainda está abrindo.".to_string()),
    }
}

fn with_pages(action: impl FnOnce(&Rc<Pages>, &MainWindow) + Send + 'static) {
    let _ = slint::invoke_from_event_loop(move || {
        let pages = PAGES.with(|slot| slot.borrow().clone());
        if let Some(pages) = pages {
            if let Some(window) = pages.window.upgrade() {
                action(&pages, &window);
            }
        }
    });
}

fn current() -> Option<(Rc<Pages>, MainWindow)> {
    let pages = PAGES.with(|slot| slot.borrow().clone())?;
    let window = pages.window.upgrade()?;
    Some((pages, window))
}

fn shared(text: impl AsRef<str>) -> SharedString {
    SharedString::from(text.as_ref())
}

pub(crate) fn copy_text(text: &str) -> bool {
    match arboard::Clipboard::new().and_then(|mut clipboard| clipboard.set_text(text.to_string())) {
        Ok(()) => true,
        Err(error) => {
            log::warn!("não copiei: {error}");
            false
        }
    }
}

fn after(delay: std::time::Duration, action: impl FnOnce() + 'static) {
    slint::Timer::single_shot(delay, action);
}

fn go(page: &str, arg: &str) {
    if let Some((pages, _)) = current() {
        (pages.host.navigate)(page, arg);
    }
}

pub fn install(window: &MainWindow, host: Host) {
    let _ = RUNTIME.set(host.runtime.clone());
    let _ = CORE.set(host.core.clone());
    let pages = Rc::new(Pages {
        window: window.as_weak(),
        host,
        route: RefCell::new(None),
        note: note::NotePage::default(),
        agenda: agenda::AgendaPage::default(),
        recording: recording::RecordingPage::default(),
        tasks: tasks::TasksPage::default(),
        dictations: dictations::DictationsPage::default(),
        folders: folders::FolderState::default(),
        team: team::TeamPage::default(),
        site: site::SitePage::default(),
        assistant: assistant::AssistantPage::default(),
        ai_key: ai_key::AiKeyPage::default(),
        keys: keys::KeysPage::default(),
        usage: usage::UsagePage::default(),
        granola: granola::GranolaPage::default(),
    });
    window.global::<ContentNav>().on_navigate(|page, arg| go(&page, &arg));
    window.global::<Answer>().on_lines(|text| answer::model(&text));
    window.global::<Answer>().on_copy(|text| copy_text(&answer::plain(&text)));
    note::wire(window);
    notes_format::wire(window);
    agenda::wire(window);
    recording::wire(window);
    tasks::wire(window);
    dictations::wire(window);
    templates::wire(window);
    folders::wire(window);
    team::wire(window);
    site::wire(window);
    assistant::wire(window);
    ai_key::wire(window);
    keys::wire(window);
    usage::wire(window);
    granola::wire(window);
    PAGES.with(|slot| *slot.borrow_mut() = Some(pages));
}

pub fn show(route: &Route) {
    let Some((pages, window)) = current() else { return };
    let previous = pages.route.replace(Some(route.clone()));
    if previous.as_ref() != Some(route) {
        note::leave(&pages, &window);
        agenda::leave(&pages);
    }
    match route {
        Route::Note(id) => note::show(&pages, &window, id),
        Route::Agenda(id) => agenda::show(&pages, &window, id),
        Route::Recording => recording::show(&pages, &window),
        Route::Tasks => tasks::show(&pages, &window),
        Route::Dictations => dictations::show(&pages, &window),
        Route::Team(id) => team::show(&pages, &window, id),
        Route::Teams => team::show_teams(&pages, &window),
    }
}

pub fn show_personal_folder(id: &str, name: &str, count: i64) {
    if let Some((_, window)) = current() {
        folders::show_folder(&window, id, name, count);
    }
}

pub fn share_note(id: &str) {
    if let Some((pages, _)) = current() {
        note::share_on_load(&pages);
        (pages.host.navigate)("nota", id);
    }
}

pub fn keys_in_use() -> bool {
    current().is_some_and(|(_, window)| keys::in_use(&window))
}

pub fn account_keys(end_to_end: bool, email: &str) {
    keys::account(end_to_end, email);
}

pub fn show_connector_requests(requests: Vec<aveia_core::connectors::ConnectorRequest>) {
    assistant::show_requests(requests);
}

pub fn load_settings() {
    if let Some((pages, window)) = current() {
        site::load(&pages, &window);
        assistant::load(&pages, &window);
        ai_key::load(&pages, &window);
        granola::load(&pages, &window);
        keys::load_status(&pages, &window);
    }
}

pub fn load_usage() {
    if let Some((pages, window)) = current() {
        usage::load(&pages, &window);
    }
}

pub fn set_usage_allowed(allowed: bool) {
    if let Some((pages, window)) = current() {
        usage::set_allowed(&pages, &window, allowed);
    }
}

pub fn load_ai_key() {
    if let Some((pages, window)) = current() {
        ai_key::load(&pages, &window);
    }
}

pub fn load_granola() {
    if let Some((pages, window)) = current() {
        granola::load(&pages, &window);
    }
}

pub fn settings_closed() {
    if let Some((pages, window)) = current() {
        assistant::settings_closed(&pages, &window);
        ai_key::settings_closed(&pages, &window);
        granola::settings_closed(&pages, &window);
    }
}

pub fn open_templates(template: &str) {
    templates::open(template);
}

pub fn live_meeting() -> Option<String> {
    let (pages, _) = current()?;
    recording::live_meeting_id(&pages)
}

pub fn photos_arrived() {
    if let Some((_, window)) = current() {
        note::photos_arrived(&window);
    }
}

pub fn refresh() {
    let Some((pages, _)) = current() else { return };
    let route = pages.route.borrow().clone();
    if let Some(route) = route {
        show(&route);
    }
}

pub fn dictation_added() {
    let Some((pages, window)) = current() else { return };
    if pages.route.borrow().as_ref() == Some(&Route::Dictations) {
        dictations::show(&pages, &window);
    }
}

pub fn status(status: &StatusEvent) {
    if let Some((pages, window)) = current() {
        recording::status(&pages, &window, status);
        note::recording_changed(&window, status.recording || status.stopping);
        agenda::recording_changed(&window, status.recording || status.stopping);
    }
}

pub fn line(line: &LineEvent) {
    if let Some((pages, window)) = current() {
        recording::line(&pages, &window, line);
    }
}

pub fn level(level: &LevelEvent) {
    if let Some((_, window)) = current() {
        window.global::<crate::RecordingState>().set_level(level.mic.max(level.system));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_content_pages_are_taken_and_unsafe_ids_are_refused() {
        assert_eq!(Route::of_page("nota", "abc-1"), Some(Route::Note("abc-1".to_string())));
        assert_eq!(Route::of_page("nota", "../x"), None);
        assert_eq!(Route::of_page("agenda", "evt42abc"), Some(Route::Agenda("evt42abc".to_string())));
        assert_eq!(Route::of_page("agenda", "evt/../42"), None);
        assert_eq!(Route::of_page("agenda", ""), None);
        assert_eq!(Route::of_page("gravacao", ""), Some(Route::Recording));
        assert_eq!(Route::of_page("tarefas", ""), Some(Route::Tasks));
        assert_eq!(Route::of_page("ditado", ""), Some(Route::Dictations));
        assert_eq!(Route::of_page("time", "abc-1"), Some(Route::Team("abc-1".to_string())));
        assert_eq!(Route::of_page("time", "../x"), None);
        assert_eq!(Route::of_page("times", ""), Some(Route::Teams));
        assert_eq!(Route::of_page("pasta", "abc-1"), None);
        assert_eq!(Route::of_page("modelos", ""), None);
        assert_eq!(Route::of_page("inicio", ""), None);
        assert!(reopens("nota", "abc-1") && reopens("tarefas", ""));
        assert!(!reopens("gravacao", "") && !reopens("inicio", "") && !reopens("nota", "../x"));
    }
}
