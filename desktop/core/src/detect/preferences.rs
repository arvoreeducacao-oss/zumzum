use super::inactivity::{InactivityConfig, DEFAULT_STOP_MINUTES, DEFAULT_WARNING_SECONDS};
use super::rules::RulesConfig;
use serde::Deserialize;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CapturePreferences {
    pub meeting_detection_notify: bool,
    pub muted_apps: Vec<String>,
    pub auto_start: bool,
    pub inactivity_stop_minutes: u32,
    pub inactivity_warning_seconds: u32,
    pub consent_message: Option<String>,
    pub agenda_reminder: bool,
}

impl Default for CapturePreferences {
    fn default() -> Self {
        Self {
            meeting_detection_notify: true,
            muted_apps: Vec::new(),
            auto_start: false,
            inactivity_stop_minutes: DEFAULT_STOP_MINUTES,
            inactivity_warning_seconds: DEFAULT_WARNING_SECONDS,
            consent_message: None,
            agenda_reminder: true,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Preferences {
    pub capture: CapturePreferences,
}

impl Preferences {
    pub fn rules(&self) -> RulesConfig {
        RulesConfig { enabled: self.capture.meeting_detection_notify || self.capture.auto_start, muted_apps: self.capture.muted_apps.iter().cloned().collect() }
    }

    pub fn inactivity(&self) -> InactivityConfig {
        InactivityConfig { stop_after_minutes: self.capture.inactivity_stop_minutes, warning_seconds: self.capture.inactivity_warning_seconds }
    }
}

pub const PREFERENCES_PATH: &str = "/api/app/preferences";

pub fn parse(body: &[u8]) -> serde_json::Result<Preferences> {
    serde_json::from_slice(body)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MuteApps<'a> {
    pub muted_apps: &'a [String],
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_fields_fall_back_to_the_defaults() {
        let parsed = parse(br#"{"capture":{"mutedApps":["slack"]}}"#).unwrap();
        assert!(parsed.capture.meeting_detection_notify);
        assert!(!parsed.capture.auto_start);
        assert_eq!(parsed.capture.inactivity_stop_minutes, DEFAULT_STOP_MINUTES);
        assert!(parsed.capture.agenda_reminder);
        assert!(parsed.rules().muted_apps.contains("slack"));
        assert_eq!(parse(b"{}").unwrap(), Preferences::default());
    }

    #[test]
    fn the_server_contract_is_read_in_full() {
        let raw = br#"{"capture":{"meetingDetectionNotify":false,"mutedApps":["zoom"],"autoStart":true,"inactivityStopMinutes":0,"inactivityWarningSeconds":30,"consentMessage":"Oi!","consentAutoPostMeet":false}}"#;
        let parsed = parse(raw).unwrap();
        assert_eq!(parsed.inactivity(), InactivityConfig { stop_after_minutes: 0, warning_seconds: 30 });
        assert!(parsed.rules().enabled, "auto start still needs detection");
        assert_eq!(parsed.capture.consent_message.as_deref(), Some("Oi!"));
        let silent = parse(br#"{"capture":{"meetingDetectionNotify":false,"agendaReminder":false}}"#).unwrap();
        assert!(!silent.capture.agenda_reminder);
        assert!(!silent.rules().enabled);
    }

    #[test]
    fn muting_an_app_sends_only_that_field() {
        let apps = vec!["zoom".to_string()];
        assert_eq!(serde_json::to_string(&MuteApps { muted_apps: &apps }).unwrap(), r#"{"mutedApps":["zoom"]}"#);
    }
}
