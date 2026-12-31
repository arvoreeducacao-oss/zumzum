use crate::api::AveiaClient;
use crate::keys::{current_identity, encode};
use crate::sealed::{open_meeting, MeetingKeys, OpenedMeeting, SealedField, SealedHead, SpokenLine};
use crate::settings;
use anyhow::{anyhow, Context, Result};
use aveia_e2e::{Identity, KeyKind, SymmetricKey};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

const CLIENTS_FILE: &str = "local-mcp-clients.json";
pub const TOKEN_ENV: &str = "ZUMZUM_MCP_TOKEN";
const TOKEN_PREFIX: &str = "zumzum_local_";
const MAX_NAME_CHARS: usize = 80;
const DEFAULT_NAME: &str = "Programa neste computador";
const MAX_TRANSCRIPT_LINES: usize = 300;
const DEFAULT_TRANSCRIPT_LIMIT: usize = 150;
const DEFAULT_LIST_LIMIT: usize = 20;
const MAX_LIST_LIMIT: usize = 100;
const DEFAULT_SEARCH_LIMIT: usize = 20;
const MAX_SEARCH_LIMIT: usize = 50;
const EXCERPT_CHARS: usize = 400;
const UNTITLED: &str = "Sem título";
const NO_SPEAKER: &str = "Pessoa não identificada";
const NOT_OPENED: &str = "Esta reunião não abriu com a chave deste computador.";
const THERMOMETER_LEVELS: [(&str, &str); 3] = [("calm", "Tranquila"), ("attention", "Pede atenção"), ("risk", "Risco")];
const THERMOMETER_GROUPS: [(&str, &str); 3] = [("risk", "Pode virar problema"), ("complaint", "Reclamações"), ("good", "Sinais bons")];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalClient {
    pub id: String,
    pub name: String,
    hash: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalClients {
    #[serde(default)]
    clients: Vec<LocalClient>,
}

fn hash_token(token: &str) -> String {
    Sha256::digest(token.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn same(left: &str, right: &str) -> bool {
    left.len() == right.len() && left.bytes().zip(right.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

impl LocalClients {
    pub fn path() -> Result<PathBuf> {
        Ok(settings::config_dir()?.join(CLIENTS_FILE))
    }

    pub fn load() -> Result<LocalClients> {
        Self::load_from(&Self::path()?)
    }

    pub fn load_from(path: &Path) -> Result<LocalClients> {
        match fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).context("a lista de programas conectados está corrompida"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(LocalClients::default()),
            Err(error) => Err(error).context("não consegui ler a lista de programas conectados"),
        }
    }

    pub fn save(&self) -> Result<()> {
        self.save_to(&Self::path()?)
    }

    pub fn save_to(&self, path: &Path) -> Result<()> {
        let temporary = path.with_extension("json.tmp");
        fs::write(&temporary, serde_json::to_string_pretty(self)?)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600))?;
        }
        fs::rename(temporary, path)?;
        Ok(())
    }

    pub fn list(&self) -> &[LocalClient] {
        &self.clients
    }

    pub fn create(&mut self, name: &str, now: DateTime<Utc>) -> (LocalClient, Zeroizing<String>) {
        let trimmed: String = name.trim().chars().take(MAX_NAME_CHARS).collect();
        let secret = SymmetricKey::generate();
        let token = Zeroizing::new(format!("{TOKEN_PREFIX}{}", encode(secret.as_bytes())));
        let client = LocalClient {
            id: uuid::Uuid::new_v4().to_string(),
            name: if trimmed.is_empty() { DEFAULT_NAME.to_string() } else { trimmed },
            hash: hash_token(&token),
            created_at: now.to_rfc3339_opts(SecondsFormat::Millis, true),
        };
        self.clients.insert(0, client.clone());
        (client, token)
    }

    pub fn find(&self, token: &str) -> Option<&LocalClient> {
        if !token.starts_with(TOKEN_PREFIX) {
            return None;
        }
        let hash = hash_token(token);
        self.clients.iter().find(|client| same(&client.hash, &hash))
    }

    pub fn revoke(&mut self, id: &str) -> bool {
        let before = self.clients.len();
        self.clients.retain(|client| client.id != id);
        before != self.clients.len()
    }
}

pub fn claude_code_command(executable: &str, token: &str, profile: Option<&str>) -> String {
    let profile = profile.map(|name| format!(" -e AVEIA_PERFIL={name}")).unwrap_or_default();
    format!("claude mcp add zumzum -e {TOKEN_ENV}={token}{profile} -- \"{executable}\" mcp")
}

pub fn desktop_config(executable: &str, token: &str, profile: Option<&str>) -> String {
    let mut env = Map::new();
    env.insert(TOKEN_ENV.to_string(), Value::from(token));
    if let Some(name) = profile {
        env.insert("AVEIA_PERFIL".to_string(), Value::from(name));
    }
    let config = json!({ "mcpServers": { "zumzum": { "command": executable, "args": ["mcp"], "env": env } } });
    serde_json::to_string_pretty(&config).unwrap_or_default()
}

impl AveiaClient {
    pub async fn mcp_post(&self, body: &str) -> Result<Option<String>> {
        let response = self
            .http()
            .post(format!("{}/api/mcp", self.base()))
            .bearer_auth(self.token())
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .header(reqwest::header::ACCEPT, "application/json, text/event-stream")
            .body(body.to_string())
            .send()
            .await
            .context("não consegui falar com o servidor")?;
        let status = response.status();
        let text = response.text().await.context("a resposta do servidor não chegou inteira")?;
        if text.trim().is_empty() {
            if status.is_success() {
                return Ok(None);
            }
            return Err(anyhow!("o servidor respondeu {status}"));
        }
        Ok(Some(text))
    }
}

pub fn error_reply(id: Value, code: i64, message: &str) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }).to_string()
}

pub async fn answer(client: &AveiaClient, message: &str) -> Option<String> {
    let parsed: Value = match serde_json::from_str(message) {
        Ok(value) => value,
        Err(_) => return Some(error_reply(Value::Null, -32700, "O corpo não é um JSON válido.")),
    };
    let id = parsed.get("id").cloned();
    let reply = match client.mcp_post(message).await {
        Ok(reply) => reply,
        Err(error) => return id.map(|id| error_reply(id, -32603, &error.to_string())),
    };
    let text = reply?;
    if parsed.get("method").and_then(Value::as_str) != Some("tools/call") {
        return Some(text);
    }
    let Ok(mut answer) = serde_json::from_str::<Value>(&text) else { return Some(text) };
    let Ok(Some(identity)) = current_identity() else { return Some(text) };
    let opener = Opener { client, identity: &identity };
    match complete(&opener, parsed.get("params").unwrap_or(&Value::Null), &mut answer).await {
        Ok(true) => Some(answer.to_string()),
        Ok(false) => Some(text),
        Err(error) => {
            log::info!("the local assistant could not open a sealed meeting: {error}");
            Some(text)
        }
    }
}

struct Opener<'a> {
    client: &'a AveiaClient,
    identity: &'a Identity,
}

impl Opener<'_> {
    async fn meeting(&self, id: &str) -> Option<OpenedMeeting> {
        match open_meeting(self.client, Some(self.identity), id).await {
            Ok(opened) => opened,
            Err(error) => {
                log::info!("a sealed meeting did not open for the local assistant: {error}");
                None
            }
        }
    }

    async fn heads(&self, ids: &[String]) -> HashMap<String, OpenedHead> {
        if ids.is_empty() {
            return HashMap::new();
        }
        let heads = match self.client.sealed_heads_with_summary(ids).await {
            Ok(heads) => heads,
            Err(error) => {
                log::info!("sealed heads did not load: {error}");
                return HashMap::new();
            }
        };
        let owed: Vec<(String, Vec<crate::sealed::SealedTeamWrap>)> = heads.iter().filter(|head| head.wrap.is_none()).map(|head| (head.id.clone(), head.team_wraps())).filter(|(_, wraps)| !wraps.is_empty()).collect();
        let mut team_keys = if owed.is_empty() { HashMap::new() } else { crate::teams::open_team_meeting_keys_each(self.client, &owed).await.unwrap_or_default() };
        heads.iter().filter_map(|head| open_head(self.identity, head, team_keys.remove(&head.id).unwrap_or_default()).map(|opened| (head.id.clone(), opened))).collect()
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct OpenedHead {
    pub title: Option<String>,
    pub notes: Option<Value>,
}

fn open_head(identity: &Identity, head: &SealedHead, team_keys: Vec<(KeyKind, SymmetricKey)>) -> Option<OpenedHead> {
    let mut keys = MeetingKeys::open(identity, &head.id, &head.wraps());
    keys.add(team_keys);
    if !keys.holds(KeyKind::Summary) {
        return None;
    }
    let read = |field: SealedField| head.fields.get(field.name()).and_then(|sealed| keys.open_text(KeyKind::Summary, field.name(), sealed).ok());
    Some(OpenedHead { title: read(SealedField::Title), notes: read(SealedField::Summary).and_then(|text| serde_json::from_str(&text).ok()) })
}

async fn complete(opener: &Opener<'_>, params: &Value, answer: &mut Value) -> Result<bool> {
    let name = params.get("name").and_then(Value::as_str).unwrap_or_default();
    let empty = json!({});
    let args = params.get("arguments").filter(|value| value.is_object()).unwrap_or(&empty);
    let Some(result) = answer.get_mut("result") else { return Ok(false) };
    if result.get("isError").and_then(Value::as_bool) == Some(true) {
        return Ok(false);
    }
    let Some(text) = result.pointer("/content/0/text").and_then(Value::as_str) else { return Ok(false) };
    let mut data: Value = serde_json::from_str(text)?;
    let changed = match name {
        "get_meeting" => complete_meeting(opener, args, &mut data).await,
        "get_transcript" => complete_transcript(opener, args, &mut data).await,
        "list_meetings" => complete_list(opener, args, &mut data).await,
        "search_transcripts" => complete_search(opener, args, &mut data).await,
        _ => false,
    };
    if changed {
        result["content"][0]["text"] = Value::String(serde_json::to_string(&data)?);
    }
    Ok(changed)
}

fn is_locked(data: &Value) -> bool {
    data.get("locked").and_then(Value::as_bool) == Some(true)
}

fn count_arg(args: &Value, name: &str, fallback: usize, max: usize) -> usize {
    args.get(name).and_then(Value::as_u64).map(|value| usize::try_from(value).unwrap_or(max).clamp(1, max)).unwrap_or(fallback)
}

async fn complete_meeting(opener: &Opener<'_>, args: &Value, data: &mut Value) -> bool {
    if !is_locked(data) {
        return false;
    }
    let Some(id) = data.get("id").and_then(Value::as_str).map(str::to_string) else { return false };
    let include = args.get("include_transcript").and_then(Value::as_bool).unwrap_or(false);
    match opener.meeting(&id).await {
        Some(opened) => fill_meeting(data, &opened, include),
        None => data["lockedNote"] = Value::from(NOT_OPENED),
    }
    true
}

async fn complete_transcript(opener: &Opener<'_>, args: &Value, data: &mut Value) -> bool {
    if !is_locked(data) {
        return false;
    }
    let Some(id) = data.get("meetingId").and_then(Value::as_str).map(str::to_string) else { return false };
    let offset = args.get("offset").and_then(Value::as_u64).and_then(|value| usize::try_from(value).ok()).unwrap_or(0);
    let limit = count_arg(args, "limit", DEFAULT_TRANSCRIPT_LIMIT, MAX_TRANSCRIPT_LINES);
    match opener.meeting(&id).await {
        Some(opened) if opened.lines.is_some() => fill_transcript(data, &opened, offset, limit),
        _ => data["lockedNote"] = Value::from(NOT_OPENED),
    }
    true
}

async fn complete_list(opener: &Opener<'_>, args: &Value, data: &mut Value) -> bool {
    let locked: Vec<String> = data.get("meetings").and_then(Value::as_array).map(|entries| entries.iter().filter(|entry| is_locked(entry)).filter_map(|entry| entry.get("id").and_then(Value::as_str).map(str::to_string)).collect()).unwrap_or_default();
    let candidates: Vec<String> = data.get("lockedCandidates").and_then(Value::as_array).map(|entries| entries.iter().filter_map(|entry| entry.get("id").and_then(Value::as_str).map(str::to_string)).collect()).unwrap_or_default();
    if locked.is_empty() && candidates.is_empty() && data.get("lockedCandidates").is_none() {
        return false;
    }
    let wanted: Vec<String> = locked.iter().chain(candidates.iter()).cloned().collect();
    let heads = opener.heads(&wanted).await;
    let query = args.get("query").and_then(Value::as_str).unwrap_or_default();
    let limit = count_arg(args, "limit", DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
    fill_list(data, &heads, query, limit);
    true
}

async fn complete_search(opener: &Opener<'_>, args: &Value, data: &mut Value) -> bool {
    let Some(candidates) = data.get_mut("lockedCandidates").map(Value::take) else { return false };
    if let Some(object) = data.as_object_mut() {
        object.remove("lockedCandidates");
    }
    let query = args.get("query").and_then(Value::as_str).unwrap_or_default().to_string();
    let limit = count_arg(args, "limit", DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT);
    let mut opened = Vec::new();
    for candidate in candidates.as_array().cloned().unwrap_or_default() {
        let Some(id) = candidate.get("meetingId").and_then(Value::as_str) else { continue };
        if let Some(meeting) = opener.meeting(id).await {
            opened.push((candidate.clone(), meeting));
        }
        if sealed_hits(&opened, &query, limit + 1).len() > limit {
            break;
        }
    }
    fill_search(data, &opened, &query, limit);
    true
}

pub fn fold_text(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            'ñ' => 'n',
            other => other,
        })
        .collect()
}

fn minute_offset(start_ms: i64) -> String {
    let elapsed = (start_ms.max(0) + 500) / 1000;
    format!("{:02}:{:02}", elapsed / 60, elapsed % 60)
}

pub fn excerpt_around(text: &str, term: &str, max_chars: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return text.to_string();
    }
    let lower: Vec<char> = text.to_lowercase().chars().collect();
    let wanted: Vec<char> = term.to_lowercase().chars().collect();
    let index = if wanted.is_empty() || wanted.len() > lower.len() { 0 } else { (0..=lower.len() - wanted.len()).find(|start| lower[*start..*start + wanted.len()] == wanted[..]).unwrap_or(0) };
    let start = index.saturating_sub(max_chars / 3).min(chars.len() - max_chars);
    let slice: String = chars[start..start + max_chars].iter().collect();
    format!("{}{slice}{}", if start > 0 { "…" } else { "" }, if start + max_chars < chars.len() { "…" } else { "" })
}

fn strip_print_refs(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find("[P") {
        let tail = &rest[open + 2..];
        let digits: String = tail.chars().take_while(char::is_ascii_digit).collect();
        let valid = !digits.is_empty() && digits.len() <= 3 && !digits.starts_with('0') && tail[digits.len()..].starts_with(']');
        if valid {
            out.push_str(rest[..open].trim_end());
            rest = &tail[digits.len() + 1..];
        } else {
            out.push_str(&rest[..open + 2]);
            rest = tail;
        }
    }
    out.push_str(rest);
    out
}

fn level_label(level: &str) -> Option<&'static str> {
    THERMOMETER_LEVELS.iter().find(|(key, _)| *key == level).map(|(_, label)| *label)
}

fn thermometer_entry(thermometer: &Value) -> Option<Value> {
    let label = level_label(thermometer.get("level").and_then(Value::as_str)?)?;
    let signals = thermometer.get("signals").and_then(Value::as_array).cloned().unwrap_or_default();
    let groups: Vec<Value> = THERMOMETER_GROUPS
        .iter()
        .filter_map(|(kind, title)| {
            let items: Vec<Value> = signals.iter().filter(|signal| signal.get("kind").and_then(Value::as_str) == Some(kind)).filter_map(|signal| signal.get("text").cloned()).collect();
            (!items.is_empty()).then(|| json!({ "title": title, "items": items }))
        })
        .collect();
    Some(json!({ "level": label, "reason": thermometer.get("reason").cloned().unwrap_or(Value::from("")), "groups": groups }))
}

fn speaker_name(speakers: &BTreeMap<String, String>, speaker: u32) -> String {
    speakers.get(&speaker.to_string()).map(|name| name.trim()).filter(|name| !name.is_empty()).map(str::to_string).unwrap_or_else(|| format!("Pessoa {}", speaker + 1))
}

fn title_of(title: Option<&String>) -> String {
    title.map(|text| text.trim()).filter(|text| !text.is_empty()).unwrap_or(UNTITLED).to_string()
}

fn line_entry(line: &SpokenLine, speakers: &BTreeMap<String, String>, position: usize) -> Value {
    json!({ "n": position, "at": minute_offset(line.start_ms), "speaker": speaker_name(speakers, line.speaker), "text": line.text })
}

fn notes_of(opened: &OpenedMeeting) -> Option<Value> {
    opened.summary.as_deref().and_then(|text| serde_json::from_str(text).ok())
}

fn sections_of(notes: Option<&Value>) -> Value {
    let sections = notes.and_then(|notes| notes.get("sections")).and_then(Value::as_array).cloned().unwrap_or_default();
    Value::Array(
        sections
            .iter()
            .map(|section| {
                let items: Vec<Value> = section.get("items").and_then(Value::as_array).map(|items| items.iter().filter_map(|item| item.get("text").and_then(Value::as_str)).map(|text| Value::from(strip_print_refs(text))).collect()).unwrap_or_default();
                json!({ "title": section.get("title").cloned().unwrap_or(Value::from("")), "items": items })
            })
            .collect(),
    )
}

fn summary_of(notes: Option<&Value>) -> Value {
    notes.and_then(|notes| notes.get("summary")).and_then(Value::as_str).filter(|text| !text.is_empty()).map(Value::from).unwrap_or(Value::Null)
}

pub fn fill_meeting(data: &mut Value, opened: &OpenedMeeting, include_transcript: bool) {
    let notes = notes_of(opened);
    let transcript_allowed = data.get("transcriptAvailable").and_then(Value::as_bool).unwrap_or(false);
    let Some(object) = data.as_object_mut() else { return };
    object.remove("locked");
    object.remove("lockedNote");
    object.insert("title".to_string(), Value::from(title_of(opened.title.as_ref())));
    object.insert("template".to_string(), notes.as_ref().and_then(|notes| notes.get("templateName")).cloned().unwrap_or(Value::Null));
    object.insert("summary".to_string(), summary_of(notes.as_ref()));
    object.insert("sections".to_string(), sections_of(notes.as_ref()));
    if let Some(entry) = notes.as_ref().and_then(|notes| notes.get("thermometer")).and_then(thermometer_entry) {
        object.insert("thermometer".to_string(), entry);
    }
    object.insert("notesGeneratedAt".to_string(), Value::Null);
    let speakers: Vec<String> = match &opened.lines {
        Some(lines) => {
            let mut names: Vec<String> = Vec::new();
            for line in lines {
                let name = speaker_name(&opened.speakers, line.speaker);
                if !names.contains(&name) {
                    names.push(name);
                }
            }
            names
        }
        None => {
            let mut names: Vec<String> = opened.speakers.values().map(|name| name.trim().to_string()).filter(|name| !name.is_empty()).collect();
            names.dedup();
            names
        }
    };
    object.insert("speakers".to_string(), json!(speakers));
    object.insert("participants".to_string(), json!(opened.participants.iter().map(|participant| participant.name.clone()).collect::<Vec<_>>()));
    object.insert("transcriptAvailable".to_string(), Value::from(transcript_allowed && opened.lines.is_some()));
    if let Some(notes) = &opened.owner_notes {
        object.insert("myNotes".to_string(), Value::from(notes.clone()));
    }
    if let (true, true, Some(lines)) = (include_transcript, transcript_allowed, &opened.lines) {
        let shown: Vec<Value> = lines.iter().take(MAX_TRANSCRIPT_LINES).enumerate().map(|(index, line)| line_entry(line, &opened.speakers, index + 1)).collect();
        let count = shown.len();
        object.insert("transcript".to_string(), json!({ "total": lines.len(), "count": count, "nextOffset": if count < lines.len() { Value::from(count) } else { Value::Null }, "lines": shown }));
    }
}

pub fn fill_transcript(data: &mut Value, opened: &OpenedMeeting, offset: usize, limit: usize) {
    let Some(lines) = &opened.lines else { return };
    let Some(object) = data.as_object_mut() else { return };
    let page: Vec<Value> = lines.iter().skip(offset).take(limit).enumerate().map(|(index, line)| line_entry(line, &opened.speakers, offset + index + 1)).collect();
    let end = offset + page.len();
    object.remove("locked");
    object.remove("lockedNote");
    object.insert("title".to_string(), Value::from(title_of(opened.title.as_ref())));
    object.insert("total".to_string(), Value::from(lines.len()));
    object.insert("count".to_string(), Value::from(page.len()));
    object.insert("nextOffset".to_string(), if end < lines.len() && !page.is_empty() { Value::from(end) } else { Value::Null });
    object.insert("lines".to_string(), Value::Array(page));
}

fn head_matches(head: &OpenedHead, query: &str) -> bool {
    let needle = fold_text(query.trim());
    if needle.is_empty() {
        return false;
    }
    let mut parts: Vec<String> = vec![head.title.clone().unwrap_or_default()];
    if let Some(notes) = &head.notes {
        parts.push(notes.get("summary").and_then(Value::as_str).unwrap_or_default().to_string());
        for section in notes.get("sections").and_then(Value::as_array).cloned().unwrap_or_default() {
            for item in section.get("items").and_then(Value::as_array).cloned().unwrap_or_default() {
                parts.push(item.get("text").and_then(Value::as_str).unwrap_or_default().to_string());
            }
        }
    }
    parts.iter().any(|part| fold_text(part).contains(&needle))
}

fn opened_entry(entry: &Value, head: &OpenedHead) -> Value {
    let mut entry = entry.clone();
    if let Some(object) = entry.as_object_mut() {
        object.remove("locked");
        object.insert("title".to_string(), Value::from(title_of(head.title.as_ref())));
        object.insert("summary".to_string(), summary_of(head.notes.as_ref()));
        if let Some(label) = head.notes.as_ref().and_then(|notes| notes.pointer("/thermometer/level")).and_then(Value::as_str).and_then(level_label) {
            object.insert("thermometer".to_string(), Value::from(label));
        }
    }
    entry
}

fn started_at(entry: &Value) -> String {
    entry.get("startedAt").and_then(Value::as_str).unwrap_or_default().to_string()
}

pub fn fill_list(data: &mut Value, heads: &HashMap<String, OpenedHead>, query: &str, limit: usize) {
    let candidates = data.as_object_mut().and_then(|object| object.remove("lockedCandidates")).and_then(|value| value.as_array().cloned()).unwrap_or_default();
    let mut meetings: Vec<Value> = data
        .get("meetings")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|entry| {
            let head = entry.get("id").and_then(Value::as_str).and_then(|id| heads.get(id)).filter(|_| is_locked(&entry));
            match head {
                Some(head) => opened_entry(&entry, head),
                None => entry,
            }
        })
        .collect();
    if !candidates.is_empty() {
        for candidate in candidates {
            let Some(head) = candidate.get("id").and_then(Value::as_str).and_then(|id| heads.get(id)) else { continue };
            if head_matches(head, query) {
                meetings.push(opened_entry(&candidate, head));
            }
        }
        meetings.sort_by_key(|entry| std::cmp::Reverse(started_at(entry)));
        meetings.truncate(limit);
    }
    data["count"] = Value::from(meetings.len());
    data["meetings"] = Value::Array(meetings);
}

fn said_at(started: &str, start_ms: i64) -> String {
    DateTime::parse_from_rfc3339(started).map(|moment| (moment.with_timezone(&Utc) + Duration::milliseconds(start_ms.max(0))).to_rfc3339_opts(SecondsFormat::Millis, true)).unwrap_or_default()
}

fn sealed_hits(opened: &[(Value, OpenedMeeting)], query: &str, wanted: usize) -> Vec<Value> {
    let needle = fold_text(query);
    let mut hits = Vec::new();
    if needle.is_empty() {
        return hits;
    }
    for (candidate, meeting) in opened {
        let Some(lines) = &meeting.lines else { continue };
        let started = candidate.get("meetingStartedAt").and_then(Value::as_str).unwrap_or_default();
        for line in lines {
            if !fold_text(&line.text).contains(&needle) {
                continue;
            }
            let speaker = speaker_name(&meeting.speakers, line.speaker);
            hits.push(json!({
                "meetingId": candidate.get("meetingId").cloned().unwrap_or(Value::Null),
                "meetingTitle": title_of(meeting.title.as_ref()),
                "meetingStartedAt": started,
                "url": candidate.get("url").cloned().unwrap_or(Value::Null),
                "speaker": if speaker.is_empty() { NO_SPEAKER.to_string() } else { speaker },
                "at": minute_offset(line.start_ms),
                "saidAt": said_at(started, line.start_ms),
                "text": excerpt_around(&line.text, query, EXCERPT_CHARS),
            }));
            if hits.len() >= wanted {
                return hits;
            }
        }
    }
    hits
}

fn text_of(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

pub fn fill_search(data: &mut Value, opened: &[(Value, OpenedMeeting)], query: &str, limit: usize) {
    let mut results: Vec<Value> = data.get("results").and_then(Value::as_array).cloned().unwrap_or_default();
    let had_more = data.get("truncated").and_then(Value::as_bool).unwrap_or(false);
    results.extend(sealed_hits(opened, query, limit + 1));
    results.sort_by(|left, right| text_of(right, "meetingStartedAt").cmp(&text_of(left, "meetingStartedAt")).then_with(|| text_of(left, "saidAt").cmp(&text_of(right, "saidAt"))));
    let truncated = had_more || results.len() > limit;
    results.truncate(limit);
    if let Some(object) = data.as_object_mut() {
        object.remove("lockedCandidates");
        object.insert("count".to_string(), Value::from(results.len()));
        object.insert("truncated".to_string(), Value::from(truncated));
        object.insert("results".to_string(), Value::Array(results));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sealed::Participant;

    fn opened() -> OpenedMeeting {
        let mut speakers = BTreeMap::new();
        speakers.insert("0".to_string(), "Lia Moreira".to_string());
        speakers.insert("1".to_string(), "Caio Tavares".to_string());
        OpenedMeeting::for_tests(
            "m1",
            Some("Revisão do piloto Ipê".to_string()),
            vec![Participant { name: "Lia Moreira".to_string(), email: Some("lia@exemplo.com".to_string()) }],
            Some(r#"{"summary":"Ficou combinado lançar em março.","sections":[{"title":"Decisões","items":[{"text":"Lançar em março [P2]","mine":true}]}],"templateName":"Geral","model":"m","thermometer":{"level":"attention","reason":"Prazo curto","signals":[{"kind":"risk","text":"Caio teme atraso"}]}}"#.to_string()),
            speakers,
            Some("Ligar para a escola".to_string()),
            Some(vec![
                SpokenLine { speaker: 0, text: "Bom dia, vamos começar".to_string(), start_ms: 1000, end_ms: 3000 },
                SpokenLine { speaker: 1, text: "A senha do cofre é jabuticaba".to_string(), start_ms: 65_000, end_ms: 68_000 },
            ]),
        )
    }

    #[test]
    fn a_locked_meeting_is_opened_with_the_same_fields_as_the_server() {
        let mut data = json!({ "id": "m1", "title": "Reunião cifrada", "startedAt": "2026-12-10T14:00:00.000Z", "endToEnd": true, "locked": true, "lockedNote": "x", "transcriptAvailable": true });
        fill_meeting(&mut data, &opened(), true);
        assert_eq!(data["title"], "Revisão do piloto Ipê");
        assert_eq!(data["summary"], "Ficou combinado lançar em março.");
        assert_eq!(data["sections"], json!([{ "title": "Decisões", "items": ["Lançar em março"] }]));
        assert_eq!(data["thermometer"], json!({ "level": "Pede atenção", "reason": "Prazo curto", "groups": [{ "title": "Pode virar problema", "items": ["Caio teme atraso"] }] }));
        assert_eq!(data["speakers"], json!(["Lia Moreira", "Caio Tavares"]));
        assert_eq!(data["participants"], json!(["Lia Moreira"]));
        assert_eq!(data["myNotes"], "Ligar para a escola");
        assert_eq!(data["transcript"]["lines"][1], json!({ "n": 2, "at": "01:05", "speaker": "Caio Tavares", "text": "A senha do cofre é jabuticaba" }));
        assert!(data.get("locked").is_none());
        assert!(data.get("lockedNote").is_none());
        assert_eq!(data["endToEnd"], true);
    }

    #[test]
    fn the_transcript_page_follows_offset_and_limit() {
        let mut data = json!({ "meetingId": "m1", "title": "Reunião cifrada", "locked": true, "total": 0, "count": 0, "nextOffset": null, "lines": [], "offset": 0 });
        fill_transcript(&mut data, &opened(), 0, 1);
        assert_eq!(data["total"], 2);
        assert_eq!(data["count"], 1);
        assert_eq!(data["nextOffset"], 1);
        assert_eq!(data["lines"][0]["speaker"], "Lia Moreira");
    }

    #[test]
    fn the_list_opens_titles_and_adds_the_sealed_meetings_that_match() {
        let mut heads = HashMap::new();
        heads.insert("m1".to_string(), OpenedHead { title: Some("Revisão do piloto Ipê".to_string()), notes: Some(json!({ "summary": "Lançar em março" })) });
        heads.insert("m2".to_string(), OpenedHead { title: Some("Conversa de outubro".to_string()), notes: None });
        heads.insert("m3".to_string(), OpenedHead { title: Some("Planejamento do ipe".to_string()), notes: None });
        let mut data = json!({
            "count": 2,
            "meetings": [
                { "id": "p1", "title": "Ipê aberto", "startedAt": "2026-12-01T10:00:00.000Z", "summary": null },
                { "id": "m1", "title": "Reunião cifrada", "startedAt": "2026-12-10T14:00:00.000Z", "locked": true, "endToEnd": true, "summary": null }
            ],
            "lockedCandidates": [
                { "id": "m2", "title": "Reunião cifrada", "startedAt": "2026-10-01T14:00:00.000Z", "locked": true },
                { "id": "m3", "title": "Reunião cifrada", "startedAt": "2026-12-05T14:00:00.000Z", "locked": true }
            ]
        });
        fill_list(&mut data, &heads, "IPÊ", 2);
        let ids: Vec<&str> = data["meetings"].as_array().unwrap().iter().map(|entry| entry["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["m1", "m3"]);
        assert_eq!(data["meetings"][0]["title"], "Revisão do piloto Ipê");
        assert_eq!(data["meetings"][0]["summary"], "Lançar em março");
        assert!(data["meetings"][0].get("locked").is_none());
        assert_eq!(data["count"], 2);
        assert!(data.get("lockedCandidates").is_none());
    }

    #[test]
    fn the_search_finds_the_line_inside_the_sealed_meeting() {
        let candidate = json!({ "meetingId": "m1", "meetingStartedAt": "2026-12-10T14:00:00.000Z", "url": "https://z/n/m1" });
        let mut data = json!({ "query": "jabuticaba", "count": 0, "truncated": false, "results": [], "lockedCandidates": [candidate.clone()] });
        fill_search(&mut data, &[(candidate, opened())], "Jabuticaba", 20);
        assert_eq!(data["count"], 1);
        assert_eq!(data["results"][0]["speaker"], "Caio Tavares");
        assert_eq!(data["results"][0]["at"], "01:05");
        assert_eq!(data["results"][0]["saidAt"], "2026-12-10T14:01:05.000Z");
        assert_eq!(data["results"][0]["meetingTitle"], "Revisão do piloto Ipê");
        assert!(data.get("lockedCandidates").is_none());
    }

    #[test]
    fn each_program_gets_its_own_token_and_loses_it_on_revoke() {
        let folder = std::env::temp_dir().join(format!("zumzum-local-mcp-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join(CLIENTS_FILE);
        let mut clients = LocalClients::default();
        let (claude, token) = clients.create("  Claude Code  ", DateTime::<Utc>::from(std::time::SystemTime::now()));
        let (_, other) = clients.create("", DateTime::<Utc>::from(std::time::SystemTime::now()));
        clients.save_to(&path).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(!text.contains(token.as_str()));
        let mut loaded = LocalClients::load_from(&path).unwrap();
        assert_eq!(loaded.find(&token).map(|found| found.name.as_str()), Some("Claude Code"));
        assert_eq!(loaded.find(&other).map(|found| found.name.as_str()), Some(DEFAULT_NAME));
        assert!(loaded.find("zumzum_local_outro").is_none());
        assert!(loaded.revoke(&claude.id));
        assert!(loaded.find(&token).is_none());
        assert!(loaded.find(&other).is_some());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn the_commands_point_to_this_app() {
        assert_eq!(claude_code_command("/opt/ZumZum/aveia-desktop", "zumzum_local_abc", None), "claude mcp add zumzum -e ZUMZUM_MCP_TOKEN=zumzum_local_abc -- \"/opt/ZumZum/aveia-desktop\" mcp");
        assert!(claude_code_command("/a", "t", Some("teste")).contains("-e AVEIA_PERFIL=teste"));
        let config: Value = serde_json::from_str(&desktop_config("C:\\ZumZum\\aveia.exe", "zumzum_local_abc", None)).unwrap();
        assert_eq!(config["mcpServers"]["zumzum"]["command"], "C:\\ZumZum\\aveia.exe");
        assert_eq!(config["mcpServers"]["zumzum"]["args"], json!(["mcp"]));
        assert_eq!(config["mcpServers"]["zumzum"]["env"]["ZUMZUM_MCP_TOKEN"], "zumzum_local_abc");
    }

    #[test]
    fn small_helpers_match_the_server() {
        assert_eq!(fold_text("Ação IPÊ"), "acao ipe");
        assert_eq!(strip_print_refs("Lançar [P2] em março [P0] [P12]"), "Lançar em março [P0]");
        assert_eq!(minute_offset(65_000), "01:05");
        let long = format!("{}jabuticaba{}", "a".repeat(500), "b".repeat(500));
        let excerpt = excerpt_around(&long, "jabuticaba", 400);
        assert!(excerpt.starts_with('…') && excerpt.ends_with('…') && excerpt.contains("jabuticaba"));
    }
}
