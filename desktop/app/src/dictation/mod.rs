#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
mod menu;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "linux")]
use self::linux as platform;
#[cfg(target_os = "macos")]
use self::mac as platform;
#[cfg(target_os = "windows")]
use self::windows as platform;

use crate::{content, core, on_ui, shared, sound, spawn, window, DictationPanel, DockOverlay, FlowBar};
use aveia_core::api::{now_millis, DictationError, DictationRequest, Heard};
use aveia_core::dictation::{self, Action, Capture, Finish, Gesture, Hotkey, Input, Live, LiveOutcome, Mode};
use aveia_core::settings::BarDock;
use aveia_core::Settings;
use slint::{ComponentHandle, Model, ModelRc, VecModel};
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub(crate) type Sender = Arc<dyn Fn(Input) + Send + Sync>;

const RESTORE_AFTER: Duration = Duration::from_millis(400);
const TICK: Duration = Duration::from_millis(30);
const MESSAGE_MS: u64 = 1_800;
const PANEL_MS: u64 = 20_000;
const PANEL_COPIED_MS: u64 = 900;
const OFFER_MS: u64 = 3_000;
const HIDE_MS: u64 = 3_600_000;
const WORDS_FRESH_MS: i64 = 60_000;
const CLEANED_OFFER: &str = "Arrumei · ver o que mudou";
const CLEANED_HEADING: &str = "Você falou assim";
const NO_FIELD_HEADING: &str = "Nenhum campo de texto selecionado";
const NOT_PASTED_HEADING: &str = "Não consegui colar aqui";
const LEVEL_BARS: usize = 15;
const BAR_REACH_LONG: f64 = 44.0;
const BAR_REACH_SHORT: f64 = 16.0;
const BAR_REACH_PAD: f64 = 6.0;
const BOTTOM_DOCK_LIFT: f64 = 108.0;
const WARM_FOR: Duration = Duration::from_secs(120);
const LEARN_WINDOW: Duration = Duration::from_secs(20);

struct Ahead {
    warm: Option<(Live, Instant)>,
    used_at: Option<Instant>,
}

static AHEAD: Mutex<Ahead> = Mutex::new(Ahead { warm: None, used_at: None });

fn ahead<T>(work: impl FnOnce(&mut Ahead) -> T) -> T {
    work(&mut AHEAD.lock().unwrap_or_else(|poisoned| poisoned.into_inner()))
}

async fn open_live() -> Option<Live> {
    if let Some(live) = ahead(|ahead| ahead.warm.take().filter(|(live, at)| live.is_alive() && at.elapsed() < WARM_FOR).map(|(live, _)| live)) {
        return Some(live);
    }
    let client = core().client().await?;
    let language = core().settings().await.language;
    Some(client.open_live(&language))
}

pub(crate) fn prepare_ahead() {
    spawn(async move {
        let Some(client) = core().client().await else { return };
        client.warm().await;
        let recently = ahead(|ahead| ahead.used_at.is_some_and(|at| at.elapsed() < WARM_FOR));
        let has_warm = ahead(|ahead| ahead.warm.as_ref().is_some_and(|(live, at)| live.is_alive() && at.elapsed() < WARM_FOR));
        if recently && !has_warm {
            let language = core().settings().await.language;
            let live = client.open_live(&language);
            ahead(|ahead| ahead.warm = Some((live, Instant::now())));
        }
    });
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Delivery {
    Pasted,
    Copied,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    NotPasted,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    NoField,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PanelTarget {
    Copy,
    Close,
    Nothing,
}

pub(crate) struct Readiness {
    pub ready: bool,
    pub line: String,
    pub action: String,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Area {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl Area {
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.left && x <= self.right && y >= self.top && y <= self.bottom
    }

    fn around(&self, width: f64, height: f64) -> Area {
        let (x, y) = ((self.left + self.right) / 2.0, (self.top + self.bottom) / 2.0);
        let (width, height) = (width.max(self.right - self.left), height.max(self.bottom - self.top));
        Area { left: x - width / 2.0, top: y - height / 2.0, right: x + width / 2.0, bottom: y + height / 2.0 }
    }

    fn joined(&self, other: Option<Area>, pad: f64) -> Area {
        let other = other.unwrap_or(*self);
        Area { left: self.left.min(other.left) - pad, top: self.top.min(other.top) - pad, right: self.right.max(other.right) + pad, bottom: self.bottom.max(other.bottom) + pad }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Target {
    Dictate,
    Record,
    Cancel,
    Finish,
}

struct Delivered {
    delivery: Delivery,
    text: String,
    raw: String,
}

fn words_of(text: &str) -> Vec<String> {
    text.split(|letter: char| !letter.is_alphanumeric()).filter(|word| !word.is_empty()).map(str::to_lowercase).collect()
}

fn wording_changed(raw: &str, text: &str) -> bool {
    !raw.trim().is_empty() && words_of(raw) != words_of(text)
}

fn words_label(words: i64) -> String {
    let digits = words.to_string();
    let grouped: Vec<String> = digits.as_bytes().rchunks(3).rev().map(|chunk| String::from_utf8_lossy(chunk).into_owned()).collect();
    match words {
        words if words <= 0 => String::new(),
        1 => "1 palavra em 7 dias".to_string(),
        _ => format!("{} palavras em 7 dias", grouped.join(".")),
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct BarAreas {
    pub reach: Area,
    pub dictate: Area,
    pub record: Option<Area>,
    pub cancel: Option<Area>,
    pub finish: Option<Area>,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub opens_menu: bool,
}

impl BarAreas {
    fn plain(area: Area, opens_menu: bool) -> BarAreas {
        BarAreas { reach: area, dictate: area, record: None, cancel: None, finish: None, opens_menu }
    }

    pub fn target_at(&self, x: f64, y: f64) -> Option<Target> {
        if self.cancel.is_some_and(|cancel| cancel.contains(x, y)) {
            Some(Target::Cancel)
        } else if self.finish.is_some_and(|finish| finish.contains(x, y)) {
            Some(Target::Finish)
        } else if self.record.is_some_and(|record| record.contains(x, y)) {
            Some(Target::Record)
        } else if self.dictate.contains(x, y) {
            Some(Target::Dictate)
        } else {
            None
        }
    }
}

fn nearest_dock(x: f64, y: f64, width: f64, height: f64) -> BarDock {
    let docks = [(BarDock::Left, 0.0, height / 2.0), (BarDock::Right, width, height / 2.0), (BarDock::Bottom, width / 2.0, height - BOTTOM_DOCK_LIFT)];
    docks.into_iter().min_by(|a, b| (a.1 - x).hypot(a.2 - y).total_cmp(&(b.1 - x).hypot(b.2 - y))).map(|(dock, _, _)| dock).unwrap_or_default()
}

#[derive(Clone, Copy)]
pub(crate) struct Keys {
    pub enabled: bool,
    pub hotkey: Hotkey,
    pub command_mode: bool,
}

static KEYS: Mutex<Keys> = Mutex::new(Keys { enabled: false, hotkey: Hotkey::Fn, command_mode: false });
static LISTENING: AtomicBool = AtomicBool::new(false);

pub(crate) fn keys() -> Keys {
    *KEYS.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn is_listening() -> bool {
    LISTENING.load(Ordering::Relaxed)
}

#[cfg(not(target_os = "macos"))]
fn put_back(clipboard: &mut arboard::Clipboard, saved: Option<String>) {
    let _ = match saved {
        Some(text) => clipboard.set_text(text),
        None => clipboard.clear(),
    };
}

#[cfg(not(target_os = "macos"))]
fn deliver_with(text: &str, paste: impl FnOnce() -> bool) -> Delivery {
    let Ok(mut clipboard) = arboard::Clipboard::new() else { return Delivery::Failed };
    let saved = clipboard.get_text().ok();
    if clipboard.set_text(text.to_string()).is_err() {
        return Delivery::Failed;
    }
    if !paste() {
        return Delivery::Copied;
    }
    std::thread::sleep(RESTORE_AFTER);
    if clipboard.get_text().ok().as_deref() == Some(text) {
        put_back(&mut clipboard, saved);
    }
    Delivery::Pasted
}

struct Session {
    generation: u64,
    capture: Option<Capture>,
    live: Option<Live>,
    begun_at: i64,
    shown: bool,
}

struct Drag {
    screen: window::Screen,
    nearest: BarDock,
}

struct Controller {
    bar: FlowBar,
    overlay: DockOverlay,
    levels: Rc<VecModel<f32>>,
    gesture: Gesture,
    session: Option<Session>,
    generation: u64,
    ticker: slint::Timer,
    hider: slint::Timer,
    resting_bar: bool,
    connected: bool,
    dock: BarDock,
    drag: Option<Drag>,
    last_text: Option<String>,
    held: Option<Capture>,
    hold_for: Duration,
    hold_timer: slint::Timer,
    learn: bool,
    panel: DictationPanel,
    panel_open: bool,
    panel_hovered: bool,
    panel_timer: slint::Timer,
    spoken_offer: Option<String>,
    hidden_until: Option<i64>,
    hide_timer: slint::Timer,
    words_fetched_at: i64,
}

thread_local! {
    static CONTROLLER: RefCell<Option<Controller>> = const { RefCell::new(None) };
}

fn with<T>(work: impl FnOnce(&mut Controller) -> T) -> Option<T> {
    CONTROLLER.with(|slot| slot.borrow_mut().as_mut().map(work))
}

pub fn install(bar: FlowBar, overlay: DockOverlay, panel: DictationPanel, settings: &Settings) {
    let levels = Rc::new(VecModel::from(vec![0.0f32; LEVEL_BARS]));
    bar.set_levels(ModelRc::from(levels.clone()));
    bar.window().on_close_requested(|| slint::CloseRequestResponse::KeepWindowShown);
    overlay.window().on_close_requested(|| slint::CloseRequestResponse::KeepWindowShown);
    panel.window().on_close_requested(|| slint::CloseRequestResponse::KeepWindowShown);
    CONTROLLER.with(|slot| {
        *slot.borrow_mut() = Some(Controller {
            bar,
            overlay,
            levels,
            gesture: Gesture::default(),
            session: None,
            generation: 0,
            ticker: slint::Timer::default(),
            hider: slint::Timer::default(),
            resting_bar: false,
            connected: false,
            dock: BarDock::Bottom,
            drag: None,
            last_text: None,
            held: None,
            hold_for: Duration::ZERO,
            hold_timer: slint::Timer::default(),
            learn: true,
            panel,
            panel_open: false,
            panel_hovered: false,
            panel_timer: slint::Timer::default(),
            spoken_offer: None,
            hidden_until: None,
            hide_timer: slint::Timer::default(),
            words_fetched_at: 0,
        })
    });
    configure(settings);
    platform::read_keyboard_layout();
    platform::listen(Arc::new(|input| on_ui(move |_| handle(input))));
}

pub fn configure(settings: &Settings) {
    let mut keys = KEYS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    *keys = Keys { enabled: settings.dictation, hotkey: Hotkey::parse(&settings.dictation_hotkey), command_mode: settings.command_mode };
    drop(keys);
    if !settings.dictation {
        handle_actions(with(|controller| controller.gesture.abort()).unwrap_or_default());
    }
    let hotkey = Hotkey::parse(&settings.dictation_hotkey).label();
    let resting_bar = settings.dictation_bar;
    let dock = settings.dictation_bar_dock;
    let hold_for = if settings.dictation { Duration::from_secs(settings.dictation_mic_hold_secs as u64) } else { Duration::ZERO };
    let learn = settings.dictation_learn;
    let moved = with(move |controller| {
        controller.resting_bar = resting_bar;
        controller.learn = learn;
        controller.hold_for = hold_for;
        if hold_for.is_zero() {
            controller.hold_timer.stop();
            controller.held = None;
        }
        controller.bar.set_hotkey(shared(hotkey));
        let moved = controller.dock != dock;
        controller.dock = dock;
        controller.bar.set_dock(shared(dock.key()));
        moved
    })
    .unwrap_or(false);
    settle();
    if moved {
        with(|controller| {
            if controller.bar.window().is_visible() {
                place_bar(controller);
            }
        });
    }
}

pub fn set_connected(connected: bool) {
    let was = with(|controller| std::mem::replace(&mut controller.connected, connected)).unwrap_or(false);
    settle();
    if connected && !was {
        prepare_ahead();
    }
}

pub fn bar_supported() -> bool {
    cfg!(target_os = "macos")
}

pub(crate) fn tap_ready() {
    on_ui(|_| settle());
}

pub(crate) fn pressed(target: Target) {
    match target {
        Target::Dictate => on_ui(|_| handle(Input::Click)),
        Target::Record => on_ui(|_| record_meeting()),
        Target::Cancel => on_ui(|_| handle(Input::Escape)),
        Target::Finish => on_ui(|_| handle(Input::Click)),
    }
}

fn recording() -> bool {
    crate::UI.with(|slot| slot.borrow().as_ref().is_some_and(|ui| {
        let memory = ui.memory.borrow();
        memory.status.recording || memory.status.stopping
    }))
}

fn record_meeting() {
    if recording() || !idle() {
        return;
    }
    crate::start_recording(String::new());
    with(|controller| {
        controller.bar.set_hovered(false);
        rest(controller);
    });
}

pub(crate) fn drag_started(point: (f64, f64)) {
    on_ui(move |_| {
        with(|controller| {
            if controller.session.is_some() || controller.bar.get_state() != "idle" || controller.drag.is_some() {
                return;
            }
            let Some(screen) = window::screen_under(controller.bar.window(), Some(point)) else { return };
            let _ = controller.bar.hide();
            controller.bar.set_hovered(false);
            platform::set_areas(None);
            let overlay = controller.overlay.window();
            window::cover(overlay, &screen);
            if !overlay.is_visible() {
                let _ = controller.overlay.show();
                window::when_native(&controller.overlay, |overlay| window::float_click_through(overlay.window()));
                window::cover(overlay, &screen);
            }
            controller.drag = Some(Drag { screen, nearest: controller.dock });
            track(controller, point);
        });
    });
}

fn track(controller: &mut Controller, point: (f64, f64)) {
    let Some(drag) = controller.drag.as_mut() else { return };
    let (x, y) = drag.screen.local_point(point);
    let (width, height) = drag.screen.logical_size();
    drag.nearest = nearest_dock(x, y, width, height);
    controller.overlay.set_pointer_x(x as f32);
    controller.overlay.set_pointer_y(y as f32);
    controller.overlay.set_nearest(shared(drag.nearest.key()));
}

pub(crate) fn drag_moved(point: (f64, f64)) {
    on_ui(move |_| {
        with(|controller| {
            let Some(drag) = controller.drag.as_ref() else { return };
            if let Some(screen) = window::screen_under(controller.bar.window(), Some(point)) {
                if screen.origin != drag.screen.origin {
                    window::cover(controller.overlay.window(), &screen);
                    if let Some(drag) = controller.drag.as_mut() {
                        drag.screen = screen;
                    }
                }
            }
            track(controller, point);
        });
    });
}

pub(crate) fn drag_ended(point: (f64, f64)) {
    on_ui(move |_| {
        let Some(dock) = with(|controller| {
            track(controller, point);
            let drag = controller.drag.take()?;
            let _ = controller.overlay.hide();
            controller.dock = drag.nearest;
            controller.bar.set_dock(shared(drag.nearest.key()));
            rest(controller);
            Some(drag.nearest)
        })
        .flatten() else {
            return;
        };
        spawn(async move {
            if let Err(error) = core().dock_dictation_bar(dock).await {
                log::warn!("não guardei a borda da barra do ditado: {error:#}");
            }
        });
    });
}

pub(crate) fn pointer(inside: bool) {
    on_ui(move |_| {
        let can_record = !recording();
        with(|controller| {
            if controller.drag.is_some() {
                return;
            }
            controller.bar.set_can_record(can_record && controller.connected);
            if controller.panel_open {
                controller.panel_hovered = inside;
                return;
            }
            controller.bar.set_hovered(inside);
            update_area(controller);
        });
        if inside {
            ahead(|ahead| ahead.used_at = Some(Instant::now()));
            prepare_ahead();
            refresh_words(false);
        }
    });
}

fn refresh_words(force: bool) {
    let now = now_millis();
    let due = with(|controller| {
        let due = controller.connected && (force || now - controller.words_fetched_at >= WORDS_FRESH_MS);
        if due {
            controller.words_fetched_at = now;
        }
        due
    })
    .unwrap_or(false);
    if !due {
        return;
    }
    spawn(async move {
        let Some(client) = core().client().await else { return };
        let Ok(history) = client.dictation_history().await else { return };
        on_ui(move |_| {
            with(|controller| controller.bar.set_words_label(shared(words_label(history.stats.words))));
        });
    });
}

#[cfg(target_os = "macos")]
pub(crate) fn menu_requested() {
    on_ui(|_| {
        let Some((bar, has_last)) = with(|controller| (controller.bar.clone_strong(), controller.last_text.is_some())) else { return };
        if bar.get_state() == "idle" && idle() {
            menu::open(bar.window(), has_last);
        }
    });
}

#[cfg(target_os = "macos")]
pub(crate) fn menu_picked(id: &tray_icon::menu::MenuId) {
    menu::picked(id);
}

#[cfg(target_os = "windows")]
pub(crate) fn menu_picked(_id: &tray_icon::menu::MenuId) {}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn hide_for_an_hour() {
    with(|controller| {
        controller.hidden_until = Some(now_millis() + HIDE_MS as i64);
        controller.hide_timer.start(slint::TimerMode::SingleShot, Duration::from_millis(HIDE_MS), || {
            with(|controller| controller.hidden_until = None);
            settle();
        });
        rest(controller);
    });
}

fn remember(text: String) {
    with(|controller| controller.last_text = Some(text));
    platform::set_has_last(true);
}

pub(crate) fn paste_last() {
    on_ui(|_| {
        let Some(text) = with(|controller| controller.last_text.clone()).flatten() else { return };
        if !idle() {
            return;
        }
        spawn(async move {
            let pasted = text.clone();
            let delivery = tokio::task::spawn_blocking(move || platform::deliver(&pasted)).await.unwrap_or(Delivery::Failed);
            on_ui(move |_| done(Ok(Delivered { delivery, text, raw: String::new() })));
        });
    });
}

pub(crate) fn copy_last() {
    on_ui(|_| {
        let Some(text) = with(|controller| controller.last_text.clone()).flatten() else { return };
        if !idle() {
            return;
        }
        show_message(if content::copy_text(&text) { "Último ditado copiado" } else { "Não consegui copiar" });
    });
}

pub fn readiness() -> Readiness {
    platform::readiness()
}

pub fn note() -> &'static str {
    platform::note()
}

pub fn ask_permission() {
    platform::ask_permission();
}

pub fn mic_hold_labels() -> Vec<&'static str> {
    aveia_core::settings::MIC_HOLD_CHOICES
        .iter()
        .map(|seconds| match seconds {
            0 => "Desligado",
            10 => "10 s",
            60 => "1 min",
            _ => "15 min",
        })
        .collect()
}

pub fn mic_hold_index(settings: &Settings) -> i32 {
    aveia_core::settings::MIC_HOLD_CHOICES.iter().position(|seconds| *seconds == settings.dictation_mic_hold_secs).unwrap_or(0) as i32
}

pub fn mic_hold_at(index: i32) -> u32 {
    aveia_core::settings::MIC_HOLD_CHOICES.get(index.max(0) as usize).copied().unwrap_or(0)
}

pub fn hotkey_labels() -> Vec<&'static str> {
    Hotkey::choices().iter().map(|hotkey| hotkey.label()).collect()
}

pub fn hotkey_index(settings: &Settings) -> i32 {
    let chosen = Hotkey::parse(&settings.dictation_hotkey);
    Hotkey::choices().iter().position(|hotkey| *hotkey == chosen).unwrap_or(0) as i32
}

pub fn hotkey_at(index: i32) -> String {
    Hotkey::choices().get(index.max(0) as usize).copied().unwrap_or(Hotkey::choices()[0]).key().to_string()
}

pub fn hints(settings: &Settings) -> (String, String) {
    let hotkey = Hotkey::parse(&settings.dictation_hotkey);
    let again = if cfg!(target_os = "macos") { " ⌘⌃V cola o último ditado de novo e ⌘⌃C copia." } else { "" };
    (
        format!("Segure {} em qualquer app, fale e solte: o texto entra onde está o cursor. Toque duas vezes para ditar sem segurar e aperte de novo para parar. Esc cancela.{again}", hotkey.label()),
        format!("Selecione um texto, segure {} e diga o que fazer, como \"deixa mais curto\" ou \"traduz pro inglês\". O resultado entra no lugar da seleção.", hotkey.command_label()),
    )
}

fn handle(input: Input) {
    if input == Input::Click && (click_panel() || click_offer()) {
        return;
    }
    if !keys().enabled && matches!(input, Input::Press | Input::Click) {
        return;
    }
    let actions = with(|controller| controller.gesture.on(input, now_millis())).unwrap_or_default();
    handle_actions(actions);
}

fn tick() {
    let now = now_millis();
    let actions = with(|controller| {
        let mut actions = controller.gesture.tick(now);
        if controller.session.as_ref().is_some_and(|session| now - session.begun_at >= dictation::MAX_RECORDING_MS) {
            actions.extend(controller.gesture.stop());
        }
        actions
    })
    .unwrap_or_default();
    handle_actions(actions);
}

fn handle_actions(actions: Vec<Action>) {
    for action in actions {
        match action {
            Action::Begin => begin(),
            Action::Show => show_listening(),
            Action::Command => {
                with(|controller| controller.bar.set_command(true));
            }
            Action::Lock => {
                with(|controller| {
                    controller.bar.set_locked(true);
                    update_area(controller);
                });
            }
            Action::Cancel => {
                if let Some(session) = end_session() {
                    let _ = keep_or_close(session.capture);
                }
                with(|controller| rest(controller));
            }
            Action::Finish(mode) => finish(mode),
        }
    }
}

fn wants_sounds() -> bool {
    crate::UI.with(|slot| slot.borrow().as_ref().is_some_and(|ui| ui.memory.borrow().settings.dictation_sounds_on()))
}

fn connected() -> bool {
    crate::UI.with(|slot| slot.borrow().as_ref().is_some_and(|ui| ui.memory.borrow().account.connected))
}

fn begin() {
    let Some((generation, reused)) = with(|controller| {
        close_panel(controller);
        controller.spoken_offer = None;
        controller.generation += 1;
        controller.hider.stop();
        controller.hold_timer.stop();
        let held = controller.held.take();
        if let Some(capture) = held.as_ref() {
            capture.resume();
        }
        let reused = held.is_some();
        controller.session = Some(Session { generation: controller.generation, capture: held, live: None, begun_at: now_millis(), shown: false });
        controller.ticker.start(slint::TimerMode::Repeated, TICK, tick);
        for index in 0..controller.levels.row_count() {
            controller.levels.set_row_data(index, 0.0);
        }
        (controller.generation, reused)
    }) else {
        return;
    };
    LISTENING.store(true, Ordering::Relaxed);
    core().set_dictating(true);
    platform::announce_dictating(true);
    platform::read_keyboard_layout();
    ahead(|ahead| ahead.used_at = Some(Instant::now()));
    let app = platform::frontmost_app();
    spawn(async move {
        let live = open_live().await;
        if let Some(live) = live.as_ref() {
            live.start(Mode::Dictate, app);
        }
        on_ui(move |_| attach_live(generation, live));
    });
    if reused {
        return;
    }
    spawn(async move {
        let wanted = core().settings().await.microphone;
        let started = tokio::task::spawn_blocking(move || Capture::start(wanted, move |level| on_ui(move |_| push_level(level)))).await;
        let started = started.map_err(anyhow::Error::from).and_then(|result| result);
        on_ui(move |_| attach(generation, started));
    });
}

fn attach_live(generation: u64, live: Option<Live>) {
    with(|controller| {
        let Some(session) = controller.session.as_mut().filter(|session| session.generation == generation) else { return };
        let Some(live) = live else { return };
        if let Some(capture) = session.capture.as_ref() {
            capture.stream_to(live.feed());
        }
        session.live = Some(live);
    });
}

fn attach(generation: u64, started: anyhow::Result<Capture>) {
    let failed = with(|controller| match (controller.session.as_mut(), started) {
        (Some(session), Ok(capture)) if session.generation == generation => {
            if let Some(live) = session.live.as_ref() {
                capture.stream_to(live.feed());
            }
            session.capture = Some(capture);
            None
        }
        (Some(session), Err(error)) if session.generation == generation => Some(error),
        _ => None,
    })
    .flatten();
    if let Some(error) = failed {
        log::warn!("microfone do ditado: {error:#}");
        let actions = with(|controller| controller.gesture.abort()).unwrap_or_default();
        handle_actions(actions);
        show_message("Não consegui abrir o microfone");
    }
}

fn push_level(level: f32) {
    with(|controller| {
        if controller.session.is_some() && controller.levels.row_count() > 0 {
            controller.levels.remove(0);
            controller.levels.push(level);
        }
    });
}

fn show_bar(controller: &Controller) {
    controller.hider.stop();
    let window = controller.bar.window();
    if !window.is_visible() {
        let _ = controller.bar.show();
        window.request_redraw();
        let late = !window::has_native(window);
        window::when_native(&controller.bar, move |bar| {
            window::float_click_through(bar.window());
            if late {
                with(|controller| place_bar(controller));
            }
        });
        place_bar(controller);
        return;
    }
    update_area(controller);
}

fn place_bar(controller: &Controller) {
    window::place_bar(controller.bar.window(), platform::pointer_position(), controller.dock);
    update_area(controller);
}

fn wants_resting_bar(controller: &Controller) -> bool {
    controller.resting_bar && controller.hidden_until.is_none() && controller.connected && keys().enabled && platform::takes_clicks()
}

fn rest(controller: &mut Controller) {
    controller.hider.stop();
    controller.spoken_offer = None;
    controller.bar.set_command(false);
    controller.bar.set_locked(false);
    controller.bar.set_state(shared("idle"));
    if wants_resting_bar(controller) {
        show_bar(controller);
        place_bar(controller);
        return;
    }
    if controller.bar.window().is_visible() {
        let _ = controller.bar.hide();
    }
    update_area(controller);
}

fn settle() {
    with(|controller| {
        let state = controller.bar.get_state();
        if controller.drag.is_none() && controller.session.is_none() && state != "processing" && state != "message" && state != "offer" {
            rest(controller);
        }
    });
}

fn update_area(controller: &Controller) {
    let bar = &controller.bar;
    let state = bar.get_state();
    let clickable = controller.drag.is_none() && bar.window().is_visible() && (state == "idle" || state == "offer" || (state == "listening" && bar.get_locked()));
    let areas = clickable.then(|| areas_of(bar, controller.dock));
    if areas.is_none() || controller.panel_open {
        bar.set_hovered(false);
    }
    if controller.panel_open {
        let card = panel_area(&controller.panel);
        platform::set_areas(Some(BarAreas::plain(card, false)));
    } else {
        platform::set_areas(areas);
    }
}

fn panel_area(panel: &DictationPanel) -> Area {
    let window = panel.window();
    let scale = window.scale_factor() as f64;
    let position = window.position();
    let size = window.size();
    let margin = panel.get_margin() as f64;
    let left = position.x as f64 / scale + margin;
    let top = position.y as f64 / scale + margin;
    Area { left, top, right: left + size.width as f64 / scale - 2.0 * margin, bottom: top + size.height as f64 / scale - 2.0 * margin }
}

fn panel_target(panel: &DictationPanel, x: f64, y: f64) -> PanelTarget {
    let card = panel_area(panel);
    let pad = panel.get_pad() as f64;
    let close_size = panel.get_close_size() as f64;
    let close = Area { left: card.right - pad - close_size + 6.0, top: card.top + pad - 6.0, right: card.right, bottom: card.top + pad - 6.0 + close_size };
    let copy = Area { left: card.right - pad - panel.get_button_width() as f64, top: card.bottom - pad - panel.get_button_height() as f64, right: card.right - pad, bottom: card.bottom - pad };
    if close.contains(x, y) {
        PanelTarget::Close
    } else if copy.contains(x, y) {
        PanelTarget::Copy
    } else {
        PanelTarget::Nothing
    }
}

fn show_panel(heading: &str, text: &str) {
    let text = text.to_string();
    let heading = heading.to_string();
    with(move |controller| {
        let panel = &controller.panel;
        panel.set_heading(shared(&heading));
        panel.set_text(shared(&text));
        panel.set_copied(false);
        let window = panel.window();
        if !window.is_visible() {
            let _ = panel.show();
            window.request_redraw();
            let late = !window::has_native(window);
            window::when_native(panel, move |panel| {
                window::float_click_through(panel.window());
                if late {
                    window::place_above_the_bar(panel.window(), platform::pointer_position());
                    with(|controller| update_area(controller));
                }
            });
        }
        window::place_above_the_bar(window, platform::pointer_position());
        controller.panel_open = true;
        controller.panel_hovered = false;
        update_area(controller);
        controller.panel_timer.start(slint::TimerMode::Repeated, Duration::from_millis(PANEL_MS), || {
            with(|controller| {
                if !controller.panel_hovered {
                    close_panel(controller);
                }
            });
        });
    });
}

fn close_panel(controller: &mut Controller) {
    controller.panel_timer.stop();
    if !controller.panel_open {
        return;
    }
    controller.panel_open = false;
    controller.panel_hovered = false;
    let _ = controller.panel.hide();
    update_area(controller);
}

fn click_panel() -> bool {
    let Some((x, y)) = platform::pointer_position() else {
        return with(|controller| controller.panel_open).unwrap_or(false);
    };
    with(|controller| {
        if !controller.panel_open {
            return false;
        }
        match panel_target(&controller.panel, x, y) {
            PanelTarget::Close => close_panel(controller),
            PanelTarget::Copy => {
                if content::copy_text(&controller.panel.get_text()) {
                    controller.panel.set_copied(true);
                    controller.panel_timer.start(slint::TimerMode::SingleShot, Duration::from_millis(PANEL_COPIED_MS), || {
                        with(close_panel);
                    });
                }
            }
            PanelTarget::Nothing => {}
        }
        true
    })
    .unwrap_or(false)
}

fn areas_of(bar: &FlowBar, dock: BarDock) -> BarAreas {
    let window = bar.window();
    let scale = window.scale_factor() as f64;
    let position = window.position();
    let (left, top) = (position.x as f64 / scale, position.y as f64 / scale);
    let rect = |x: f32, y: f32, width: f32, height: f32| Area { left: left + x as f64, top: top + y as f64, right: left + (x + width) as f64, bottom: top + (y + height) as f64 };
    let pill = rect(bar.get_pill_x(), bar.get_pill_y(), bar.get_pill_width(), bar.get_pill_height());
    let record = bar.get_record_shown().then(|| {
        let size = bar.get_record_size();
        rect(bar.get_record_x(), bar.get_record_y(), size, size)
    });
    let idle = bar.get_state() == "idle";
    if idle && !bar.get_hovered() {
        return resting_areas(pill, dock);
    }
    let buttons = bar.get_state() == "listening" && bar.get_locked();
    let button = |x: f32| rect(x, bar.get_button_y(), bar.get_button_size(), bar.get_button_size());
    let (cancel, finish) = if buttons { (Some(button(bar.get_cancel_x())), Some(button(bar.get_finish_x()))) } else { (None, None) };
    BarAreas { reach: pill.joined(record, BAR_REACH_PAD), dictate: pill, record, cancel, finish, opens_menu: idle }
}

fn resting_areas(line: Area, dock: BarDock) -> BarAreas {
    let reach = if dock == BarDock::Bottom { line.around(BAR_REACH_LONG, BAR_REACH_SHORT) } else { line.around(BAR_REACH_SHORT, BAR_REACH_LONG) };
    BarAreas { reach, dictate: line, record: None, cancel: None, finish: None, opens_menu: true }
}

fn show_listening() {
    if !connected() {
        let actions = with(|controller| controller.gesture.abort()).unwrap_or_default();
        handle_actions(actions);
        show_message("Conecte o app ao ZumZum para ditar");
        return;
    }
    let first = with(|controller| {
        let Some(session) = controller.session.as_mut() else { return false };
        let first = !session.shown;
        session.shown = true;
        controller.bar.set_state(shared("listening"));
        show_bar(controller);
        if first {
            place_bar(controller);
        }
        first
    })
    .unwrap_or(false);
    if first && wants_sounds() {
        sound::play(sound::Cue::Start);
    }
}

fn end_session() -> Option<Session> {
    LISTENING.store(false, Ordering::Relaxed);
    core().set_dictating(false);
    platform::announce_dictating(false);
    with(|controller| {
        controller.ticker.stop();
        controller.session.take()
    })
    .flatten()
}

fn show_message(text: &str) {
    let text = text.to_string();
    with(move |controller| {
        controller.bar.set_message(shared(&text));
        controller.bar.set_state(shared("message"));
        controller.bar.set_command(false);
        controller.bar.set_locked(false);
        show_bar(controller);
        controller.hider.start(slint::TimerMode::SingleShot, Duration::from_millis(MESSAGE_MS), || {
            with(|controller| {
                if controller.session.is_none() {
                    rest(controller);
                }
            });
        });
    });
}

fn show_offer(message: &str, spoken: String) {
    let message = message.to_string();
    with(move |controller| {
        controller.spoken_offer = Some(spoken);
        controller.bar.set_message(shared(&message));
        controller.bar.set_state(shared("offer"));
        show_bar(controller);
        controller.hider.start(slint::TimerMode::SingleShot, Duration::from_millis(OFFER_MS), || {
            with(|controller| {
                if controller.session.is_none() {
                    rest(controller);
                }
            });
        });
    });
}

fn click_offer() -> bool {
    let Some(spoken) = with(|controller| controller.spoken_offer.take()).flatten() else { return false };
    with(|controller| rest(controller));
    show_panel(CLEANED_HEADING, &spoken);
    true
}

pub fn idle() -> bool {
    with(|controller| controller.session.is_none()).unwrap_or(false)
}

fn keep_or_close(capture: Option<Capture>) -> Vec<f32> {
    let Some(capture) = capture else { return Vec::new() };
    let hold_for = with(|controller| controller.hold_for).unwrap_or(Duration::ZERO);
    if hold_for.is_zero() {
        return capture.finish();
    }
    let pcm = capture.take();
    with(move |controller| {
        controller.held = Some(capture);
        controller.hold_timer.start(slint::TimerMode::SingleShot, hold_for, || {
            with(|controller| controller.held = None);
        });
    });
    pcm
}

fn finish(mode: Mode) {
    let Some(session) = end_session() else { return };
    let live = session.live;
    let pcm = keep_or_close(session.capture);
    if session.shown && wants_sounds() {
        sound::play(sound::Cue::Stop);
    }
    if !dictation::heard_speech(&pcm) {
        show_message("Não ouvi nada");
        return;
    }
    with(|controller| {
        controller.bar.set_state(shared("processing"));
        show_bar(controller);
    });
    let app = platform::frontmost_app();
    let ms = aveia_core::audio::duration_ms(&pcm);
    let learn = mode == Mode::Dictate && with(|controller| controller.learn).unwrap_or(false);
    spawn(async move {
        let outcome = transcribe(mode, pcm, live, app, ms).await;
        let delivered = match outcome {
            Ok((text, raw)) => {
                let raw = if mode == Mode::Dictate { raw } else { String::new() };
                let pasted = text.clone();
                let kept = text.clone();
                on_ui(move |_| remember(kept));
                let delivery = tokio::task::spawn_blocking(move || platform::deliver(&pasted)).await.unwrap_or(Delivery::Failed);
                if learn && delivery == Delivery::Pasted {
                    learn_from_edits(text.clone());
                }
                Ok(Delivered { delivery, text, raw })
            }
            Err(error) => Err(error),
        };
        on_ui(move |_| done(delivered));
        prepare_ahead();
    });
}

fn learn_from_edits(pasted: String) {
    spawn(async move {
        let watched = pasted.clone();
        let Ok(Some(edited)) = tokio::task::spawn_blocking(move || platform::watch_field(&watched, LEARN_WINDOW)).await else { return };
        let found = dictation::learn::corrections(&pasted, &edited, &[]);
        if found.is_empty() {
            return;
        }
        let Some(client) = core().client().await else { return };
        match client.learn_words(&found).await {
            Ok(learned) if !learned.is_empty() => {
                let line = format!("Aprendi: {}", learned.join(", "));
                on_ui(move |_| {
                    if idle() {
                        show_message(&line);
                    }
                });
            }
            Ok(_) => {}
            Err(error) => log::warn!("não guardei as palavras corrigidas: {error:#}"),
        }
    });
}

async fn transcribe(mode: Mode, pcm: Vec<f32>, live: Option<Live>, app: Option<String>, ms: i64) -> Result<(String, String), String> {
    let selection = if mode == Mode::Command { tokio::task::spawn_blocking(platform::copy_selection).await.ok().flatten() } else { None };
    if let Some(live) = live {
        match live.finish(Finish { mode, app: app.clone(), ms, selection: selection.clone() }).await {
            LiveOutcome::Done(answer) if !answer.text.trim().is_empty() => return Ok((answer.text, answer.raw)),
            LiveOutcome::Done(_) | LiveOutcome::Refused(DictationError::NoSpeech) => log::warn!("ditado ao vivo sem texto; mandando o áudio inteiro"),
            LiveOutcome::Refused(error) => return Err(error.to_string()),
            LiveOutcome::Fallback(reason) => log::warn!("ditado ao vivo voltou para o áudio inteiro: {reason}"),
        }
    }
    let flac = tokio::task::spawn_blocking(move || aveia_core::audio::flac_from_pcm(&pcm)).await.map_err(|error| error.to_string())?.map_err(|error| {
        log::warn!("ditado: {error:#}");
        "Não consegui preparar o áudio".to_string()
    })?;
    let heard = Heard::Audio(flac);
    let client = core().client().await.ok_or_else(|| "Conecte o app ao ZumZum para ditar".to_string())?;
    match client.dictate(DictationRequest { heard, mode, selection, app, ms }).await {
        Ok(answer) if !answer.text.trim().is_empty() => Ok((answer.text, answer.raw)),
        Ok(_) => Err(DictationError::NoSpeech.to_string()),
        Err(error) => {
            log::warn!("ditado: {error:?}");
            Err(error.to_string())
        }
    }
}

fn done(delivered: Result<Delivered, String>) {
    if delivered.is_ok() {
        content::dictation_added();
        refresh_words(true);
    }
    if !idle() {
        return;
    }
    let Delivered { delivery, text, raw } = match delivered {
        Ok(delivered) => delivered,
        Err(message) => return show_message(&message),
    };
    match delivery {
        Delivery::Pasted if wording_changed(&raw, &text) => show_offer(CLEANED_OFFER, raw),
        Delivery::Pasted => {
            with(|controller| rest(controller));
        }
        Delivery::Copied => show_message(if cfg!(target_os = "macos") { "Copiado, cole com ⌘V" } else { "Copiado, cole com Ctrl+V" }),
        Delivery::NotPasted => {
            with(|controller| rest(controller));
            show_panel(NOT_PASTED_HEADING, &text);
        }
        Delivery::NoField => {
            with(|controller| rest(controller));
            show_panel(NO_FIELD_HEADING, &text);
        }
        Delivery::Failed => show_message("Não consegui colar o texto"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bar_docks_on_the_edge_closest_to_where_it_was_dropped() {
        assert_eq!(nearest_dock(40.0, 500.0, 1920.0, 1080.0), BarDock::Left);
        assert_eq!(nearest_dock(1850.0, 300.0, 1920.0, 1080.0), BarDock::Right);
        assert_eq!(nearest_dock(900.0, 1000.0, 1920.0, 1080.0), BarDock::Bottom);
        assert_eq!(nearest_dock(960.0, 200.0, 1920.0, 1080.0), BarDock::Bottom);
    }

    #[test]
    fn the_record_button_wins_over_the_microphone_where_both_reach() {
        let microphone = Area { left: 0.0, top: 0.0, right: 30.0, bottom: 48.0 };
        let record = Area { left: 0.0, top: 54.0, right: 30.0, bottom: 84.0 };
        let areas = BarAreas { reach: microphone.joined(Some(record), BAR_REACH_PAD), dictate: microphone, record: Some(record), cancel: None, finish: None, opens_menu: true };
        assert_eq!(areas.target_at(15.0, 20.0), Some(Target::Dictate));
        assert_eq!(areas.target_at(15.0, 70.0), Some(Target::Record));
        assert_eq!(areas.target_at(15.0, 51.0), None);
        assert!(areas.reach.contains(15.0, 51.0));
    }

    #[test]
    fn the_cancel_and_finish_buttons_win_over_the_pill_around_them() {
        let pill = Area { left: 0.0, top: 0.0, right: 176.0, bottom: 32.0 };
        let cancel = Area { left: 4.0, top: 4.0, right: 28.0, bottom: 28.0 };
        let finish = Area { left: 148.0, top: 4.0, right: 172.0, bottom: 28.0 };
        let areas = BarAreas { reach: pill, dictate: pill, record: None, cancel: Some(cancel), finish: Some(finish), opens_menu: false };
        assert_eq!(areas.target_at(10.0, 16.0), Some(Target::Cancel));
        assert_eq!(areas.target_at(160.0, 16.0), Some(Target::Finish));
        assert_eq!(areas.target_at(88.0, 16.0), Some(Target::Dictate));
    }

    #[test]
    fn only_a_change_of_words_counts_as_cleaned_up() {
        assert!(!wording_changed("pode marcar amanhã", "Pode marcar amanhã."));
        assert!(wording_changed("é tipo pode marcar amanhã", "Pode marcar amanhã."));
        assert!(!wording_changed("", "Pode marcar amanhã."));
    }

    #[test]
    fn the_word_count_reads_like_portuguese() {
        assert_eq!(words_label(0), "");
        assert_eq!(words_label(1), "1 palavra em 7 dias");
        assert_eq!(words_label(999), "999 palavras em 7 dias");
        assert_eq!(words_label(12345), "12.345 palavras em 7 dias");
    }

    #[test]
    fn the_resting_bar_wakes_a_little_around_the_line() {
        let thin = Area { left: 100.0, top: 200.0, right: 106.0, bottom: 232.0 };
        let areas = resting_areas(thin, BarDock::Right);
        assert_eq!(areas.reach.right - areas.reach.left, BAR_REACH_SHORT);
        assert_eq!(areas.reach.bottom - areas.reach.top, BAR_REACH_LONG);
        assert!(areas.reach.contains(97.0, 216.0));
        assert!(!areas.reach.contains(90.0, 216.0));
    }

    #[test]
    fn the_resting_bar_lets_clicks_through_outside_the_line_you_see() {
        let line = Area { left: 944.0, top: 969.0, right: 976.0, bottom: 975.0 };
        let areas = resting_areas(line, BarDock::Bottom);
        assert_eq!(areas.target_at(960.0, 972.0), Some(Target::Dictate));
        assert_eq!(areas.target_at(940.0, 972.0), None);
        assert_eq!(areas.target_at(960.0, 962.0), None);
        assert!(areas.reach.contains(940.0, 972.0));
    }
}
