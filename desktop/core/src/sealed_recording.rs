use crate::api::{AveiaClient, Line};
use crate::app_keys::{sealed_language, with_elevenlabs_key, TranscriptionRecipe};
use crate::keys::public_from_text;
use crate::library::ApiError;
use crate::transcribe::{ScribeAuth, ScribeOutput, Transcriber};
use anyhow::{anyhow, Context as _, Result};
use aveia_e2e::wrap::wrap_key_for;
use aveia_e2e::{ContentCipher, Context, Identity, KeyKind, MeetingKeys};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex, OnceLock};

const SPEAKERS_FIELD: &str = "speakers";
const SUMMARY_FIELD: &str = "summary";
const TITLE_FIELD: &str = "title";
const OWNER_NOTES_FIELD: &str = "ownerNotes";
const PRIOR_KEY: &str = "prior";
const PRINTS_PER_READ: usize = 20;
pub const MINUTE_MS: i64 = 60_000;
pub const LAST_MINUTE: u32 = 1439;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WrapBody {
    pub email: String,
    pub kind: &'static str,
    pub key_version: u32,
    pub wrap: String,
}

#[derive(Serialize)]
struct SealBody<'a> {
    fields: &'a BTreeMap<&'static str, String>,
    wraps: &'a [WrapBody],
}

#[derive(Serialize)]
struct BlockRequest<'a> {
    sealed: &'a str,
}

#[derive(Deserialize)]
struct SealedAnswer {
    meeting: SealedMeeting,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SealedMeeting {
    #[serde(default)]
    fields: BTreeMap<String, String>,
    #[serde(default)]
    wraps: Vec<ReadWrap>,
    #[serde(default)]
    blocks: Option<Vec<ReadBlock>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadWrap {
    kind: String,
    wrap: String,
}

#[derive(Deserialize)]
struct ReadBlock {
    minute: u32,
    sealed: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockLine {
    pub speaker: u32,
    pub text: String,
    pub start_ms: i64,
    pub end_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Entry {
    key: String,
    speaker: String,
    text: String,
    start_ms: i64,
}

pub struct Owner {
    pub email: String,
    pub version: u32,
    pub identity: Identity,
}

#[derive(Clone, Debug)]
pub struct Finished {
    pub meeting_id: String,
    pub title: String,
    pub keys: MeetingKeys,
    pub started_at: i64,
    pub speakers: BTreeMap<u32, String>,
    pub lines: Vec<BlockLine>,
    pub prints: Vec<crate::notes::PrintShot>,
    pub merged_into: Option<String>,
    pub prior_notes: String,
}

type FinishedHandler = Arc<dyn Fn(Finished) + Send + Sync>;

fn finished_handler() -> &'static Mutex<Option<FinishedHandler>> {
    static HANDLER: OnceLock<Mutex<Option<FinishedHandler>>> = OnceLock::new();
    HANDLER.get_or_init(|| Mutex::new(None))
}

pub fn on_finished(handler: impl Fn(Finished) + Send + Sync + 'static) {
    if let Ok(mut slot) = finished_handler().lock() {
        *slot = Some(Arc::new(handler));
    }
}

pub fn hand_off(finished: Finished) {
    let handler = finished_handler().lock().ok().and_then(|slot| slot.clone());
    if let Some(handler) = handler {
        handler(finished);
    }
}

pub fn block_field(minute: u32) -> String {
    format!("transcript/{minute}")
}

pub fn field_kind(field: &str) -> Option<KeyKind> {
    match field {
        "title" | "participants" | "summary" | "tasks" => Some(KeyKind::Summary),
        "speakers" => Some(KeyKind::Transcript),
        "ownerNotes" => Some(KeyKind::Owner),
        _ => None,
    }
}

pub fn minute_of(start_ms: i64) -> u32 {
    u32::try_from(start_ms.max(0) / MINUTE_MS).unwrap_or(LAST_MINUTE).min(LAST_MINUTE)
}

fn not_found(error: &anyhow::Error) -> bool {
    error.downcast_ref::<ApiError>().is_some_and(|found| found.status == 404)
}

impl AveiaClient {
    pub async fn seal_meeting(&self, meeting_id: &str, fields: &BTreeMap<&'static str, String>, wraps: &[WrapBody]) -> Result<()> {
        if !crate::library::valid_id(meeting_id) {
            return Err(anyhow!("id de reunião inválido"));
        }
        self.write(reqwest::Method::PUT, &format!("/api/app/e2e/meetings/{meeting_id}"), Some(&SealBody { fields, wraps })).await?;
        Ok(())
    }

    pub async fn put_block(&self, meeting_id: &str, minute: u32, sealed: &str) -> Result<()> {
        if !crate::library::valid_id(meeting_id) || minute > LAST_MINUTE {
            return Err(anyhow!("bloco inválido"));
        }
        self.write(reqwest::Method::PUT, &format!("/api/app/e2e/meetings/{meeting_id}/blocks/{minute}"), Some(&BlockRequest { sealed })).await?;
        Ok(())
    }

    async fn sealed_meeting(&self, meeting_id: &str) -> Result<Option<SealedMeeting>> {
        if !crate::library::valid_id(meeting_id) {
            return Err(anyhow!("id de reunião inválido"));
        }
        match self.read::<SealedAnswer>(&format!("/api/app/e2e/meetings/{meeting_id}"), &[]).await {
            Ok(answer) => Ok(Some(answer.meeting)),
            Err(error) if not_found(&error) => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub async fn end_to_end_owner(&self, settings: &crate::settings::Settings) -> Result<Option<Owner>> {
        if !settings.end_to_end {
            return Ok(None);
        }
        let identity = crate::keys::current_identity()?.ok_or_else(|| anyhow!("crie ou recupere a chave deste computador antes de gravar. Sem ela, a gravação não sai cifrada."))?;
        let key = self.own_key().await?.ok_or_else(|| anyhow!("o servidor ainda não tem a chave deste computador. Abra as configurações de criptografia antes de gravar."))?;
        if public_from_text(&key.public_identity)? != identity.public() {
            return Err(anyhow!("a chave deste computador não é a mesma do servidor. Recupere a chave com um código antes de gravar."));
        }
        Ok(Some(Owner { email: settings.email.trim().to_lowercase(), version: key.version, identity }))
    }
}

#[derive(Clone, Debug)]
pub struct SealedScribe {
    model: String,
    language: String,
    keyterms: Vec<String>,
}

impl SealedScribe {
    pub fn new(recipe: TranscriptionRecipe, language: &str) -> Self {
        Self { model: recipe.model, language: sealed_language(language), keyterms: recipe.keyterms }
    }

    pub async fn fetch(client: &AveiaClient, language: &str) -> Result<Self> {
        Ok(Self::new(client.transcription_recipe().await?, language))
    }

    pub fn auth<'a>(&'a self, api_key: &'a str) -> ScribeAuth<'a> {
        ScribeAuth::AppKey { api_key, keyterms: &self.keyterms }
    }

    pub fn model(&self) -> &str {
        &self.model
    }

    pub fn language(&self) -> &str {
        &self.language
    }

    pub fn transcribe(&self, runtime: &tokio::runtime::Handle, client: &AveiaClient, mut wav: impl FnMut() -> Result<Vec<u8>>, diarize: bool) -> Result<ScribeOutput> {
        with_elevenlabs_key(runtime, client, |api_key| crate::transcribe::transcribe_with(self.auth(api_key), &self.model, &self.language, wav()?, diarize))
    }
}

pub struct KeyTranscriber {
    client: AveiaClient,
    runtime: tokio::runtime::Handle,
    recipe: Mutex<Option<TranscriptionRecipe>>,
}

impl KeyTranscriber {
    pub fn new(client: AveiaClient) -> Self {
        Self { client, runtime: tokio::runtime::Handle::current(), recipe: Mutex::new(None) }
    }

    fn recipe(&self) -> Result<TranscriptionRecipe> {
        let mut slot = self.recipe.lock().map_err(|_| anyhow!("a transcrição travou"))?;
        if let Some(found) = slot.as_ref() {
            return Ok(found.clone());
        }
        let fetched = self.runtime.block_on(self.client.transcription_recipe())?;
        *slot = Some(fetched.clone());
        Ok(fetched)
    }
}

impl Transcriber for KeyTranscriber {
    fn transcribe(&self, pcm: &[f32], language: &str) -> Result<String> {
        let scribe = SealedScribe::new(self.recipe()?, language);
        Ok(scribe.transcribe(&self.runtime, &self.client, || crate::audio::wav_bytes(pcm), false)?.text)
    }
}

pub struct SealedRecording {
    meeting_id: String,
    started_at: i64,
    keys: MeetingKeys,
    minutes: BTreeMap<u32, Vec<Entry>>,
    speakers: BTreeMap<u32, String>,
    speakers_sent: usize,
    title: String,
    prior_notes: String,
}

impl SealedRecording {
    pub fn new(meeting_id: &str, started_at: i64) -> Self {
        Self::with_keys(meeting_id, started_at, MeetingKeys::generate())
    }

    pub fn with_keys(meeting_id: &str, started_at: i64, keys: MeetingKeys) -> Self {
        Self { meeting_id: meeting_id.to_lowercase(), started_at, keys, minutes: BTreeMap::new(), speakers: BTreeMap::new(), speakers_sent: 0, title: String::new(), prior_notes: String::new() }
    }

    pub fn meeting_id(&self) -> &str {
        &self.meeting_id
    }

    pub fn owner_wraps(&self, owner: &Owner) -> Result<Vec<WrapBody>> {
        owner_wraps(&self.keys, owner)
    }

    fn cipher(&self, kind: KeyKind) -> ContentCipher {
        ContentCipher::new(self.keys.key(kind))
    }

    pub fn seal_field(&self, field: &'static str, text: &str) -> Result<String> {
        let kind = field_kind(field).ok_or_else(|| anyhow!("campo desconhecido"))?;
        self.cipher(kind).seal_text(Context::new(&self.meeting_id, field), text).map_err(|_| anyhow!("não consegui cifrar {field}"))
    }

    fn open_field(&self, field: &'static str, sealed: &str) -> Result<String> {
        let kind = field_kind(field).ok_or_else(|| anyhow!("campo desconhecido"))?;
        self.cipher(kind).open_text(Context::new(&self.meeting_id, field), sealed).map_err(|_| anyhow!("não consegui abrir {field}"))
    }

    fn speaker_index(&mut self, name: &str) -> u32 {
        if let Some((index, _)) = self.speakers.iter().find(|(_, known)| known.as_str() == name) {
            return *index;
        }
        let index = self.speakers.keys().next_back().map_or(0, |last| last + 1);
        self.speakers.insert(index, name.to_string());
        index
    }

    pub fn add(&mut self, lines: &[Line]) -> BTreeSet<u32> {
        let mut changed = BTreeSet::new();
        for line in lines {
            let entry = Entry { key: line.key.clone(), speaker: line.speaker.clone(), text: line.text.clone(), start_ms: (line.seen_at - self.started_at).max(0) };
            self.speaker_index(&entry.speaker);
            let minute = minute_of(entry.start_ms);
            for (other, block) in self.minutes.iter_mut().filter(|(other, _)| **other != minute) {
                let before = block.len();
                block.retain(|known| known.key != entry.key);
                if block.len() != before {
                    changed.insert(*other);
                }
            }
            let block = self.minutes.entry(minute).or_default();
            match block.iter_mut().find(|known| known.key == entry.key) {
                Some(known) if *known == entry => continue,
                Some(known) => *known = entry,
                None => block.push(entry),
            }
            block.sort_by(|left, right| left.start_ms.cmp(&right.start_ms).then_with(|| left.key.cmp(&right.key)));
            changed.insert(minute);
        }
        changed
    }

    pub fn clear_lines(&mut self) -> BTreeSet<u32> {
        let minutes = self.minutes.keys().copied().collect();
        self.minutes.clear();
        minutes
    }

    pub fn remove_prefix(&mut self, prefix: &str) -> BTreeSet<u32> {
        let mut changed = BTreeSet::new();
        for (minute, block) in self.minutes.iter_mut() {
            let before = block.len();
            block.retain(|entry| !entry.key.starts_with(prefix));
            if block.len() != before {
                changed.insert(*minute);
            }
        }
        changed
    }

    fn index_of(&self, name: &str) -> u32 {
        self.speakers.iter().find(|(_, known)| known.as_str() == name).map_or(0, |(index, _)| *index)
    }

    pub fn lines(&self, minute: u32) -> Vec<BlockLine> {
        let block = self.minutes.get(&minute).map(Vec::as_slice).unwrap_or(&[]);
        block
            .iter()
            .enumerate()
            .map(|(position, entry)| {
                let end_ms = block.get(position + 1).map_or(entry.start_ms, |next| next.start_ms.max(entry.start_ms));
                BlockLine { speaker: self.index_of(&entry.speaker), text: entry.text.clone(), start_ms: entry.start_ms, end_ms }
            })
            .collect()
    }

    pub fn seal_block(&self, minute: u32) -> Result<String> {
        let body = serde_json::to_string(&self.lines(minute))?;
        self.cipher(KeyKind::Transcript).seal_text(Context::new(&self.meeting_id, &block_field(minute)), &body).map_err(|_| anyhow!("não consegui cifrar o minuto {minute}"))
    }

    fn speakers_text(&self) -> Result<String> {
        let named: BTreeMap<String, &String> = self.speakers.iter().map(|(index, name)| (index.to_string(), name)).collect();
        Ok(serde_json::to_string(&named)?)
    }

    pub async fn open_or_seal(client: &AveiaClient, owner: &Owner, meeting_id: &str, started_at: i64) -> Result<Self> {
        if let Some(existing) = client.sealed_meeting(meeting_id).await? {
            return Self::resume(owner, meeting_id, started_at, existing);
        }
        let recording = Self::new(meeting_id, started_at);
        client.seal_meeting(&recording.meeting_id, &BTreeMap::new(), &recording.owner_wraps(owner)?).await?;
        Ok(recording)
    }

    pub async fn resume_existing(client: &AveiaClient, owner: &Owner, meeting_id: &str, started_at: i64) -> Result<Self> {
        let existing = client.sealed_meeting(meeting_id).await?.ok_or_else(|| anyhow!("esta reunião foi gravada sem criptografia. Comece uma gravação nova para gravar cifrado."))?;
        Self::resume(owner, meeting_id, started_at, existing)
    }

    pub fn counted_from(mut self, started_at: i64) -> Self {
        self.started_at = started_at;
        self
    }

    pub async fn existing(client: &AveiaClient, owner: &Owner, meeting_id: &str) -> Result<Option<Self>> {
        let Some(existing) = client.sealed_meeting(meeting_id).await? else { return Ok(None) };
        Self::resume(owner, meeting_id, 0, existing).map(Some)
    }

    pub async fn without_summary(client: &AveiaClient, owner: &Owner, meeting_id: &str) -> Result<Option<Self>> {
        let Some(existing) = client.sealed_meeting(meeting_id).await? else { return Ok(None) };
        if existing.fields.contains_key(SUMMARY_FIELD) {
            return Ok(None);
        }
        Self::resume(owner, meeting_id, 0, existing).map(Some)
    }

    fn resume(owner: &Owner, meeting_id: &str, started_at: i64, existing: SealedMeeting) -> Result<Self> {
        let unwrap = |kind: KeyKind| -> Result<aveia_e2e::SymmetricKey> {
            let found = existing.wraps.iter().find(|wrap| wrap.kind == kind.as_str()).ok_or_else(|| anyhow!("falta a chave {} desta reunião", kind.as_str()))?;
            let bytes = URL_SAFE_NO_PAD.decode(&found.wrap).context("chave em formato inesperado")?;
            owner.identity.unwrap_key(&bytes).map_err(|_| anyhow!("a chave deste computador não abre esta reunião"))
        };
        let keys = MeetingKeys { owner: unwrap(KeyKind::Owner)?, summary: unwrap(KeyKind::Summary)?, transcript: unwrap(KeyKind::Transcript)? };
        let mut recording = Self::with_keys(meeting_id, started_at, keys);
        if let Some(sealed) = existing.fields.get(TITLE_FIELD) {
            match recording.open_field(TITLE_FIELD, sealed) {
                Ok(title) => recording.title = title.trim().to_string(),
                Err(error) => log::warn!("the sealed title of {meeting_id} did not open: {error}"),
            }
        }
        if let Some(sealed) = existing.fields.get(OWNER_NOTES_FIELD) {
            match recording.open_field(OWNER_NOTES_FIELD, sealed) {
                Ok(notes) => recording.prior_notes = notes,
                Err(error) => log::warn!("the sealed notes of {meeting_id} did not open: {error}"),
            }
        }
        if let Some(sealed) = existing.fields.get(SPEAKERS_FIELD) {
            let named: BTreeMap<String, String> = serde_json::from_str(&recording.open_field(SPEAKERS_FIELD, sealed)?).context("nomes em formato inesperado")?;
            recording.speakers = named.into_iter().filter_map(|(index, name)| index.parse().ok().map(|index| (index, name))).collect();
            recording.speakers_sent = recording.speakers.len();
        }
        for block in existing.blocks.unwrap_or_default() {
            let lines = open_block(&recording.keys, meeting_id, block.minute, &block.sealed)?;
            let entries = lines
                .into_iter()
                .enumerate()
                .map(|(position, line)| Entry {
                    key: format!("{PRIOR_KEY}:{}:{position}", block.minute),
                    speaker: recording.speakers.get(&line.speaker).cloned().unwrap_or_else(|| line.speaker.to_string()),
                    text: line.text,
                    start_ms: line.start_ms,
                })
                .collect();
            recording.minutes.insert(block.minute, entries);
        }
        Ok(recording)
    }

    pub async fn send(&mut self, client: &AveiaClient, minutes: &BTreeSet<u32>) -> Result<()> {
        if self.speakers.len() != self.speakers_sent {
            let mut fields = BTreeMap::new();
            fields.insert(SPEAKERS_FIELD, self.seal_field(SPEAKERS_FIELD, &self.speakers_text()?)?);
            client.seal_meeting(&self.meeting_id, &fields, &[]).await?;
            self.speakers_sent = self.speakers.len();
        }
        for minute in minutes {
            client.put_block(&self.meeting_id, *minute, &self.seal_block(*minute)?).await?;
        }
        Ok(())
    }

    pub async fn keep_title(&mut self, client: &AveiaClient, title: &str) -> Result<()> {
        let title = title.trim();
        if title.is_empty() || title == self.title {
            return Ok(());
        }
        let mut fields = BTreeMap::new();
        fields.insert(TITLE_FIELD, self.seal_field(TITLE_FIELD, title)?);
        client.seal_meeting(&self.meeting_id, &fields, &[]).await?;
        self.title = title.to_string();
        Ok(())
    }

    pub fn started_at(&self) -> i64 {
        self.started_at
    }

    pub fn finished(&self, title: &str, prints: Vec<crate::notes::PrintShot>) -> Finished {
        Finished {
            meeting_id: self.meeting_id.clone(),
            title: Some(title.trim()).filter(|given| !given.is_empty()).unwrap_or(&self.title).to_string(),
            keys: self.keys.clone(),
            started_at: self.started_at,
            speakers: self.speakers.clone(),
            lines: self.minutes.keys().flat_map(|minute| self.lines(*minute)).collect(),
            prints,
            merged_into: None,
            prior_notes: self.prior_notes.clone(),
        }
    }
}

pub fn take_prints(queue: &crate::queue::Queue, session: &str, started_at: i64) -> Vec<crate::notes::PrintShot> {
    let mut prints = Vec::new();
    loop {
        let batch = queue.next_screenshots(session, PRINTS_PER_READ).unwrap_or_default();
        if batch.is_empty() {
            break;
        }
        for screenshot in batch {
            if let Ok(data) = std::fs::read(&screenshot.path) {
                prints.push(crate::notes::PrintShot {
                    label: format!("P{}", prints.len() + 1),
                    offset_ms: (screenshot.at - started_at).max(0),
                    app: screenshot.context.app.clone(),
                    window: screenshot.context.window.clone(),
                    mime: crate::screenshot::mime_of(&screenshot.path).to_string(),
                    data,
                });
            }
            if queue.forget_screenshot(&screenshot).is_err() {
                return prints;
            }
        }
    }
    prints
}

pub fn owner_wraps(keys: &MeetingKeys, owner: &Owner) -> Result<Vec<WrapBody>> {
    let public = owner.identity.public().encryption;
    KeyKind::ALL
        .into_iter()
        .map(|kind| {
            let wrap = wrap_key_for(&public, keys.key(kind)).map_err(|_| anyhow!("não consegui embrulhar a chave da reunião"))?;
            Ok(WrapBody { email: owner.email.clone(), kind: kind.as_str(), key_version: owner.version, wrap: URL_SAFE_NO_PAD.encode(wrap) })
        })
        .collect()
}

pub fn start_body(wraps: &[WrapBody]) -> serde_json::Value {
    serde_json::json!({ "fields": {}, "wraps": wraps })
}

pub fn open_block(keys: &MeetingKeys, meeting_id: &str, minute: u32, sealed: &str) -> Result<Vec<BlockLine>> {
    let scope = meeting_id.to_lowercase();
    let text = ContentCipher::new(keys.key(KeyKind::Transcript)).open_text(Context::new(&scope, &block_field(minute)), sealed).map_err(|_| anyhow!("não consegui abrir o minuto {minute}"))?;
    serde_json::from_str(&text).context("bloco em formato inesperado")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(key: &str, speaker: &str, at: i64, text: &str) -> Line {
        Line { key: key.to_string(), speaker: speaker.to_string(), text: text.to_string(), seen_at: at }
    }

    fn owner() -> Owner {
        Owner { email: "owner@example.com".to_string(), version: 1, identity: Identity::generate() }
    }

    #[test]
    fn lines_land_in_the_minute_since_the_start() {
        assert_eq!(minute_of(0), 0);
        assert_eq!(minute_of(59_999), 0);
        assert_eq!(minute_of(60_000), 1);
        assert_eq!(minute_of(-5), 0);
        assert_eq!(minute_of(30 * 60 * 60 * 1000), LAST_MINUTE);
    }

    #[test]
    fn only_minutes_that_changed_are_sent_again() {
        let mut recording = SealedRecording::new("m1", 1_000);
        assert_eq!(recording.add(&[line("a", "Você", 2_000, "oi"), line("b", "Você", 66_000, "tudo bem")]), BTreeSet::from([0, 1]));
        assert_eq!(recording.add(&[line("a", "Você", 2_000, "oi")]), BTreeSet::new());
        assert_eq!(recording.add(&[line("c", "Pessoa 1", 3_000, "sim")]), BTreeSet::from([0]));
        assert_eq!(
            recording.lines(0),
            vec![
                BlockLine { speaker: 0, text: "oi".to_string(), start_ms: 1_000, end_ms: 2_000 },
                BlockLine { speaker: 1, text: "sim".to_string(), start_ms: 2_000, end_ms: 2_000 },
            ]
        );
    }

    #[test]
    fn a_line_that_moves_to_another_minute_leaves_the_old_one() {
        let mut recording = SealedRecording::new("m1", 0);
        recording.add(&[line("a", "Você", 59_000, "oi")]);
        assert_eq!(recording.add(&[line("a", "Você", 61_000, "oi")]), BTreeSet::from([0, 1]));
        assert!(recording.lines(0).is_empty());
        assert_eq!(recording.lines(1).len(), 1);
    }

    #[test]
    fn a_block_has_the_contract_shape() {
        let mut recording = SealedRecording::new("m1", 0);
        recording.add(&[line("a", "Você", 1_500, "oi")]);
        assert_eq!(serde_json::to_string(&recording.lines(0)).unwrap(), r#"[{"speaker":0,"text":"oi","startMs":1500,"endMs":1500}]"#);
        assert_eq!(recording.speakers_text().unwrap(), r#"{"0":"Você"}"#);
    }

    #[test]
    fn a_sealed_block_opens_with_the_transcript_key_only_in_its_minute() {
        let mut recording = SealedRecording::new("m1", 0);
        recording.add(&[line("a", "Você", 1_000, "café às três")]);
        let sealed = recording.seal_block(0).unwrap();
        assert!(sealed.starts_with("e2e:v1:"));
        assert!(!sealed.contains("café"));
        assert_eq!(open_block(&recording.keys, "m1", 0, &sealed).unwrap(), recording.lines(0));
        assert!(open_block(&recording.keys, "m1", 1, &sealed).is_err());
        assert!(open_block(&recording.keys, "m2", 0, &sealed).is_err());
        assert!(open_block(&MeetingKeys::generate(), "m1", 0, &sealed).is_err());
        let field = ContentCipher::new(&recording.keys.transcript).open_text(Context::new("m1", "transcript/0"), &sealed);
        assert!(field.is_ok());
    }

    #[test]
    fn removing_the_call_lines_empties_their_minutes() {
        let mut recording = SealedRecording::new("m1", 0);
        recording.add(&[line("s-sys-1", "Chamada", 1_000, "um"), line("s-mic-1", "Você", 70_000, "dois")]);
        assert_eq!(recording.remove_prefix("s-sys-"), BTreeSet::from([0]));
        assert!(recording.lines(0).is_empty());
        let sealed = recording.seal_block(0).unwrap();
        assert!(open_block(&recording.keys, "m1", 0, &sealed).unwrap().is_empty());
    }

    #[test]
    fn the_owner_gets_one_wrap_per_key_that_opens_with_their_identity() {
        let recording = SealedRecording::new("m1", 0);
        let owner = owner();
        let wraps = recording.owner_wraps(&owner).unwrap();
        assert_eq!(wraps.iter().map(|wrap| wrap.kind).collect::<Vec<_>>(), vec!["owner", "summary", "transcript"]);
        for wrap in &wraps {
            let bytes = URL_SAFE_NO_PAD.decode(&wrap.wrap).unwrap();
            assert_eq!(bytes.len(), 80);
            let kind = KeyKind::parse(wrap.kind).unwrap();
            assert_eq!(owner.identity.unwrap_key(&bytes).unwrap().as_bytes(), recording.keys.key(kind).as_bytes());
        }
    }

    #[test]
    fn the_start_carries_the_owner_wraps_and_no_fields() {
        let keys = MeetingKeys::generate();
        let wraps = owner_wraps(&keys, &owner()).unwrap();
        let body = start_body(&wraps);
        assert_eq!(body["fields"], serde_json::json!({}));
        assert_eq!(body["wraps"].as_array().unwrap().len(), 3);
        assert_eq!(body["wraps"][0]["keyVersion"], 1);
        assert_eq!(body["wraps"][0]["email"], "owner@example.com");
    }

    #[test]
    fn the_scope_is_the_meeting_id_in_lowercase() {
        let recording = SealedRecording::new("M1AB", 0);
        let sealed = recording.seal_field("title", "Plano").unwrap();
        assert_eq!(ContentCipher::new(&recording.keys.summary).open_text(Context::new("m1ab", "title"), &sealed).unwrap(), "Plano");
        let block = recording.seal_block(0).unwrap();
        assert!(open_block(&recording.keys, "M1AB", 0, &block).is_ok());
    }

    #[test]
    fn fields_are_sealed_with_the_meeting_id_as_scope() {
        let recording = SealedRecording::new("m1", 0);
        let sealed = recording.seal_field("title", "Planejamento").unwrap();
        assert_eq!(ContentCipher::new(&recording.keys.summary).open_text(Context::new("m1", "title"), &sealed).unwrap(), "Planejamento");
        assert!(recording.seal_field("unknown", "x").is_err());
    }

    #[test]
    fn continuing_a_meeting_keeps_its_keys_speakers_and_earlier_lines() {
        let owner = owner();
        let mut first = SealedRecording::new("m1", 0);
        first.add(&[line("a", "Você", 1_000, "antes"), line("b", "Pessoa 1", 2_000, "também")]);
        let wraps = first.owner_wraps(&owner).unwrap();
        let existing = SealedMeeting {
            fields: BTreeMap::from([(SPEAKERS_FIELD.to_string(), first.seal_field(SPEAKERS_FIELD, &first.speakers_text().unwrap()).unwrap())]),
            wraps: wraps.iter().map(|wrap| ReadWrap { kind: wrap.kind.to_string(), wrap: wrap.wrap.clone() }).collect(),
            blocks: Some(vec![ReadBlock { minute: 0, sealed: first.seal_block(0).unwrap() }]),
        };
        let mut resumed = SealedRecording::resume(&owner, "m1", 0, existing).unwrap();
        assert_eq!(resumed.keys.transcript.as_bytes(), first.keys.transcript.as_bytes());
        assert_eq!(resumed.add(&[line("c", "Você", 3_000, "depois")]), BTreeSet::from([0]));
        assert_eq!(resumed.lines(0).iter().map(|found| (found.speaker, found.text.as_str())).collect::<Vec<_>>(), vec![(0, "antes"), (1, "também"), (0, "depois")]);
        assert_eq!(resumed.speakers_sent, 2);
    }

    #[test]
    fn a_resumed_meeting_keeps_its_sealed_title_when_no_title_is_given() {
        let owner = owner();
        let first = SealedRecording::new("m1", 0);
        let wraps = first.owner_wraps(&owner).unwrap();
        let existing = SealedMeeting {
            fields: BTreeMap::from([(TITLE_FIELD.to_string(), first.seal_field(TITLE_FIELD, " Daily do time ").unwrap())]),
            wraps: wraps.iter().map(|wrap| ReadWrap { kind: wrap.kind.to_string(), wrap: wrap.wrap.clone() }).collect(),
            blocks: None,
        };
        let resumed = SealedRecording::resume(&owner, "m1", 0, existing).unwrap();
        assert_eq!(resumed.finished("", Vec::new()).title, "Daily do time");
        assert_eq!(resumed.finished("Outro nome", Vec::new()).title, "Outro nome");
    }

    #[tokio::test]
    async fn the_call_title_is_sealed_on_the_server_once() {
        let server = crate::upload::stub::serve(|_| (200, r#"{"fields":["title"],"wraps":0}"#.to_string()));
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        let mut recording = SealedRecording::new("m1", 0);
        recording.keep_title(&client, "  ").await.unwrap();
        recording.keep_title(&client, " Daily do time ").await.unwrap();
        recording.keep_title(&client, "Daily do time").await.unwrap();
        let seen = server.seen.lock().unwrap().clone();
        assert_eq!(seen.iter().map(|call| (call.method.as_str(), call.path.as_str())).collect::<Vec<_>>(), vec![("PUT", "/api/app/e2e/meetings/m1")]);
        let body: serde_json::Value = serde_json::from_slice(&seen[0].body).unwrap();
        let sealed = body["fields"]["title"].as_str().unwrap();
        assert_eq!(ContentCipher::new(&recording.keys.summary).open_text(Context::new("m1", "title"), sealed).unwrap(), "Daily do time");
        assert!(!String::from_utf8_lossy(&seen[0].body).contains("Daily"));
        assert_eq!(recording.finished("", Vec::new()).title, "Daily do time");
    }

    #[test]
    fn a_meeting_from_another_owner_does_not_resume() {
        let recording = SealedRecording::new("m1", 0);
        let wraps = recording.owner_wraps(&owner()).unwrap();
        let existing = SealedMeeting { fields: BTreeMap::new(), wraps: wraps.iter().map(|wrap| ReadWrap { kind: wrap.kind.to_string(), wrap: wrap.wrap.clone() }).collect(), blocks: None };
        assert!(SealedRecording::resume(&owner(), "m1", 0, existing).is_err());
    }

    #[test]
    fn screenshots_go_to_the_notes_step_and_leave_the_disk() {
        let folder = tempfile::tempdir().unwrap();
        let queue = crate::queue::Queue::open_at(&folder.path().join("queue.db")).unwrap();
        let shot = folder.path().join("shot.png");
        std::fs::write(&shot, [1u8, 2, 3]).unwrap();
        queue.push_screenshot("sess1234abcd", 5_000, &shot, &crate::screenshot::Context { app: Some("Meet".to_string()), window: None }).unwrap();
        let prints = take_prints(&queue, "sess1234abcd", 1_000);
        assert_eq!(prints.len(), 1);
        assert_eq!(prints[0].label, "P1");
        assert_eq!(prints[0].offset_ms, 4_000);
        assert_eq!(prints[0].data, vec![1, 2, 3]);
        assert_eq!(prints[0].mime, "image/png");
        assert!(!shot.exists());
        assert_eq!(queue.pending_screenshots("sess1234abcd").unwrap(), 0);
    }

    #[test]
    fn the_finished_handler_receives_the_keys_and_lines() {
        let seen = Arc::new(Mutex::new(None));
        let sink = seen.clone();
        on_finished(move |finished| *sink.lock().unwrap() = Some(finished));
        let mut recording = SealedRecording::new("m1", 0);
        recording.add(&[line("a", "Você", 1_000, "oi")]);
        hand_off(recording.finished(" Planejamento ", Vec::new()));
        let got = seen.lock().unwrap().take().unwrap();
        assert_eq!(got.meeting_id, "m1");
        assert_eq!(got.title, "Planejamento");
        assert_eq!(got.lines.len(), 1);
        assert_eq!(got.speakers.get(&0).map(String::as_str), Some("Você"));
    }
}
