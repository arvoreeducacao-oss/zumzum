#![cfg_attr(all(not(debug_assertions), target_os = "windows"), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
mod appimage;
mod auto_update;
mod autostart;
mod card;
mod content;
mod dictation;
mod dock;
mod format;
mod home;
mod local_assistant;
mod microphone;
mod notice;
mod photos;
mod placement;
mod scheme;
mod search;
mod shortcut;
mod single;
mod sound;
#[cfg(target_os = "linux")]
mod launcher_entry;
#[cfg(target_os = "linux")]
mod sway;
mod tray;
mod updater;
mod window;

slint::include_modules!();

use aveia_core::api::{AgendaItem, MeetingSummary, StopReason};
use home::Scope;
use aveia_core::audio::permission;
use aveia_core::deeplink::{self, DeepLink, Gate};
use aveia_core::hearing::Problem;
use aveia_core::library::UserAlias;
use aveia_core::{Account, Aveia, CoreEvent, MeetingSignal, Settings, StatusEvent, Transcription};
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::{Arc, OnceLock};
use tray::{Tray, TrayAction, TrayModel};

const MAX_LINES: usize = 500;
const GENERIC_MIC_APP: &str = "microphone";
const MEETINGS_PAGE: usize = 30;
const FEED_LIMIT_MAX: usize = 100;
const FOLLOW_ON_FOCUS_AFTER: std::time::Duration = std::time::Duration::from_secs(30);
const AGENDA_REFRESH_SECS: u64 = 5 * 60;
const SHOW_MESSAGE: &str = "mostrar";
const MICROPHONES_REFRESH_SECS: u64 = 3;
const REMINDER_CHECK_SECS: u64 = 10;
const HELD_AUDIO_CHECK_SECS: u64 = 60;
const PILL_SETTLE: std::time::Duration = std::time::Duration::from_millis(250);
const TYPING_PAUSE: std::time::Duration = std::time::Duration::from_millis(150);
const SHOT_FLASH: std::time::Duration = std::time::Duration::from_millis(1800);
const TOAST_INSET: f32 = 8.0;
const TOAST_TOP: f32 = 150.0;
const LOG_FILE_NAME: &str = "aveia.log";
const LOG_FILE_MAX_BYTES: u64 = 5 * 1024 * 1024;
static SHOOTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

const LANGUAGES: &[(&str, &str)] = &[("pt", "Português"), ("en", "Inglês"), ("es", "Espanhol"), ("fr", "Francês"), ("de", "Alemão"), ("it", "Italiano")];

const BROWSER_BUILD_EVERY: std::time::Duration = std::time::Duration::from_secs(30);
const CONNECTORS_EVERY: std::time::Duration = std::time::Duration::from_secs(10);
const RELAY_RETRY: std::time::Duration = std::time::Duration::from_secs(5);
#[cfg(target_os = "linux")]
const TRAY_PATIENCE: std::time::Duration = std::time::Duration::from_secs(30);
#[cfg(not(target_os = "linux"))]
const TRAY_PATIENCE: std::time::Duration = std::time::Duration::ZERO;
const RELAY_IN_FLIGHT: usize = 4;

static CORE: OnceLock<Arc<Aveia>> = OnceLock::new();
static RUNTIME: OnceLock<tokio::runtime::Handle> = OnceLock::new();
static DETECTOR: OnceLock<aveia_core::detect::Detector> = OnceLock::new();

fn core() -> Arc<Aveia> {
    CORE.get().expect("núcleo do ZumZum").clone()
}

fn spawn<F>(future: F)
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    RUNTIME.get().expect("runtime do ZumZum").spawn(future);
}

fn on_ui(action: impl FnOnce(&Rc<Ui>) + Send + 'static) {
    let _ = slint::invoke_from_event_loop(move || UI.with(|slot| {
        if let Some(ui) = slot.borrow().as_ref() {
            action(ui);
        }
    }));
}

thread_local! {
    static UI: RefCell<Option<Rc<Ui>>> = const { RefCell::new(None) };
}

#[derive(Default)]
struct Memory {
    status: StatusEvent,
    account: Account,
    settings: Settings,
    agenda: Vec<AgendaItem>,
    calendar: Vec<AgendaItem>,
    agenda_offset: i32,
    agenda_panel: Vec<AgendaItem>,
    agenda_state: String,
    agenda_minute: i64,
    meetings: Vec<MeetingSummary>,
    cursor: Option<String>,
    page: String,
    page_arg: String,
    ask_round: u64,
    main_focused: bool,
    typed_at: Option<std::time::Instant>,
    followed_at: Option<std::time::Instant>,
    week_summary: Option<String>,
    admin: bool,
    server_transcribes: bool,
    tray: TrayModel,
    menu_bar_title: Option<String>,
    language_codes: Vec<String>,
    microphones: aveia_core::audio::microphone::Microphones,
    quitting: bool,
    pending_link: Option<String>,
    pending_exit: Option<Exit>,
    warned: notice::Warned,
    quick_search: aveia_core::api::Search,
    quick_round: u64,
    search_page: aveia_core::api::Search,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Exit {
    Quit,
    Update,
}

fn waiting_audio_prompt(count: usize, exit: Exit) -> (String, String, String) {
    let waiting = if count == 1 { "Uma gravação ainda não virou transcrição.".to_string() } else { format!("{count} gravações ainda não viraram transcrição.") };
    let (then, accept) = match exit {
        Exit::Quit => ("Se você sair agora, ele continua guardado e o ZumZum tenta de novo quando abrir.", "Sair mesmo assim"),
        Exit::Update => ("Se você atualizar agora, ele continua guardado e o ZumZum tenta de novo depois de reiniciar.", "Atualizar mesmo assim"),
    };
    ("Há áudio esperando a transcrição".to_string(), format!("{waiting} O áudio está guardado neste computador. {then}"), accept.to_string())
}

struct Ui {
    main: MainWindow,
    pill: Pill,
    toast: ShotToast,
    print_shortcut: RefCell<Option<shortcut::PrintShortcut>>,
    tray: RefCell<Option<Tray>>,
    lines: Rc<VecModel<LineRow>>,
    memory: RefCell<Memory>,
    pill_placed: RefCell<bool>,
    pill_spot: RefCell<Option<slint::PhysicalPosition>>,
}

fn shared(text: impl AsRef<str>) -> SharedString {
    SharedString::from(text.as_ref())
}


impl Ui {
    fn show_main(&self) {
        let _ = self.main.show();
        window::raise(self.main.window());
    }

    fn apply_account(&self, account: Account) {
        let connected = account.connected;
        self.main.set_connected(connected);
        self.main.set_account_name(shared(&account.name));
        self.main.set_account_initials(shared(home::initials(if account.name.is_empty() { &account.email } else { &account.name })));
        self.main.set_account_email(shared(&account.email));
        let organization = self.main.global::<Organization>();
        organization.set_name(shared(&account.organization.name));
        organization.set_email_example(shared(&account.organization.email_example));
        self.main.set_server_url(shared(account.server_url.trim_start_matches("https://").trim_start_matches("http://").trim_end_matches('/')));
        if !account.server_url.is_empty() && self.main.get_connect_server().is_empty() {
            self.main.set_connect_server(shared(&account.server_url));
        }
        self.main.set_speaker_separation(account.speaker_separation);
        self.main.set_live_transcript(account.live_transcript);
        content::account_keys(connected && account.end_to_end, &account.email);
        let mut memory = self.memory.borrow_mut();
        memory.server_transcribes = account.transcription == Transcription::Server;
        memory.account = account;
        drop(memory);
        self.refresh_capabilities();
        self.update_tray();
        dictation::set_connected(connected);
    }

    fn refresh_capabilities(&self) {
        let has_key = core().has_elevenlabs_key();
        let memory = self.memory.borrow();
        let connected = memory.account.connected;
        let busy = memory.status.recording || memory.status.stopping;
        let transcribes = core().can_transcribe();
        self.main.set_has_key(has_key);
        self.main.set_server_transcribes(memory.server_transcribes);
        self.main.set_can_record(connected && transcribes && !busy);
        self.main.set_key_hint(if connected && !transcribes { shared("Para transcrever, cole a chave da ElevenLabs em Configurações.") } else { SharedString::new() });
        drop(memory);
        self.refresh_status_chip();
    }

    fn refresh_status_chip(&self) {
        let memory = self.memory.borrow();
        let status = &memory.status;
        let (label, tone, dot) = if status.stopping {
            ("Finalizando a gravação".to_string(), "w", true)
        } else if status.recording && status.paused {
            (format!("Pausado · {}", self.main.get_clock()), "w", true)
        } else if status.recording {
            (format!("Gravando · {}", self.main.get_clock()), "r", true)
        } else if status.finishing > 0 {
            ("Enviando o áudio da última reunião".to_string(), "g", true)
        } else if !self.main.get_has_key() && !memory.server_transcribes {
            ("Falta a chave da ElevenLabs".to_string(), "w", false)
        } else {
            (String::new(), "g", false)
        };
        self.main.set_status_label(shared(label));
        self.main.set_status_tone(shared(tone));
        self.main.set_status_dot(dot);
    }

    fn apply_settings(&self, settings: Settings) {
        let mut codes: Vec<String> = LANGUAGES.iter().map(|(code, _)| code.to_string()).collect();
        let mut labels: Vec<SharedString> = LANGUAGES.iter().map(|(_, label)| shared(label)).collect();
        if !codes.contains(&settings.language) {
            codes.push(settings.language.clone());
            labels.push(shared(&settings.language));
        }
        let index = codes.iter().position(|code| *code == settings.language).unwrap_or(0) as i32;
        self.main.set_languages(ModelRc::new(VecModel::from(labels)));
        self.main.set_language_index(index);
        self.main.set_capture_system(settings.capture_system);
        self.main.set_separate_speakers(settings.separate_speakers);
        self.main.set_show_pill(settings.show_pill);
        self.main.set_menu_bar_meeting(settings.menu_bar_meeting);
        self.main.set_menu_bar_meeting_supported(cfg!(target_os = "macos"));
        self.main.set_search_shortcut(shared(if cfg!(target_os = "macos") { "⌘K" } else { "Ctrl K" }));
        self.main.set_play_sounds(settings.play_sounds);
        self.main.set_notify(settings.notify);
        self.main.set_open_at_login(settings.open_at_login.unwrap_or(false));
        self.main.set_dictation(settings.dictation);
        self.main.set_command_mode(settings.command_mode);
        self.main.set_dictation_bar(settings.dictation_bar);
        self.main.set_dictation_sounds(settings.dictation_sounds_on());
        self.main.set_dictation_bar_supported(dictation::bar_supported());
        self.main.set_mic_holds(ModelRc::new(VecModel::from(dictation::mic_hold_labels().into_iter().map(shared).collect::<Vec<_>>())));
        self.main.set_mic_hold_index(dictation::mic_hold_index(&settings));
        self.main.set_dictation_learn(settings.dictation_learn);
        self.main.set_agenda_invite_dismissed(settings.agenda_invite_dismissed);
        self.main.set_dictation_learn_supported(dictation::bar_supported());
        self.main.set_hotkeys(ModelRc::new(VecModel::from(dictation::hotkey_labels().into_iter().map(shared).collect::<Vec<_>>())));
        self.main.set_hotkey_index(dictation::hotkey_index(&settings));
        self.show_dictation(&settings);
        let mut memory = self.memory.borrow_mut();
        memory.language_codes = codes;
        memory.settings = settings;
        drop(memory);
        self.show_microphones();
    }

    fn settings_from_screen(&self) -> Settings {
        let memory = self.memory.borrow();
        let index = self.main.get_language_index().max(0) as usize;
        Settings {
            language: memory.language_codes.get(index).cloned().unwrap_or_else(|| "pt".to_string()),
            capture_system: self.main.get_capture_system(),
            separate_speakers: self.main.get_separate_speakers(),
            show_pill: self.main.get_show_pill(),
            menu_bar_meeting: self.main.get_menu_bar_meeting(),
            play_sounds: self.main.get_play_sounds(),
            notify: self.main.get_notify(),
            open_at_login: Some(self.main.get_open_at_login()),
            dictation: self.main.get_dictation(),
            dictation_hotkey: dictation::hotkey_at(self.main.get_hotkey_index()),
            command_mode: self.main.get_command_mode(),
            dictation_bar: self.main.get_dictation_bar(),
            dictation_mic_hold_secs: dictation::mic_hold_at(self.main.get_mic_hold_index()),
            dictation_learn: self.main.get_dictation_learn(),
            dictation_sounds: Some(self.main.get_dictation_sounds()),
            ..memory.settings.clone()
        }
    }

    fn show_dictation(&self, settings: &Settings) {
        dictation::configure(settings);
        let (hint, command_hint) = dictation::hints(settings);
        self.main.set_dictation_hint(shared(hint));
        self.main.set_command_hint(shared(command_hint));
        self.main.set_dictation_note(shared(dictation::note()));
        self.refresh_dictation_readiness();
    }

    fn refresh_dictation_readiness(&self) {
        let readiness = dictation::readiness();
        self.main.set_dictation_ready(readiness.ready);
        self.main.set_dictation_status(shared(readiness.line));
        self.main.set_dictation_action(shared(readiness.action));
    }

    fn remind(&self) {
        let memory = self.memory.borrow();
        if !memory.account.connected || !memory.settings.notify || memory.status.recording || memory.status.stopping {
            return;
        }
        if !DETECTOR.get().map_or(true, |detector| detector.preferences().capture.agenda_reminder) {
            return;
        }
        let agenda = memory.agenda.clone();
        drop(memory);
        card::remind(&agenda);
    }

    fn wants_microphones(&self) -> bool {
        self.main.get_settings_open() || self.memory.borrow().page == "gravacao"
    }

    fn refresh_microphones(&self) {
        if !self.wants_microphones() {
            return;
        }
        spawn(async move {
            let Ok(listed) = tokio::task::spawn_blocking(|| core().microphones()).await else { return };
            on_ui(move |ui| {
                if ui.memory.borrow().microphones != listed {
                    ui.memory.borrow_mut().microphones = listed;
                    ui.show_microphones();
                }
            });
        });
    }

    fn show_microphones(&self) {
        let memory = self.memory.borrow();
        let (rows, selected) = microphone::choices(&memory.microphones, memory.settings.microphone.as_ref());
        drop(memory);
        let model = ModelRc::new(VecModel::from(rows));
        self.main.set_microphones(model);
        self.main.set_microphone_index(selected);
    }

    fn sync_microphone_test(&self) {
        let memory = self.memory.borrow();
        let testing = self.main.get_settings_open() && self.main.get_settings_pane() == "gravacao" && !memory.status.recording && !memory.status.stopping;
        drop(memory);
        spawn(async move {
            if testing {
                if let Err(error) = core().start_microphone_test().await {
                    log::warn!("teste do microfone: {error}");
                }
            } else {
                core().stop_microphone_test();
            }
        });
    }

    fn dismiss_agenda_invite(&self) {
        self.main.set_agenda_invite_dismissed(true);
        let wanted = Settings { agenda_invite_dismissed: true, ..self.memory.borrow().settings.clone() };
        spawn(async move {
            let outcome = core().save_settings(wanted).await;
            on_ui(move |ui| match outcome {
                Ok(saved) => ui.memory.borrow_mut().settings = saved,
                Err(error) => log::warn!("agenda invite: {error}"),
            });
        });
    }

    fn pick_microphone(&self, index: i32) {
        let memory = self.memory.borrow();
        let Some(wanted) = microphone::choice_at(&memory.microphones, memory.settings.microphone.as_ref(), index) else { return };
        if wanted == memory.settings.microphone {
            return;
        }
        drop(memory);
        spawn(async move {
            let outcome = core().choose_microphone(wanted).await;
            on_ui(move |ui| match outcome {
                Ok(saved) => {
                    ui.memory.borrow_mut().settings = saved;
                    ui.main.set_saved_message(shared("Salvo."));
                    ui.show_microphones();
                }
                Err(error) => {
                    ui.main.set_saved_message(shared(format!("Não consegui salvar: {error}")));
                    ui.show_microphones();
                }
            });
        });
    }

    fn warn_about_hearing(&self, status: &StatusEvent, previous: &StatusEvent, notify: bool) {
        if status.recording && !previous.recording {
            self.memory.borrow_mut().warned.forget();
        }
        if status.hearing != previous.hearing && previous.hearing.is_some() {
            notice::dismiss(notice::HEARING_TAG);
        }
        if !status.recording || !notify {
            return;
        }
        let warning = if status.hearing != previous.hearing {
            status.hearing.as_ref().map(|warning| (warning.title().to_string(), warning.advice()))
        } else if status.microphone_notice != previous.microphone_notice {
            status.microphone_notice.as_deref().map(content::notice_parts)
        } else {
            None
        };
        let Some((title, body)) = warning else { return };
        if !self.memory.borrow_mut().warned.is_new(&title, std::time::Instant::now()) {
            return;
        }
        let blocked = status.hearing.as_ref().is_some_and(|warning| warning.problem == Problem::MicrophoneBlocked);
        let (actions, on_click): (&[(&str, &str)], &str) = if blocked { (&[("ajustes", "Abrir Ajustes"), ("abrir", "Abrir a nota")], "ajustes") } else { (&[("abrir", "Abrir a nota")], "abrir") };
        notice::ask(notice::Question { tag: notice::HEARING_TAG, title: &title, body: &body, actions, on_click: Some(on_click) }, |choice| match choice {
            "ajustes" => open_microphone_settings(),
            "abrir" => {
                show_main_window();
                navigate_to("gravacao", "");
            }
            _ => {}
        });
    }

    fn apply_status(&self, status: StatusEvent) {
        let previous = self.memory.borrow().status.clone();
        let settings = self.memory.borrow().settings.clone();
        if settings.play_sounds {
            if status.recording && !previous.recording {
                sound::play(sound::Cue::Start);
            } else if status.recording && status.paused && !previous.paused {
                sound::play(sound::Cue::Pause);
            } else if status.recording && !status.paused && previous.paused {
                sound::play(sound::Cue::Resume);
            } else if !status.recording && previous.recording {
                sound::play(sound::Cue::Stop);
            }
        }
        if settings.notify {
            if status.recording && !previous.recording {
                notice::show("Gravando", if status.system_audio { "O ZumZum está gravando o microfone e o som da chamada." } else { "O ZumZum está gravando o microfone." });
            } else if !status.recording && previous.recording && status.error.is_none() {
                notice::show("Gravação enviada", "A nota fica pronta no ZumZum em alguns minutos.");
            }
            if status.error.is_some() && status.error != previous.error {
                notice::show("ZumZum", status.error.as_deref().unwrap_or_default());
            }
        }
        self.warn_about_hearing(&status, &previous, settings.notify);
        if status.recording && !previous.recording {
            card::recording_started();
            self.lines.set_vec(Vec::new());
            self.navigate("gravacao", "");
        }
        if status.recording != previous.recording || status.paused != previous.paused {
            self.dismiss_call_end();
        }
        self.main.set_recording(status.recording);
        self.main.set_stopping(status.stopping);
        self.main.set_paused(status.paused);
        self.main.set_recording_title(shared(&status.title));
        self.main.set_system_audio(status.system_audio);
        self.main.set_warning(shared(status.warning.as_deref().unwrap_or_default()));
        self.main.set_error(shared(status.error.as_deref().unwrap_or_default()));
        self.main.set_meeting_url(shared(status.meeting_url.as_deref().unwrap_or_default()));
        let progress = match (status.transcribing, status.pending) {
            (0, 0) if status.sent > 0 => format!("{} falas enviadas", status.sent),
            (0, 0) => String::new(),
            (transcribing, pending) => format!("{} enviadas · {} na fila · {} transcrevendo", status.sent, pending, transcribing),
        };
        self.main.set_progress(shared(progress));
        if status.recording && !previous.recording {
            self.pill.set_shots(0);
        }
        if status.recording != previous.recording || status.stopping != previous.stopping {
            self.sync_print_shortcut(status.recording && !status.stopping);
        }
        self.pill.set_paused(status.paused);
        self.pill.set_stopping(status.stopping);
        let ended = previous.recording && !status.recording;
        let busy_changed = previous.recording != status.recording || previous.stopping != status.stopping;
        self.memory.borrow_mut().status = status;
        if busy_changed {
            self.sync_microphone_test();
        }
        self.tick();
        self.refresh_capabilities();
        self.place_pill();
        self.update_tray();
        if ended {
            self.refresh_meetings(true);
            self.refresh_sidebar();
        }
    }

    fn tick(&self) {
        let status = self.memory.borrow().status.clone();
        let elapsed = status.elapsed_ms(aveia_core::api::now_millis());
        let clock = format::clock(elapsed);
        self.main.set_clock(shared(&clock));
        self.pill.set_clock(shared(&clock));
        if status.recording {
            self.refresh_status_chip();
        }
        self.update_tray();
        self.update_menu_bar_title();
    }

    fn update_menu_bar_title(&self) {
        let title = {
            let memory = self.memory.borrow();
            if memory.account.connected && memory.settings.menu_bar_meeting { tray::headline(&memory.calendar, aveia_core::api::now_millis()) } else { None }
        };
        if self.memory.borrow().menu_bar_title == title {
            return;
        }
        {
            let tray = self.tray.borrow();
            let Some(tray) = tray.as_ref() else { return };
            tray.set_title(title.clone());
        }
        self.memory.borrow_mut().menu_bar_title = title;
    }

    fn place_pill(&self) {
        let memory = self.memory.borrow();
        let notes_in_front = memory.main_focused && self.main.window().is_visible();
        let wanted = memory.settings.show_pill && (memory.status.recording || memory.status.stopping) && !notes_in_front;
        drop(memory);
        if wanted {
            if self.pill.window().is_visible() {
                return;
            }
            let _ = self.pill.show();
            self.settle_pill();
            slint::Timer::single_shot(PILL_SETTLE, || on_ui(|ui| ui.settle_pill()));
        } else if self.pill.window().is_visible() {
            self.pill_spot.replace(Some(self.pill.window().position()));
            let _ = self.pill.hide();
            self.pill.invoke_collapse();
        }
    }

    fn shot_taken(&self, picture: Option<slint::SharedPixelBuffer<slint::Rgba8Pixel>>) {
        self.pill.set_shots(self.pill.get_shots() + 1);
        self.pill.set_shot_flash(true);
        if self.pill.window().is_visible() {
            self.toast.set_picture(picture.map(slint::Image::from_rgba8).unwrap_or_default());
            self.toast.set_label(shared(format!("Print salva em {}", self.pill.get_clock())));
            if self.toast.show().is_ok() {
                window::when_native(&self.toast, |toast| window::float_click_through(toast.window()));
                if !window::place_beside(self.toast.window(), self.pill.window(), TOAST_INSET, TOAST_TOP) {
                    let _ = self.toast.hide();
                }
            }
        }
        slint::Timer::single_shot(SHOT_FLASH, || {
            on_ui(|ui| {
                ui.pill.set_shot_flash(false);
                let _ = ui.toast.hide();
            })
        });
    }

    fn sync_print_shortcut(&self, recording: bool) {
        if let Some(print_shortcut) = self.print_shortcut.borrow_mut().as_mut() {
            print_shortcut.set(recording);
        }
    }

    fn settle_pill(&self) {
        if !*self.pill_placed.borrow() {
            let placed = window::place_right_edge(self.pill.window());
            *self.pill_placed.borrow_mut() = placed;
        } else if let Some(spot) = *self.pill_spot.borrow() {
            self.pill.window().set_position(spot);
        }
        window::protect_and_float(self.pill.window());
        window::follow_spaces(self.pill.window());
    }

    fn push_line(&self, line: aveia_core::LineEvent) {
        let row = LineRow { speaker: shared(&line.speaker), text: shared(&line.text), time: shared(format::line_time(line.seen_at)), mine: line.source == aveia_core::audio::Source::Mic };
        let existing = (0..self.lines.row_count()).find(|index| self.lines.row_data(*index).is_some_and(|current| current.speaker == row.speaker && current.time == row.time && current.text == row.text));
        if existing.is_some() {
            return;
        }
        self.lines.insert(0, row);
        while self.lines.row_count() > MAX_LINES {
            self.lines.remove(self.lines.row_count() - 1);
        }
    }

    fn apply_agenda(&self, outcome: Result<aveia_core::api::Agenda, String>) {
        let calendar = match outcome {
            Ok(agenda) => {
                let mut items = agenda.items;
                format::sort_by_start(&mut items, |item| &item.starts_at);
                items
            }
            Err(error) => {
                log::warn!("agenda: {error}");
                Vec::new()
            }
        };
        let items: Vec<AgendaItem> = calendar.iter().filter(|item| item.remind).cloned().collect();
        {
            let mut memory = self.memory.borrow_mut();
            memory.calendar = calendar;
            memory.agenda = items;
        }
        self.update_tray();
    }

    fn apply_agenda_day(&self, offset: i32, outcome: Result<aveia_core::api::Agenda, String>) {
        if self.memory.borrow().agenda_offset != offset {
            return;
        }
        let (items, state) = match outcome {
            Ok(agenda) => {
                let mut items = agenda.items;
                format::sort_by_start(&mut items, |item| &item.starts_at);
                (items, agenda.state)
            }
            Err(error) => {
                log::warn!("agenda day: {error}");
                (Vec::new(), "failed".to_string())
            }
        };
        {
            let mut memory = self.memory.borrow_mut();
            memory.agenda_panel = items;
            memory.agenda_state = state;
        }
        self.render_agenda_panel();
    }

    fn render_agenda_panel(&self) {
        let now = chrono::Local::now();
        let (offset, state, items) = {
            let mut memory = self.memory.borrow_mut();
            memory.agenda_minute = now.timestamp() / 60;
            (memory.agenda_offset, memory.agenda_state.clone(), memory.agenda_panel.clone())
        };
        let parts = home::agenda_day_parts(now + chrono::Duration::days(offset as i64), now);
        self.main.set_agenda_day(shared(parts.day));
        self.main.set_agenda_month(shared(parts.month));
        self.main.set_agenda_label(shared(parts.label));
        self.main.set_agenda_can_back(offset > 0);
        self.main.set_agenda_can_forward(offset < home::AGENDA_DAY_RANGE);
        let view = home::agenda_view(&items, offset, now);
        let row = |item: &AgendaItem| agenda_row(item, now, offset != 0 && home::agenda_is_past(item, now));
        self.main.set_agenda_has_next(view.next.is_some());
        self.main.set_agenda_next(view.next.map(&row).unwrap_or_default());
        self.main.set_agenda(ModelRc::new(VecModel::from(view.rows.into_iter().map(&row).collect::<Vec<_>>())));
        self.main.set_agenda_rest(view.rest as i32);
        self.main.set_agenda_empty(shared(view.empty));
        self.main.set_agenda_state(shared(state));
    }

    fn tick_agenda_panel(&self) {
        let (shown, minute) = {
            let memory = self.memory.borrow();
            (memory.page == "inicio" && memory.agenda_offset == 0, memory.agenda_minute)
        };
        if shown && chrono::Local::now().timestamp() / 60 != minute {
            self.render_agenda_panel();
        }
    }

    fn refresh_agenda(&self) {
        if !self.memory.borrow().account.connected {
            return;
        }
        let offset = self.memory.borrow().agenda_offset;
        spawn(async move {
            let (today, day) = match core().client().await {
                Some(client) => {
                    let (today, day) = tokio::join!(client.agenda(), client.agenda_day(offset));
                    (today.map_err(|error| error.to_string()), day.map_err(|error| error.to_string()))
                }
                None => (Err("account disconnected".to_string()), Err("account disconnected".to_string())),
            };
            on_ui(move |ui| {
                ui.apply_agenda(today);
                ui.apply_agenda_day(offset, day);
            });
        });
    }

    fn step_agenda(&self, step: i32) {
        let offset = home::agenda_offset(self.memory.borrow().agenda_offset, step);
        if offset == self.memory.borrow().agenda_offset {
            return;
        }
        {
            let mut memory = self.memory.borrow_mut();
            memory.agenda_offset = offset;
            memory.agenda_panel.clear();
            memory.agenda_state.clear();
        }
        self.render_agenda_panel();
        spawn(async move {
            let day = match core().client().await {
                Some(client) => client.agenda_day(offset).await.map_err(|error| error.to_string()),
                None => Err("account disconnected".to_string()),
            };
            on_ui(move |ui| ui.apply_agenda_day(offset, day));
        });
    }

    fn photos_arrived(&self) {
        content::photos_arrived();
        if self.scope().is_some_and(|scope| scope != Scope::Search) {
            self.apply_meetings();
        }
        if self.memory.borrow().page == "inicio" {
            self.render_agenda_panel();
        }
    }

    fn scope(&self) -> Option<Scope> {
        Scope::of_page(&self.memory.borrow().page)
    }

    fn visible_meetings(&self) -> Vec<MeetingSummary> {
        let memory = self.memory.borrow();
        let scope = Scope::of_page(&memory.page);
        memory
            .meetings
            .iter()
            .filter(|meeting| match scope {
                Some(Scope::Mine) => home::is_own(meeting),
                Some(Scope::Shared) => !home::is_own(meeting),
                _ => true,
            })
            .cloned()
            .collect()
    }

    fn apply_meetings(&self) {
        let now = chrono::Local::now();
        let meetings = self.visible_meetings();
        let groups: Vec<DayGroup> = home::group_by_day(&meetings, now)
            .into_iter()
            .map(|bucket| DayGroup {
                label: shared(&bucket.label),
                meetings: ModelRc::new(VecModel::from(bucket.meetings.into_iter().map(meeting_row).collect::<Vec<_>>())),
            })
            .collect();
        let (scope, search) = {
            let memory = self.memory.borrow();
            (Scope::of_page(&memory.page), if memory.page == "busca" { memory.page_arg.clone() } else { String::new() })
        };
        let week = self.memory.borrow().week_summary.clone();
        let summary = match scope {
            Some(Scope::Search) => format!("{} para \"{search}\".", home::count_label(meetings.len(), "reunião encontrada", "reuniões encontradas")),
            Some(Scope::Trash) => "O que você manda para cá some das listas e da busca, mas não é apagado. Abra a reunião para tirar da lixeira.".to_string(),
            Some(Scope::Folder | Scope::PersonalFolder) => String::new(),
            _ => week.unwrap_or_else(|| home::week_summary(&meetings, now)),
        };
        self.main.set_list_summary(shared(summary));
        self.main.set_groups(ModelRc::new(VecModel::from(groups)));
        self.main.set_list_has_more(self.memory.borrow().cursor.is_some());
    }

    fn refresh_meetings(&self, from_start: bool) {
        if !self.memory.borrow().account.connected {
            return;
        }
        let Some(scope) = self.scope() else { return };
        if scope == Scope::Search {
            return;
        }
        let (cursor, arg) = {
            let memory = self.memory.borrow();
            (if from_start { None } else { memory.cursor.clone() }, memory.page_arg.clone())
        };
        if !from_start && cursor.is_none() {
            return;
        }
        let page = self.memory.borrow().page.clone();
        let wanted = scope.feed_query(&arg);
        if from_start {
            spawn(async move {
                if let Some(client) = core().client().await {
                    aveia_core::sharing::sync_now_and_then(&client).await;
                }
            });
        }
        self.main.set_list_loading(true);
        self.main.set_list_message(SharedString::new());
        if from_start {
            self.memory.borrow_mut().followed_at = Some(std::time::Instant::now());
            self.memory.borrow_mut().meetings.clear();
            self.main.set_groups(ModelRc::new(VecModel::<DayGroup>::default()));
            spawn(async move {
                if let Some(client) = core().client().await {
                    aveia_core::old_meetings::seal_now_and_then(&client).await;
                }
            });
        }
        spawn(async move {
            let outcome = match core().client().await {
                Some(client) => {
                    let mut found = match client.feed(&wanted, MEETINGS_PAGE, cursor.as_deref()).await {
                        Ok(feed) => Ok(feed),
                        Err(error) if error.to_string().contains("não encontrei isso") && wanted.folder_id.is_empty() && wanted.personal_folder_id.is_empty() && wanted.search.is_empty() => client
                            .meetings(MEETINGS_PAGE, cursor.as_deref())
                            .await
                            .map(|page| aveia_core::api::Feed { meetings: page.meetings, next_cursor: page.next_cursor, ..Default::default() })
                            .map_err(|error| error.to_string()),
                        Err(error) => Err(error.to_string()),
                    };
                    if let Ok(feed) = found.as_mut() {
                        content::fill_sealed_titles(&client, feed.meetings.iter_mut().collect()).await;
                        if feed.meetings.iter().any(|meeting| meeting.sealed) {
                            let listed = feed.meetings.clone();
                            let indexer = client.clone();
                            spawn(async move { aveia_core::local_search::catch_up(&indexer, &listed).await });
                        }
                    }
                    found
                }
                None => Err("conta desconectada".to_string()),
            };
            on_ui(move |ui| {
                if ui.memory.borrow().page != page {
                    return;
                }
                ui.main.set_list_loading(false);
                match outcome {
                    Ok(result) => {
                        if !result.heading.is_empty() && scope != Scope::Search {
                            ui.main.set_list_heading(shared(&result.heading));
                        }
                        {
                            let mut memory = ui.memory.borrow_mut();
                            if from_start {
                                memory.week_summary = result.week_summary;
                            }
                            if from_start {
                                memory.meetings = result.meetings;
                            } else {
                                memory.meetings.extend(result.meetings);
                            }
                            memory.cursor = result.next_cursor;
                        }
                        ui.apply_meetings();
                    }
                    Err(error) => ui.main.set_list_message(shared(format!("Não consegui ler as reuniões: {error}"))),
                }
            });
        });
    }

    fn follow_meetings(&self) {
        if !self.memory.borrow().account.connected || self.main.get_list_loading() {
            return;
        }
        let Some(scope) = self.scope() else { return };
        if scope == Scope::Search {
            return;
        }
        let (page, arg, wanted, limit) = {
            let mut memory = self.memory.borrow_mut();
            memory.followed_at = Some(std::time::Instant::now());
            (memory.page.clone(), memory.page_arg.clone(), scope.feed_query(&memory.page_arg), memory.meetings.len().clamp(MEETINGS_PAGE, FEED_LIMIT_MAX))
        };
        spawn(async move {
            let Some(client) = core().client().await else { return };
            let mut feed = match client.feed(&wanted, limit, None).await {
                Ok(feed) => feed,
                Err(error) => {
                    log::info!("the meeting list was not followed now: {error:#}");
                    return;
                }
            };
            content::fill_sealed_titles(&client, feed.meetings.iter_mut().collect()).await;
            if feed.meetings.iter().any(|meeting| meeting.sealed) {
                let listed = feed.meetings.clone();
                let indexer = client.clone();
                spawn(async move { aveia_core::local_search::catch_up(&indexer, &listed).await });
            }
            on_ui(move |ui| {
                let same_page = {
                    let memory = ui.memory.borrow();
                    memory.page == page && memory.page_arg == arg
                };
                if !same_page || ui.main.get_list_loading() {
                    return;
                }
                {
                    let mut memory = ui.memory.borrow_mut();
                    let shown = std::mem::take(&mut memory.meetings);
                    let shown_cursor = memory.cursor.take();
                    let (meetings, cursor) = home::followed_list(feed.meetings, feed.next_cursor, shown, shown_cursor);
                    memory.week_summary = feed.week_summary;
                    memory.meetings = meetings;
                    memory.cursor = cursor;
                }
                ui.apply_meetings();
            });
        });
    }

    fn follow_meetings_on_focus(&self) {
        let recent = self.memory.borrow().followed_at.is_some_and(|at| at.elapsed() < FOLLOW_ON_FOCUS_AFTER);
        if !recent {
            self.follow_meetings();
        }
    }

    fn open_settings(&self, pane: &str) {
        let account_only = self.main.global::<KeysState>().get_blocks();
        self.main.set_settings_pane(shared(if pane.is_empty() || account_only { "voce" } else { pane }));
        self.main.set_settings_open(true);
        self.sync_microphone_test();
        self.refresh_microphones();
        self.refresh_dictation_readiness();
        refresh_aliases();
        content::load_settings();
        if pane == "uso" {
            content::load_usage();
        }
    }

    fn navigate(&self, page: &str, arg: &str) {
        if page == "gravacao" {
            if let Some(id) = content::live_meeting() {
                self.navigate("nota", &id);
                return;
            }
        }
        if page == "configuracoes" {
            self.open_settings(arg);
            return;
        }
        if page == "modelos" {
            content::open_templates(arg);
            return;
        }
        {
            let mut memory = self.memory.borrow_mut();
            memory.page = page.to_string();
            memory.page_arg = arg.to_string();
        }
        self.main.set_page(shared(page));
        self.main.set_page_arg(shared(arg));
        self.sync_microphone_test();
        self.refresh_microphones();
        if let Some(route) = content::Route::of_page(page, arg) {
            content::show(&route);
        }
        if page == "time" {
            self.reveal_other_folder(arg);
        }
        if page == "pasta" {
            self.show_personal_folder(arg);
        }
        let Some(scope) = Scope::of_page(page) else { return };
        if scope == Scope::Search {
            self.main.set_query(shared(arg));
            self.refresh_search(arg.to_string());
            return;
        }
        self.main.set_query(SharedString::new());
        let memory = self.memory.borrow();
        let name = if memory.account.name.is_empty() { memory.account.email.clone() } else { memory.account.name.clone() };
        drop(memory);
        let heading = match scope {
            Scope::All | Scope::Search => format!("{}, {}", home::greeting(chrono::Local::now()), home::first_name(&name)),
            Scope::Mine => "Minhas notas".to_string(),
            Scope::Shared => "Compartilhadas comigo".to_string(),
            Scope::Folder => self.folder_name(arg),
            Scope::PersonalFolder => self.personal_folder(arg).map(|folder| folder.name.to_string()).unwrap_or_else(|| "Pasta".to_string()),
            Scope::Trash => "Lixeira".to_string(),
        };
        self.main.set_list_heading(shared(heading));
        self.main.set_list_summary(SharedString::new());
        self.main.set_shows_agenda(scope == Scope::All);
        let (empty_title, empty_detail, empty_glyph) = home::empty_state(scope);
        self.main.set_list_empty(shared(empty_title));
        self.main.set_list_empty_detail(shared(empty_detail));
        self.main.set_list_empty_glyph(shared(empty_glyph));
        if scope == Scope::All {
            {
                let mut memory = self.memory.borrow_mut();
                memory.agenda_offset = 0;
                memory.agenda_panel.clear();
                memory.agenda_state.clear();
            }
            self.render_agenda_panel();
            self.refresh_agenda();
            self.refresh_sidebar();
            content::load_granola();
            content::load_ai_key();
        }
        self.refresh_meetings(true);
    }

    fn ask(&self, question: String) {
        if question.is_empty() || self.main.get_answer_busy() {
            return;
        }
        let round = {
            let mut memory = self.memory.borrow_mut();
            memory.ask_round += 1;
            memory.ask_round
        };
        let mut turns: Vec<AskTurn> = self.main.get_ask_turns().iter().collect();
        let history: Vec<(String, String)> = turns.iter().filter(|turn| turn.failure.is_empty() && !turn.answer.trim().is_empty()).map(|turn| (turn.question.to_string(), turn.answer.to_string())).collect();
        turns.push(AskTurn { question: shared(&question), answer: SharedString::new(), failure: SharedString::new() });
        self.main.set_ask_turns(ModelRc::new(VecModel::from(turns)));
        self.main.set_answer_busy(true);
        self.main.set_question(SharedString::new());
        spawn(async move {
            let outcome = match core().client().await {
                Some(client) if aveia_core::local_search::answers(&question) => aveia_core::local_search::ask(&client, None, &question, &history).await.map(|answer| {
                    on_ui(move |ui| {
                        if ui.memory.borrow().ask_round == round {
                            ui.change_last_turn(|turn| turn.answer = shared(&answer));
                        }
                    })
                }),
                Some(client) => {
                    client
                        .ask(&question, &history, move |piece| {
                            on_ui(move |ui| {
                                if ui.memory.borrow().ask_round == round {
                                    ui.change_last_turn(|turn| turn.answer = shared(format!("{}{piece}", turn.answer)));
                                }
                            })
                        })
                        .await
                }
                None => Err(anyhow::anyhow!("conta desconectada")),
            };
            on_ui(move |ui| {
                if ui.memory.borrow().ask_round != round {
                    return;
                }
                ui.main.set_answer_busy(false);
                if let Err(error) = outcome {
                    log::warn!("pergunta: {error:#}");
                    let text = error.to_string();
                    let failure = if text.is_empty() { "Não consegui responder agora. Tente de novo.".to_string() } else { text };
                    ui.change_last_turn(|turn| turn.failure = shared(&failure));
                }
            });
        });
    }

    fn change_last_turn(&self, change: impl FnOnce(&mut AskTurn)) {
        let model = self.main.get_ask_turns();
        let count = model.row_count();
        if count == 0 {
            return;
        }
        if let Some(mut turn) = model.row_data(count - 1) {
            change(&mut turn);
            model.set_row_data(count - 1, turn);
        }
    }

    fn dismiss_answer(&self) {
        self.memory.borrow_mut().ask_round += 1;
        self.main.set_ask_turns(ModelRc::new(VecModel::<AskTurn>::default()));
        self.main.set_answer_busy(false);
    }

    fn refresh_sidebar(&self) {
        if !self.memory.borrow().account.connected {
            return;
        }
        spawn(async move {
            core().refresh_account().await;
            let Some(client) = core().client().await else { return };
            match client.sidebar().await {
                Ok(sidebar) => on_ui(move |ui| ui.apply_sidebar(sidebar)),
                Err(error) => {
                    log::warn!("barra lateral: {error:#}");
                    on_ui(|ui| ui.main.set_folders_failed(true));
                }
            }
        });
    }

    fn apply_sidebar(&self, sidebar: aveia_core::api::Sidebar) {
        let (featured, others) = home::split_folders(&sidebar.folders, &sidebar.featured_folder_ids);
        let link = |folder: &aveia_core::api::SidebarFolder| FolderLink { id: shared(&folder.id), name: shared(&folder.name), color: shared(&folder.color), count: folder.meeting_count as i32 };
        self.main.set_folders(ModelRc::new(VecModel::from(featured.into_iter().map(link).collect::<Vec<_>>())));
        self.main.set_other_folders(ModelRc::new(VecModel::from(others.into_iter().map(link).collect::<Vec<_>>())));
        let (personal, other_personal) = home::split_personal_folders(&sidebar.personal_folders);
        self.main.set_personal_folders(ModelRc::new(VecModel::from(personal.iter().map(link).collect::<Vec<_>>())));
        self.main.set_other_personal_folders(ModelRc::new(VecModel::from(other_personal.iter().map(link).collect::<Vec<_>>())));
        self.main.set_folders_loaded(true);
        self.main.set_folders_failed(false);
        self.main.set_shared_count(sidebar.shared_count as i32);
        self.main.set_admin(sidebar.me.is_admin);
        content::set_usage_allowed(sidebar.me.can_see_usage);
        if !sidebar.me.initials.is_empty() {
            self.main.set_account_initials(shared(&sidebar.me.initials));
        }
        self.memory.borrow_mut().admin = sidebar.me.is_admin;
        if let Some(url) = sidebar.me.avatar_url.filter(|url| url.starts_with("https://")) {
            load_avatar(url);
        }
        let page = self.memory.borrow().page.clone();
        if page == "time" {
            let arg = self.memory.borrow().page_arg.clone();
            self.main.set_list_heading(shared(self.folder_name(&arg)));
            self.reveal_other_folder(&arg);
        }
        if page == "pasta" {
            let arg = self.memory.borrow().page_arg.clone();
            self.show_personal_folder(&arg);
            if let Some(folder) = self.personal_folder(&arg) {
                self.main.set_list_heading(folder.name);
            }
        }
    }

    fn personal_folder(&self, id: &str) -> Option<FolderLink> {
        [self.main.get_personal_folders(), self.main.get_other_personal_folders()]
            .iter()
            .find_map(|folders| (0..folders.row_count()).filter_map(|index| folders.row_data(index)).find(|folder| folder.id == id))
    }

    fn show_personal_folder(&self, id: &str) {
        let others = self.main.get_other_personal_folders();
        if (0..others.row_count()).filter_map(|index| others.row_data(index)).any(|folder| folder.id == id) {
            self.main.set_personal_folders_open(true);
        }
        if let Some(folder) = self.personal_folder(id) {
            content::show_personal_folder(id, &folder.name, folder.count as i64);
        }
    }

    fn folder_name(&self, id: &str) -> String {
        [self.main.get_folders(), self.main.get_other_folders()]
            .iter()
            .find_map(|folders| (0..folders.row_count()).filter_map(|index| folders.row_data(index)).find(|folder| folder.id == id))
            .map(|folder| folder.name.to_string())
            .unwrap_or_else(|| "Time".to_string())
    }

    fn reveal_other_folder(&self, id: &str) {
        let others = self.main.get_other_folders();
        if (0..others.row_count()).filter_map(|index| others.row_data(index)).any(|folder| folder.id == id) {
            self.main.set_other_folders_open(true);
        }
    }

    fn open_meeting(&self, id: String) {
        self.navigate("nota", &id);
    }

    fn refresh_search(&self, query: String) {
        self.main.set_search_groups(ModelRc::new(VecModel::<SearchGroupRow>::default()));
        self.main.set_search_summary(SharedString::new());
        self.main.set_search_empty(false);
        self.main.set_search_message(SharedString::new());
        self.memory.borrow_mut().search_page = aveia_core::api::Search::default();
        if !self.memory.borrow().account.connected {
            return;
        }
        self.main.set_search_loading(true);
        spawn(async move {
            let outcome = match core().client().await {
                Some(client) => match client.search(&query, search::PAGE_RESULTS_PER_GROUP).await {
                    Ok(mut found) => {
                        content::fill_search_titles(&client, &mut found).await;
                        Ok(aveia_core::local_search::merged(found, &query, search::PAGE_RESULTS_PER_GROUP))
                    }
                    Err(error) => Err(error.to_string()),
                },
                None => Err("conta desconectada".to_string()),
            };
            on_ui(move |ui| {
                {
                    let memory = ui.memory.borrow();
                    if memory.page != "busca" || memory.page_arg != query {
                        return;
                    }
                }
                ui.main.set_search_loading(false);
                match outcome {
                    Ok(found) => {
                        ui.main.set_search_groups(search_group_rows(&found));
                        ui.main.set_search_summary(if found.total > 0 { shared(search::count_label(found.total, found.limited)) } else { SharedString::new() });
                        ui.main.set_search_empty(found.total == 0);
                        ui.memory.borrow_mut().search_page = found;
                    }
                    Err(error) => ui.main.set_search_message(shared(format!("Não consegui buscar agora: {error}"))),
                }
            });
        });
    }

    fn quick_edited(&self, text: &str) {
        let query = text.trim().to_string();
        let round = {
            let mut memory = self.memory.borrow_mut();
            memory.quick_round += 1;
            memory.quick_round
        };
        if query.is_empty() {
            self.memory.borrow_mut().quick_search = aveia_core::api::Search::default();
            self.main.set_quick_groups(ModelRc::new(VecModel::<SearchGroupRow>::default()));
            self.main.set_quick_total(-1);
            self.main.set_quick_options(0);
            self.main.set_quick_state(shared("blank"));
            return;
        }
        let listed = search::hit_count(&self.memory.borrow().quick_search);
        self.main.set_quick_total(-1);
        self.main.set_quick_options(1 + listed as i32);
        self.main.set_quick_state(shared("waiting"));
        slint::Timer::single_shot(TYPING_PAUSE, move || on_ui(move |ui| ui.run_quick_search(round, query)));
    }

    fn run_quick_search(&self, round: u64, query: String) {
        if self.memory.borrow().quick_round != round {
            return;
        }
        spawn(async move {
            let outcome = match core().client().await {
                Some(client) => match client.search(&query, search::QUICK_RESULTS_PER_GROUP).await {
                    Ok(mut found) => {
                        content::fill_search_titles(&client, &mut found).await;
                        Ok(aveia_core::local_search::merged(found, &query, search::QUICK_RESULTS_PER_GROUP))
                    }
                    Err(error) => Err(error.to_string()),
                },
                None => Err("conta desconectada".to_string()),
            };
            on_ui(move |ui| ui.apply_quick_search(round, outcome));
        });
    }

    fn apply_quick_search(&self, round: u64, outcome: Result<aveia_core::api::Search, String>) {
        if self.memory.borrow().quick_round != round {
            return;
        }
        match outcome {
            Ok(found) => {
                let options = if found.total == 0 { 0 } else { 1 + search::hit_count(&found) };
                self.main.set_quick_groups(search_group_rows(&found));
                self.main.set_quick_total(found.total as i32);
                self.main.set_quick_limited(found.limited);
                self.main.set_quick_options(options as i32);
                self.main.set_quick_state(shared("ready"));
                self.memory.borrow_mut().quick_search = found;
            }
            Err(error) => {
                log::warn!("quick search failed: {error}");
                self.memory.borrow_mut().quick_search = aveia_core::api::Search::default();
                self.main.set_quick_groups(ModelRc::new(VecModel::<SearchGroupRow>::default()));
                self.main.set_quick_total(-1);
                self.main.set_quick_options(1);
                self.main.set_quick_state(shared("failed"));
            }
        }
    }

    fn open_search_hit(&self, index: usize, quick: bool) {
        let found = {
            let memory = self.memory.borrow();
            search::hit_at(if quick { &memory.quick_search } else { &memory.search_page }, index)
        };
        if let Some((id, _)) = found {
            self.open_meeting(id);
        }
    }

    fn update_tray(&self) {
        let model = {
            let memory = self.memory.borrow();
            TrayModel {
                connected: memory.account.connected,
                recording: memory.status.recording || memory.status.stopping,
                paused: memory.status.paused,
                clock: if memory.status.recording { format::minutes_label(memory.status.elapsed_ms(aveia_core::api::now_millis())) } else { String::new() },
                meetings: tray::meetings(&memory.calendar, aveia_core::api::now_millis()),
            }
        };
        if self.memory.borrow().tray == model {
            return;
        }
        if let Some(tray) = self.tray.borrow().as_ref() {
            tray.update(model.clone());
        }
        self.memory.borrow_mut().tray = model;
    }

    fn handle_meeting(&self, signal: MeetingSignal) {
        let memory = self.memory.borrow();
        let recording = memory.status.recording && !memory.status.stopping;
        let paused = memory.status.paused;
        let notify = memory.settings.notify;
        let connected = memory.account.connected;
        drop(memory);
        match signal {
            MeetingSignal::Detected { app, app_label, title, calendar_event_id, auto_start, .. } => {
                if !connected || recording || !core().can_transcribe() {
                    return;
                }
                let generic = app == GENERIC_MIC_APP;
                let name = title.clone().unwrap_or_else(|| if generic { "Reunião".to_string() } else { format!("Reunião no {app_label}") });
                if auto_start && !notify {
                    start_meeting_recording(name, calendar_event_id);
                    return;
                }
                if !notify || card::detected(&app, &app_label, title, calendar_event_id.clone(), auto_start) {
                    return;
                }
                if auto_start {
                    start_meeting_recording(name.clone(), calendar_event_id);
                    notice::show(&format!("Gravando: {name}"), "O ZumZum começou a gravar esta reunião sozinho, como está nas suas preferências.");
                } else {
                    let silenced = if generic { "Não avisar sem app conhecido".to_string() } else { format!("Não avisar no {app_label}") };
                    notice::ask(
                        notice::Question { tag: "reuniao", title: "Reunião começou", body: &format!("Gravar \"{name}\" no ZumZum?"), actions: &[("gravar", "Gravar"), ("silenciar", &silenced)], on_click: None },
                        move |chosen| match chosen {
                            "gravar" => start_meeting_recording(name, calendar_event_id),
                            "silenciar" => {
                                if let Some(detector) = DETECTOR.get() {
                                    detector.mute_app(&app);
                                }
                            }
                            _ => {}
                        },
                    );
                }
            }
            MeetingSignal::Ended { app, app_label, .. } => {
                if !recording || paused {
                    return;
                }
                let title = if app == GENERIC_MIC_APP { "A reunião acabou?".to_string() } else { format!("A chamada no {app_label} acabou?") };
                notice::ask(
                    notice::Question { tag: "fim", title: &title, body: "O ZumZum para de gravar em 1 minuto, a não ser que a chamada volte.", actions: &[("parar", "Parar"), ("continuar", "Continuar gravando")], on_click: None },
                    |chosen| match chosen {
                        "parar" => stop_recording(),
                        "continuar" => {
                            if let Some(detector) = DETECTOR.get() {
                                detector.keep_recording();
                            }
                            on_ui(|ui| ui.dismiss_call_end());
                        }
                        _ => {}
                    },
                );
                self.main.set_warning(shared(format!("{title} A gravação para em 1 minuto.")));
            }
            MeetingSignal::EndCancelled { .. } => self.dismiss_call_end(),
            MeetingSignal::CallOver { app, app_label } => {
                notice::dismiss("silencio");
                self.dismiss_call_end();
                if recording && !paused {
                    stop_recording();
                    if notify {
                        let body = if app == GENERIC_MIC_APP { "A reunião acabou.".to_string() } else { format!("A chamada no {app_label} acabou.") };
                        notice::show("O ZumZum parou de gravar", &body);
                    }
                }
            }
            MeetingSignal::InactivityWarning { stops_in_secs } => {
                if !recording || paused {
                    return;
                }
                notice::ask(
                    notice::Question { tag: "silencio", title: "Ainda está aí?", body: &format!("A gravação para em {stops_in_secs} s se ninguém falar."), actions: &[("continuar", "Continuar gravando")], on_click: Some("continuar") },
                    |chosen| {
                        if chosen == "continuar" {
                            if let Some(detector) = DETECTOR.get() {
                                detector.keep_recording();
                            }
                        }
                    },
                );
                self.main.set_warning(shared(format!("Ninguém falando. A gravação para em {stops_in_secs} s.")));
            }
            MeetingSignal::InactivityCancelled => {
                notice::dismiss("silencio");
                if self.main.get_warning().starts_with("Ninguém falando") {
                    self.main.set_warning(SharedString::new());
                }
            }
            MeetingSignal::Inactive { silent_ms } => {
                notice::dismiss("silencio");
                self.dismiss_call_end();
                if recording && !paused {
                    stop_recording_because(StopReason::Silence);
                    if notify {
                        let body = format!("Ficou {} em silêncio. Se a reunião continua, comece outra gravação.", format::minutes_label(silent_ms as i64));
                        notice::ask(notice::Question { tag: "parou", title: "O ZumZum parou de gravar", body: &body, actions: &[("abrir", "Abrir o ZumZum")], on_click: Some("abrir") }, |choice| {
                            if choice == "abrir" {
                                show_main_window();
                            }
                        });
                    }
                }
            }
        }
    }

    fn dismiss_call_end(&self) {
        notice::dismiss("fim");
        if self.main.get_warning().contains("acabou?") {
            self.main.set_warning(SharedString::new());
        }
    }

    fn handle_core_event(&self, event: CoreEvent) {
        match event {
            CoreEvent::Status(status) => {
                content::status(&status);
                self.apply_status(status);
            }
            CoreEvent::Line(line) => {
                content::line(&line);
                self.push_line(line);
            }
            CoreEvent::MicrophoneLevel(level) => self.main.set_microphone_level(level),
            CoreEvent::Level(level) => {
                content::level(&level);
                self.main.set_mic_level(level.mic);
                self.main.set_system_level(level.system);
                self.pill.set_level(level.mic.max(level.system));
            }
            CoreEvent::Account(account) => {
                let connected = account.connected;
                let was_connected = self.main.get_connected();
                self.main.set_connecting(false);
                self.main.set_connect_error(SharedString::new());
                self.apply_account(account);
                if connected && !was_connected {
                    content::refresh();
                    self.main.set_connect_token(SharedString::new());
                    let page = self.memory.borrow().page.clone();
                    self.navigate(if page.is_empty() { "inicio" } else { &page }, "");
                }
            }
            CoreEvent::ConnectError(error) => {
                self.main.set_connecting(false);
                self.main.set_connect_error(shared(error));
                self.show_main();
            }
            CoreEvent::Meeting(signal) => self.handle_meeting(signal),
            CoreEvent::Notice { title, body } => {
                if self.memory.borrow().settings.notify {
                    notice::show(&title, &body);
                }
            }
            CoreEvent::MeetingsChanged => {
                self.follow_meetings();
                self.refresh_sidebar();
            }
        }
    }

    fn handle_incoming(&self, message: String) {
        if message.starts_with(&format!("{}://", deeplink::SCHEME)) {
            let link = deeplink::parse(&message);
            match link.as_ref().map(deeplink::gate) {
                Some(Gate::Ask(prompt)) => return self.ask_about_link(prompt, Some(message)),
                Some(Gate::Refuse(prompt)) => return self.ask_about_link(prompt, None),
                Some(Gate::Go) | None => {}
            }
            if !matches!(link, Some(DeepLink::Stop) | Some(DeepLink::Pause) | Some(DeepLink::Resume)) {
                self.show_main();
            }
            match &link {
                Some(DeepLink::Open { tab: Some(tab) }) => {
                    self.navigate(if tab == "ajustes" { "configuracoes" } else { "inicio" }, "");
                    return;
                }
                Some(DeepLink::Meeting { id, link }) => {
                    if let Some(link) = link {
                        aveia_core::sealed::remember_link(id, link.fragment());
                    }
                    self.open_meeting(id.clone());
                    return;
                }
                Some(DeepLink::Open { tab: None }) => return,
                _ => {}
            }
            run_link(message);
        } else {
            self.show_main();
        }
    }

    fn ask_about_link(&self, prompt: deeplink::Prompt, pending: Option<String>) {
        if self.main.get_link_asking() {
            return self.show_main();
        }
        self.memory.borrow_mut().pending_link = pending;
        self.main.set_link_title(shared(prompt.title));
        self.main.set_link_body(shared(prompt.body));
        self.main.set_link_accept(shared(prompt.accept));
        self.main.set_link_asking(true);
        self.show_main();
    }

    fn ask_before_leaving(&self, exit: Exit) -> bool {
        let waiting = core().audio_waiting();
        if waiting == 0 {
            return false;
        }
        if self.main.get_link_asking() {
            self.memory.borrow_mut().pending_link = None;
        }
        let (title, body, accept) = waiting_audio_prompt(waiting, exit);
        self.memory.borrow_mut().pending_exit = Some(exit);
        self.main.set_link_title(title.into());
        self.main.set_link_body(body.into());
        self.main.set_link_accept(accept.into());
        self.main.set_link_asking(true);
        self.show_main();
        true
    }

    fn answer_link(&self, accepted: bool) {
        self.main.set_link_asking(false);
        let exit = self.memory.borrow_mut().pending_exit.take();
        if let Some(exit) = exit {
            if accepted {
                match exit {
                    Exit::Quit => self.quit_now(),
                    Exit::Update => updater::install_confirmed(),
                }
            }
            return;
        }
        let Some(message) = self.memory.borrow_mut().pending_link.take() else {
            return;
        };
        if !accepted {
            return;
        }
        if matches!(deeplink::parse(&message), Some(DeepLink::Connect { .. })) {
            self.main.set_connecting(true);
            self.main.set_connect_error(SharedString::new());
        }
        run_link(message);
    }

    fn quit(&self) {
        if self.ask_before_leaving(Exit::Quit) {
            return;
        }
        self.quit_now();
    }

    fn tray_available(&self) -> bool {
        self.tray.borrow().as_ref().is_some_and(Tray::available)
    }

    fn quit_now(&self) {
        let busy = {
            let memory = self.memory.borrow();
            memory.status.recording || memory.status.stopping || memory.status.finishing > 0
        };
        self.memory.borrow_mut().quitting = true;
        if busy {
            spawn(async move {
                let _ = core().stop_recording().await;
                for _ in 0..240 {
                    let status = core().status().await;
                    if !status.recording && status.finishing == 0 {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                }
                let _ = slint::invoke_from_event_loop(|| {
                    let _ = slint::quit_event_loop();
                });
            });
        } else {
            let _ = slint::quit_event_loop();
        }
    }
}

const AVATAR_MAX_BYTES: usize = 2 * 1024 * 1024;

fn load_avatar(url: String) {
    spawn(async move {
        let fetched = async {
            let response = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10)).build()?.get(&url).send().await?.error_for_status()?;
            let bytes = response.bytes().await?;
            anyhow::ensure!(bytes.len() <= AVATAR_MAX_BYTES, "foto grande demais");
            let picture = image::load_from_memory(&bytes)?.thumbnail(96, 96).into_rgba8();
            Ok::<_, anyhow::Error>(picture)
        }
        .await;
        match fetched {
            Ok(picture) => on_ui(move |ui| {
                let buffer = slint::SharedPixelBuffer::<slint::Rgba8Pixel>::clone_from_slice(picture.as_raw(), picture.width(), picture.height());
                ui.main.set_account_picture(slint::Image::from_rgba8(buffer));
            }),
            Err(error) => log::warn!("foto da conta: {error:#}"),
        }
    });
}

fn match_text(parts: search::MatchParts) -> MatchText {
    MatchText { before: shared(parts.before), matched: shared(parts.matched), after: shared(parts.after) }
}

fn search_group_rows(found: &aveia_core::api::Search) -> ModelRc<SearchGroupRow> {
    let groups: Vec<SearchGroupRow> = search::group_views(found, chrono::Local::now())
        .into_iter()
        .map(|group| SearchGroupRow {
            label: shared(group.label.to_uppercase()),
            hits: ModelRc::new(VecModel::from(
                group
                    .hits
                    .into_iter()
                    .map(|hit| SearchHitRow {
                        index: hit.index as i32,
                        id: shared(hit.id),
                        title: match_text(hit.title),
                        snippet: match_text(hit.snippet),
                        date: shared(hit.date),
                        source: shared(hit.source),
                    })
                    .collect::<Vec<_>>(),
            )),
        })
        .collect();
    ModelRc::new(VecModel::from(groups))
}

fn face_avatars(face: &aveia_core::api::Face) -> ModelRc<FaceAvatar> {
    ModelRc::new(VecModel::from(
        face.people
            .iter()
            .map(|person| FaceAvatar { initials: shared(&person.initials), tone: shared(&person.tone), picture: photos::picture(person.photo_url.as_deref()) })
            .collect::<Vec<_>>(),
    ))
}

fn meeting_row(meeting: &MeetingSummary) -> MeetingRow {
    let face = home::meeting_face(meeting);
    let header = meeting.access_header.clone().unwrap_or_default();
    let header_face = header.face.clone().unwrap_or_default();
    MeetingRow {
        id: shared(&meeting.id),
        title: shared(&meeting.title),
        owner: shared(&meeting.owner),
        mine: meeting.mine,
        can_share: meeting.mine || meeting.can_share,
        state: shared(&meeting.state),
        url: shared(&meeting.url),
        thermometer: shared(meeting.thermometer.as_ref().map(|found| found.level.as_str()).unwrap_or_default()),
        thermometer_label: shared(meeting.thermometer.as_ref().map(|found| found.label.as_str()).unwrap_or_default()),
        clock: shared(home::meeting_clock(meeting)),
        access: shared(home::access_kind(meeting)),
        access_label: shared(home::access_label(meeting)),
        people: face_avatars(&face),
        rest: face.rest as i32,
        people_line: shared(meeting.people_line.as_deref().unwrap_or_default()),
        menu_kind: shared(if header.kind.is_empty() { home::access_kind(meeting).to_string() } else { header.kind.clone() }),
        menu_label: shared(if header.label.is_empty() { home::access_label(meeting) } else { header.label.clone() }),
        menu_detail: shared(&header.detail),
        menu_people: face_avatars(&header_face),
        menu_rest: header_face.rest as i32,
    }
}

fn agenda_row(item: &AgendaItem, now: chrono::DateTime<chrono::Local>, past: bool) -> AgendaRow {
    let face = item.face.clone().unwrap_or_default();
    AgendaRow {
        id: shared(&item.id),
        time: shared(home::clock_time(&item.starts_at)),
        range: shared(home::agenda_range(item)),
        title: shared(&item.title),
        join_url: shared(&item.join_url),
        starts_in: shared(home::starts_in_label(&item.starts_at, now)),
        past,
        people: face_avatars(&face),
        rest: face.rest as i32,
    }
}

fn start_recording(title: String) {
    start_meeting_recording(title, None);
}

fn start_meeting_recording_from_agenda(title: String, calendar_event_id: String) {
    start_meeting_recording(title, Some(calendar_event_id));
}

fn start_meeting_recording(title: String, calendar_event_id: Option<String>) {
    spawn(async move {
        if let Err(error) = core().start_recording(&title, calendar_event_id.as_deref()).await {
            recording_refused(error.to_string());
        }
    });
}

fn continue_recording(meeting_id: String, title: String) {
    spawn(async move {
        if let Err(error) = core().continue_recording(&meeting_id, &title).await {
            recording_refused(error.to_string());
        }
    });
}

fn recording_refused(text: String) {
    on_ui(move |ui| {
        ui.main.set_error(shared(&text));
        ui.navigate("gravacao", "");
        if ui.memory.borrow().settings.notify {
            notice::show("Não consegui gravar", &text);
        }
        ui.show_main();
    });
}

fn refresh_folders() {
    on_ui(|ui| {
        ui.refresh_sidebar();
        if ui.memory.borrow().page == "pasta" {
            ui.refresh_meetings(true);
        }
    });
}

fn refresh_capture_preferences() {
    if let Some(detector) = DETECTOR.get() {
        detector.refresh_preferences();
    }
}

fn refresh_agenda_now() {
    on_ui(|ui| ui.refresh_agenda());
}

fn show_main_window() {
    on_ui(|ui| ui.show_main());
}

fn refresh_meetings_now() {
    on_ui(|ui| ui.refresh_meetings(true));
}

fn navigate_to(page: &str, arg: &str) {
    let (page, arg) = (page.to_string(), arg.to_string());
    on_ui(move |ui| ui.navigate(&page, &arg));
}

fn alias_hint(origin: &str) -> &'static str {
    match origin {
        "learned" => "aprendido numa reunião",
        "slack" => "do Slack",
        _ => "",
    }
}

fn show_aliases(ui: &Ui, aliases: &[UserAlias]) {
    let rows: Vec<AliasRow> = aliases.iter().map(|entry| AliasRow { alias: shared(&entry.alias), hint: shared(alias_hint(&entry.origin)) }).collect();
    ui.main.set_aliases(ModelRc::new(VecModel::from(rows)));
}

fn refresh_aliases() {
    spawn(async move {
        let Some(client) = core().client().await else { return };
        let outcome = client.aliases().await;
        on_ui(move |ui| match outcome {
            Ok(aliases) => {
                show_aliases(ui, &aliases);
                ui.main.set_alias_message(SharedString::new());
            }
            Err(error) => ui.main.set_alias_message(shared(format!("Não consegui ler os apelidos: {error}"))),
        });
    });
}

fn save_aliases(wanted: Vec<String>, clear_input: bool) {
    on_ui(|ui| {
        ui.main.set_alias_busy(true);
        ui.main.set_alias_message(SharedString::new());
    });
    spawn(async move {
        let outcome = match core().client().await {
            Some(client) => client.save_aliases(&wanted).await.map_err(|error| error.to_string()),
            None => Err("Conecte sua conta para salvar.".to_string()),
        };
        on_ui(move |ui| {
            ui.main.set_alias_busy(false);
            match outcome {
                Ok(aliases) => {
                    show_aliases(ui, &aliases);
                    if clear_input {
                        ui.main.set_alias_input(SharedString::new());
                    }
                }
                Err(error) => ui.main.set_alias_message(shared(error)),
            }
        });
    });
}

fn current_aliases(ui: &Ui) -> Vec<String> {
    ui.main.get_aliases().iter().map(|row| row.alias.to_string()).collect()
}

fn stop_recording() {
    stop_recording_because(StopReason::Asked);
}

fn stop_recording_because(reason: StopReason) {
    spawn(async move {
        let _ = core().stop_recording_because(reason).await;
    });
}

fn take_screenshot() {
    if SHOOTING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    on_ui(|ui| ui.pill.set_shooting(true));
    spawn(async move {
        let outcome = core().take_screenshot().await;
        let picture = match &outcome {
            Ok(path) => {
                let path = path.clone();
                tokio::task::spawn_blocking(move || shot_thumbnail(&path)).await.ok().flatten()
            }
            Err(_) => None,
        };
        SHOOTING.store(false, std::sync::atomic::Ordering::SeqCst);
        on_ui(move |ui| {
            ui.pill.set_shooting(false);
            match outcome {
                Ok(_) => ui.shot_taken(picture),
                Err(error) => ui.main.set_error(shared(error.to_string())),
            }
        });
    });
}

fn shot_thumbnail(path: &std::path::Path) -> Option<slint::SharedPixelBuffer<slint::Rgba8Pixel>> {
    let picture = image::open(path).ok()?.thumbnail(208, 128).into_rgba8();
    Some(slint::SharedPixelBuffer::<slint::Rgba8Pixel>::clone_from_slice(picture.as_raw(), picture.width(), picture.height()))
}

fn pause_recording(paused: bool) {
    spawn(async move {
        let outcome = if paused { core().pause_recording().await } else { core().resume_recording().await };
        if let Err(error) = outcome {
            let text = error.to_string();
            on_ui(move |ui| ui.main.set_error(shared(text)));
        }
    });
}

pub(crate) fn open_microphone_settings() {
    if let Err(error) = open::that_detached(permission::SETTINGS_URL) {
        log::warn!("ajustes do microfone: {error}");
    }
}

fn open_in_browser(url: &str) {
    if url.starts_with("https://") || url.starts_with("http://localhost") || url.starts_with("http://127.0.0.1") {
        if let Err(error) = open::that_detached(url) {
            log::warn!("não abri o navegador: {error}");
        }
    }
}

fn site_url(path: &str) -> Option<String> {
    let base = core_settings_origin()?;
    Some(format!("{base}{path}"))
}

fn core_settings_origin() -> Option<String> {
    UI.with(|slot| slot.borrow().as_ref().map(|ui| ui.memory.borrow().account.server_url.clone())).filter(|origin| !origin.is_empty())
}

fn handle_tray(action: TrayAction) {
    on_ui(move |ui| match action {
        TrayAction::Show => ui.show_main(),
        TrayAction::Record => start_recording(String::new()),
        TrayAction::RecordMeeting { title, event_id } => start_meeting_recording(title, Some(event_id)),
        TrayAction::Join { url, title, event_id } => {
            open_in_browser(&url);
            if !ui.memory.borrow().status.recording {
                start_meeting_recording(title, Some(event_id));
            }
        }
        TrayAction::Pause => pause_recording(true),
        TrayAction::Resume => pause_recording(false),
        TrayAction::Stop => stop_recording(),
        TrayAction::Quit => ui.quit(),
    });
}

fn run_link(message: String) {
    spawn(async move {
        if let Err(error) = core().open_deep_link(&message).await {
            let text = error.to_string();
            on_ui(move |ui| {
                ui.main.set_connecting(false);
                ui.main.set_error(shared(text));
            });
        }
    });
}

fn wire(ui: &Rc<Ui>) {
    let main = &ui.main;
    main.on_link_accepted(|| on_ui(|ui| ui.answer_link(true)));
    main.on_link_declined(|| on_ui(|ui| ui.answer_link(false)));
    main.on_connect(|server, token| {
        on_ui(|ui| {
            ui.main.set_connecting(true);
            ui.main.set_connect_error(SharedString::new());
        });
        let server = server.to_string();
        let token = token.to_string();
        spawn(async move {
            if let Err(error) = core().connect(&server, &token).await {
                let text = error.to_string();
                on_ui(move |ui| {
                    ui.main.set_connecting(false);
                    ui.main.set_connect_error(shared(text));
                });
            }
        });
    });
    main.on_open_connections(|server| {
        if let Some(origin) = aveia_core::settings::normalize_server_url(&server) {
            open_in_browser(&format!("{origin}/conectar-app"));
        }
    });
    main.on_drag_window(|| on_ui(|ui| window::drag(ui.main.window())));
    main.on_close_window(|| {
        on_ui(|ui| {
            let _ = ui.main.window().dispatch_event_with_result(slint::platform::WindowEvent::CloseRequested);
        })
    });
    main.on_start(|title| start_recording(title.to_string()));
    main.on_record_now(|| {
        on_ui(|ui| {
            if ui.main.get_can_record() {
                ui.main.set_error(SharedString::new());
                start_recording(String::new());
            } else {
                ui.navigate("gravacao", "");
            }
        })
    });
    main.on_pause(|| pause_recording(true));
    main.on_resume(|| pause_recording(false));
    main.on_stop(stop_recording);
    main.on_join(|row| {
        let event_id = row.id.to_string();
        if aveia_core::api::is_calendar_event_id(&event_id) {
            on_ui(move |ui| ui.navigate("agenda", &event_id));
        } else if !row.join_url.is_empty() {
            open_in_browser(&row.join_url);
        }
    });
    main.on_row_share(|row| content::share_note(&row.id));
    main.on_row_copy_link(|row| {
        content::copy_text(&row.url);
    });
    main.on_row_remove(|row| {
        let id = row.id.to_string();
        on_ui(|ui| ui.main.set_row_deleting(true));
        spawn(async move {
            let outcome = match core().client().await {
                Some(client) => client.trash_meeting(&id).await.map_err(|error| error.to_string()),
                None => Err("Conecte sua conta em Ajustes.".to_string()),
            };
            on_ui(move |ui| {
                ui.main.set_row_deleting(false);
                ui.main.set_row_confirming(MeetingRow::default());
                match outcome {
                    Ok(()) => {
                        ui.refresh_meetings(true);
                        ui.refresh_sidebar();
                    }
                    Err(error) => ui.main.set_list_message(shared(format!("Não consegui excluir: {error}"))),
                }
            });
        });
    });
    main.on_agenda_step(|step| on_ui(move |ui| ui.step_agenda(step)));
    main.on_dismiss_agenda_invite(|| on_ui(|ui| ui.dismiss_agenda_invite()));
    main.on_open_url(|url| open_in_browser(&url));
    main.on_open_site(|path| {
        if let Some(url) = site_url(&path) {
            open_in_browser(&url);
        }
    });
    main.on_navigate(|page, arg| {
        let page = page.to_string();
        let arg = arg.to_string();
        on_ui(move |ui| ui.navigate(&page, &arg));
    });
    main.on_settings_closed(|| {
        content::settings_closed();
        on_ui(|ui| ui.sync_microphone_test());
    });
    main.on_settings_pane_changed(|pane| {
        let pane = pane.to_string();
        on_ui(move |ui| {
            ui.sync_microphone_test();
            if pane == "ditado" {
                ui.refresh_dictation_readiness();
            }
            if pane == "uso" {
                content::load_usage();
            }
        })
    });
    main.on_search(|text| {
        let text = text.trim().to_string();
        on_ui(move |ui| if text.is_empty() { ui.navigate("inicio", "") } else { ui.navigate("busca", &text) });
    });
    main.on_more_meetings(|| on_ui(|ui| ui.refresh_meetings(false)));
    main.on_quick_edited(|text| {
        let text = text.to_string();
        on_ui(move |ui| ui.quick_edited(&text));
    });
    main.on_quick_pick(|index| on_ui(move |ui| ui.open_search_hit(index.max(0) as usize, true)));
    main.on_search_open(|index| on_ui(move |ui| ui.open_search_hit(index.max(0) as usize, false)));
    main.on_open_meeting(|id, _| {
        let id = id.to_string();
        on_ui(move |ui| ui.open_meeting(id));
    });
    main.on_status_clicked(|| {
        on_ui(|ui| {
            let status = ui.memory.borrow().status.clone();
            if status.recording || status.stopping {
                ui.navigate("gravacao", "");
            } else if !ui.main.get_has_key() && !ui.memory.borrow().server_transcribes {
                ui.navigate("configuracoes", "");
            }
        })
    });
    main.on_ask(|question| {
        let question = question.trim().to_string();
        on_ui(move |ui| ui.ask(question));
    });
    main.on_dismiss_answer(|| on_ui(|ui| ui.dismiss_answer()));
    main.on_save_key(|key| {
        let key = key.to_string();
        spawn(async move {
            let outcome = core().set_elevenlabs_key(&key).await;
            on_ui(move |ui| {
                ui.main.set_key_input(SharedString::new());
                ui.main.set_saved_message(shared(match outcome {
                    Ok(true) => "Chave salva.".to_string(),
                    Ok(false) => "A chave não ficou salva.".to_string(),
                    Err(error) => format!("Não consegui guardar a chave: {error}"),
                }));
                ui.refresh_capabilities();
            });
        });
    });
    main.on_clear_key(|| {
        spawn(async move {
            let _ = core().set_elevenlabs_key("").await;
            on_ui(|ui| {
                ui.main.set_saved_message(shared("Chave apagada."));
                ui.refresh_capabilities();
            });
        });
    });
    main.on_settings_changed(|| {
        on_ui(|ui| {
            let wanted = ui.settings_from_screen();
            let login = wanted.open_at_login.unwrap_or(false);
            let previous_login = ui.memory.borrow().settings.open_at_login;
            spawn(async move {
                let outcome = core().save_settings(wanted).await;
                let login_outcome = if previous_login != Some(login) { autostart::set(login) } else { Ok(()) };
                on_ui(move |ui| match (outcome, login_outcome) {
                    (Ok(saved), Ok(())) => {
                        ui.show_dictation(&saved);
                        ui.memory.borrow_mut().settings = saved;
                        ui.main.set_saved_message(shared("Salvo."));
                        ui.place_pill();
                    }
                    (Ok(saved), Err(error)) => {
                        ui.show_dictation(&saved);
                        ui.memory.borrow_mut().settings = saved;
                        ui.main.set_saved_message(shared(error.to_string()));
                    }
                    (Err(error), _) => ui.main.set_saved_message(shared(format!("Não consegui salvar: {error}"))),
                });
            });
        });
    });
    main.on_pick_microphone(|index| on_ui(move |ui| ui.pick_microphone(index)));
    main.on_add_alias(|alias| {
        let alias = alias.trim().to_string();
        if alias.is_empty() {
            return;
        }
        on_ui(move |ui| {
            let mut wanted = current_aliases(ui);
            wanted.push(alias);
            save_aliases(wanted, true);
        });
    });
    main.on_remove_alias(|index| {
        on_ui(move |ui| {
            let mut wanted = current_aliases(ui);
            if let Ok(position) = usize::try_from(index) {
                if position < wanted.len() {
                    wanted.remove(position);
                    save_aliases(wanted, false);
                }
            }
        });
    });
    main.on_fix_dictation(|| {
        dictation::ask_permission();
        on_ui(|ui| ui.refresh_dictation_readiness());
    });
    main.on_disconnect(|| {
        spawn(async move {
            let _ = core().disconnect().await;
        });
    });
    main.on_check_update(|| updater::check_from_ui(false));
    main.on_install_update(|| updater::check_from_ui(true));
    main.on_install_update_with_password(|password| {
        on_ui(|ui| ui.main.set_update_password(SharedString::new()));
        if !password.is_empty() {
            updater::install_with_password(password.to_string());
        }
    });
    let pill = &ui.pill;
    pill.on_pause(|| pause_recording(true));
    pill.on_resume(|| pause_recording(false));
    pill.on_stop(stop_recording);
    pill.on_screenshot(take_screenshot);
    pill.on_open_main(|| {
        on_ui(|ui| {
            ui.navigate("gravacao", "");
            ui.show_main();
        })
    });
    pill.on_drag(|| on_ui(|ui| window::drag(ui.pill.window())));
    pill.window().on_close_requested(|| slint::CloseRequestResponse::KeepWindowShown);
    window::exit_on_leave(pill.window());
    window::on_activity(ui.main.window(), |activity| {
        on_ui(move |ui| {
            let focused = match activity {
                window::Activity::Focus(focused) => focused,
                window::Activity::Typing => {
                    ui.memory.borrow_mut().typed_at = Some(std::time::Instant::now());
                    return;
                }
            };
            ui.memory.borrow_mut().main_focused = focused;
            ui.place_pill();
            if focused && ui.main.get_settings_open() {
                content::load_settings();
            }
            if focused {
                ui.follow_meetings_on_focus();
            }
        })
    });
    main.window().on_close_requested(|| {
        UI.with(|slot| match slot.borrow().as_ref() {
            Some(ui) if ui.memory.borrow().quitting => slint::CloseRequestResponse::HideWindow,
            Some(ui) if ui.tray_available() => slint::CloseRequestResponse::HideWindow,
            Some(ui) => {
                let busy = ui.memory.borrow().status.recording;
                if busy {
                    window::minimize(ui.main.window());
                    slint::CloseRequestResponse::KeepWindowShown
                } else if ui.ask_before_leaving(Exit::Quit) {
                    slint::CloseRequestResponse::KeepWindowShown
                } else {
                    log::info!("a janela fechou e não há bandeja, então o app sai");
                    let _ = slint::quit_event_loop();
                    slint::CloseRequestResponse::HideWindow
                }
            }
            None => slint::CloseRequestResponse::HideWindow,
        })
    });
}

fn open_log_file() -> Option<std::fs::File> {
    let path = aveia_core::settings::data_dir().ok()?.join(LOG_FILE_NAME);
    if std::fs::metadata(&path).is_ok_and(|metadata| metadata.len() > LOG_FILE_MAX_BYTES) {
        let _ = std::fs::rename(&path, path.with_extension("log.1"));
    }
    std::fs::OpenOptions::new().create(true).append(true).open(path).ok()
}

fn start_logging() {
    let mut logger = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("warn"));
    if !std::io::IsTerminal::is_terminal(&std::io::stderr()) {
        if let Some(file) = open_log_file() {
            logger.target(env_logger::Target::Pipe(Box::new(file)));
        }
    }
    logger.init();
}

fn announce_connector_request(request: &aveia_core::connectors::ConnectorRequest) {
    let title = request.ask_title();
    let body = format!("Confira se o navegador mostra o código {} e aprove no app.", request.match_code().unwrap_or_default());
    notice::ask(notice::Question { tag: "conector", title: &title, body: &body, actions: &[("abrir", "Conferir")], on_click: Some("abrir") }, |choice| {
        if choice == "abrir" {
            on_ui(|ui| {
                ui.show_main();
                ui.navigate("configuracoes", "assistente");
            });
        }
    });
}

fn main() -> anyhow::Result<()> {
    start_logging();
    let args: Vec<String> = std::env::args().collect();
    if local_assistant::wants_bridge(&args) {
        std::process::exit(local_assistant::run_bridge());
    }
    let link = deeplink::find_in_args(args.iter().cloned());
    let hidden = args.iter().any(|arg| arg == autostart::HIDDEN_FLAG);
    if let Some(code) = updater::verify_files(&args).or_else(|| updater::check_version(&args)) {
        std::process::exit(code);
    }
    single::wait_for_previous_after_update(&args);
    let instance = single::claim(link.as_deref().unwrap_or(SHOW_MESSAGE), |message| on_ui(move |ui| ui.handle_incoming(message)));
    if matches!(instance, single::Instance::Forwarded) {
        return Ok(());
    }

    notice::prepare();
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(4).enable_all().thread_name("aveia").build()?;
    let _ = RUNTIME.set(runtime.handle().clone());
    let aveia = Aveia::open()?;
    let _ = CORE.set(aveia.clone());
    local_assistant::serve(runtime.handle(), aveia.clone());

    let reopened = auto_update::arrive();
    let window_before = reopened.as_ref().map(|attempt| attempt.window);
    window::select_backend(window_before.is_none_or(|window| window == auto_update::Window::Front))?;
    scheme::listen(|link| on_ui(move |ui| ui.handle_incoming(link)));
    scheme::register();
    #[cfg(target_os = "linux")]
    launcher_entry::refresh();

    let main = window::behind_the_others(window_before == Some(auto_update::Window::Behind), MainWindow::new)?;
    let pill = window::floating(Pill::new)?;
    main.set_version(shared(updater::VERSION));
    main.set_top_inset(window::MAIN_TOP_INSET);
    let lines = Rc::new(VecModel::<LineRow>::default());
    main.set_lines(ModelRc::from(lines.clone()));
    let toast = window::floating(ShotToast::new)?;
    let print_shortcut = RefCell::new(shortcut::PrintShortcut::new(take_screenshot));
    pill.set_shortcut(shared(shortcut::LABEL));
    let ui = Rc::new(Ui { main, pill, toast, print_shortcut, tray: RefCell::new(None), lines, memory: RefCell::new(Memory::default()), pill_placed: RefCell::new(false), pill_spot: RefCell::new(None) });
    UI.with(|slot| *slot.borrow_mut() = Some(ui.clone()));
    wire(&ui);
    placement::install(&ui);
    content::install(
        &ui.main,
        content::Host {
            core: aveia.clone(),
            runtime: runtime.handle().clone(),
            navigate: navigate_to,
            pause_recording: Rc::new(pause_recording),
            stop_recording: Rc::new(stop_recording),
            continue_recording,
            record_agenda_event: start_meeting_recording_from_agenda,
            open_url: open_in_browser,
            refresh_folders,
            refresh_preferences: refresh_capture_preferences,
            refresh_agenda: refresh_agenda_now,
            show_window: show_main_window,
            refresh_meetings: refresh_meetings_now,
        },
    );

    let mut settings = runtime.block_on(aveia.settings());
    let first_run = settings.open_at_login.is_none();
    if first_run {
        settings.open_at_login = Some(true);
    }
    if first_run {
        if let Err(error) = autostart::set(true) {
            log::warn!("{error}");
        }
        settings = runtime.block_on(aveia.save_settings(settings.clone())).unwrap_or(settings);
    } else if settings.open_at_login == Some(true) {
        if let Err(error) = autostart::repair() {
            log::warn!("{error}");
        }
    }
    ui.apply_settings(settings.clone());
    dictation::install(window::floating(FlowBar::new)?, window::floating(DockOverlay::new)?, window::floating(DictationPanel::new)?, &settings);
    card::install(window::floating(MeetingCard::new)?);
    ui.apply_account(runtime.block_on(aveia.account()));
    ui.apply_status(runtime.block_on(aveia.status()));

    let watcher = aveia.clone();
    runtime.spawn(async move {
        let mut announced: std::collections::HashSet<String> = std::collections::HashSet::new();
        loop {
            tokio::time::sleep(CONNECTORS_EVERY).await;
            if !aveia_core::settings::load().end_to_end {
                continue;
            }
            let Some(client) = watcher.client().await else { continue };
            match client.connectors().await {
                Ok(view) => {
                    for request in &view.requests {
                        if announced.insert(request.id.clone()) {
                            announce_connector_request(request);
                        }
                    }
                    content::show_connector_requests(view.requests);
                }
                Err(error) => log::debug!("connectors: {error}"),
            }
        }
    });

    let relay = aveia.clone();
    runtime.spawn(async move {
        let in_flight = std::sync::Arc::new(tokio::sync::Semaphore::new(RELAY_IN_FLIGHT));
        loop {
            if !aveia_core::settings::load().end_to_end {
                tokio::time::sleep(RELAY_RETRY).await;
                continue;
            }
            let Some(client) = relay.client().await else {
                tokio::time::sleep(RELAY_RETRY).await;
                continue;
            };
            let Ok(permit) = in_flight.clone().acquire_owned().await else { break };
            match client.next_relay_job().await {
                Ok(Some(job)) => {
                    tokio::spawn(async move {
                        let _permit = permit;
                        if let Err(error) = aveia_core::connectors::serve_relay_job(&client, &job).await {
                            log::debug!("connector relay answer: {error}");
                        }
                    });
                }
                Ok(None) => {}
                Err(error) => {
                    log::debug!("connector relay: {error}");
                    tokio::time::sleep(RELAY_RETRY).await;
                }
            }
        }
    });

    let builder = aveia.clone();
    runtime.spawn(async move {
        loop {
            tokio::time::sleep(BROWSER_BUILD_EVERY).await;
            if let Some(client) = builder.client().await {
                aveia_core::sharing::sync_now_and_then(&client).await;
            }
            match builder.build_browser_recordings().await {
                Ok(0) => {}
                Ok(_) => on_ui(|ui| ui.refresh_meetings(true)),
                Err(error) => log::warn!("browser recordings: {error:#}"),
            }
        }
    });

    let mut events = aveia.subscribe();
    runtime.spawn(async move {
        loop {
            match events.recv().await {
                Ok(event) => on_ui(move |ui| ui.handle_core_event(event)),
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    slint::Timer::single_shot(std::time::Duration::ZERO, || dock::on_click(|| on_ui(|ui| ui.show_main())));

    let tray_runtime = runtime.handle().clone();
    let tray_model = ui.memory.borrow().tray.clone();
    slint::Timer::single_shot(std::time::Duration::from_millis(50), move || {
        let tray = Tray::start(tray_runtime, tray_model, Arc::new(handle_tray));
        UI.with(|slot| {
            if let Some(ui) = slot.borrow().as_ref() {
                *ui.tray.borrow_mut() = Some(tray);
                ui.memory.borrow_mut().tray = TrayModel::default();
                ui.update_tray();
            }
        });
        slint::Timer::single_shot(TRAY_PATIENCE, || {
            on_ui(|ui| {
                if !ui.tray_available() && !ui.main.window().is_visible() {
                    log::warn!("sem bandeja neste computador, então a janela abre para o app não ficar escondido");
                    ui.show_main();
                }
            })
        });
    });

    let clock = slint::Timer::default();
    clock.start(slint::TimerMode::Repeated, std::time::Duration::from_millis(500), || {
        UI.with(|slot| {
            if let Some(ui) = slot.borrow().as_ref() {
                ui.tick();
            }
        });
    });
    let microphones = slint::Timer::default();
    microphones.start(slint::TimerMode::Repeated, std::time::Duration::from_secs(MICROPHONES_REFRESH_SECS), || {
        on_ui(|ui| {
            ui.refresh_microphones();
            ui.sync_microphone_test();
            if ui.main.get_settings_open() {
                ui.refresh_dictation_readiness();
            }
        })
    });
    let reminders = slint::Timer::default();
    reminders.start(slint::TimerMode::Repeated, std::time::Duration::from_secs(REMINDER_CHECK_SECS), || {
        on_ui(|ui| {
            ui.remind();
            ui.tick_agenda_panel();
        })
    });
    let agenda = slint::Timer::default();
    agenda.start(slint::TimerMode::Repeated, std::time::Duration::from_secs(AGENDA_REFRESH_SECS), || on_ui(|ui| ui.refresh_agenda()));

    let detector_core = aveia.clone();
    let _ = DETECTOR.set(runtime.block_on(async move { aveia_core::detect::spawn(detector_core) }));
    if ui.memory.borrow().account.connected {
        ui.navigate("inicio", "");
        if let Some(attempt) = reopened.filter(|attempt| content::reopens(&attempt.page, &attempt.page_arg)) {
            ui.navigate(&attempt.page, &attempt.page_arg);
        }
        let resend = aveia.clone();
        runtime.spawn(async move { resend.resend_pending().await });
    }
    let retrying = aveia.clone();
    runtime.spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(HELD_AUDIO_CHECK_SECS)).await;
            retrying.retry_due_held_captures().await;
            retrying.retry_kept_audio().await;
        }
    });
    slint::Timer::single_shot(std::time::Duration::from_secs(updater::FIRST_CHECK_SECS), updater::check_quietly);
    let updates = slint::Timer::default();
    updates.start(slint::TimerMode::Repeated, std::time::Duration::from_secs(updater::CHECK_EVERY_SECS), updater::check_quietly);
    let waiting_update = slint::Timer::default();
    waiting_update.start(slint::TimerMode::Repeated, std::time::Duration::from_secs(auto_update::RETRY_EVERY_SECS), auto_update::retry);

    match window_before {
        Some(auto_update::Window::Hidden) => {}
        Some(auto_update::Window::Behind) => ui.main.show()?,
        _ if hidden => {}
        _ => ui.show_main(),
    }
    if let Some(link) = link {
        ui.handle_incoming(link);
    }
    slint::run_event_loop_until_quit()?;
    UI.with(|slot| *slot.borrow_mut() = None);
    runtime.shutdown_timeout(std::time::Duration::from_secs(2));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_warning_before_leaving_counts_the_recordings_and_names_the_way_out() {
        let (title, body, accept) = waiting_audio_prompt(1, Exit::Quit);
        assert_eq!(title, "Há áudio esperando a transcrição");
        assert!(body.starts_with("Uma gravação ainda não virou transcrição."));
        assert!(body.contains("quando abrir"));
        assert_eq!(accept, "Sair mesmo assim");
        let (_, body, accept) = waiting_audio_prompt(3, Exit::Update);
        assert!(body.starts_with("3 gravações ainda não viraram transcrição."));
        assert!(body.contains("depois de reiniciar"));
        assert_eq!(accept, "Atualizar mesmo assim");
    }
}
