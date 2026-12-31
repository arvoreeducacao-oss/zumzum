use crate::build_identity::APP_ID;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

const APP_FOLDER: &str = "aveia-desktop";
const KEYRING_TOKEN: &str = "device-token";
const KEYRING_ELEVENLABS_KEY: &str = "elevenlabs-api-key";
const KEYRING_E2E_IDENTITY: &str = "e2e-identity";
const KEYRING_LOCAL_INDEX_KEY: &str = "local-index-key";
const KEYRING_APP_ELEVENLABS_KEY: &str = "app-elevenlabs-key";
const KEYRING_APP_GATEWAY_KEY: &str = "app-gateway-key";
pub const DEFAULT_ELEVENLABS_MODEL: &str = "scribe_v3";
const REPLACED_ELEVENLABS_MODEL: &str = "scribe_v2";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Organization {
    pub name: String,
    pub email_example: String,
}

impl Default for Organization {
    fn default() -> Self {
        Self { name: "empresa".to_string(), email_example: "nome@exemplo.com".to_string() }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub server_url: String,
    pub app_url: String,
    pub email: String,
    pub name: String,
    pub organization: Organization,
    pub elevenlabs_model: String,
    pub separate_speakers: bool,
    pub language: String,
    pub capture_system: bool,
    pub open_at_login: Option<bool>,
    pub show_pill: bool,
    pub menu_bar_meeting: bool,
    pub play_sounds: bool,
    pub notify: bool,
    pub server_transcription: bool,
    pub speaker_separation: bool,
    pub live_transcript: bool,
    pub end_to_end: bool,
    pub microphone: Option<crate::audio::microphone::Microphone>,
    pub dictation: bool,
    pub dictation_hotkey: String,
    pub command_mode: bool,
    pub dictation_bar: bool,
    pub dictation_bar_dock: BarDock,
    pub dictation_mic_hold_secs: u32,
    pub dictation_learn: bool,
    pub dictation_sounds: Option<bool>,
    pub agenda_invite_dismissed: bool,
}

impl Settings {
    pub fn dictation_sounds_on(&self) -> bool {
        self.dictation_sounds.unwrap_or(self.play_sounds)
    }
}

pub const MIC_HOLD_CHOICES: [u32; 4] = [0, 10, 60, 900];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BarDock {
    #[default]
    Bottom,
    Left,
    Right,
}

impl<'de> Deserialize<'de> for BarDock {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        Ok(match String::deserialize(deserializer)?.as_str() {
            "left" => BarDock::Left,
            "right" => BarDock::Right,
            _ => BarDock::Bottom,
        })
    }
}

impl BarDock {
    pub fn key(self) -> &'static str {
        match self {
            BarDock::Bottom => "bottom",
            BarDock::Left => "left",
            BarDock::Right => "right",
        }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            server_url: String::new(),
            app_url: String::new(),
            email: String::new(),
            name: String::new(),
            organization: Organization::default(),
            elevenlabs_model: DEFAULT_ELEVENLABS_MODEL.to_string(),
            separate_speakers: true,
            language: "pt".to_string(),
            capture_system: true,
            open_at_login: None,
            show_pill: true,
            menu_bar_meeting: true,
            play_sounds: true,
            notify: true,
            server_transcription: false,
            speaker_separation: false,
            live_transcript: true,
            end_to_end: false,
            microphone: None,
            dictation: true,
            dictation_hotkey: String::new(),
            command_mode: true,
            dictation_bar: true,
            dictation_bar_dock: BarDock::Bottom,
            dictation_mic_hold_secs: 0,
            dictation_learn: true,
            dictation_sounds: None,
            agenda_invite_dismissed: false,
        }
    }
}

impl Settings {
    pub fn parse(text: &str) -> Self {
        let mut settings: Settings = serde_json::from_str(text).unwrap_or_default();
        if settings.elevenlabs_model.trim().is_empty() || settings.elevenlabs_model.trim() == REPLACED_ELEVENLABS_MODEL {
            settings.elevenlabs_model = DEFAULT_ELEVENLABS_MODEL.to_string();
        }
        settings
    }
}

pub fn profile() -> Option<String> {
    let raw = std::env::var("AVEIA_PERFIL").ok()?;
    let clean: String = raw.chars().filter(|c| c.is_ascii_alphanumeric()).take(32).collect();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

pub fn profile_override(name: &str) -> Option<String> {
    profile()?;
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

fn folder_name() -> String {
    match profile() {
        Some(profile) => format!("{APP_FOLDER}-{profile}"),
        None => APP_FOLDER.to_string(),
    }
}

fn keyring_service() -> String {
    match profile() {
        Some(profile) => format!("{APP_ID}.{profile}"),
        None => APP_ID.to_string(),
    }
}

pub fn config_dir() -> Result<PathBuf> {
    let base = dirs::config_dir().context("sem pasta de configuração no sistema")?;
    let dir = base.join(folder_name());
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn data_dir() -> Result<PathBuf> {
    let base = dirs::data_dir().context("sem pasta de dados no sistema")?;
    let dir = base.join(folder_name());
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn settings_path() -> Result<PathBuf> {
    Ok(config_dir()?.join("settings.json"))
}

pub fn load() -> Settings {
    let Ok(path) = settings_path() else { return Settings::default() };
    let Ok(text) = fs::read_to_string(path) else { return Settings::default() };
    Settings::parse(&text)
}

pub fn save(settings: &Settings) -> Result<()> {
    let path = settings_path()?;
    let text = serde_json::to_string_pretty(settings)?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, text)?;
    fs::rename(temporary, path)?;
    Ok(())
}

fn entry(name: &str) -> Result<keyring::Entry> {
    Ok(keyring::Entry::new(&keyring_service(), name)?)
}

#[cfg(target_os = "macos")]
fn owned_entry(name: &str) -> Result<keyring::Entry> {
    Ok(keyring::Entry::new(&format!("{}.app", keyring_service()), name)?)
}

#[cfg(not(target_os = "macos"))]
fn owned_entry(name: &str) -> Result<keyring::Entry> {
    entry(name)
}

fn secrets_read() -> &'static std::sync::Mutex<std::collections::HashMap<String, Option<String>>> {
    static READ: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, Option<String>>>> = std::sync::OnceLock::new();
    READ.get_or_init(Default::default)
}

fn stored(item: Result<keyring::Entry>) -> Option<String> {
    item.ok()?.get_password().ok().filter(|value| !value.is_empty())
}

fn load_secret(name: &str) -> Option<String> {
    if let Some(value) = stored(owned_entry(name)) {
        return Some(value);
    }
    if !cfg!(target_os = "macos") {
        return None;
    }
    let legacy = stored(entry(name))?;
    if let Ok(owned) = owned_entry(name) {
        let _ = owned.set_password(&legacy);
    }
    Some(legacy)
}

fn read_secret(name: &str) -> Option<String> {
    let mut read = secrets_read().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(value) = read.get(name) {
        return value.clone();
    }
    let value = load_secret(name);
    read.insert(name.to_string(), value.clone());
    value
}

fn write_secret(name: &str, value: &str) -> Result<()> {
    let item = owned_entry(name)?;
    if value.is_empty() {
        let _ = item.delete_credential();
        if cfg!(target_os = "macos") {
            if let Ok(legacy) = entry(name) {
                let _ = legacy.delete_credential();
            }
        }
    } else {
        item.set_password(value)?;
    }
    let mut read = secrets_read().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    read.insert(name.to_string(), (!value.is_empty()).then(|| value.to_string()));
    Ok(())
}

pub fn e2e_identity() -> Option<zeroize::Zeroizing<String>> {
    load_secret(KEYRING_E2E_IDENTITY).map(zeroize::Zeroizing::new)
}

pub fn set_e2e_identity(value: &str) -> Result<()> {
    owned_entry(KEYRING_E2E_IDENTITY)?.set_password(value)?;
    Ok(())
}

pub fn forget_e2e_identity() -> Result<()> {
    write_secret(KEYRING_E2E_IDENTITY, "")
}

pub fn local_index_key() -> Option<zeroize::Zeroizing<String>> {
    read_secret(KEYRING_LOCAL_INDEX_KEY).map(zeroize::Zeroizing::new)
}

pub fn set_local_index_key(value: &str) -> Result<()> {
    write_secret(KEYRING_LOCAL_INDEX_KEY, value)
}

pub fn device_token() -> Option<String> {
    read_secret(KEYRING_TOKEN)
}

pub fn set_device_token(token: &str) -> Result<()> {
    write_secret(KEYRING_TOKEN, token)
}

pub fn elevenlabs_api_key() -> Option<String> {
    read_secret(KEYRING_ELEVENLABS_KEY)
}

pub fn set_elevenlabs_api_key(key: &str) -> Result<()> {
    write_secret(KEYRING_ELEVENLABS_KEY, key)
}

fn app_key_name(provider: crate::app_keys::Provider) -> &'static str {
    match provider {
        crate::app_keys::Provider::ElevenLabs => KEYRING_APP_ELEVENLABS_KEY,
        crate::app_keys::Provider::Gateway => KEYRING_APP_GATEWAY_KEY,
    }
}

pub fn app_key(provider: crate::app_keys::Provider) -> Option<zeroize::Zeroizing<String>> {
    read_secret(app_key_name(provider)).map(zeroize::Zeroizing::new)
}

pub fn set_app_key(provider: crate::app_keys::Provider, key: &str) -> Result<()> {
    let name = app_key_name(provider);
    keep_secret(name, key, || write_secret(name, key));
    Ok(())
}

fn keep_secret(name: &str, value: &str, write: impl FnOnce() -> Result<()>) {
    static WARNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if let Err(error) = write() {
        if !WARNED.swap(true, std::sync::atomic::Ordering::Relaxed) {
            log::warn!("the keychain did not keep an app key, so it stays in memory until the app closes: {error}");
        }
        let mut read = secrets_read().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        read.insert(name.to_string(), (!value.is_empty()).then(|| value.to_string()));
    }
}

pub fn forget_app_keys() {
    for provider in [crate::app_keys::Provider::ElevenLabs, crate::app_keys::Provider::Gateway] {
        let name = app_key_name(provider);
        if let Err(error) = write_secret(name, "") {
            log::warn!("could not remove an app key from the keychain: {error}");
            secrets_read().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(name.to_string(), None);
        }
    }
}

pub fn normalize_server_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let parsed = url::Url::parse(trimmed).ok()?;
    let host = parsed.host_str()?;
    let local = host == "localhost" || host == "127.0.0.1";
    if parsed.scheme() != "https" && !(parsed.scheme() == "http" && local) {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let mut origin = format!("{}://{}", parsed.scheme(), host);
    if let Some(port) = parsed.port() {
        origin.push_str(&format!(":{port}"));
    }
    Some(origin)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_app_key_the_keychain_refuses_is_still_used_from_memory() {
        let name = "test-locked-keychain-key";
        keep_secret(name, "chave-da-memoria", || anyhow::bail!("Cannot create an item in a locked collection"));
        assert_eq!(read_secret(name).as_deref(), Some("chave-da-memoria"));
        keep_secret(name, "", || anyhow::bail!("Cannot create an item in a locked collection"));
        assert_eq!(read_secret(name), None);
    }

    #[test]
    fn only_https_or_local_http_servers_are_accepted() {
        assert_eq!(normalize_server_url("https://aveia.exemplo.com/conectar-app"), Some("https://aveia.exemplo.com".to_string()));
        assert_eq!(normalize_server_url(" https://aveia.exemplo.com/ "), Some("https://aveia.exemplo.com".to_string()));
        assert_eq!(normalize_server_url("http://localhost:3210"), Some("http://localhost:3210".to_string()));
        assert_eq!(normalize_server_url("http://aveia.exemplo.com"), None);
        assert_eq!(normalize_server_url("https://user:pw@aveia.exemplo.com"), None);
        assert_eq!(normalize_server_url("aveia.exemplo.com"), None);
    }

    #[test]
    fn settings_written_by_the_tauri_app_keep_the_account() {
        let old = r#"{
          "serverUrl": "https://aveia.exemplo.com",
          "appUrl": "https://app.aveia.exemplo.com",
          "email": "pessoa@exemplo.com",
          "name": "Pessoa",
          "transcriber": "local",
          "localModel": "large-v3-turbo-q5_0",
          "remoteBaseUrl": "https://api.openai.com/v1",
          "remoteModel": "gpt-4o-mini-transcribe",
          "elevenlabsModel": "scribe_v2",
          "separateSpeakers": false,
          "language": "en",
          "captureSystem": false
        }"#;
        let settings = Settings::parse(old);
        assert_eq!(settings.server_url, "https://aveia.exemplo.com");
        assert_eq!(settings.app_url, "https://app.aveia.exemplo.com");
        assert_eq!(settings.email, "pessoa@exemplo.com");
        assert_eq!(settings.language, "en");
        assert_eq!(settings.elevenlabs_model, DEFAULT_ELEVENLABS_MODEL);
        assert!(!settings.separate_speakers);
        assert!(!settings.capture_system);
        assert_eq!(settings.open_at_login, None);
        assert!(settings.show_pill);
        assert!(settings.menu_bar_meeting);
        assert!(!settings.server_transcription);
        assert!(settings.live_transcript);
        assert!(settings.dictation);
        assert!(settings.command_mode);
        assert!(settings.dictation_bar);
        assert_eq!(settings.dictation_bar_dock, BarDock::Bottom);
        assert_eq!(settings.dictation_mic_hold_secs, 0);
        assert!(settings.dictation_learn);
        assert!(settings.dictation_sounds_on());
        let silent = Settings { play_sounds: false, ..Settings::default() };
        assert!(!silent.dictation_sounds_on());
        assert!(Settings { dictation_sounds: Some(true), ..silent }.dictation_sounds_on());
        assert_eq!(settings.dictation_hotkey, "");
    }

    #[test]
    fn the_dictation_bar_remembers_its_edge() {
        assert_eq!(Settings::parse(r#"{"dictationBarDock":"right"}"#).dictation_bar_dock, BarDock::Right);
        let unknown = Settings::parse(r#"{"serverUrl":"https://a.exemplo.com","dictationBarDock":"top"}"#);
        assert_eq!(unknown.dictation_bar_dock, BarDock::Bottom);
        assert_eq!(unknown.server_url, "https://a.exemplo.com");
        let text = serde_json::to_string(&Settings { dictation_bar_dock: BarDock::Left, ..Settings::default() }).unwrap();
        assert!(text.contains(r#""dictationBarDock":"left""#));
    }

    #[test]
    fn the_chosen_microphone_is_kept_in_the_local_settings() {
        assert_eq!(Settings::parse(r#"{"serverUrl":"https://a.exemplo.com"}"#).microphone, None);
        let chosen = Settings { microphone: Some(crate::audio::microphone::Microphone { id: "alsa_input.usb".into(), label: "Headset USB".into() }), ..Settings::default() };
        let text = serde_json::to_string(&chosen).unwrap();
        assert!(text.contains(r#""microphone":{"id":"alsa_input.usb","label":"Headset USB"}"#));
        assert_eq!(Settings::parse(&text), chosen);
    }

    #[test]
    fn without_a_profile_the_tauri_folder_and_keyring_are_used() {
        if std::env::var_os("AVEIA_PERFIL").is_none() {
            assert_eq!(folder_name(), "aveia-desktop");
            assert_eq!(keyring_service(), APP_ID);
            assert_eq!(profile_override("PATH"), None);
        }
    }

    #[test]
    fn a_remote_transcriber_setting_does_not_reset_the_file() {
        let settings = Settings::parse(r#"{"serverUrl":"https://a.exemplo.com","transcriber":"remote","elevenlabsModel":""}"#);
        assert_eq!(settings.server_url, "https://a.exemplo.com");
        assert_eq!(settings.elevenlabs_model, DEFAULT_ELEVENLABS_MODEL);
    }
}
