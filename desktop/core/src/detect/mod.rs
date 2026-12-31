pub mod apps;
pub mod calendar;
pub mod ending;
pub mod inactivity;
pub mod preferences;
pub mod rules;

#[cfg(target_os = "linux")]
mod probe_linux;
#[cfg(target_os = "macos")]
mod probe_mac;
#[cfg(target_os = "windows")]
mod probe_windows;

use crate::api::now_millis;
use crate::audio::is_sound_level;
use crate::events::{CoreEvent, MeetingSignal, StatusEvent};
use crate::Aveia;
use anyhow::Result;
use apps::{CallApp, ProcessIdentity};
use ending::{EndingSignal, EndingWatch};
use inactivity::{InactivitySignal, InactivityWatch};
use preferences::Preferences;
use rules::{MeetingRules, Signal};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, mpsc};

pub const POLL_INTERVAL: Duration = Duration::from_secs(1);
const PREFERENCES_REFRESH: Duration = Duration::from_secs(5 * 60);
const AGENDA_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MicUsers {
    pub processes: Vec<ProcessIdentity>,
    pub unattributed: bool,
}

pub static ANY_APP: CallApp = apps::unattributed_app();

pub fn mic_users() -> Result<MicUsers> {
    #[cfg(target_os = "linux")]
    return probe_linux::mic_users();
    #[cfg(target_os = "macos")]
    return probe_mac::mic_users();
    #[cfg(target_os = "windows")]
    return probe_windows::mic_users();
    #[allow(unreachable_code)]
    Ok(MicUsers::default())
}

pub fn call_apps_on_mic(users: &MicUsers) -> Vec<&'static CallApp> {
    let own = std::process::id();
    let mut found: Vec<&'static CallApp> = users.processes.iter().filter(|process| process.pid != Some(own)).filter_map(apps::identify).collect();
    if users.unattributed && found.is_empty() {
        found.push(&ANY_APP);
    }
    found.sort_by_key(|app| app.key);
    found.dedup_by_key(|app| app.key);
    found
}

enum Command {
    KeepRecording,
    Mute(String),
    Refresh,
}

#[derive(Clone)]
pub struct Detector {
    commands: mpsc::UnboundedSender<Command>,
    preferences: Arc<std::sync::Mutex<Preferences>>,
}

impl Detector {
    pub fn preferences(&self) -> Preferences {
        self.preferences.lock().map(|preferences| preferences.clone()).unwrap_or_default()
    }

    pub fn keep_recording(&self) {
        let _ = self.commands.send(Command::KeepRecording);
    }

    pub fn mute_app(&self, app: &str) {
        let _ = self.commands.send(Command::Mute(app.to_string()));
    }

    pub fn refresh_preferences(&self) {
        let _ = self.commands.send(Command::Refresh);
    }
}

#[derive(Default)]
struct LevelMemory {
    mic: f32,
    system: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Heard {
    mic: bool,
    system: bool,
}

impl LevelMemory {
    fn heard(&mut self, mic: f32, system: f32) -> Heard {
        let heard = Heard { mic: mic != self.mic && is_sound_level(mic), system: system != self.system && is_sound_level(system) };
        self.mic = mic;
        self.system = system;
        heard
    }
}

struct Loop {
    aveia: Arc<Aveia>,
    rules: MeetingRules,
    preferences: Preferences,
    shared_preferences: Arc<std::sync::Mutex<Preferences>>,
    refreshed_at: Option<Instant>,
    recording: bool,
    paused: bool,
    inactivity: Option<InactivityWatch>,
    ending: EndingWatch,
    levels: LevelMemory,
    probe_failed: bool,
}

impl Loop {
    async fn refresh_preferences(&mut self, force: bool) {
        if !force && self.refreshed_at.is_some_and(|at| at.elapsed() < PREFERENCES_REFRESH) {
            return;
        }
        self.refreshed_at = Some(Instant::now());
        let Some(client) = self.aveia.client().await else { return };
        match client.capture_preferences().await {
            Ok(Some(fresh)) => self.preferences = fresh,
            Ok(None) => {}
            Err(error) => log::warn!("preferências de captura: {error}"),
        }
        self.share_preferences();
        if let Some(watch) = self.inactivity.as_mut() {
            watch.set_config(self.preferences.inactivity());
        }
    }

    fn share_preferences(&self) {
        if let Ok(mut shared) = self.shared_preferences.lock() {
            *shared = self.preferences.clone();
        }
    }

    async fn calendar_title(&self, now: i64) -> (Option<String>, Option<String>) {
        let Some(client) = self.aveia.client().await else { return (None, None) };
        match tokio::time::timeout(AGENDA_TIMEOUT, client.today_agenda()).await {
            Ok(Ok(items)) => calendar::current_event(&items, now).map_or((None, None), |item| (Some(item.title.clone()), Some(item.id.clone()))),
            Ok(Err(error)) => {
                log::warn!("agenda: {error}");
                (None, None)
            }
            Err(_) => (None, None),
        }
    }

    fn on_status(&mut self, status: &StatusEvent) {
        let recording = status.recording && !status.stopping;
        let now = now_millis();
        if recording && self.inactivity.is_none() {
            self.inactivity = Some(InactivityWatch::new(self.preferences.inactivity(), now));
        }
        if !recording {
            self.inactivity = None;
        }
        if !recording || status.paused {
            self.ending.clear();
        }
        if self.paused && !status.paused {
            if let Some(watch) = self.inactivity.as_mut() {
                watch.reset(now);
            }
        }
        self.recording = recording;
        self.paused = status.paused;
    }

    fn emit_inactivity(&self, signal: InactivitySignal) {
        let event = match signal {
            InactivitySignal::Warning { stops_in_secs } => MeetingSignal::InactivityWarning { stops_in_secs },
            InactivitySignal::Cancelled => MeetingSignal::InactivityCancelled,
            InactivitySignal::Stop { silent_ms } => MeetingSignal::Inactive { silent_ms },
        };
        self.aveia.emit(CoreEvent::Meeting(event));
    }

    fn emit_ending(&self, signal: EndingSignal) {
        let event = match signal {
            EndingSignal::Cancelled(app) => MeetingSignal::EndCancelled { app: app.key.into(), app_label: app.label.into() },
            EndingSignal::Stop(app) => MeetingSignal::CallOver { app: app.key.into(), app_label: app.label.into() },
        };
        self.aveia.emit(CoreEvent::Meeting(event));
    }

    fn on_level(&mut self, mic: f32, system: f32) {
        if !self.recording || self.paused {
            return;
        }
        let heard = self.levels.heard(mic, system);
        let now = now_millis();
        if heard.mic || heard.system {
            if let Some(signal) = self.inactivity.as_mut().and_then(|watch| watch.hear(now)) {
                self.emit_inactivity(signal);
            }
        }
        if heard.system {
            if let Some(signal) = self.ending.heard_call_sound(now) {
                self.emit_ending(signal);
            }
        }
    }

    async fn on_command(&mut self, command: Command) {
        match command {
            Command::KeepRecording => {
                self.ending.clear();
                if let Some(signal) = self.inactivity.as_mut().and_then(|watch| watch.reset(now_millis())) {
                    self.emit_inactivity(signal);
                }
            }
            Command::Mute(app) => {
                if !self.preferences.capture.muted_apps.contains(&app) {
                    self.preferences.capture.muted_apps.push(app);
                }
                self.share_preferences();
                if let Some(client) = self.aveia.client().await {
                    if let Err(error) = client.mute_apps(&self.preferences.capture.muted_apps).await {
                        log::warn!("silenciar app: {error}");
                    }
                }
            }
            Command::Refresh => self.refresh_preferences(true).await,
        }
    }

    async fn on_tick(&mut self) {
        self.refresh_preferences(false).await;
        let mut users = match tokio::task::spawn_blocking(mic_users).await {
            Ok(Ok(users)) => {
                self.probe_failed = false;
                users
            }
            Ok(Err(error)) => {
                if !self.probe_failed {
                    log::warn!("detecção de reunião: {error}");
                    self.probe_failed = true;
                }
                MicUsers::default()
            }
            Err(_) => MicUsers::default(),
        };
        if self.aveia.is_dictating() {
            users.unattributed = false;
        }
        let active = call_apps_on_mic(&users);
        let now = now_millis();
        let config = self.preferences.rules();
        for signal in self.rules.observe(now, &active, self.recording, &config) {
            let event = match signal {
                Signal::Detected(app) => self.detected(app, now).await,
                Signal::Ended(app) => {
                    if self.recording && !self.paused {
                        self.ending.begin(app, now);
                    }
                    MeetingSignal::Ended { app: app.key.into(), app_label: app.label.into() }
                }
            };
            self.aveia.emit(CoreEvent::Meeting(event));
        }
        if self.recording && !self.paused {
            if let Some(signal) = self.ending.tick(now, !active.is_empty()) {
                self.emit_ending(signal);
            }
        }
        if self.recording && !self.paused {
            if let Some(signal) = self.inactivity.as_mut().and_then(|watch| watch.tick(now)) {
                self.emit_inactivity(signal);
            }
        } else if let Some(watch) = self.inactivity.as_mut() {
            watch.reset(now);
        }
    }

    async fn detected(&mut self, app: &'static CallApp, now: i64) -> MeetingSignal {
        let (title, calendar_event_id) = self.calendar_title(now).await;
        let auto_start = self.preferences.capture.auto_start && !self.recording;
        MeetingSignal::Detected { app: app.key.into(), app_label: app.label.into(), title, calendar_event_id, url: None, auto_start }
    }
}

pub fn spawn(aveia: Arc<Aveia>) -> Detector {
    let (commands, mut command_rx) = mpsc::unbounded_channel();
    let preferences = Arc::new(std::sync::Mutex::new(Preferences::default()));
    let shared_preferences = preferences.clone();
    tokio::spawn(async move {
        let mut events = aveia.subscribe();
        let status = aveia.status().await;
        let mut state = Loop {
            aveia,
            rules: MeetingRules::new(),
            preferences: Preferences::default(),
            shared_preferences,
            refreshed_at: None,
            recording: false,
            paused: false,
            inactivity: None,
            ending: EndingWatch::default(),
            levels: LevelMemory::default(),
            probe_failed: false,
        };
        state.on_status(&status);
        state.refresh_preferences(true).await;
        let mut interval = tokio::time::interval(POLL_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _ = interval.tick() => state.on_tick().await,
                command = command_rx.recv() => match command {
                    Some(command) => state.on_command(command).await,
                    None => break,
                },
                event = events.recv() => match event {
                    Ok(CoreEvent::Status(status)) => state.on_status(&status),
                    Ok(CoreEvent::Level(level)) => state.on_level(level.mic, level.system),
                    Ok(CoreEvent::Account(_)) => state.refresh_preferences(true).await,
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => break,
                },
            }
        }
    });
    Detector { commands, preferences }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn our_own_process_and_unknown_apps_are_left_out() {
        let users = MicUsers {
            processes: vec![
                ProcessIdentity { pid: Some(std::process::id()), binary: Some("chrome".into()), ..ProcessIdentity::default() },
                ProcessIdentity::from_binary("gnome-shell"),
                ProcessIdentity::from_binary("zoom"),
                ProcessIdentity::from_bundle("us.zoom.xos"),
            ],
            unattributed: false,
        };
        let keys: Vec<_> = call_apps_on_mic(&users).iter().map(|app| app.key).collect();
        assert_eq!(keys, vec!["zoom"]);
    }

    #[test]
    fn an_unattributed_mic_counts_only_without_a_known_app() {
        let alone = MicUsers { processes: vec![], unattributed: true };
        assert_eq!(call_apps_on_mic(&alone).iter().map(|app| app.key).collect::<Vec<_>>(), vec![ANY_APP.key]);
        let with_zoom = MicUsers { processes: vec![ProcessIdentity::from_bundle("us.zoom.xos")], unattributed: true };
        assert_eq!(call_apps_on_mic(&with_zoom).iter().map(|app| app.key).collect::<Vec<_>>(), vec!["zoom"]);
    }

    #[test]
    fn a_level_repeated_without_new_blocks_is_not_sound() {
        let mut memory = LevelMemory::default();
        assert_eq!(memory.heard(0.001, 0.2), Heard { mic: false, system: true });
        assert_eq!(memory.heard(0.001, 0.2), Heard::default(), "same system level again means no new block arrived");
        assert_eq!(memory.heard(0.05, 0.2), Heard { mic: true, system: false });
        assert_eq!(memory.heard(0.0, 0.0), Heard::default());
    }
}
