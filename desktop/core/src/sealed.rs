use crate::api::{AveiaClient, MeetingSummary};
use crate::library::{ApiError, Generated, LiveLine, Task};
use anyhow::{anyhow, bail, Context, Result};
use aveia_e2e::{ContentCipher, Context as Place, Identity, KeyKind, SymmetricKey};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

const MEETINGS_PATH: &str = "/api/app/e2e/meetings";
pub const MAX_IDS_PER_LOOKUP: usize = 100;
pub const MAX_IDS_WITH_TASKS: usize = 30;
const MINUTE_MS: i64 = 60_000;
pub const LINK_SECRET_FIELD: &str = "linkSecret";
pub const TEAM_KEY_WAITING: &str = "Esta reunião é do time e abre quando um membro do time liberar a chave do time para você no app.";
pub const LINK_DID_NOT_OPEN: &str = "Este link não abre mais a reunião. Peça a quem compartilhou um link novo ou acesso à reunião.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SealedField {
    Title,
    Participants,
    Summary,
    Tasks,
    Speakers,
    OwnerNotes,
}

impl SealedField {
    pub const ALL: [SealedField; 6] = [SealedField::Title, SealedField::Participants, SealedField::Summary, SealedField::Tasks, SealedField::Speakers, SealedField::OwnerNotes];

    pub fn name(self) -> &'static str {
        match self {
            SealedField::Title => "title",
            SealedField::Participants => "participants",
            SealedField::Summary => "summary",
            SealedField::Tasks => "tasks",
            SealedField::Speakers => "speakers",
            SealedField::OwnerNotes => "ownerNotes",
        }
    }

    pub fn kind(self) -> KeyKind {
        match self {
            SealedField::Title | SealedField::Participants | SealedField::Summary | SealedField::Tasks => KeyKind::Summary,
            SealedField::Speakers => KeyKind::Transcript,
            SealedField::OwnerNotes => KeyKind::Owner,
        }
    }
}

fn known() -> &'static Mutex<HashSet<String>> {
    static KNOWN: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    KNOWN.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn remember(meeting_id: &str) {
    if let Ok(mut known) = known().lock() {
        known.insert(meeting_id.to_lowercase());
    }
}

pub fn is_sealed(meeting_id: &str) -> bool {
    known().lock().is_ok_and(|known| known.contains(&meeting_id.to_lowercase()))
}

fn links() -> &'static Mutex<HashMap<String, String>> {
    static LINKS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    LINKS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn remember_link(meeting_id: &str, fragment: &str) -> bool {
    if aveia_e2e::link::secret_from_fragment(fragment).is_err() {
        return false;
    }
    links().lock().map(|mut links| links.insert(meeting_id.to_lowercase(), fragment.trim_start_matches('#').to_string())).is_ok()
}

pub fn link_secret_for(meeting_id: &str) -> Option<SymmetricKey> {
    let fragment = links().lock().ok()?.get(&meeting_id.to_lowercase()).cloned()?;
    aveia_e2e::link::secret_from_fragment(&fragment).ok()
}

pub fn block_field(minute: u32) -> String {
    format!("transcript/{minute}")
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealedWrap {
    pub kind: String,
    pub key_version: u32,
    pub wrap: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct SealedLinkWrap {
    pub kind: String,
    pub sealed: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealedTeamWrap {
    pub kind: String,
    pub folder_id: String,
    pub team_key_version: u32,
    pub wrap: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct SealedBlock {
    pub minute: u32,
    pub sealed: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct SealedMeeting {
    #[serde(default)]
    pub id: String,
    #[serde(default, rename = "changedAt")]
    pub version: String,
    #[serde(default)]
    pub fields: BTreeMap<String, String>,
    #[serde(default)]
    pub wraps: Vec<SealedWrap>,
    #[serde(default, rename = "teamWraps")]
    pub team_wraps: Vec<SealedTeamWrap>,
    #[serde(default, rename = "linkWraps")]
    pub link_wraps: Vec<SealedLinkWrap>,
    #[serde(default)]
    pub blocks: Option<Vec<SealedBlock>>,
}

#[derive(Deserialize)]
struct MeetingAnswer {
    meeting: SealedMeeting,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadWrap {
    pub key_version: u32,
    pub wrap: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadTeamWrap {
    pub folder_id: String,
    pub team_key_version: u32,
    pub wrap: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealedHead {
    pub id: String,
    #[serde(default, rename = "changedAt")]
    pub version: String,
    #[serde(default)]
    pub fields: BTreeMap<String, String>,
    #[serde(default)]
    pub wrap: Option<HeadWrap>,
    #[serde(default)]
    pub team_wrap: Option<HeadTeamWrap>,
}

impl SealedHead {
    pub fn wraps(&self) -> Vec<SealedWrap> {
        self.wrap.iter().map(|wrap| SealedWrap { kind: KeyKind::Summary.as_str().to_string(), key_version: wrap.key_version, wrap: wrap.wrap.clone() }).collect()
    }

    pub fn team_wraps(&self) -> Vec<SealedTeamWrap> {
        self.team_wrap.iter().map(|wrap| SealedTeamWrap { kind: KeyKind::Summary.as_str().to_string(), folder_id: wrap.folder_id.clone(), team_key_version: wrap.team_key_version, wrap: wrap.wrap.clone() }).collect()
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct OpenedTasks {
    pub meeting_id: String,
    pub title: Option<String>,
    pub tasks: Vec<Task>,
}

#[derive(Deserialize)]
struct HeadsAnswer {
    #[serde(default)]
    meetings: Vec<SealedHead>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LinkWrapOut {
    pub kind: &'static str,
    pub sealed: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LinkWrite {
    pub fields: BTreeMap<&'static str, String>,
    #[serde(rename = "linkWraps")]
    pub link_wraps: Vec<LinkWrapOut>,
    #[serde(skip)]
    pub fragment: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LinkPlan {
    Keep(String),
    Write(LinkWrite),
}

#[derive(Serialize)]
struct FieldsUpdate<'a> {
    fields: &'a BTreeMap<&'static str, String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Participant {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub email: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpokenLine {
    pub speaker: u32,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub start_ms: i64,
    #[serde(default)]
    pub end_ms: i64,
}

pub struct MeetingKeys {
    scope: String,
    keys: HashMap<KeyKind, SymmetricKey>,
}

impl MeetingKeys {
    pub fn open(identity: &Identity, meeting_id: &str, wraps: &[SealedWrap]) -> Self {
        let mut keys = HashMap::new();
        for wrap in wraps {
            let Some(kind) = KeyKind::parse(&wrap.kind) else { continue };
            let opened = URL_SAFE_NO_PAD.decode(&wrap.wrap).ok().and_then(|bytes| identity.unwrap_key(&bytes).ok());
            match opened {
                Some(key) => {
                    keys.insert(kind, key);
                }
                None => log::warn!("a {} key of a sealed meeting did not open with this device key", kind.as_str()),
            }
        }
        Self { scope: meeting_id.to_lowercase(), keys }
    }

    pub fn add(&mut self, opened: Vec<(KeyKind, SymmetricKey)>) {
        for (kind, key) in opened {
            if kind != KeyKind::Owner {
                self.keys.entry(kind).or_insert(key);
            }
        }
    }

    pub fn add_link(&mut self, secret: &SymmetricKey, wraps: &[SealedLinkWrap]) {
        for wrap in wraps {
            let Some(kind) = KeyKind::parse(&wrap.kind).filter(|kind| *kind != KeyKind::Owner) else { continue };
            if self.keys.contains_key(&kind) {
                continue;
            }
            match aveia_e2e::link::open_link_wrap(secret, &self.scope, kind, &wrap.sealed) {
                Ok(key) => {
                    self.keys.insert(kind, key);
                }
                Err(_) => log::warn!("a {} key of a sealed meeting did not open with the link", kind.as_str()),
            }
        }
    }

    pub fn holds(&self, kind: KeyKind) -> bool {
        self.keys.contains_key(&kind)
    }

    pub fn is_empty(&self) -> bool {
        self.keys.is_empty()
    }

    fn cipher(&self, kind: KeyKind) -> Result<ContentCipher> {
        self.keys.get(&kind).map(ContentCipher::new).ok_or_else(|| anyhow!("este computador não tem a chave dessa parte da reunião"))
    }

    pub fn open_text(&self, kind: KeyKind, field: &str, sealed: &str) -> Result<String> {
        self.cipher(kind)?.open_text(Place::new(&self.scope, field), sealed).map_err(|error| anyhow!("{field}: {error}"))
    }

    pub fn seal(&self, field: SealedField, text: &str) -> Result<String> {
        self.cipher(field.kind())?.seal_text(Place::new(&self.scope, field.name()), text).map_err(|error| anyhow!("{}: {error}", field.name()))
    }

    fn open_field(&self, meeting: &SealedMeeting, field: SealedField, broken: &mut Vec<String>) -> Option<String> {
        let sealed = meeting.fields.get(field.name())?;
        if !self.holds(field.kind()) {
            return None;
        }
        match self.open_text(field.kind(), field.name(), sealed) {
            Ok(text) => Some(text),
            Err(error) => {
                log::warn!("a sealed field did not open: {error}");
                broken.push(field.name().to_string());
                None
            }
        }
    }
}

pub struct OpenedMeeting {
    pub id: String,
    pub version: String,
    pub title: Option<String>,
    pub participants: Vec<Participant>,
    pub summary: Option<String>,
    pub tasks: Vec<Task>,
    pub speakers: BTreeMap<String, String>,
    pub owner_notes: Option<String>,
    pub lines: Option<Vec<SpokenLine>>,
    pub broken: Vec<String>,
    keys: MeetingKeys,
    link_secret: Option<SymmetricKey>,
    link_kinds: Vec<KeyKind>,
}

fn parsed<T: serde::de::DeserializeOwned + Default>(field: SealedField, text: Option<String>, broken: &mut Vec<String>) -> T {
    let Some(text) = text else { return T::default() };
    serde_json::from_str(&text).unwrap_or_else(|_| {
        log::warn!("the sealed {} field is not in the expected shape", field.name());
        broken.push(field.name().to_string());
        T::default()
    })
}

impl OpenedMeeting {
    pub fn open(identity: &Identity, meeting_id: &str, meeting: &SealedMeeting) -> Result<Self> {
        Self::open_with(Some(identity), None, Vec::new(), meeting_id, meeting)
    }

    #[cfg(test)]
    pub(crate) fn for_tests(id: &str, title: Option<String>, participants: Vec<Participant>, summary: Option<String>, speakers: BTreeMap<String, String>, owner_notes: Option<String>, lines: Option<Vec<SpokenLine>>) -> Self {
        Self {
            id: id.to_string(),
            version: String::new(),
            title,
            participants,
            summary,
            tasks: Vec::new(),
            speakers,
            owner_notes,
            lines,
            broken: Vec::new(),
            keys: MeetingKeys { scope: id.to_lowercase(), keys: HashMap::new() },
            link_secret: None,
            link_kinds: Vec::new(),
        }
    }

    pub fn open_with(identity: Option<&Identity>, link: Option<&SymmetricKey>, team_keys: Vec<(KeyKind, SymmetricKey)>, meeting_id: &str, meeting: &SealedMeeting) -> Result<Self> {
        let mut keys = match identity {
            Some(identity) => MeetingKeys::open(identity, meeting_id, &meeting.wraps),
            None => MeetingKeys { scope: meeting_id.to_lowercase(), keys: HashMap::new() },
        };
        keys.add(team_keys);
        if let Some(secret) = link {
            keys.add_link(secret, &meeting.link_wraps);
        }
        if keys.is_empty() {
            if link.is_some() {
                bail!("{LINK_DID_NOT_OPEN}");
            }
            if !meeting.team_wraps.is_empty() {
                bail!("{TEAM_KEY_WAITING}");
            }
            bail!("Esta reunião não abre com a chave deste computador.");
        }
        let mut broken = Vec::new();
        let title = keys.open_field(meeting, SealedField::Title, &mut broken);
        let participants_text = keys.open_field(meeting, SealedField::Participants, &mut broken);
        let participants = parsed(SealedField::Participants, participants_text, &mut broken);
        let summary = keys.open_field(meeting, SealedField::Summary, &mut broken);
        let tasks_text = keys.open_field(meeting, SealedField::Tasks, &mut broken);
        let tasks = parsed(SealedField::Tasks, tasks_text, &mut broken);
        let speakers_text = keys.open_field(meeting, SealedField::Speakers, &mut broken);
        let speakers = parsed(SealedField::Speakers, speakers_text, &mut broken);
        let owner_notes = keys.open_field(meeting, SealedField::OwnerNotes, &mut broken);
        let lines = match (&meeting.blocks, keys.holds(KeyKind::Transcript)) {
            (Some(blocks), true) => Some(open_blocks(&keys, blocks, &mut broken)),
            _ => None,
        };
        let link_secret = meeting
            .fields
            .get(LINK_SECRET_FIELD)
            .filter(|_| keys.holds(KeyKind::Owner))
            .and_then(|sealed| keys.open_text(KeyKind::Owner, LINK_SECRET_FIELD, sealed).map_err(|error| log::warn!("the link secret did not open: {error}")).ok())
            .and_then(|fragment| aveia_e2e::link::secret_from_fragment(&fragment).ok());
        let mut link_kinds: Vec<KeyKind> = meeting.link_wraps.iter().filter_map(|wrap| KeyKind::parse(&wrap.kind)).collect();
        link_kinds.sort_by_key(|kind| kind.as_str());
        link_kinds.dedup();
        Ok(Self { id: meeting_id.to_string(), version: meeting.version.clone(), title, participants, summary, tasks, speakers, owner_notes, lines, broken, keys, link_secret, link_kinds })
    }

    pub fn link_plan(&self, share_transcript: bool) -> Result<Option<LinkPlan>> {
        if !self.keys.holds(KeyKind::Owner) {
            return Ok(None);
        }
        let mut wanted = vec![KeyKind::Summary];
        if share_transcript && self.keys.holds(KeyKind::Transcript) {
            wanted.push(KeyKind::Transcript);
        }
        wanted.sort_by_key(|kind| kind.as_str());
        if let Some(secret) = &self.link_secret {
            if self.link_kinds == wanted {
                return Ok(Some(LinkPlan::Keep(aveia_e2e::link::link_fragment(secret))));
            }
        }
        let secret = match &self.link_secret {
            Some(secret) if !self.link_kinds.is_empty() => secret.clone(),
            _ => SymmetricKey::generate(),
        };
        let fragment = aveia_e2e::link::link_fragment(&secret);
        let mut link_wraps = Vec::new();
        for kind in wanted {
            let key = self.keys.keys.get(&kind).ok_or_else(|| anyhow!("este computador não tem a chave dessa parte da reunião"))?;
            let sealed = aveia_e2e::link::seal_link_wrap(&secret, &self.keys.scope, kind, key).map_err(|error| anyhow!("não consegui criar o link: {error}"))?;
            link_wraps.push(LinkWrapOut { kind: kind.as_str(), sealed });
        }
        let fields = BTreeMap::from([(LINK_SECRET_FIELD, self.keys.cipher(KeyKind::Owner)?.seal_text(Place::new(&self.keys.scope, LINK_SECRET_FIELD), &fragment).map_err(|error| anyhow!("{LINK_SECRET_FIELD}: {error}"))?)]);
        Ok(Some(LinkPlan::Write(LinkWrite { fields, link_wraps, fragment })))
    }

    pub fn can_seal(&self, field: SealedField) -> bool {
        self.keys.holds(field.kind())
    }

    pub fn seal(&self, field: SealedField, text: &str) -> Result<String> {
        self.keys.seal(field, text)
    }

    pub fn speaker_name(&self, speaker: u32) -> String {
        self.speakers.get(&speaker.to_string()).map(|name| name.trim()).filter(|name| !name.is_empty()).map(str::to_string).unwrap_or_else(|| format!("Pessoa {}", speaker + 1))
    }

    pub fn live_lines(&self, started_at: Option<chrono::DateTime<chrono::Utc>>) -> Vec<LiveLine> {
        let Some(lines) = &self.lines else { return Vec::new() };
        lines
            .iter()
            .enumerate()
            .map(|(index, line)| LiveLine {
                key: format!("{}:{index}", line.start_ms),
                at: started_at.map(|start| (start + chrono::Duration::milliseconds(line.start_ms)).to_rfc3339()).unwrap_or_default(),
                source: None,
                speaker: self.speaker_name(line.speaker),
                text: line.text.clone(),
                updated_at: String::new(),
            })
            .collect()
    }
}

fn open_blocks(keys: &MeetingKeys, blocks: &[SealedBlock], broken: &mut Vec<String>) -> Vec<SpokenLine> {
    let mut ordered: Vec<&SealedBlock> = blocks.iter().collect();
    ordered.sort_by_key(|block| block.minute);
    let mut lines = Vec::new();
    for block in ordered {
        let field = block_field(block.minute);
        let opened = keys.open_text(KeyKind::Transcript, &field, &block.sealed).and_then(|text| serde_json::from_str::<Vec<SpokenLine>>(&text).context("bloco em formato inesperado"));
        match opened {
            Ok(mut found) => {
                found.retain(|line| !line.text.trim().is_empty());
                found.sort_by_key(|line| line.start_ms);
                lines.extend(found);
            }
            Err(error) => {
                log::warn!("a transcript block did not open: {error}");
                broken.push(field);
            }
        }
    }
    lines
}

pub fn minute_of(start_ms: i64) -> u32 {
    u32::try_from(start_ms.max(0) / MINUTE_MS).unwrap_or(u32::MAX)
}

pub fn note_body(text: &str) -> Option<Generated> {
    match serde_json::from_str::<Generated>(text) {
        Ok(generated) => Some(generated),
        Err(error) => {
            log::warn!("a sealed summary did not parse: {error}");
            None
        }
    }
}

fn not_found(error: &anyhow::Error) -> bool {
    error.downcast_ref::<ApiError>().is_some_and(|found| found.status == 404)
}

fn checked_id(id: &str) -> Result<&str> {
    if crate::library::valid_id(id) {
        Ok(id)
    } else {
        Err(anyhow!("id inválido"))
    }
}

impl AveiaClient {
    pub async fn sealed_meeting_to_open(&self, id: &str) -> Result<Option<SealedMeeting>> {
        match self.read::<MeetingAnswer>(&format!("{MEETINGS_PATH}/{}", checked_id(id)?), &[]).await {
            Ok(answer) => Ok(Some(answer.meeting)),
            Err(error) if not_found(&error) => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub async fn sealed_heads(&self, ids: &[String]) -> Result<Vec<SealedHead>> {
        self.heads(ids, None).await
    }

    pub async fn sealed_heads_with_tasks(&self, ids: &[String]) -> Result<Vec<SealedHead>> {
        self.heads(ids, Some("tasks")).await
    }

    pub async fn sealed_heads_with_summary(&self, ids: &[String]) -> Result<Vec<SealedHead>> {
        self.heads(ids, Some("summary")).await
    }

    async fn heads(&self, ids: &[String], with: Option<&str>) -> Result<Vec<SealedHead>> {
        let mut wanted: Vec<&String> = ids.iter().filter(|id| crate::library::valid_id(id)).collect();
        wanted.sort();
        wanted.dedup();
        let mut found = Vec::new();
        for group in wanted.chunks(if with.is_some() { MAX_IDS_WITH_TASKS } else { MAX_IDS_PER_LOOKUP }) {
            let mut query: Vec<(&str, String)> = group.iter().map(|id| ("ids", (*id).clone())).collect();
            if let Some(extra) = with {
                query.push(("with", extra.to_string()));
            }
            let answer: HeadsAnswer = self.read(MEETINGS_PATH, &query).await?;
            found.extend(answer.meetings.into_iter().filter(|meeting| group.contains(&&meeting.id)));
        }
        Ok(found)
    }

    pub async fn save_link(&self, id: &str, write: &LinkWrite) -> Result<()> {
        if write.fields.values().chain(write.link_wraps.iter().map(|wrap| &wrap.sealed)).any(|value| !aveia_e2e::content::is_sealed_text(value)) {
            bail!("o app só manda campo cifrado");
        }
        self.write(reqwest::Method::PUT, &format!("{MEETINGS_PATH}/{}", checked_id(id)?), Some(write)).await?;
        Ok(())
    }

    pub async fn save_sealed_fields(&self, id: &str, fields: &BTreeMap<&'static str, String>) -> Result<()> {
        if fields.values().any(|value| !aveia_e2e::content::is_sealed_text(value)) {
            bail!("o app só manda campo cifrado");
        }
        self.write(reqwest::Method::PUT, &format!("{MEETINGS_PATH}/{}", checked_id(id)?), Some(&FieldsUpdate { fields })).await?;
        Ok(())
    }
}

pub async fn open_meeting(client: &AveiaClient, identity: Option<&Identity>, id: &str) -> Result<Option<OpenedMeeting>> {
    let Some(sealed) = client.sealed_meeting_to_open(id).await? else { return Ok(None) };
    let link = link_secret_for(id);
    let personal: HashSet<&str> = sealed.wraps.iter().map(|wrap| wrap.kind.as_str()).collect();
    let owed: Vec<SealedTeamWrap> = sealed.team_wraps.iter().filter(|wrap| !personal.contains(wrap.kind.as_str())).cloned().collect();
    let team_keys = match crate::teams::open_team_meeting_keys(client, &owed).await {
        Ok(keys) => keys,
        Err(error) => {
            log::warn!("could not open the team keys of a meeting: {error}");
            Vec::new()
        }
    };
    let id = id.to_string();
    let secret = identity.map(crate::keys::identity_to_text);
    let opened = tokio::task::spawn_blocking(move || {
        let identity = secret.map(|text| crate::keys::identity_from_text(&text)).transpose()?;
        OpenedMeeting::open_with(identity.as_ref(), link.as_ref(), team_keys, &id, &sealed)
    })
    .await
    .context("open task stopped")??;
    Ok(Some(opened))
}

pub async fn ensure_link(client: &AveiaClient, opened: &OpenedMeeting, share_transcript: bool) -> Result<Option<String>> {
    match opened.link_plan(share_transcript)? {
        None => Ok(None),
        Some(LinkPlan::Keep(fragment)) => Ok(Some(fragment)),
        Some(LinkPlan::Write(write)) => {
            client.save_link(&opened.id, &write).await?;
            Ok(Some(write.fragment))
        }
    }
}

pub async fn reseal(client: &AveiaClient, identity: &Identity, id: &str, field: SealedField, text: &str) -> Result<()> {
    let sealed = client.sealed_meeting_to_open(id).await?.ok_or_else(|| anyhow!("Não encontrei essa reunião."))?;
    let keys = MeetingKeys::open(identity, id, &sealed.wraps);
    let value = keys.seal(field, text)?;
    client.save_sealed_fields(id, &BTreeMap::from([(field.name(), value)])).await
}

pub fn open_titles(identity: &Identity, heads: &[SealedHead]) -> HashMap<String, String> {
    heads
        .iter()
        .filter_map(|head| {
            head.wrap.as_ref()?;
            let sealed = head.fields.get(SealedField::Title.name())?;
            let keys = MeetingKeys::open(identity, &head.id, &head.wraps());
            let title = keys.open_text(KeyKind::Summary, SealedField::Title.name(), sealed).map_err(|error| log::warn!("a sealed title did not open: {error}")).ok()?;
            Some((head.id.clone(), title))
        })
        .collect()
}

pub fn open_tasks(identity: Option<&Identity>, mut team_keys: HashMap<String, Vec<(KeyKind, SymmetricKey)>>, heads: &[SealedHead]) -> Vec<OpenedTasks> {
    heads
        .iter()
        .filter_map(|head| {
            let mut keys = match identity {
                Some(identity) => MeetingKeys::open(identity, &head.id, &head.wraps()),
                None => MeetingKeys { scope: head.id.to_lowercase(), keys: HashMap::new() },
            };
            keys.add(team_keys.remove(&head.id).unwrap_or_default());
            let sealed = head.fields.get(SealedField::Tasks.name())?;
            let text = keys.open_text(KeyKind::Summary, SealedField::Tasks.name(), sealed).map_err(|error| log::warn!("sealed tasks did not open: {error}")).ok()?;
            let tasks: Vec<Task> = serde_json::from_str(&text).map_err(|error| log::warn!("sealed tasks are not in the expected shape: {error}")).ok()?;
            let title = head.fields.get(SealedField::Title.name()).and_then(|sealed| keys.open_text(KeyKind::Summary, SealedField::Title.name(), sealed).map_err(|error| log::warn!("a sealed title did not open: {error}")).ok());
            Some(OpenedTasks { meeting_id: head.id.clone(), title, tasks })
        })
        .collect()
}

pub async fn sealed_tasks(client: &AveiaClient, identity: Option<&Identity>, ids: &[String]) -> Result<Vec<OpenedTasks>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let heads = client.sealed_heads_with_tasks(ids).await?;
    let owed: Vec<(String, Vec<SealedTeamWrap>)> = heads.iter().filter(|head| head.wrap.is_none() && head.team_wrap.is_some()).map(|head| (head.id.clone(), head.team_wraps())).collect();
    let team_keys = match crate::teams::open_team_meeting_keys_each(client, &owed).await {
        Ok(keys) => keys,
        Err(error) => {
            log::warn!("could not open the team keys of sealed tasks: {error}");
            HashMap::new()
        }
    };
    Ok(open_tasks(identity, team_keys, &heads))
}

pub fn untitled(meeting: &MeetingSummary) -> String {
    match meeting.clock.as_deref().filter(|clock| !clock.is_empty()) {
        Some(clock) => format!("Reunião das {clock}"),
        None => "Reunião".to_string(),
    }
}

pub async fn fill_titles(client: &AveiaClient, identity: Option<&Identity>, meetings: Vec<&mut MeetingSummary>) -> Result<()> {
    let mut sealed: Vec<&mut MeetingSummary> = meetings.into_iter().filter(|meeting| meeting.sealed).collect();
    if sealed.is_empty() {
        return Ok(());
    }
    let opened = match identity {
        Some(identity) => {
            let ids: Vec<String> = sealed.iter().map(|meeting| meeting.id.clone()).collect();
            client.sealed_heads(&ids).await.map(|heads| open_titles(identity, &heads))
        }
        None => Ok(HashMap::new()),
    };
    let (titles, outcome) = match opened {
        Ok(titles) => (titles, Ok(())),
        Err(error) => (HashMap::new(), Err(error)),
    };
    for meeting in sealed.iter_mut() {
        meeting.title = titles.get(&meeting.id).map(|title| title.trim()).filter(|title| !title.is_empty()).map(str::to_string).unwrap_or_else(|| untitled(meeting));
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::upload::stub::serve;
    use aveia_e2e::wrap::wrap_key_for;

    const TOKEN: &str = "token-de-teste-com-tamanho";
    const MEETING: &str = "0d6f1c9e-7d2b-4f6a-9a51-2b7c3e1f8a40";

    struct Written {
        keys: aveia_e2e::MeetingKeys,
        meeting: SealedMeeting,
    }

    fn wrap_for(identity: &Identity, keys: &aveia_e2e::MeetingKeys, kind: KeyKind) -> SealedWrap {
        SealedWrap { kind: kind.as_str().to_string(), key_version: 1, wrap: URL_SAFE_NO_PAD.encode(wrap_key_for(&identity.public().encryption, keys.key(kind)).unwrap()) }
    }

    fn seal(keys: &aveia_e2e::MeetingKeys, kind: KeyKind, field: &str, text: &str) -> String {
        ContentCipher::new(keys.key(kind)).seal_text(Place::new(MEETING, field), text).unwrap()
    }

    fn written(identity: &Identity, kinds: &[KeyKind]) -> Written {
        let keys = aveia_e2e::MeetingKeys::generate();
        let mut fields = BTreeMap::new();
        fields.insert("title".to_string(), seal(&keys, KeyKind::Summary, "title", "Planejamento do trimestre"));
        fields.insert("participants".to_string(), seal(&keys, KeyKind::Summary, "participants", r#"[{"name":"Lia Moreira","email":"lia.moreira@exemplo.com"},{"name":"Caio","email":null}]"#));
        fields.insert("summary".to_string(), seal(&keys, KeyKind::Summary, "summary", r#"{"summary":"O time fechou as metas.","sections":[{"title":"Decisões","items":[{"text":"Lançar em março","mine":false},{"text":"Contratar duas pessoas","mine":false}]}],"templateName":"Padrão","model":"m"}"#));
        fields.insert("tasks".to_string(), seal(&keys, KeyKind::Summary, "tasks", r#"[{"id":"t1","text":"Mandar a proposta","owner":"Lia","kind":"task","mine":true}]"#));
        fields.insert("speakers".to_string(), seal(&keys, KeyKind::Transcript, "speakers", r#"{"0":"Lia Moreira"}"#));
        fields.insert("ownerNotes".to_string(), seal(&keys, KeyKind::Owner, "ownerNotes", "- lembrar do contrato"));
        let blocks = vec![
            SealedBlock { minute: 1, sealed: seal(&keys, KeyKind::Transcript, "transcript/1", r#"[{"speaker":1,"text":"Fechado.","startMs":61000,"endMs":62000}]"#) },
            SealedBlock { minute: 0, sealed: seal(&keys, KeyKind::Transcript, "transcript/0", r#"[{"speaker":0,"text":"Vamos às metas.","startMs":2000,"endMs":4000},{"speaker":0,"text":"Primeiro o lançamento.","startMs":1000,"endMs":1900}]"#) },
        ];
        let wraps = kinds.iter().map(|kind| wrap_for(identity, &keys, *kind)).collect();
        Written { keys, meeting: SealedMeeting { id: MEETING.to_string(), fields, wraps, version: "1".to_string(), blocks: Some(blocks), ..SealedMeeting::default() } }
    }

    #[test]
    fn the_owner_opens_every_part_of_the_meeting() {
        let identity = Identity::generate();
        let written = written(&identity, &KeyKind::ALL);
        let opened = OpenedMeeting::open(&identity, MEETING, &written.meeting).unwrap();
        assert_eq!(opened.title.as_deref(), Some("Planejamento do trimestre"));
        assert_eq!(opened.participants[1], Participant { name: "Caio".to_string(), email: None });
        assert!(opened.summary.as_deref().unwrap().contains("O time fechou"));
        assert_eq!(opened.tasks[0].id, "t1");
        assert_eq!(opened.tasks[0].owner.as_deref(), Some("Lia"));
        assert_eq!(opened.owner_notes.as_deref(), Some("- lembrar do contrato"));
        let lines = opened.live_lines(None);
        assert_eq!(lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(), ["Primeiro o lançamento.", "Vamos às metas.", "Fechado."]);
        assert_eq!(lines[0].speaker, "Lia Moreira");
        assert_eq!(lines[2].speaker, "Pessoa 2");
        assert!(opened.broken.is_empty());
    }

    #[test]
    fn a_person_without_the_transcript_key_sees_the_note_but_no_lines() {
        let identity = Identity::generate();
        let mut written = written(&identity, &[KeyKind::Summary]);
        written.meeting.fields.remove("ownerNotes");
        written.meeting.fields.remove("speakers");
        written.meeting.blocks = None;
        let opened = OpenedMeeting::open(&identity, MEETING, &written.meeting).unwrap();
        assert_eq!(opened.title.as_deref(), Some("Planejamento do trimestre"));
        assert!(opened.lines.is_none());
        assert!(opened.owner_notes.is_none());
        assert!(!opened.can_seal(SealedField::OwnerNotes));
        assert!(opened.can_seal(SealedField::Title));
    }

    #[test]
    fn another_device_key_does_not_open_the_meeting() {
        let written = written(&Identity::generate(), &KeyKind::ALL);
        let error = OpenedMeeting::open(&Identity::generate(), MEETING, &written.meeting).err().unwrap();
        assert!(error.to_string().contains("não abre"));
    }

    #[test]
    fn a_field_moved_from_another_meeting_or_field_is_reported_and_skipped() {
        let identity = Identity::generate();
        let mut written = written(&identity, &KeyKind::ALL);
        let summary = written.meeting.fields["summary"].clone();
        written.meeting.fields.insert("title".to_string(), summary);
        written.meeting.fields.insert("tasks".to_string(), seal(&written.keys, KeyKind::Summary, "tasks", "not json"));
        let opened = OpenedMeeting::open(&identity, MEETING, &written.meeting).unwrap();
        assert!(opened.title.is_none());
        assert!(opened.tasks.is_empty());
        assert_eq!(opened.broken, ["title", "tasks"]);
        assert!(opened.summary.is_some());
    }

    #[test]
    fn an_edit_seals_with_the_key_of_its_part_and_opens_again() {
        let identity = Identity::generate();
        let written = written(&identity, &KeyKind::ALL);
        let opened = OpenedMeeting::open(&identity, MEETING, &written.meeting).unwrap();
        let sealed = opened.seal(SealedField::OwnerNotes, "nota nova").unwrap();
        assert!(!sealed.contains("nota nova"));
        assert_eq!(ContentCipher::new(written.keys.key(KeyKind::Owner)).open_text(Place::new(MEETING, "ownerNotes"), &sealed).unwrap(), "nota nova");
        assert!(ContentCipher::new(written.keys.key(KeyKind::Summary)).open_text(Place::new(MEETING, "ownerNotes"), &sealed).is_err());
    }

    #[test]
    fn the_scope_is_the_lowercase_meeting_id() {
        let identity = Identity::generate();
        let written = written(&identity, &KeyKind::ALL);
        let opened = OpenedMeeting::open(&identity, &MEETING.to_uppercase(), &written.meeting).unwrap();
        assert_eq!(opened.title.as_deref(), Some("Planejamento do trimestre"));
    }

    #[test]
    fn the_summary_written_as_generated_notes_json_keeps_sections_and_thermometer() {
        let body = note_body(r#"{"summary":"Fechamos o escopo.","sections":[{"title":"Decisões","items":[{"text":"Lançar em março","mine":true}]}],"templateName":"Padrão","model":"m","thermometer":{"level":"warm","reason":"Bom clima","signals":[]}}"#).unwrap();
        assert_eq!(body.summary, "Fechamos o escopo.");
        assert_eq!((body.sections[0].title.as_str(), body.sections[0].items[0].text.as_str(), body.sections[0].items[0].mine), ("Decisões", "Lançar em março", true));
        assert_eq!(body.template_name.as_deref(), Some("Padrão"));
        assert_eq!(body.thermometer.map(|thermometer| thermometer.level), Some("warm".to_string()));
        assert!(note_body("Resumo curto.\n\n## Riscos\n- Prazo").is_none());
        assert!(note_body("{ não é JSON").is_none());
    }

    #[test]
    fn notes_written_by_the_app_summary_open_as_the_note() {
        use crate::notes::{seal_summary, GeneratedItem, GeneratedNotes, GeneratedSection, GeneratedTask, Participant as Person, Summary};
        let identity = Identity::generate();
        let keys = aveia_e2e::MeetingKeys::generate();
        let summary = Summary {
            notes: GeneratedNotes { summary: "Fechamos o escopo.".to_string(), sections: vec![GeneratedSection { title: "Decisões".to_string(), items: vec![GeneratedItem { text: "Lançar em março".to_string(), mine: false }] }], template_name: "Padrão".to_string(), model: "m".to_string(), thermometer: None },
            tasks: vec![GeneratedTask { id: "a1b2c3d4e5f60718".to_string(), text: "Mandar a proposta".to_string(), owner: "Lia".to_string(), kind: "explicit".to_string(), mine: true }],
            title: "Escopo do piloto".to_string(),
            ..Summary::default()
        };
        let people = [Person { name: "Caio".to_string(), email: None }];
        let fields = seal_summary(keys.key(KeyKind::Summary), &MEETING.to_uppercase(), &summary, &people).unwrap();
        let meeting = SealedMeeting {
            id: MEETING.to_string(),
            version: String::new(),
            fields: fields.into_iter().map(|(field, value)| (field.to_string(), value)).collect(),
            wraps: vec![wrap_for(&identity, &keys, KeyKind::Summary)],
            blocks: None,
            ..SealedMeeting::default()
        };
        let opened = OpenedMeeting::open(&identity, MEETING, &meeting).unwrap();
        assert!(opened.broken.is_empty());
        assert_eq!(opened.title.as_deref(), Some("Escopo do piloto"));
        assert_eq!(opened.participants, vec![Participant { name: "Caio".to_string(), email: None }]);
        assert_eq!((opened.tasks[0].id.as_str(), opened.tasks[0].mine), ("a1b2c3d4e5f60718", true));
        let body = note_body(opened.summary.as_deref().unwrap()).unwrap();
        assert_eq!((body.summary.as_str(), body.sections[0].items[0].text.as_str()), ("Fechamos o escopo.", "Lançar em março"));
    }

    #[test]
    fn a_remembered_meeting_is_known_as_sealed_in_any_case() {
        assert!(!is_sealed("A1B2-remembered"));
        remember("A1B2-remembered");
        assert!(is_sealed("a1b2-REMEMBERED"));
    }

    #[test]
    fn minutes_follow_the_start_of_each_line() {
        assert_eq!(minute_of(0), 0);
        assert_eq!(minute_of(59_999), 0);
        assert_eq!(minute_of(60_000), 1);
        assert_eq!(minute_of(-5), 0);
    }

    fn summary(id: &str, sealed: bool) -> MeetingSummary {
        MeetingSummary { id: id.to_string(), title: String::new(), clock: Some("10:00".to_string()), sealed, ..MeetingSummary::default() }
    }

    #[tokio::test]
    async fn the_list_opens_sealed_titles_in_one_call_and_leaves_the_rest() {
        let identity = Identity::generate();
        let written = written(&identity, &[KeyKind::Summary]);
        let head = serde_json::json!({ "meetings": [
            { "id": MEETING, "fields": { "title": written.meeting.fields["title"] }, "wrap": { "keyVersion": 1, "wrap": written.meeting.wraps[0].wrap }, "teamWrap": null },
            { "id": "sealed-without-key", "fields": { "title": written.meeting.fields["title"] }, "wrap": null, "teamWrap": { "folderId": "f1", "teamKeyVersion": 1, "wrap": written.meeting.wraps[0].wrap } },
        ] }).to_string();
        let server = serve(move |_| (200, head.clone()));
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let mut meetings = [summary(MEETING, true), summary("plain-meeting", false), summary("sealed-without-key", true)];
        meetings[1].title = "Reunião aberta".to_string();
        fill_titles(&client, Some(&identity), meetings.iter_mut().collect()).await.unwrap();
        assert_eq!(meetings[0].title, "Planejamento do trimestre");
        assert_eq!(meetings[1].title, "Reunião aberta");
        assert_eq!(meetings[2].title, "Reunião das 10:00");
        let seen = server.seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 1);
        assert!(seen[0].path.starts_with(MEETINGS_PATH));
        assert!(seen[0].path.contains(&format!("ids={MEETING}")));
        assert!(seen[0].path.contains("ids=sealed-without-key"));
        assert!(!seen[0].path.contains("plain-meeting"));
    }

    #[tokio::test]
    async fn a_list_without_sealed_meetings_does_not_call_the_server() {
        let server = serve(|_| (500, String::new()));
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let mut meetings = [summary("plain-meeting", false)];
        fill_titles(&client, Some(&Identity::generate()), meetings.iter_mut().collect()).await.unwrap();
        assert!(server.seen.lock().unwrap().is_empty());
        let mut sealed = [summary("sealed-meeting", true)];
        assert!(fill_titles(&client, Some(&Identity::generate()), sealed.iter_mut().collect()).await.is_err());
        assert_eq!(sealed[0].title, "Reunião das 10:00");
        fill_titles(&client, None, sealed.iter_mut().collect()).await.unwrap();
        assert_eq!(server.seen.lock().unwrap().len(), 1);
    }

    fn with_link(written: &mut Written, kinds: &[KeyKind]) -> SymmetricKey {
        let secret = SymmetricKey::generate();
        written.meeting.link_wraps = kinds.iter().map(|kind| SealedLinkWrap { kind: kind.as_str().to_string(), sealed: aveia_e2e::link::seal_link_wrap(&secret, MEETING, *kind, written.keys.key(*kind)).unwrap() }).collect();
        secret
    }

    #[test]
    fn a_person_with_the_link_opens_the_note_and_transcript_without_a_key_of_their_own() {
        let mut written = written(&Identity::generate(), &[]);
        let secret = with_link(&mut written, &[KeyKind::Summary, KeyKind::Transcript]);
        let opened = OpenedMeeting::open_with(None, Some(&secret), Vec::new(), &MEETING.to_uppercase(), &written.meeting).unwrap();
        assert_eq!(opened.title.as_deref(), Some("Planejamento do trimestre"));
        assert_eq!(opened.live_lines(None).len(), 3);
        assert!(opened.owner_notes.is_none());
        assert!(!opened.can_seal(SealedField::OwnerNotes));
    }

    #[test]
    fn a_link_without_the_transcript_opens_only_the_note() {
        let mut written = written(&Identity::generate(), &[]);
        let secret = with_link(&mut written, &[KeyKind::Summary]);
        let opened = OpenedMeeting::open_with(None, Some(&secret), Vec::new(), MEETING, &written.meeting).unwrap();
        assert!(opened.summary.is_some());
        assert!(opened.lines.is_none());
    }

    #[test]
    fn a_wrong_or_missing_link_says_the_link_does_not_open() {
        let mut written = written(&Identity::generate(), &[]);
        with_link(&mut written, &[KeyKind::Summary]);
        let error = OpenedMeeting::open_with(None, Some(&SymmetricKey::generate()), Vec::new(), MEETING, &written.meeting).err().unwrap();
        assert_eq!(error.to_string(), LINK_DID_NOT_OPEN);
        assert!(OpenedMeeting::open_with(None, None, Vec::new(), MEETING, &written.meeting).is_err());
    }

    #[test]
    fn the_link_is_kept_only_when_it_carries_a_secret() {
        assert!(!remember_link("link-meeting-a", "#x=abc"));
        assert!(link_secret_for("link-meeting-a").is_none());
        let fragment = aveia_e2e::link::link_fragment(&SymmetricKey::generate());
        assert!(remember_link("Link-Meeting-B", &format!("#{fragment}")));
        assert!(link_secret_for("link-meeting-b").is_some());
    }

    #[test]
    fn a_member_opens_a_team_meeting_with_the_keys_the_team_key_opened() {
        let written = written(&Identity::generate(), &[]);
        let team_keys = vec![(KeyKind::Summary, written.keys.key(KeyKind::Summary).clone()), (KeyKind::Owner, written.keys.key(KeyKind::Owner).clone())];
        let opened = OpenedMeeting::open_with(Some(&Identity::generate()), None, team_keys, MEETING, &written.meeting).unwrap();
        assert_eq!(opened.title.as_deref(), Some("Planejamento do trimestre"));
        assert!(opened.owner_notes.is_none());
        assert!(opened.lines.is_none());
    }

    fn task_head(written: &Written, wrap: Option<HeadWrap>) -> SealedHead {
        let fields = written.meeting.fields.iter().filter(|(name, _)| ["title", "tasks"].contains(&name.as_str())).map(|(name, value)| (name.clone(), value.clone())).collect();
        SealedHead { id: MEETING.to_string(), version: String::new(), fields, wrap, team_wrap: None }
    }

    #[test]
    fn my_tasks_open_from_the_head_with_my_key_or_the_team_key() {
        let identity = Identity::generate();
        let written = written(&identity, &[KeyKind::Summary]);
        let personal = written.meeting.wraps.first().map(|wrap| HeadWrap { key_version: wrap.key_version, wrap: wrap.wrap.clone() });
        let mine = open_tasks(Some(&identity), HashMap::new(), &[task_head(&written, personal)]);
        assert_eq!((mine[0].title.as_deref(), mine[0].tasks[0].id.as_str(), mine[0].tasks[0].mine), (Some("Planejamento do trimestre"), "t1", true));
        assert!(open_tasks(Some(&identity), HashMap::new(), &[task_head(&written, None)]).is_empty());
        let team = HashMap::from([(MEETING.to_string(), vec![(KeyKind::Summary, written.keys.key(KeyKind::Summary).clone())])]);
        let theirs = open_tasks(None, team, &[task_head(&written, None)]);
        assert_eq!(theirs[0].tasks.len(), 1);
    }

    #[test]
    fn a_team_head_reads_its_team_wrap() {
        let head: SealedHead = serde_json::from_str(r#"{"id":"m1","fields":{},"wrap":null,"teamWrap":{"folderId":"f1","teamKeyVersion":2,"wrap":"abc"},"changedAt":"x"}"#).unwrap();
        assert_eq!(head.team_wraps(), vec![SealedTeamWrap { kind: "summary".to_string(), folder_id: "f1".to_string(), team_key_version: 2, wrap: "abc".to_string() }]);
    }

    #[test]
    fn a_member_still_waiting_for_the_team_key_is_told_so() {
        let mut written = written(&Identity::generate(), &[]);
        written.meeting.team_wraps = vec![SealedTeamWrap { kind: "summary".into(), folder_id: "team".into(), team_key_version: 1, wrap: "x".into() }];
        let error = OpenedMeeting::open_with(Some(&Identity::generate()), None, Vec::new(), MEETING, &written.meeting).err().unwrap();
        assert_eq!(error.to_string(), TEAM_KEY_WAITING);
    }

    fn applied(written: &mut Written, write: &LinkWrite) {
        for (name, value) in &write.fields {
            written.meeting.fields.insert(name.to_string(), value.clone());
        }
        written.meeting.link_wraps = write.link_wraps.iter().map(|wrap| SealedLinkWrap { kind: wrap.kind.to_string(), sealed: wrap.sealed.clone() }).collect();
    }

    fn write_of(plan: Option<LinkPlan>) -> LinkWrite {
        match plan {
            Some(LinkPlan::Write(write)) => write,
            other => panic!("expected a new link, got {other:?}"),
        }
    }

    #[test]
    fn the_owner_makes_a_random_link_that_opens_the_note_for_whoever_has_it() {
        let identity = Identity::generate();
        let mut written = written(&identity, &KeyKind::ALL);
        let write = write_of(OpenedMeeting::open(&identity, MEETING, &written.meeting).unwrap().link_plan(false).unwrap());
        assert_eq!(write.link_wraps.iter().map(|wrap| wrap.kind).collect::<Vec<_>>(), ["summary"]);
        assert!(serde_json::to_string(&write).unwrap().find(&write.fragment[2..]).is_none());
        applied(&mut written, &write);
        let secret = aveia_e2e::link::secret_from_fragment(&write.fragment).unwrap();
        let reader = OpenedMeeting::open_with(None, Some(&secret), Vec::new(), MEETING, &written.meeting).unwrap();
        assert_eq!(reader.title.as_deref(), Some("Planejamento do trimestre"));
        assert!(reader.link_plan(false).unwrap().is_none());
        let again = OpenedMeeting::open(&identity, MEETING, &written.meeting).unwrap().link_plan(false).unwrap();
        assert_eq!(again, Some(LinkPlan::Keep(write.fragment.clone())));
    }

    #[test]
    fn sharing_the_transcript_keeps_the_link_and_turning_it_off_and_on_makes_a_new_one() {
        let identity = Identity::generate();
        let mut written = written(&identity, &KeyKind::ALL);
        let first = write_of(OpenedMeeting::open(&identity, MEETING, &written.meeting).unwrap().link_plan(false).unwrap());
        applied(&mut written, &first);
        let with_transcript = write_of(OpenedMeeting::open(&identity, MEETING, &written.meeting).unwrap().link_plan(true).unwrap());
        assert_eq!(with_transcript.fragment, first.fragment);
        assert_eq!(with_transcript.link_wraps.len(), 2);
        applied(&mut written, &with_transcript);
        written.meeting.link_wraps.clear();
        let reopened = write_of(OpenedMeeting::open(&identity, MEETING, &written.meeting).unwrap().link_plan(true).unwrap());
        assert_ne!(reopened.fragment, first.fragment);
    }

    #[test]
    fn the_server_hands_the_link_keys_in_the_meeting_answer() {
        let answer: SealedMeeting = serde_json::from_str(r#"{"id":"m1","fields":{},"wraps":[],"teamWraps":[{"kind":"summary","folderId":"t1","teamKeyVersion":2,"wrap":"abc"}],"linkWraps":[{"kind":"summary","sealed":"e2e:v1:abc"}],"blocks":null}"#).unwrap();
        assert_eq!(answer.team_wraps, vec![SealedTeamWrap { kind: "summary".to_string(), folder_id: "t1".to_string(), team_key_version: 2, wrap: "abc".to_string() }]);
        assert_eq!(answer.link_wraps, vec![SealedLinkWrap { kind: "summary".to_string(), sealed: "e2e:v1:abc".to_string() }]);
    }

    #[tokio::test]
    async fn a_rename_seals_the_title_and_sends_only_sealed_text() {
        let identity = Identity::generate();
        let written = written(&identity, &KeyKind::ALL);
        let answer = serde_json::json!({ "meeting": { "id": MEETING, "format": 1, "fields": written.meeting.fields, "wraps": written.meeting.wraps.iter().map(|wrap| serde_json::json!({ "kind": wrap.kind, "keyVersion": wrap.key_version, "wrap": wrap.wrap })).collect::<Vec<_>>(), "blocks": null } }).to_string();
        let server = serve(move |seen| if seen.method == "GET" { (200, answer.clone()) } else { (200, r#"{"fields":["title"],"wraps":0}"#.to_string()) });
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        reseal(&client, &identity, MEETING, SealedField::Title, "Novo nome secreto").await.unwrap();
        let seen = server.seen.lock().unwrap().clone();
        let put = seen.iter().find(|request| request.method == "PUT").unwrap();
        assert_eq!(put.path, format!("{MEETINGS_PATH}/{MEETING}"));
        let body: serde_json::Value = serde_json::from_slice(&put.body).unwrap();
        assert!(body.get("wraps").is_none());
        let title = body["fields"]["title"].as_str().unwrap();
        assert!(!String::from_utf8_lossy(&put.body).contains("secreto"));
        assert_eq!(ContentCipher::new(written.keys.key(KeyKind::Summary)).open_text(Place::new(MEETING, "title"), title).unwrap(), "Novo nome secreto");
    }

    #[tokio::test]
    async fn a_meeting_the_server_does_not_hand_over_is_none() {
        let server = serve(|_| (404, r#"{"error":"not-found","message":"Não encontrei essa reunião."}"#.to_string()));
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        assert!(open_meeting(&client, Some(&Identity::generate()), MEETING).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn plain_text_never_goes_out_as_a_sealed_field() {
        let server = serve(|_| (200, "{}".to_string()));
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        assert!(client.save_sealed_fields(MEETING, &BTreeMap::from([("title", "aberto".to_string())])).await.is_err());
        assert!(server.seen.lock().unwrap().is_empty());
    }

    #[test]
    fn the_change_time_is_read_as_the_version() {
        let meeting: SealedMeeting = serde_json::from_str(r#"{"id":"a","changedAt":"2026-12-16T10:00:00.000Z","fields":{},"wraps":[]}"#).unwrap();
        assert_eq!(meeting.version, "2026-12-16T10:00:00.000Z");
        let head: SealedHead = serde_json::from_str(r#"{"id":"a","changedAt":"2026-12-16T11:00:00.000Z","wrap":{"keyVersion":1,"wrap":"x"}}"#).unwrap();
        assert_eq!(head.version, "2026-12-16T11:00:00.000Z");
        let older: SealedHead = serde_json::from_str(r#"{"id":"a","wrap":{"keyVersion":1,"wrap":"x"}}"#).unwrap();
        assert!(older.version.is_empty());
    }
}