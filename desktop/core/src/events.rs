use crate::audio::Source;
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

const CHANNEL_SIZE: usize = 256;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Transcription {
    Server,
    PersonalKey,
    #[default]
    Unavailable,
}

impl Transcription {
    pub fn choose(server_transcribes: bool, has_personal_key: bool) -> Self {
        if server_transcribes {
            Transcription::Server
        } else if has_personal_key {
            Transcription::PersonalKey
        } else {
            Transcription::Unavailable
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub connected: bool,
    pub server_url: String,
    pub app_url: String,
    pub email: String,
    pub name: String,
    pub organization: crate::settings::Organization,
    pub transcription: Transcription,
    pub speaker_separation: bool,
    pub live_transcript: bool,
    pub end_to_end: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineEvent {
    pub key: String,
    pub speaker: String,
    pub text: String,
    pub seen_at: i64,
    pub source: Source,
}

#[derive(Clone, Debug, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StatusEvent {
    pub recording: bool,
    pub stopping: bool,
    pub paused: bool,
    pub paused_at: Option<i64>,
    pub paused_total_ms: i64,
    pub session: Option<String>,
    pub title: String,
    pub started_at: Option<i64>,
    pub meeting_url: Option<String>,
    pub meeting_id: Option<String>,
    pub pending: usize,
    pub sent: usize,
    pub transcribing: usize,
    pub system_audio: bool,
    pub warning: Option<String>,
    pub microphone_notice: Option<String>,
    pub hearing: Option<crate::hearing::Warning>,
    pub error: Option<String>,
    pub offline: bool,
    pub finishing: usize,
    pub sealed: bool,
}

impl StatusEvent {
    pub fn elapsed_ms(&self, now: i64) -> i64 {
        let Some(started_at) = self.started_at else { return 0 };
        let paused_now = self.paused_at.map(|at| now - at).unwrap_or(0);
        (now - started_at - self.paused_total_ms - paused_now).max(0)
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LevelEvent {
    pub mic: f32,
    pub system: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MeetingSignal {
    #[serde(rename_all = "camelCase")]
    Detected { app: String, app_label: String, title: Option<String>, calendar_event_id: Option<String>, url: Option<String>, auto_start: bool },
    #[serde(rename_all = "camelCase")]
    Ended { app: String, app_label: String },
    #[serde(rename_all = "camelCase")]
    EndCancelled { app: String, app_label: String },
    #[serde(rename_all = "camelCase")]
    CallOver { app: String, app_label: String },
    #[serde(rename_all = "camelCase")]
    InactivityWarning { stops_in_secs: u64 },
    InactivityCancelled,
    #[serde(rename_all = "camelCase")]
    Inactive { silent_ms: u64 },
}

#[derive(Clone, Debug)]
pub enum CoreEvent {
    Account(Account),
    Status(StatusEvent),
    Line(LineEvent),
    Level(LevelEvent),
    MicrophoneLevel(f32),
    Meeting(MeetingSignal),
    Notice { title: String, body: String },
    ConnectError(String),
    MeetingsChanged,
}

#[derive(Clone)]
pub struct Events {
    sender: broadcast::Sender<CoreEvent>,
}

impl Default for Events {
    fn default() -> Self {
        Self::new()
    }
}

impl Events {
    pub fn new() -> Self {
        let (sender, _) = broadcast::channel(CHANNEL_SIZE);
        Self { sender }
    }

    pub fn emit(&self, event: CoreEvent) {
        let _ = self.sender.send(event);
    }

    pub fn subscribe(&self) -> broadcast::Receiver<CoreEvent> {
        self.sender.subscribe()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn elapsed_time_skips_the_pauses() {
        let status = StatusEvent { started_at: Some(1_000), paused_total_ms: 2_000, paused_at: Some(9_000), ..StatusEvent::default() };
        assert_eq!(status.elapsed_ms(10_000), 6_000);
        let running = StatusEvent { started_at: Some(1_000), paused_total_ms: 2_000, ..StatusEvent::default() };
        assert_eq!(running.elapsed_ms(10_000), 7_000);
    }

    #[test]
    fn meeting_signals_travel_as_tagged_json() {
        let signal = MeetingSignal::Detected { app: "zoom".to_string(), app_label: "Zoom".to_string(), title: Some("Daily".to_string()), calendar_event_id: None, url: None, auto_start: false };
        let text = serde_json::to_string(&signal).unwrap();
        assert_eq!(text, r#"{"kind":"detected","app":"zoom","appLabel":"Zoom","title":"Daily","calendarEventId":null,"url":null,"autoStart":false}"#);
        assert_eq!(serde_json::to_string(&MeetingSignal::InactivityWarning { stops_in_secs: 60 }).unwrap(), r#"{"kind":"inactivityWarning","stopsInSecs":60}"#);
        assert_eq!(serde_json::to_string(&MeetingSignal::InactivityCancelled).unwrap(), r#"{"kind":"inactivityCancelled"}"#);
        assert_eq!(serde_json::to_string(&MeetingSignal::EndCancelled { app: "zoom".into(), app_label: "Zoom".into() }).unwrap(), r#"{"kind":"endCancelled","app":"zoom","appLabel":"Zoom"}"#);
        assert_eq!(serde_json::to_string(&MeetingSignal::CallOver { app: "zoom".into(), app_label: "Zoom".into() }).unwrap(), r#"{"kind":"callOver","app":"zoom","appLabel":"Zoom"}"#);
        let back: MeetingSignal = serde_json::from_str(r#"{"kind":"inactive","silentMs":900000}"#).unwrap();
        assert_eq!(back, MeetingSignal::Inactive { silent_ms: 900_000 });
    }

    #[test]
    fn the_server_wins_and_the_personal_key_is_the_fallback() {
        assert_eq!(Transcription::choose(true, true), Transcription::Server);
        assert_eq!(Transcription::choose(true, false), Transcription::Server);
        assert_eq!(Transcription::choose(false, true), Transcription::PersonalKey);
        assert_eq!(Transcription::choose(false, false), Transcription::Unavailable);
        assert_eq!(serde_json::to_string(&Transcription::PersonalKey).unwrap(), r#""personalKey""#);
    }

    #[test]
    fn every_subscriber_sees_each_event() {
        let events = Events::new();
        let mut first = events.subscribe();
        let mut second = events.subscribe();
        events.emit(CoreEvent::Meeting(MeetingSignal::Ended { app: "chrome".to_string(), app_label: "Google Chrome".to_string() }));
        assert!(matches!(first.try_recv(), Ok(CoreEvent::Meeting(MeetingSignal::Ended { .. }))));
        assert!(matches!(second.try_recv(), Ok(CoreEvent::Meeting(MeetingSignal::Ended { .. }))));
    }
}
