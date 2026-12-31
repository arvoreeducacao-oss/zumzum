use crate::api::AveiaClient;
use crate::keys::{current_identity, verify_person, PersonStatus, Pins, ServerKey};
use crate::library::{valid_id, ApiError};
use crate::settings;
use crate::sharing::ChosenPeople;
use anyhow::{anyhow, bail, Result};
use aveia_e2e::conversion::{convert_meeting, KeyWrap, PlainMeeting, Recipient};
use aveia_e2e::{Identity, KeyKind, PublicIdentity};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const LEGACY_PATH: &str = "/api/app/e2e/legacy";
pub const MAX_WRAPS_PER_CONVERT: usize = 600;
pub const RUN_EVERY_SECS: u64 = 600;
const MAX_ATTEMPTS: usize = 3;

static LAST_RUN: AtomicU64 = AtomicU64::new(0);
static RUNNING: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyPage {
    pub ids: Vec<String>,
    pub total: u64,
    pub next: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyBlock {
    pub minute: u32,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyRecipient {
    pub email: String,
    pub key_version: u32,
    pub kinds: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyMeeting {
    pub id: String,
    pub revision: String,
    #[serde(default)]
    pub fields: BTreeMap<String, String>,
    #[serde(default)]
    pub blocks: Vec<LegacyBlock>,
    #[serde(default)]
    pub audience: Vec<LegacyRecipient>,
    #[serde(default)]
    pub shared_with: Vec<String>,
}

#[derive(Deserialize)]
struct LegacyAnswer {
    meeting: LegacyMeeting,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WrapOut<'a> {
    email: &'a str,
    kind: &'static str,
    key_version: u32,
    wrap: String,
}

#[derive(Serialize)]
struct BlockOut<'a> {
    minute: u32,
    sealed: &'a str,
}

#[derive(Serialize)]
struct ConvertBody<'a> {
    revision: &'a str,
    fields: BTreeMap<&'a str, &'a str>,
    wraps: Vec<WrapOut<'a>>,
    blocks: Vec<BlockOut<'a>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sent {
    Sealed,
    AlreadySealed,
    Changed,
    StaysLegacy,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Progress {
    pub total: u64,
    pub sealed: u64,
    pub held: Vec<String>,
    pub failed: Vec<(String, String)>,
}

fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

fn decode(text: &str) -> Result<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text).map_err(|_| anyhow!("chave em formato inesperado"))
}

fn wrap_out(wrap: &KeyWrap) -> WrapOut<'_> {
    WrapOut { email: &wrap.email, kind: wrap.kind.as_str(), key_version: wrap.key_version, wrap: encode(&wrap.wrap) }
}

fn conflict_code(error: &anyhow::Error) -> Option<&str> {
    error.downcast_ref::<ApiError>().filter(|found| found.status == 409).map(|found| found.code.as_str())
}

fn stays_legacy(error: &anyhow::Error) -> bool {
    error.downcast_ref::<ApiError>().is_some_and(|found| found.status == 422 && found.code == "too-long")
}

impl AveiaClient {
    pub async fn legacy_page(&self, after: Option<&str>) -> Result<LegacyPage> {
        let query: Vec<(&str, String)> = after.filter(|id| valid_id(id)).map(|id| vec![("after", id.to_string())]).unwrap_or_default();
        self.read(LEGACY_PATH, &query).await
    }

    pub async fn legacy_meeting(&self, meeting_id: &str) -> Result<LegacyMeeting> {
        if !valid_id(meeting_id) {
            bail!("id inválido");
        }
        Ok(self.read::<LegacyAnswer>(&format!("/api/app/e2e/legacy/{meeting_id}"), &[]).await?.meeting)
    }

    async fn convert_legacy(&self, meeting: &LegacyMeeting, sealed: &PlainMeeting, wraps: &[KeyWrap]) -> Result<Sent> {
        if !valid_id(&meeting.id) {
            bail!("id inválido");
        }
        if wraps.len() > MAX_WRAPS_PER_CONVERT {
            bail!("A reunião tem gente demais para trancar de uma vez.");
        }
        let body = ConvertBody {
            revision: &meeting.revision,
            fields: sealed.fields.iter().map(|(name, text)| (name.as_str(), text.as_str())).collect(),
            wraps: wraps.iter().map(wrap_out).collect(),
            blocks: sealed.blocks.iter().map(|(minute, text)| BlockOut { minute: *minute, sealed: text }).collect(),
        };
        let path = format!("/api/app/e2e/meetings/{}/convert", meeting.id);
        if let Err(error) = self.write(reqwest::Method::POST, &path, Some(&body)).await {
            if stays_legacy(&error) {
                return Ok(Sent::StaysLegacy);
            }
            return match conflict_code(&error) {
                Some("already-sealed") => Ok(Sent::AlreadySealed),
                Some("changed") => Ok(Sent::Changed),
                _ => Err(error),
            };
        }
        Ok(Sent::Sealed)
    }
}

fn plain_of(meeting: &LegacyMeeting) -> PlainMeeting {
    PlainMeeting {
        fields: meeting.fields.iter().map(|(name, text)| (name.clone(), text.clone())).collect(),
        blocks: meeting.blocks.iter().map(|block| (block.minute, block.text.clone())).collect(),
    }
}

fn owner_of(identity: &Identity, key: &ServerKey, email: &str) -> Result<Recipient> {
    let public = PublicIdentity::from_bytes(&decode(&key.public_identity)?).map_err(|_| anyhow!("chave pública inválida"))?;
    if public != identity.public() {
        bail!("A chave deste computador não é a chave guardada na sua conta.");
    }
    Ok(Recipient { email: email.trim().to_lowercase(), key_version: key.version, encryption: public.encryption, kinds: KeyKind::ALL.to_vec() })
}

async fn audience_of(client: &AveiaClient, pins: &mut Pins, meeting: &LegacyMeeting, held: &mut BTreeSet<String>) -> Result<Vec<Recipient>> {
    if meeting.audience.is_empty() {
        return Ok(Vec::new());
    }
    let emails: Vec<String> = meeting.audience.iter().map(|person| person.email.clone()).collect();
    let mut audience = Vec::new();
    for person in client.people_keys(&emails).await? {
        let Ok(verified) = verify_person(&person, pins.get(&person.email)) else {
            held.insert(person.email.to_lowercase());
            continue;
        };
        if verified.status == PersonStatus::ChangedWithoutEndorsement {
            held.insert(verified.email.clone());
            continue;
        }
        let Some(wanted) = meeting.audience.iter().find(|entry| entry.email.to_lowercase() == verified.email && entry.key_version == verified.version) else { continue };
        pins.accept(&verified);
        let kinds = wanted.kinds.iter().filter_map(|kind| KeyKind::parse(kind)).filter(|kind| *kind != KeyKind::Owner).collect();
        audience.push(Recipient { email: verified.email.clone(), key_version: verified.version, encryption: verified.public.encryption, kinds });
    }
    Ok(audience)
}

async fn seal_one(client: &AveiaClient, pins: &mut Pins, chosen: &mut ChosenPeople, owner: &Recipient, meeting_id: &str, held: &mut BTreeSet<String>) -> Result<Sent> {
    for _ in 0..MAX_ATTEMPTS {
        let meeting = match client.legacy_meeting(meeting_id).await {
            Ok(meeting) => meeting,
            Err(error) if conflict_code(&error) == Some("already-sealed") => return Ok(Sent::AlreadySealed),
            Err(error) if stays_legacy(&error) => return Ok(Sent::StaysLegacy),
            Err(error) => return Err(error),
        };
        let audience = audience_of(client, pins, &meeting, held).await?;
        let converted = convert_meeting(&meeting.id, &plain_of(&meeting), owner, &audience).map_err(|error| anyhow!("não consegui trancar a reunião: {error}"))?;
        match client.convert_legacy(&meeting, &converted.sealed, &converted.wraps).await? {
            Sent::Changed => continue,
            Sent::Sealed => {
                for email in meeting.shared_with.iter().chain(meeting.audience.iter().map(|person| &person.email)) {
                    chosen.allow(&meeting.id, email);
                }
                return Ok(Sent::Sealed);
            }
            sent => return Ok(sent),
        }
    }
    Ok(Sent::Changed)
}

pub async fn seal_old_meetings(client: &AveiaClient, identity: &Identity, email: &str, pins: &mut Pins, chosen: &mut ChosenPeople, mut on_progress: impl FnMut(&Progress)) -> Result<Progress> {
    let Some(key) = client.own_key().await? else { bail!("Esta conta ainda não tem chave.") };
    let owner = owner_of(identity, &key, email)?;
    let mut progress = Progress::default();
    let mut held = BTreeSet::new();
    let mut after: Option<String> = None;
    loop {
        let page = client.legacy_page(after.as_deref()).await?;
        if after.is_none() {
            progress.total = page.total;
            on_progress(&progress);
        }
        for meeting_id in &page.ids {
            match seal_one(client, pins, chosen, &owner, meeting_id, &mut held).await {
                Ok(Sent::Sealed) => progress.sealed += 1,
                Ok(Sent::AlreadySealed | Sent::StaysLegacy) => {}
                Ok(Sent::Changed) => progress.failed.push((meeting_id.clone(), "A reunião mudou enquanto era trancada.".to_string())),
                Err(error) => progress.failed.push((meeting_id.clone(), error.to_string())),
            }
            on_progress(&progress);
        }
        match page.next {
            Some(next) if page.ids.last() == Some(&next) => after = Some(next),
            _ => break,
        }
    }
    progress.held = held.into_iter().collect();
    Ok(progress)
}

pub async fn seal_now_and_then(client: &AveiaClient) -> Option<Progress> {
    let settings = settings::load();
    if !settings.end_to_end {
        return None;
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|elapsed| elapsed.as_secs()).unwrap_or_default();
    let last = LAST_RUN.load(Ordering::Relaxed);
    if now.saturating_sub(last) < RUN_EVERY_SECS || RUNNING.swap(true, Ordering::AcqRel) {
        return None;
    }
    LAST_RUN.store(now, Ordering::Relaxed);
    let outcome = seal_with_saved_keys(client).await;
    RUNNING.store(false, Ordering::Release);
    match outcome {
        Ok(progress) => {
            if progress.sealed > 0 || !progress.failed.is_empty() || !progress.held.is_empty() {
                log::info!("old meetings: {} of {} sealed, {} held people, {} failed", progress.sealed, progress.total, progress.held.len(), progress.failed.len());
            }
            Some(progress)
        }
        Err(error) => {
            log::info!("old meetings were not sealed: {error}");
            None
        }
    }
}

async fn seal_with_saved_keys(client: &AveiaClient) -> Result<Progress> {
    let Some(identity) = current_identity()? else { bail!("Este computador ainda não tem a chave da sua conta.") };
    let me = client.me().await?;
    let pins_path = Pins::path()?;
    let mut pins = Pins::load_from(&pins_path)?;
    let chosen_path = ChosenPeople::path()?;
    let mut chosen = ChosenPeople::load_from(&chosen_path)?;
    let progress = seal_old_meetings(client, &identity, &me.email, &mut pins, &mut chosen, |_| {}).await;
    pins.save_to(&pins_path)?;
    chosen.save_to(&chosen_path)?;
    progress
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::upload::stub::serve;
    use aveia_e2e::conversion::open_meeting;
    use std::sync::{Arc, Mutex};

    const LIA: &str = "lia.moreira@exemplo.com";
    const CAIO: &str = "caio.tavares@exemplo.com";
    const BIA: &str = "bia.nunes@exemplo.com";

    fn key_json(identity: &Identity, email: &str, version: u32) -> serde_json::Value {
        serde_json::json!({ "email": email, "version": version, "publicIdentity": encode(&identity.public().to_bytes()), "accountSignature": encode(&identity.certify_account(email)), "endorsement": null, "recoverySlots": [] })
    }

    fn legacy_json(id: &str, revision: &str) -> serde_json::Value {
        serde_json::json!({ "meeting": {
            "id": id,
            "revision": revision,
            "shareTranscript": false,
            "fields": { "title": "Revisão do piloto", "summary": "Fechamos março.", "ownerNotes": "lembrar do contrato", "speakers": "{\"0\":\"Lia\"}" },
            "blocks": [{ "minute": 0, "text": "[{\"speaker\":0,\"text\":\"Bom dia\",\"startMs\":0,\"endMs\":0}]" }],
            "audience": [{ "email": CAIO, "keyVersion": 2, "kinds": ["summary"] }],
            "sharedWith": [BIA, CAIO]
        } })
    }

    struct World {
        lia: Identity,
        caio: Identity,
        converted: Arc<Mutex<Vec<serde_json::Value>>>,
        changed_once: Arc<Mutex<bool>>,
    }

    fn world() -> World {
        World { lia: Identity::generate(), caio: Identity::generate(), converted: Arc::new(Mutex::new(Vec::new())), changed_once: Arc::new(Mutex::new(true)) }
    }

    fn client_for(world: &World) -> (AveiaClient, crate::upload::stub::Stub) {
        let lia_key = key_json(&world.lia, LIA, 1);
        let caio_key = key_json(&world.caio, CAIO, 2);
        let converted = world.converted.clone();
        let changed_once = world.changed_once.clone();
        let stub = serve(move |seen| {
            let path = seen.path.as_str();
            if path == "/api/app/keys" {
                return (200, serde_json::json!({ "key": lia_key }).to_string());
            }
            if path.starts_with("/api/app/keys/people") {
                return (200, serde_json::json!({ "people": [caio_key] }).to_string());
            }
            if path == "/api/app/e2e/legacy" {
                return (200, serde_json::json!({ "ids": ["m1", "m2", "m3"], "total": 3, "next": null }).to_string());
            }
            if path == "/api/app/e2e/legacy/m1" {
                let first = std::mem::replace(&mut *changed_once.lock().unwrap(), false);
                return (200, legacy_json("m1", if first { "a".repeat(32) } else { "b".repeat(32) }.as_str()).to_string());
            }
            if path == "/api/app/e2e/legacy/m3" {
                return (422, serde_json::json!({ "error": "too-long", "message": "x" }).to_string());
            }
            if path == "/api/app/e2e/legacy/m2" {
                return (409, serde_json::json!({ "error": "already-sealed", "message": "x" }).to_string());
            }
            if path == "/api/app/e2e/meetings/m1/convert" {
                let body: serde_json::Value = serde_json::from_slice(&seen.body).unwrap();
                if body["revision"] == "a".repeat(32) {
                    return (409, serde_json::json!({ "error": "changed", "message": "x" }).to_string());
                }
                converted.lock().unwrap().push(body);
                return (200, "{}".to_string());
            }
            (404, serde_json::json!({ "error": "not-found", "message": "x" }).to_string())
        });
        (AveiaClient::new(&stub.base, "token-de-teste-com-tamanho").unwrap(), stub)
    }

    fn opened(identity: &Identity, body: &serde_json::Value, email: &str) -> PlainMeeting {
        let wraps: Vec<(KeyKind, Vec<u8>)> = body["wraps"].as_array().unwrap().iter().filter(|wrap| wrap["email"] == email).map(|wrap| (KeyKind::parse(wrap["kind"].as_str().unwrap()).unwrap(), decode(wrap["wrap"].as_str().unwrap()).unwrap())).collect();
        let fields: Vec<(String, String)> = body["fields"].as_object().unwrap().iter().map(|(name, text)| (name.clone(), text.as_str().unwrap().to_string())).collect();
        let readable: Vec<(String, String)> = fields.into_iter().filter(|(name, _)| aveia_e2e::conversion::field_kind(name).is_some_and(|kind| wraps.iter().any(|(own, _)| *own == kind))).collect();
        let blocks = if wraps.iter().any(|(kind, _)| *kind == KeyKind::Transcript) { body["blocks"].as_array().unwrap().iter().map(|block| (block["minute"].as_u64().unwrap() as u32, block["sealed"].as_str().unwrap().to_string())).collect() } else { Vec::new() };
        open_meeting(identity, "m1", &wraps, &PlainMeeting { fields: readable, blocks }).unwrap()
    }

    #[tokio::test]
    async fn seals_each_old_meeting_once_and_reads_again_when_it_changed() {
        let world = world();
        let (client, _stub) = client_for(&world);
        let mut pins = Pins::default();
        let mut seen_totals = Vec::new();
        let mut chosen = ChosenPeople::default();
        let progress = seal_old_meetings(&client, &world.lia, LIA, &mut pins, &mut chosen, |step| seen_totals.push(step.total)).await.unwrap();
        assert_eq!(progress, Progress { total: 3, sealed: 1, held: vec![], failed: vec![] });
        assert!(seen_totals.iter().all(|total| *total == 3));
        let converted = world.converted.lock().unwrap();
        assert_eq!(converted.len(), 1);
        let body = &converted[0];
        assert_eq!(body["revision"], "b".repeat(32));
        let kinds: Vec<(String, String)> = body["wraps"].as_array().unwrap().iter().map(|wrap| (wrap["email"].as_str().unwrap().to_string(), wrap["kind"].as_str().unwrap().to_string())).collect();
        assert_eq!(kinds, vec![(LIA.into(), "owner".into()), (LIA.into(), "summary".into()), (LIA.into(), "transcript".into()), (CAIO.into(), "summary".into())]);
        let mine = opened(&world.lia, body, LIA);
        assert_eq!(mine.fields.iter().find(|(name, _)| name == "ownerNotes").map(|(_, text)| text.as_str()), Some("lembrar do contrato"));
        assert_eq!(mine.blocks.len(), 1);
        let theirs = opened(&world.caio, body, CAIO);
        assert_eq!(theirs.fields.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>(), vec!["summary", "title"]);
        assert!(pins.get(CAIO).is_some());
        assert!(chosen.has("m1", BIA) && chosen.has("m1", CAIO));
        assert!(!chosen.has("m2", BIA));
    }

    #[tokio::test]
    async fn a_colleague_whose_key_changed_without_proof_gets_nothing() {
        let world = world();
        let (client, _stub) = client_for(&world);
        let mut pins = Pins::default();
        pins.accept(&verify_person(&serde_json::from_value(key_json(&Identity::generate(), CAIO, 1)).unwrap(), None).unwrap());
        let progress = seal_old_meetings(&client, &world.lia, LIA, &mut pins, &mut ChosenPeople::default(), |_| {}).await.unwrap();
        assert_eq!(progress.sealed, 1);
        assert_eq!(progress.held, vec![CAIO.to_string()]);
        let converted = world.converted.lock().unwrap();
        assert!(converted[0]["wraps"].as_array().unwrap().iter().all(|wrap| wrap["email"] == LIA));
    }

    #[tokio::test]
    async fn refuses_when_this_computer_holds_another_key() {
        let world = world();
        let (client, _stub) = client_for(&world);
        let error = seal_old_meetings(&client, &Identity::generate(), LIA, &mut Pins::default(), &mut ChosenPeople::default(), |_| {}).await.unwrap_err();
        assert!(error.to_string().contains("não é a chave guardada"));
        assert!(world.converted.lock().unwrap().is_empty());
    }
}
