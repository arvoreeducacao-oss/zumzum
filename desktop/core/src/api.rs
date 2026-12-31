use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Line {
    pub key: String,
    pub speaker: String,
    pub text: String,
    #[serde(rename = "seenAt")]
    pub seen_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Me {
    pub email: String,
    pub name: String,
    #[serde(default)]
    pub app_url: Option<String>,
    #[serde(default, rename = "serverTranscription", alias = "serverTranscribes")]
    pub server_transcribes: bool,
    #[serde(default)]
    pub speaker_separation: bool,
    #[serde(default = "live_transcript_when_unsaid")]
    pub live_transcript: bool,
    #[serde(default)]
    pub end_to_end: bool,
    #[serde(default)]
    pub organization: crate::settings::Organization,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgendaItem {
    pub id: String,
    pub title: String,
    pub starts_at: String,
    pub ends_at: String,
    #[serde(default)]
    pub join_url: String,
    #[serde(default)]
    pub join_kind: String,
    #[serde(default)]
    pub others: u32,
    #[serde(default)]
    pub moment: String,
    #[serde(default = "reminds_when_unsaid")]
    pub remind: bool,
    #[serde(default)]
    pub face: Option<Face>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FacePerson {
    #[serde(default)]
    pub initials: String,
    #[serde(default)]
    pub photo_url: Option<String>,
    #[serde(default)]
    pub tone: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Face {
    #[serde(default)]
    pub people: Vec<FacePerson>,
    #[serde(default)]
    pub rest: u32,
}

fn reminds_when_unsaid() -> bool {
    true
}

fn live_transcript_when_unsaid() -> bool {
    true
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Brief {
    #[serde(default)]
    pub attendee_count: u32,
    #[serde(default)]
    pub last: Option<BriefLast>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Briefs {
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub briefs: std::collections::HashMap<String, Brief>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarMe {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub initials: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub is_admin: bool,
    #[serde(default)]
    pub can_see_usage: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarFolder {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub meeting_count: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sidebar {
    #[serde(default)]
    pub me: SidebarMe,
    #[serde(default)]
    pub mine_count: i64,
    #[serde(default)]
    pub shared_count: i64,
    #[serde(default)]
    pub open_tasks: i64,
    #[serde(default)]
    pub folders: Vec<SidebarFolder>,
    #[serde(default)]
    pub featured_folder_ids: Vec<String>,
    #[serde(default)]
    pub personal_folders: Vec<SidebarFolder>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Feed {
    #[serde(default)]
    pub heading: String,
    #[serde(default)]
    pub week_summary: Option<String>,
    #[serde(default)]
    pub meetings: Vec<MeetingSummary>,
    #[serde(default)]
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FeedQuery {
    pub view: String,
    pub folder_id: String,
    pub personal_folder_id: String,
    pub search: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub meeting: MeetingSummary,
    #[serde(default)]
    pub snippet: String,
    #[serde(default)]
    pub speaker: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchGroup {
    #[serde(rename = "match")]
    pub matched_in: String,
    pub label: String,
    #[serde(default)]
    pub results: Vec<SearchHit>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Search {
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub total: usize,
    #[serde(default)]
    pub limited: bool,
    #[serde(default)]
    pub groups: Vec<SearchGroup>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefLast {
    pub id: String,
    pub title: String,
    pub started_at: String,
    #[serde(default, alias = "attendeeCount")]
    pub people_count: u32,
    #[serde(default)]
    pub summary: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Agenda {
    pub state: String,
    #[serde(default)]
    pub google_email: Option<String>,
    #[serde(default)]
    pub items: Vec<AgendaItem>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingSummary {
    pub id: String,
    pub title: String,
    pub started_at: String,
    #[serde(default)]
    pub duration_seconds: i64,
    #[serde(default)]
    pub owner: String,
    #[serde(default)]
    pub mine: bool,
    #[serde(default)]
    pub recorded: bool,
    #[serde(default)]
    pub can_share: bool,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub visibility: String,
    #[serde(default)]
    pub folder_name: Option<String>,
    #[serde(default)]
    pub shared_with_label: Option<String>,
    #[serde(default)]
    pub subtitle: Option<String>,
    #[serde(default)]
    pub chip: Option<MeetingChip>,
    #[serde(default)]
    pub thermometer: Option<MeetingThermometer>,
    #[serde(default)]
    pub day_key: Option<String>,
    #[serde(default)]
    pub day_label: Option<String>,
    #[serde(default)]
    pub clock: Option<String>,
    #[serde(default)]
    pub duration_label: Option<String>,
    #[serde(default)]
    pub face: Option<Face>,
    #[serde(default)]
    pub people_line: Option<String>,
    #[serde(default)]
    pub access_header: Option<AccessHeader>,
    #[serde(default)]
    pub sealed: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessHeader {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub face: Option<Face>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingChip {
    pub label: String,
    #[serde(default)]
    pub tone: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct MeetingThermometer {
    #[serde(default)]
    pub level: String,
    #[serde(default)]
    pub label: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingPage {
    pub meetings: Vec<MeetingSummary>,
    #[serde(default)]
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingNote {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub url: String,
    pub started_at: String,
    #[serde(default)]
    pub ended_at: Option<String>,
    #[serde(default)]
    pub duration_seconds: i64,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub owner: String,
    #[serde(default)]
    pub mine: bool,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub markdown: String,
    #[serde(default)]
    pub transcript_available: bool,
}

#[derive(Clone, Debug, Deserialize)]
struct SessionEntry {
    url: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchAnswer {
    pub recording: bool,
    pub started_at: Option<i64>,
    #[serde(default)]
    pub meeting_started_at: Option<i64>,
    pub url: Option<String>,
    #[serde(default)]
    pub meeting_id: Option<String>,
    #[serde(default)]
    pub audio_follows: bool,
    #[serde(default)]
    pub sealed: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StopReason {
    #[default]
    Asked,
    Silence,
}

impl StopReason {
    fn key(self) -> &'static str {
        match self {
            StopReason::Asked => "stopped",
            StopReason::Silence => "inactivity",
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct AudioDoneAnswer {
    #[serde(default)]
    pub summarizing: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ChunkAnswer {
    pub status: String,
    #[serde(skip)]
    pub superseded: bool,
    #[serde(default)]
    pub duplicate: bool,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub lines: Vec<ChunkLine>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ChunkLine {
    pub key: String,
    #[serde(default)]
    pub speaker: String,
    #[serde(default)]
    pub text: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct CallAudioAnswer {
    #[serde(default)]
    pub replaced: usize,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ScreenshotAnswer {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub duplicate: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Dictation {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub raw: String,
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub words: u32,
}

#[derive(Clone, Debug)]
pub enum Heard {
    Audio(Vec<u8>),
    Text(String),
}

#[derive(Deserialize)]
struct DictationPreferencesAnswer {
    dictation: DictationPreferencesBody,
}

#[derive(Deserialize)]
struct DictationPreferencesBody {
    #[serde(default)]
    dictionary: Vec<String>,
}

pub fn dictation_error(status: u16, code: &str) -> DictationError {
    match (status, code) {
        (_, "no-speech") => DictationError::NoSpeech,
        (_, "no-transcriber") => DictationError::NoTranscriber,
        (_, "no-key") => DictationError::CommandUnavailable,
        (_, "command-failed") => DictationError::CommandFailed,
        (_, "transcription-failed") => DictationError::Failed("transcription-failed".to_string()),
        (401, _) => DictationError::Unauthorized,
        (413, _) => DictationError::TooBig,
        (status, _) if status >= 500 || status == 408 || status == 429 => DictationError::Offline(format!("http {status}")),
        (status, code) => DictationError::Failed(format!("http {status} {code}")),
    }
}

pub struct DictationRequest {
    pub heard: Heard,
    pub mode: crate::dictation::Mode,
    pub selection: Option<String>,
    pub app: Option<String>,
    pub ms: i64,
}

#[derive(Debug, PartialEq)]
pub enum DictationError {
    NoSpeech,
    Unauthorized,
    TooBig,
    NoTranscriber,
    CommandUnavailable,
    CommandFailed,
    Offline(String),
    Failed(String),
}

impl std::fmt::Display for DictationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DictationError::NoSpeech => write!(f, "Não ouvi nada"),
            DictationError::Unauthorized => write!(f, "Conecte o app de novo"),
            DictationError::TooBig => write!(f, "Ditado longo demais"),
            DictationError::NoTranscriber => write!(f, "O servidor não transcreve ditado"),
            DictationError::CommandUnavailable => write!(f, "O modo comando está desligado no servidor"),
            DictationError::CommandFailed => write!(f, "Não consegui aplicar o comando"),
            DictationError::Offline(_) => write!(f, "Sem conexão, tente de novo"),
            DictationError::Failed(_) => write!(f, "Não consegui transcrever"),
        }
    }
}

impl std::error::Error for DictationError {}

const CHUNK_TIMEOUT_SECS: u64 = 120;
const DICTATION_TIMEOUT_SECS: u64 = 90;
pub const DICTATION_MAX_BYTES: usize = 25 * 1024 * 1024;
pub const DICTATION_SELECTION_MAX_CHARS: usize = 20_000;
const CALL_AUDIO_TIMEOUT_SECS: u64 = 20 * 60;
pub const CHUNK_MAX_BYTES: usize = 12 * 1024 * 1024;
pub const CALL_AUDIO_MAX_BYTES: u64 = 96 * 1024 * 1024;
const SCREENSHOT_TIMEOUT_SECS: u64 = 60;
pub const SCREENSHOT_MAX_BYTES: usize = 8 * 1024 * 1024;

fn is_meeting_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn is_calendar_event_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 1024 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MeetingOrigin {
    pub continue_meeting_id: Option<String>,
    pub calendar_event_id: Option<String>,
}

fn is_aveia_refusal(body: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(body).ok().is_some_and(|value| value.get("error").is_some_and(serde_json::Value::is_string))
}

pub(crate) fn classify_refusal(status: u16, body: &str) -> SendError {
    let detail: String = body.chars().take(200).collect();
    if status >= 500 || status == 408 || status == 429 || !is_aveia_refusal(body) {
        return SendError::Offline(format!("http {status}"));
    }
    if status == 401 {
        return SendError::Unauthorized;
    }
    SendError::Rejected(format!("http {status} {detail}"))
}

async fn answer_of<T: serde::de::DeserializeOwned>(result: reqwest::Result<reqwest::Response>) -> std::result::Result<T, SendError> {
    let response = result.map_err(|error| {
        log::warn!("request did not reach the server: {error}");
        SendError::Offline(error.to_string())
    })?;
    let status = response.status();
    if status.is_success() {
        return response.json::<T>().await.map_err(|error| SendError::Offline(error.to_string()));
    }
    let path = response.url().path().to_string();
    let body = response.text().await.unwrap_or_default();
    let refusal = classify_refusal(status.as_u16(), &body);
    log::warn!("{path} answered http {}: {refusal}", status.as_u16());
    Err(refusal)
}

#[derive(Debug)]
pub enum SendError {
    Unauthorized,
    Rejected(String),
    Offline(String),
}

impl std::fmt::Display for SendError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SendError::Unauthorized => write!(f, "token recusado pelo servidor"),
            SendError::Rejected(detail) => write!(f, "servidor recusou o lote: {detail}"),
            SendError::Offline(detail) => write!(f, "sem conexão com o servidor: {detail}"),
        }
    }
}

impl std::error::Error for SendError {}

#[derive(Clone)]
pub struct AveiaClient {
    base: String,
    token: String,
    http: reqwest::Client,
}

#[derive(Serialize)]
struct BatchBody<'a> {
    session: &'a str,
    captions: bool,
    #[serde(rename = "inCall")]
    in_call: bool,
    lines: &'a [Line],
    #[serde(rename = "sentAt")]
    sent_at: i64,
    command: &'a str,
    title: &'a str,
    tab: u32,
    id: u64,
    #[serde(rename = "replaceCall")]
    replace_call: bool,
    #[serde(rename = "audioFollows")]
    audio_follows: bool,
    #[serde(rename = "continueMeetingId", skip_serializing_if = "Option::is_none")]
    continue_meeting_id: Option<&'a str>,
    #[serde(rename = "calendarEventId", skip_serializing_if = "Option::is_none")]
    calendar_event_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    e2e: Option<&'a serde_json::Value>,
    #[serde(rename = "recordedAt", skip_serializing_if = "Option::is_none")]
    recorded_at: Option<i64>,
}

impl AveiaClient {
    pub fn new(base: &str, token: &str) -> Result<Self> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .pool_idle_timeout(Duration::from_secs(300))
            .tcp_keepalive(Duration::from_secs(30))
            .user_agent(format!("aveia-desktop/{}", env!("CARGO_PKG_VERSION")))
            .build()?;
        Ok(Self { base: base.trim_end_matches('/').to_string(), token: token.to_string(), http })
    }

    pub async fn me(&self) -> Result<Me> {
        let response = self
            .http
            .get(format!("{}/api/app/me", self.base))
            .bearer_auth(&self.token)
            .send()
            .await
            .context("não consegui falar com o servidor")?;
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            let body = response.text().await.unwrap_or_default();
            let code = serde_json::from_str::<serde_json::Value>(&body).ok().and_then(|value| value["error"].as_str().map(str::to_string)).unwrap_or_default();
            return Err(crate::library::ApiError { status: 401, code, message: "o servidor não aceitou esse token".to_string() }.into());
        }
        if !response.status().is_success() {
            return Err(anyhow!("o servidor respondeu {}", response.status()));
        }
        response.json::<Me>().await.context("resposta inesperada do servidor")
    }

    async fn get_optional(&self, path: &str) -> Result<Option<Vec<u8>>> {
        let response = self.http.get(format!("{}{path}", self.base)).bearer_auth(&self.token).timeout(Duration::from_secs(10)).send().await.context("não consegui falar com o servidor")?;
        match response.status() {
            reqwest::StatusCode::NOT_FOUND => Ok(None),
            status if status.is_success() => Ok(Some(response.bytes().await?.to_vec())),
            status => Err(anyhow!("o servidor respondeu {status} em {path}")),
        }
    }

    pub async fn capture_preferences(&self) -> Result<Option<crate::detect::preferences::Preferences>> {
        let Some(body) = self.get_optional(crate::detect::preferences::PREFERENCES_PATH).await? else { return Ok(None) };
        Ok(Some(crate::detect::preferences::parse(&body).context("preferências inesperadas do servidor")?))
    }

    pub async fn mute_apps(&self, muted_apps: &[String]) -> Result<()> {
        let response = self
            .http
            .post(format!("{}{}", self.base, crate::detect::preferences::PREFERENCES_PATH))
            .bearer_auth(&self.token)
            .json(&crate::detect::preferences::MuteApps { muted_apps })
            .send()
            .await
            .context("não consegui falar com o servidor")?;
        if !response.status().is_success() {
            return Err(anyhow!("o servidor respondeu {} ao silenciar o app", response.status()));
        }
        Ok(())
    }

    pub async fn today_agenda(&self) -> Result<Vec<crate::detect::calendar::AgendaItem>> {
        let Some(body) = self.get_optional(crate::detect::calendar::AGENDA_PATH).await? else { return Ok(Vec::new()) };
        crate::detect::calendar::parse(&body).context("agenda inesperada do servidor")
    }

    async fn get_json<T: serde::de::DeserializeOwned>(&self, path: &str, query: &[(&str, String)]) -> Result<T> {
        let response = self
            .http
            .get(format!("{}{}", self.base, path))
            .query(query)
            .bearer_auth(&self.token)
            .send()
            .await
            .context("não consegui falar com o servidor")?;
        match response.status() {
            reqwest::StatusCode::UNAUTHORIZED => return Err(anyhow!("o servidor não aceitou esse token")),
            reqwest::StatusCode::NOT_FOUND => return Err(anyhow!("não encontrei isso no servidor (talvez ele ainda não tenha esta versão)")),
            status if !status.is_success() => return Err(anyhow!("o servidor respondeu {status}")),
            _ => {}
        }
        response.json::<T>().await.context("resposta inesperada do servidor")
    }

    pub async fn agenda(&self) -> Result<Agenda> {
        self.get_json("/api/app/agenda", &[("todas", "1".to_string())]).await
    }

    pub async fn agenda_day(&self, offset: i32) -> Result<Agenda> {
        self.get_json("/api/app/agenda", &[("dia", offset.to_string())]).await
    }

    pub async fn sidebar(&self) -> Result<Sidebar> {
        self.get_json("/api/app/sidebar", &[]).await
    }

    pub async fn briefs(&self) -> Result<Briefs> {
        self.get_json("/api/app/briefs", &[]).await
    }

    pub async fn feed(&self, wanted: &FeedQuery, limit: usize, cursor: Option<&str>) -> Result<Feed> {
        let mut query = vec![("limit", limit.to_string()), ("view", wanted.view.clone())];
        if !wanted.folder_id.is_empty() {
            query.push(("folderId", wanted.folder_id.clone()));
        }
        if !wanted.personal_folder_id.is_empty() {
            query.push(("personalFolderId", wanted.personal_folder_id.clone()));
        }
        if !wanted.search.is_empty() {
            query.push(("q", wanted.search.clone()));
        }
        if let Some(cursor) = cursor {
            query.push(("cursor", cursor.to_string()));
        }
        self.get_json("/api/app/feed", &query).await
    }

    pub async fn search(&self, query: &str, per_group: usize) -> Result<Search> {
        self.get_json("/api/app/search", &[("q", query.trim().to_string()), ("perGroup", per_group.to_string())]).await
    }

    pub async fn meetings(&self, limit: usize, cursor: Option<&str>) -> Result<MeetingPage> {
        let mut query = vec![("limit", limit.to_string())];
        if let Some(cursor) = cursor {
            query.push(("cursor", cursor.to_string()));
        }
        self.get_json("/api/app/meetings", &query).await
    }

    pub async fn meeting(&self, id: &str) -> Result<MeetingNote> {
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Err(anyhow!("id de reunião inválido"));
        }
        self.get_json(&format!("/api/app/meetings/{id}"), &[]).await
    }

    pub async fn ask(&self, question: &str, history: &[(String, String)], mut on_text: impl FnMut(String) + Send) -> Result<()> {
        let mut response = self
            .http
            .post(format!("{}/api/app/ask", self.base))
            .bearer_auth(&self.token)
            .timeout(Duration::from_secs(180))
            .json(&serde_json::json!({ "question": question, "history": crate::library::ask_history(history) }))
            .send()
            .await
            .context("não consegui falar com o servidor")?;
        if !response.status().is_success() {
            let status = response.status();
            let message = response.json::<serde_json::Value>().await.ok().and_then(|body| body.get("message").and_then(|value| value.as_str()).map(str::to_string));
            return Err(anyhow!(message.unwrap_or_else(|| format!("o servidor respondeu {status}"))));
        }
        let mut pending: Vec<u8> = Vec::new();
        while let Some(chunk) = response.chunk().await.context("a resposta parou no meio")? {
            pending.extend_from_slice(&chunk);
            let valid = match std::str::from_utf8(&pending) {
                Ok(text) => text.len(),
                Err(error) => error.valid_up_to(),
            };
            if valid > 0 {
                let text = String::from_utf8_lossy(&pending[..valid]).into_owned();
                pending.drain(..valid);
                on_text(text);
            }
        }
        if !pending.is_empty() {
            on_text(String::from_utf8_lossy(&pending).into_owned());
        }
        Ok(())
    }

    pub fn base(&self) -> &str {
        &self.base
    }

    pub(crate) fn token(&self) -> &str {
        &self.token
    }

    pub(crate) fn http(&self) -> &reqwest::Client {
        &self.http
    }

    pub async fn session_url(&self) -> Result<String> {
        let response = self
            .http
            .post(format!("{}/api/app/session", self.base))
            .bearer_auth(&self.token)
            .send()
            .await
            .context("não consegui falar com o servidor")?;
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err(anyhow!("o servidor não aceitou esse token"));
        }
        if !response.status().is_success() {
            return Err(anyhow!("o servidor respondeu {}", response.status()));
        }
        Ok(response.json::<SessionEntry>().await.context("resposta inesperada do servidor")?.url)
    }

    pub async fn send(&self, session: &str, command: &str, title: &str, lines: &[Line], sequence: u64, replace_call: bool) -> std::result::Result<BatchAnswer, SendError> {
        self.send_continuing(session, command, title, lines, sequence, replace_call, &MeetingOrigin::default()).await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn send_continuing(&self, session: &str, command: &str, title: &str, lines: &[Line], sequence: u64, replace_call: bool, origin: &MeetingOrigin) -> std::result::Result<BatchAnswer, SendError> {
        let starting = command == "start";
        let continue_meeting_id = origin.continue_meeting_id.as_deref().filter(|id| starting && is_meeting_id(id));
        let calendar_event_id = origin.calendar_event_id.as_deref().filter(|id| starting && continue_meeting_id.is_none() && is_calendar_event_id(id));
        self.post_batch(BatchBody { session, captions: true, in_call: true, lines, sent_at: now_millis(), command, title, tab: 0, id: sequence, replace_call, audio_follows: false, continue_meeting_id, calendar_event_id, e2e: None, recorded_at: None }).await
    }

    pub async fn start_sealed(&self, session: &str, sequence: u64, origin: &MeetingOrigin, e2e: Option<&serde_json::Value>) -> std::result::Result<BatchAnswer, SendError> {
        let continue_meeting_id = origin.continue_meeting_id.as_deref().filter(|id| is_meeting_id(id));
        let calendar_event_id = origin.calendar_event_id.as_deref().filter(|id| continue_meeting_id.is_none() && is_calendar_event_id(id));
        self.post_batch(BatchBody { session, captions: true, in_call: true, lines: &[], sent_at: now_millis(), command: "start", title: "", tab: 0, id: sequence, replace_call: false, audio_follows: false, continue_meeting_id, calendar_event_id, e2e, recorded_at: None }).await
    }

    pub async fn send_kept(&self, session: &str, command: &str, title: &str, sequence: u64, recorded_at: Option<i64>) -> std::result::Result<BatchAnswer, SendError> {
        self.post_batch(BatchBody { session, captions: true, in_call: true, lines: &[], sent_at: now_millis(), command, title, tab: 0, id: sequence, replace_call: false, audio_follows: false, continue_meeting_id: None, calendar_event_id: None, e2e: None, recorded_at }).await
    }

    pub async fn start_sealed_kept(&self, session: &str, sequence: u64, e2e: &serde_json::Value, recorded_at: i64) -> std::result::Result<BatchAnswer, SendError> {
        self.post_batch(BatchBody { session, captions: true, in_call: true, lines: &[], sent_at: now_millis(), command: "start", title: "", tab: 0, id: sequence, replace_call: false, audio_follows: false, continue_meeting_id: None, calendar_event_id: None, e2e: Some(e2e), recorded_at: Some(recorded_at) }).await
    }

    pub async fn stop_with_audio_following(&self, session: &str, title: &str, sequence: u64) -> std::result::Result<BatchAnswer, SendError> {
        self.post_batch(BatchBody { session, captions: true, in_call: true, lines: &[], sent_at: now_millis(), command: "stop", title, tab: 0, id: sequence, replace_call: false, audio_follows: true, continue_meeting_id: None, calendar_event_id: None, e2e: None, recorded_at: None }).await
    }

    async fn post_batch(&self, body: BatchBody<'_>) -> std::result::Result<BatchAnswer, SendError> {
        answer_of(self.http.post(format!("{}/api/app/captions", self.base)).bearer_auth(&self.token).json(&body).send().await).await
    }

    pub async fn audio_done(&self, meeting_id: &str, reason: StopReason) -> std::result::Result<AudioDoneAnswer, SendError> {
        if !is_meeting_id(meeting_id) {
            return Err(SendError::Rejected("id de reunião inválido".to_string()));
        }
        answer_of(self.http.post(format!("{}/api/app/meetings/{meeting_id}/audio-done", self.base)).bearer_auth(&self.token).json(&serde_json::json!({ "reason": reason.key() })).send().await).await
    }

    pub async fn send_chunk(&self, meeting_id: &str, source: &str, at: i64, ms: i64, wav: Vec<u8>) -> std::result::Result<ChunkAnswer, SendError> {
        if !is_meeting_id(meeting_id) {
            return Err(SendError::Rejected("id de reunião inválido".to_string()));
        }
        if wav.is_empty() || wav.len() > CHUNK_MAX_BYTES {
            return Err(SendError::Rejected(format!("trecho com {} bytes", wav.len())));
        }
        let mut query = vec![("source", source.to_string()), ("at", at.to_string())];
        if ms > 0 {
            query.push(("ms", ms.to_string()));
        }
        let request = self
            .http
            .post(format!("{}/api/app/meetings/{meeting_id}/chunk", self.base))
            .query(&query)
            .bearer_auth(&self.token)
            .header(reqwest::header::CONTENT_TYPE, "audio/wav")
            .timeout(Duration::from_secs(CHUNK_TIMEOUT_SECS))
            .body(wav);
        let sent = request.send().await;
        if matches!(&sent, Ok(response) if response.status() == reqwest::StatusCode::CONFLICT) {
            return Ok(ChunkAnswer { status: "superseded".to_string(), superseded: true, duplicate: false, text: None, lines: Vec::new() });
        }
        answer_of(sent).await
    }

    pub async fn warm(&self) {
        let _ = self.http.get(format!("{}/healthz", self.base)).timeout(Duration::from_secs(5)).send().await;
    }

    pub fn open_live(&self, language: &str) -> crate::dictation::Live {
        crate::dictation::Live::open(&self.base, &self.token, language)
    }

    pub async fn learn_words(&self, words: &[String]) -> Result<Vec<String>> {
        let current = self
            .http
            .get(format!("{}/api/app/dictation/preferences", self.base))
            .bearer_auth(&self.token)
            .send()
            .await?
            .error_for_status()?
            .json::<DictationPreferencesAnswer>()
            .await?
            .dictation
            .dictionary;
        let known: std::collections::HashSet<String> = current.iter().map(|word| word.to_lowercase()).collect();
        let fresh: Vec<String> = words.iter().filter(|word| !known.contains(&word.to_lowercase())).cloned().collect();
        if fresh.is_empty() {
            return Ok(fresh);
        }
        let dictionary: Vec<String> = current.into_iter().chain(fresh.iter().cloned()).collect();
        self.http
            .put(format!("{}/api/app/dictation/preferences", self.base))
            .bearer_auth(&self.token)
            .json(&serde_json::json!({ "dictionary": dictionary }))
            .send()
            .await?
            .error_for_status()?;
        Ok(fresh)
    }

    pub async fn dictate(&self, request: DictationRequest) -> std::result::Result<Dictation, DictationError> {
        let mut form = reqwest::multipart::Form::new().text("mode", request.mode.key()).text("ms", request.ms.max(0).to_string());
        match request.heard {
            Heard::Audio(flac) => {
                if flac.is_empty() {
                    return Err(DictationError::NoSpeech);
                }
                if flac.len() > DICTATION_MAX_BYTES {
                    return Err(DictationError::TooBig);
                }
                let audio = reqwest::multipart::Part::bytes(flac).file_name("ditado.flac").mime_str("audio/flac").map_err(|error| DictationError::Failed(error.to_string()))?;
                form = form.part("audio", audio);
            }
            Heard::Text(text) => {
                let text = text.trim();
                if text.is_empty() {
                    return Err(DictationError::NoSpeech);
                }
                form = form.text("text", text.chars().take(DICTATION_SELECTION_MAX_CHARS).collect::<String>());
            }
        }
        if request.mode == crate::dictation::Mode::Command {
            if let Some(selection) = request.selection.filter(|text| !text.is_empty()) {
                form = form.text("selection", selection.chars().take(DICTATION_SELECTION_MAX_CHARS).collect::<String>());
            }
        }
        if let Some(app) = request.app.map(|name| name.trim().chars().take(120).collect::<String>()).filter(|name| !name.is_empty()) {
            form = form.text("app", app);
        }
        let response = self
            .http
            .post(format!("{}/api/app/dictation", self.base))
            .bearer_auth(&self.token)
            .timeout(Duration::from_secs(DICTATION_TIMEOUT_SECS))
            .multipart(form)
            .send()
            .await
            .map_err(|error| DictationError::Offline(error.to_string()))?;
        let status = response.status();
        if status.is_success() {
            return response.json::<Dictation>().await.map_err(|error| DictationError::Failed(error.to_string()));
        }
        let code = response.json::<serde_json::Value>().await.ok().and_then(|body| body.get("error").and_then(|value| value.as_str()).map(str::to_string)).unwrap_or_default();
        Err(dictation_error(status.as_u16(), &code))
    }

    pub async fn send_call_audio(&self, meeting_id: &str, at: i64, audio: Vec<u8>, mime: &str) -> std::result::Result<CallAudioAnswer, SendError> {
        self.send_whole_audio("call-audio", meeting_id, at, audio, mime).await
    }

    pub async fn send_mic_audio(&self, meeting_id: &str, at: i64, audio: Vec<u8>, mime: &str) -> std::result::Result<CallAudioAnswer, SendError> {
        self.send_whole_audio("mic-audio", meeting_id, at, audio, mime).await
    }

    async fn send_whole_audio(&self, route: &str, meeting_id: &str, at: i64, audio: Vec<u8>, mime: &str) -> std::result::Result<CallAudioAnswer, SendError> {
        if !is_meeting_id(meeting_id) {
            return Err(SendError::Rejected("id de reunião inválido".to_string()));
        }
        if audio.is_empty() || audio.len() as u64 > CALL_AUDIO_MAX_BYTES {
            return Err(SendError::Rejected(format!("áudio inteiro com {} bytes", audio.len())));
        }
        let request = self
            .http
            .post(format!("{}/api/app/meetings/{meeting_id}/{route}", self.base))
            .query(&[("at", at.to_string())])
            .bearer_auth(&self.token)
            .header(reqwest::header::CONTENT_TYPE, mime)
            .timeout(Duration::from_secs(CALL_AUDIO_TIMEOUT_SECS))
            .body(audio);
        answer_of(request.send().await).await
    }

    pub async fn send_screenshot(&self, meeting_id: &str, at: i64, image: Vec<u8>, mime: &str, context: &crate::screenshot::Context) -> std::result::Result<ScreenshotAnswer, SendError> {
        if !is_meeting_id(meeting_id) {
            return Err(SendError::Rejected("id de reunião inválido".to_string()));
        }
        if image.is_empty() || image.len() > SCREENSHOT_MAX_BYTES {
            return Err(SendError::Rejected(format!("print com {} bytes", image.len())));
        }
        let request = self
            .http
            .post(format!("{}/api/app/meetings/{meeting_id}/screenshot", self.base))
            .query(&screenshot_query(at, context))
            .bearer_auth(&self.token)
            .header(reqwest::header::CONTENT_TYPE, mime)
            .timeout(Duration::from_secs(SCREENSHOT_TIMEOUT_SECS))
            .body(image);
        answer_of(request.send().await).await
    }
}

fn screenshot_query(at: i64, context: &crate::screenshot::Context) -> Vec<(&'static str, String)> {
    let mut query = vec![("at", at.to_string())];
    if let Some(app) = &context.app {
        query.push(("app", app.clone()));
    }
    if let Some(window) = &context.window {
        query.push(("window", window.clone()));
    }
    query
}

pub fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_agenda_answer_of_the_server_is_read() {
        let raw = r#"{"state":"ready","googleEmail":"p@exemplo.com","items":[{"id":"e1","title":"Daily","startsAt":"2026-10-21T12:00:00.000Z","endsAt":"2026-10-21T12:15:00.000Z","joinUrl":"https://meet.google.com/abc-defg-hij","joinKind":"meet","others":3,"moment":"soon"}]}"#;
        let agenda: Agenda = serde_json::from_str(raw).unwrap();
        assert_eq!(agenda.items[0].join_kind, "meet");
        assert_eq!(agenda.items[0].others, 3);
        assert!(agenda.items[0].remind);
        let empty: Agenda = serde_json::from_str(r#"{"state":"disconnected"}"#).unwrap();
        assert!(empty.items.is_empty());
        let personal = r#"{"state":"ready","items":[{"id":"p","title":"Dentista","startsAt":"2026-10-21T20:00:00.000Z","endsAt":"2026-10-21T21:00:00.000Z","joinUrl":"","joinKind":"","moment":"later","remind":false}]}"#;
        let agenda: Agenda = serde_json::from_str(personal).unwrap();
        assert!(!agenda.items[0].remind);
        assert!(agenda.items[0].join_url.is_empty());
    }

    #[test]
    fn the_sidebar_reads_the_personal_folders_apart_from_the_teams() {
        let raw = r#"{"me":{"isAdmin":false},"folders":[{"id":"t1","name":"Comercial","meetingCount":3}],"personalFolders":[{"id":"p1","name":"Ciclo 2026","meetingCount":4}]}"#;
        let sidebar: Sidebar = serde_json::from_str(raw).unwrap();
        assert_eq!(sidebar.folders[0].id, "t1");
        assert_eq!(sidebar.personal_folders[0].name, "Ciclo 2026");
        assert_eq!(sidebar.personal_folders[0].meeting_count, 4);
        assert!(sidebar.personal_folders[0].color.is_empty());
        let older: Sidebar = serde_json::from_str(r#"{"folders":[]}"#).unwrap();
        assert!(older.personal_folders.is_empty());
    }

    #[test]
    fn the_faces_of_the_feed_and_the_agenda_are_read_and_stay_optional() {
        let raw = r#"{"heading":"Boa tarde, Lia","meetings":[{"id":"m1","title":"Daily","startedAt":"2026-11-28T12:00:00.000Z","face":{"people":[{"initials":"LM","photoUrl":"https://foto.exemplo/lia","tone":"me"},{"initials":"CT","photoUrl":null,"tone":"c2"}],"rest":3}},{"id":"m2","title":"Antiga","startedAt":"2026-11-27T12:00:00.000Z"}]}"#;
        let feed: Feed = serde_json::from_str(raw).unwrap();
        let face = feed.meetings[0].face.as_ref().unwrap();
        assert_eq!(face.rest, 3);
        assert_eq!(face.people[0].photo_url.as_deref(), Some("https://foto.exemplo/lia"));
        assert_eq!(face.people[1].tone, "c2");
        assert!(feed.meetings[1].face.is_none());
        let agenda: Agenda = serde_json::from_str(r#"{"state":"ready","offset":1,"items":[{"id":"e1","title":"Daily","startsAt":"2026-11-29T12:00:00.000Z","endsAt":"2026-11-29T12:15:00.000Z","face":{"people":[{"initials":"LM","tone":"me"}],"rest":0}}]}"#).unwrap();
        assert_eq!(agenda.items[0].face.as_ref().unwrap().people[0].initials, "LM");
    }

    #[test]
    fn the_grouped_search_answer_is_read() {
        let raw = r#"{"query":"piloto","total":2,"limited":true,"groups":[{"match":"title","label":"No título","results":[{"meeting":{"id":"a1","title":"Piloto de leitura","startedAt":"2026-11-26T19:00:00.000Z","source":"captions"},"snippet":"","speaker":""}]},{"match":"transcript","label":"Nas transcrições","results":[{"meeting":{"id":"b2","title":"Retro","startedAt":"2026-11-27T12:00:00.000Z"},"snippet":"o piloto atrasou","speaker":"Caio"}]}]}"#;
        let search: Search = serde_json::from_str(raw).unwrap();
        assert_eq!(search.total, 2);
        assert!(search.limited);
        assert_eq!(search.groups[0].matched_in, "title");
        assert_eq!(search.groups[1].results[0].speaker, "Caio");
        assert_eq!(search.groups[1].results[0].meeting.id, "b2");
        let empty: Search = serde_json::from_str(r#"{"query":"x","total":0,"groups":[]}"#).unwrap();
        assert!(empty.groups.is_empty());
        assert!(!empty.limited);
    }

    #[test]
    fn the_account_says_whether_the_server_transcribes() {
        let me: Me = serde_json::from_str(r#"{"email":"p@exemplo.com","name":"Pessoa","appUrl":null,"serverTranscription":true,"speakerSeparation":true,"liveTranscript":false}"#).unwrap();
        assert!(me.server_transcribes);
        assert!(me.speaker_separation);
        assert!(!me.live_transcript);
        let other_name: Me = serde_json::from_str(r#"{"email":"p@exemplo.com","name":"Pessoa","serverTranscribes":true}"#).unwrap();
        assert!(other_name.server_transcribes);
        assert!(other_name.live_transcript);
        let old: Me = serde_json::from_str(r#"{"email":"p@exemplo.com","name":"Pessoa"}"#).unwrap();
        assert!(!old.server_transcribes);
        assert!(old.live_transcript);
        assert!(!old.end_to_end);
        assert_eq!(old.organization, crate::settings::Organization::default());
        let sealed: Me = serde_json::from_str(r#"{"email":"p@exemplo.com","name":"Pessoa","endToEnd":true}"#).unwrap();
        assert!(sealed.end_to_end);
        let named: Me = serde_json::from_str(r#"{"email":"p@northwind.example","name":"Pessoa","organization":{"name":"Northwind","emailExample":"nome@northwind.example"}}"#).unwrap();
        assert_eq!((named.organization.name.as_str(), named.organization.email_example.as_str()), ("Northwind", "nome@northwind.example"));
    }

    #[test]
    fn a_meeting_page_and_a_note_are_read() {
        let page: MeetingPage = serde_json::from_str(r#"{"meetings":[{"id":"m1","title":"Daily","startedAt":"2026-10-21T12:00:00.000Z","durationSeconds":900,"owner":"Pessoa","mine":true,"state":"ready","summary":null,"url":"https://a/n/m1"}],"nextCursor":null}"#).unwrap();
        assert_eq!(page.meetings[0].duration_seconds, 900);
        let note: MeetingNote = serde_json::from_str(r##"{"id":"m1","title":"Daily","startedAt":"2026-10-21T12:00:00.000Z","markdown":"# Daily"}"##).unwrap();
        assert_eq!(note.markdown, "# Daily");
    }

    #[test]
    fn the_server_says_whether_it_transcribes() {
        let me: Me = serde_json::from_str(r#"{"email":"p@exemplo.com","name":"P","appUrl":null,"serverTranscription":true,"speakerSeparation":false}"#).unwrap();
        assert!(me.server_transcribes);
        assert!(!me.speaker_separation);
        assert!(me.live_transcript);
        let live_off: Me = serde_json::from_str(r#"{"email":"p@exemplo.com","name":"P","serverTranscription":true,"liveTranscript":false}"#).unwrap();
        assert!(!live_off.live_transcript);
        let old: Me = serde_json::from_str(r#"{"email":"p@exemplo.com","name":"P"}"#).unwrap();
        assert!(!old.server_transcribes);
        let answer: BatchAnswer = serde_json::from_str(r#"{"recording":true,"meetingId":"m1","startedAt":1,"now":2,"url":null}"#).unwrap();
        assert_eq!(answer.meeting_id.as_deref(), Some("m1"));
        assert!(!answer.sealed);
        let sealed: BatchAnswer = serde_json::from_str(r#"{"recording":true,"meetingId":"m1","startedAt":1,"now":2,"url":null,"sealed":true}"#).unwrap();
        assert!(sealed.sealed);
    }

    fn spoken() -> Vec<u8> {
        let pcm: Vec<f32> = (0..16_000).map(|index| 0.2 * (index as f32 * 0.3).sin()).collect();
        crate::audio::flac_from_pcm(&pcm).unwrap()
    }

    fn request(mode: crate::dictation::Mode, selection: Option<&str>) -> DictationRequest {
        DictationRequest { heard: Heard::Audio(spoken()), mode, selection: selection.map(str::to_string), app: Some("Slack".into()), ms: 1_000 }
    }

    fn field(body: &[u8], name: &str) -> Option<String> {
        let text = String::from_utf8_lossy(body);
        let marker = format!("name=\"{name}\"\r\n\r\n");
        let start = text.find(&marker)? + marker.len();
        Some(text[start..].split("\r\n").next()?.to_string())
    }

    #[tokio::test]
    async fn only_the_start_asks_the_server_to_continue_a_note() {
        let server = crate::upload::stub::serve(|_| (200, r#"{"recording":true,"meetingId":"m1abc","startedAt":1,"url":null}"#.into()));
        let client = AveiaClient::new(&server.base, "token-de-teste-123456").unwrap();
        let continuing = MeetingOrigin { continue_meeting_id: Some("m1abc".into()), calendar_event_id: None };
        let answer = client.send_continuing("sessao1234ab", "start", "Daily", &[], 1, false, &continuing).await.unwrap();
        assert_eq!(answer.meeting_id.as_deref(), Some("m1abc"));
        client.send_continuing("sessao1234ab", "", "Daily", &[], 2, false, &continuing).await.unwrap();
        client.send_continuing("sessao1234ab", "start", "Daily", &[], 3, false, &MeetingOrigin { continue_meeting_id: Some("../m1".into()), calendar_event_id: None }).await.unwrap();
        client.send("sessao1234ab", "start", "Daily", &[], 4, false).await.unwrap();
        let bodies: Vec<String> = server.seen.lock().unwrap().iter().map(|seen| String::from_utf8_lossy(&seen.body).to_string()).collect();
        assert!(bodies[0].contains(r#""continueMeetingId":"m1abc""#));
        assert!(bodies[1..].iter().all(|body| !body.contains("continueMeetingId")));
    }

    #[tokio::test]
    async fn only_the_start_names_the_calendar_event() {
        let server = crate::upload::stub::serve(|_| (200, r#"{"recording":true,"meetingId":"m2abc","startedAt":1,"url":null}"#.into()));
        let client = AveiaClient::new(&server.base, "token-de-teste-123456").unwrap();
        let from_agenda = MeetingOrigin { continue_meeting_id: None, calendar_event_id: Some("evt_42abc".into()) };
        client.send_continuing("sessao1234ab", "start", "Daily", &[], 1, false, &from_agenda).await.unwrap();
        client.send_continuing("sessao1234ab", "", "Daily", &[], 2, false, &from_agenda).await.unwrap();
        client.send_continuing("sessao1234ab", "start", "Daily", &[], 3, false, &MeetingOrigin { continue_meeting_id: None, calendar_event_id: Some("evt/../42".into()) }).await.unwrap();
        client.send_continuing("sessao1234ab", "start", "Daily", &[], 4, false, &MeetingOrigin { continue_meeting_id: Some("m1abc".into()), calendar_event_id: Some("evt_42abc".into()) }).await.unwrap();
        let bodies: Vec<String> = server.seen.lock().unwrap().iter().map(|seen| String::from_utf8_lossy(&seen.body).to_string()).collect();
        assert!(bodies[0].contains(r#""calendarEventId":"evt_42abc""#));
        assert!(bodies[1..].iter().all(|body| !body.contains("calendarEventId")));
        assert!(bodies[3].contains(r#""continueMeetingId":"m1abc""#));
    }

    #[tokio::test]
    async fn a_sealed_start_names_the_calendar_event_unless_it_continues_a_note() {
        let server = crate::upload::stub::serve(|_| (200, r#"{"recording":true,"meetingId":"m2abc","startedAt":1,"url":null,"sealed":true}"#.into()));
        let client = AveiaClient::new(&server.base, "token-de-teste-123456").unwrap();
        let e2e = serde_json::json!({ "fields": {}, "wraps": [] });
        client.start_sealed("sessao1234ab", 1, &MeetingOrigin { continue_meeting_id: None, calendar_event_id: Some("evt_42abc".into()) }, Some(&e2e)).await.unwrap();
        client.start_sealed("sessao1234ab", 2, &MeetingOrigin { continue_meeting_id: None, calendar_event_id: Some("evt/../42".into()) }, Some(&e2e)).await.unwrap();
        client.start_sealed("sessao1234ab", 3, &MeetingOrigin { continue_meeting_id: Some("m1abc".into()), calendar_event_id: Some("evt_42abc".into()) }, None).await.unwrap();
        let bodies: Vec<serde_json::Value> = server.seen.lock().unwrap().iter().map(|seen| serde_json::from_slice(&seen.body).unwrap()).collect();
        assert_eq!(bodies[0]["calendarEventId"], "evt_42abc");
        assert_eq!(bodies[0]["title"], "");
        assert!(bodies[1].get("calendarEventId").is_none());
        assert!(bodies[2].get("calendarEventId").is_none());
        assert_eq!(bodies[2]["continueMeetingId"], "m1abc");
    }

    #[tokio::test]
    async fn a_dictation_goes_as_flac_in_a_form_with_the_token() {
        let server = crate::upload::stub::serve(|_| (200, r#"{"id":"d1","text":"Oi, tudo bem?","raw":"oi tudo bem","mode":"dictate","words":3}"#.into()));
        let client = AveiaClient::new(&server.base, "token-de-teste-123456").unwrap();
        let answer = client.dictate(request(crate::dictation::Mode::Dictate, Some("ignorada"))).await.unwrap();
        assert_eq!(answer, Dictation { id: "d1".into(), text: "Oi, tudo bem?".into(), raw: "oi tudo bem".into(), mode: "dictate".into(), words: 3 });
        let seen = server.seen.lock().unwrap().clone();
        assert_eq!(seen[0].path, "/api/app/dictation");
        assert_eq!(seen[0].authorization, "Bearer token-de-teste-123456");
        assert!(seen[0].content_type.starts_with("multipart/form-data; boundary="));
        let body = String::from_utf8_lossy(&seen[0].body);
        assert!(body.contains("name=\"audio\"; filename=\"ditado.flac\"\r\nContent-Type: audio/flac"));
        assert!(body.contains("fLaC"));
        assert_eq!(field(&seen[0].body, "mode").as_deref(), Some("dictate"));
        assert_eq!(field(&seen[0].body, "ms").as_deref(), Some("1000"));
        assert_eq!(field(&seen[0].body, "app").as_deref(), Some("Slack"));
        assert_eq!(field(&seen[0].body, "selection"), None);
    }

    #[tokio::test]
    async fn a_command_carries_the_selection_cut_to_the_limit() {
        let server = crate::upload::stub::serve(|_| (200, r#"{"id":"d2","text":"Short.","raw":"deixa mais curto","mode":"command","words":1}"#.into()));
        let client = AveiaClient::new(&server.base, "token-de-teste-123456").unwrap();
        let long = "a".repeat(DICTATION_SELECTION_MAX_CHARS + 50);
        let answer = client.dictate(request(crate::dictation::Mode::Command, Some(&long))).await.unwrap();
        assert_eq!(answer.text, "Short.");
        let seen = server.seen.lock().unwrap().clone();
        assert_eq!(field(&seen[0].body, "mode").as_deref(), Some("command"));
        assert_eq!(field(&seen[0].body, "selection").map(|text| text.len()), Some(DICTATION_SELECTION_MAX_CHARS));
    }

    #[tokio::test]
    async fn each_refusal_of_the_server_has_its_own_error() {
        for (status, body, expected) in [
            (422, r#"{"error":"no-speech"}"#, DictationError::NoSpeech),
            (503, r#"{"error":"no-transcriber"}"#, DictationError::NoTranscriber),
            (401, r#"{"error":"unauthorized"}"#, DictationError::Unauthorized),
            (413, r#"{"error":"too-large"}"#, DictationError::TooBig),
            (502, "", DictationError::Offline("http 502".into())),
            (503, r#"{"error":"no-key"}"#, DictationError::CommandUnavailable),
            (502, r#"{"error":"command-failed"}"#, DictationError::CommandFailed),
            (502, r#"{"error":"transcription-failed"}"#, DictationError::Failed("transcription-failed".into())),
        ] {
            let server = crate::upload::stub::serve(move |_| (status, body.to_string()));
            let client = AveiaClient::new(&server.base, "token-de-teste-123456").unwrap();
            assert_eq!(client.dictate(request(crate::dictation::Mode::Dictate, None)).await.unwrap_err(), expected);
        }
    }

    #[test]
    fn only_a_refusal_written_by_the_aveia_counts_as_a_refusal() {
        let aveia = r#"{"error":"bad-request","message":"Esta gravação terminou há mais de um dia."}"#;
        assert!(matches!(classify_refusal(400, aveia), SendError::Rejected(detail) if detail.starts_with("http 400")));
        assert!(matches!(classify_refusal(401, r#"{"error":"unauthenticated"}"#), SendError::Unauthorized));
        assert!(matches!(classify_refusal(503, aveia), SendError::Offline(detail) if detail == "http 503"));
        assert!(matches!(classify_refusal(429, aveia), SendError::Offline(_)));
        for (status, body) in [(403, "<html>Access denied</html>"), (401, ""), (400, r#"{"success":false,"errors":[{"code":1010}]}"#), (404, "Not Found")] {
            assert!(matches!(classify_refusal(status, body), SendError::Offline(detail) if detail == format!("http {status}")), "{status} {body}");
        }
    }

    #[tokio::test]
    async fn audio_over_the_limit_never_leaves_the_computer() {
        let server = crate::upload::stub::serve(|_| (200, "{}".into()));
        let client = AveiaClient::new(&server.base, "token-de-teste-123456").unwrap();
        let big = DictationRequest { heard: Heard::Audio(vec![0; DICTATION_MAX_BYTES + 1]), ..request(crate::dictation::Mode::Dictate, None) };
        assert_eq!(client.dictate(big).await.unwrap_err(), DictationError::TooBig);
        assert!(server.seen.lock().unwrap().is_empty());
    }

    #[test]
    fn a_meeting_id_with_a_slash_never_reaches_the_url() {
        assert!(is_meeting_id("0b7c2f9e-1d4a-4a5b-9a1e-1f2d3c4b5a69"));
        assert!(!is_meeting_id("../me"));
        assert!(!is_meeting_id(""));
    }
}
