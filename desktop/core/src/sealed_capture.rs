use crate::api::{AveiaClient, Line};
use crate::keys::{decode, encode, normalized, verify_person, PersonStatus, Pins};
use crate::library::{valid_id, ApiError};
use crate::sealed_recording::Finished;
use anyhow::{anyhow, Context as _, Result};
use aveia_e2e::wrap::wrap_key_for;
use aveia_e2e::{ContentCipher, Context, Identity, PublicIdentity, SymmetricKey};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::sync::{Mutex, OnceLock};

pub const SIGNATURE_PURPOSE: &str = "capture-delivery";
pub const MERGE_SIGNATURE_PURPOSE: &str = "capture-merge";
pub const IMPORTED_KEY_PREFIX: &str = "cap-";
pub const MERGED_KEY_PREFIX: &str = "mrg-";
const ANONYMOUS_PREFIX: &str = "Pessoa ";
const PAYLOAD_FIELD: &str = "capture";
const PAYLOAD_VERSION: u32 = 1;
const PENDING_PATH: &str = "/api/app/e2e/captures";
pub const MIC_SPEAKER: &str = "Você";

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sibling {
    pub meeting_id: String,
    pub email: String,
    pub key_version: u32,
    #[serde(default)]
    pub windows: Vec<Window>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivery {
    pub from_meeting_id: String,
    pub from_email: String,
    pub key_version: u32,
    pub wrap: String,
    pub sealed: String,
    pub signature: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Window {
    pub from: i64,
    pub to: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OneMeeting {
    #[serde(default)]
    pub awaiting: u32,
    #[serde(default)]
    pub merges: Vec<Delivery>,
    #[serde(default)]
    pub audience: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "step", rename_all = "camelCase")]
pub enum Step {
    Wait,
    Transcribe {
        #[serde(default)]
        siblings: Vec<Sibling>,
        #[serde(default, rename = "oneMeeting")]
        one_meeting: Option<OneMeeting>,
    },
    Import {
        delivery: Delivery,
    },
    Merge {
        into: Sibling,
        windows: Vec<Window>,
    },
    #[serde(rename_all = "camelCase")]
    Merged {
        meeting_id: String,
    },
    Done,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingDelivery {
    pub meeting_id: String,
    #[serde(default)]
    pub started_at: i64,
    #[serde(flatten)]
    pub delivery: Delivery,
}

#[derive(Deserialize)]
struct PendingAnswer {
    deliveries: Vec<PendingDelivery>,
    #[serde(default)]
    merges: Vec<PendingDelivery>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryOut {
    pub meeting_id: String,
    pub key_version: u32,
    pub wrap: String,
    pub sealed: String,
    pub signature: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Payload {
    pub version: u32,
    pub speakers: BTreeMap<u32, String>,
    pub lines: Vec<PayloadLine>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub covers: Option<Window>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PayloadLine {
    pub speaker: u32,
    pub text: String,
    pub at: i64,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Delivered {
    pub delivered: Vec<String>,
    pub skipped: Vec<(String, String)>,
}

#[derive(Debug)]
pub struct Refused(pub String);

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for Refused {}

fn busy_meetings() -> &'static Mutex<HashSet<String>> {
    static BUSY: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    BUSY.get_or_init(|| Mutex::new(HashSet::new()))
}

fn waiting_meetings() -> &'static Mutex<HashSet<String>> {
    static WAITING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    WAITING.get_or_init(|| Mutex::new(HashSet::new()))
}

pub struct WaitingForCall(String);

impl WaitingForCall {
    pub fn start(meeting_id: &str) -> Self {
        let id = meeting_id.to_lowercase();
        waiting_meetings().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(id.clone());
        Self(id)
    }
}

impl Drop for WaitingForCall {
    fn drop(&mut self) {
        waiting_meetings().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&self.0);
    }
}

pub fn waits_for_call(meeting_id: &str) -> bool {
    waiting_meetings().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).contains(&meeting_id.to_lowercase())
}

pub fn claim(meeting_id: &str) -> bool {
    busy_meetings().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(meeting_id.to_lowercase())
}

pub fn is_claimed(meeting_id: &str) -> bool {
    busy_meetings().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).contains(&meeting_id.to_lowercase())
}

pub fn release(meeting_id: &str) {
    busy_meetings().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&meeting_id.to_lowercase());
}

impl Payload {
    pub fn from_finished(finished: &Finished, own_name: &str) -> Payload {
        let speakers = finished
            .speakers
            .iter()
            .map(|(index, name)| (*index, if name == MIC_SPEAKER && !own_name.trim().is_empty() { own_name.trim().to_string() } else { name.clone() }))
            .collect();
        let lines = finished.lines.iter().map(|line| PayloadLine { speaker: line.speaker, text: line.text.clone(), at: finished.started_at + line.start_ms }).collect();
        Payload { version: PAYLOAD_VERSION, speakers, lines, covers: None }
    }

    pub fn covering(self, covers: Option<Window>) -> Payload {
        Payload { covers, ..self }
    }

    pub fn within(&self, windows: &[Window]) -> Payload {
        let lines = self.lines.iter().filter(|line| windows.iter().any(|window| line.at >= window.from && line.at < window.to)).cloned().collect();
        Payload { version: self.version, speakers: self.speakers.clone(), lines, covers: self.covers.clone() }
    }

    pub fn to_merged_lines(&self, from_meeting: &str, taken: &[String]) -> Vec<Line> {
        let offset = taken.iter().filter_map(|name| anonymous_number(name)).max().unwrap_or(0);
        let prefix = format!("{MERGED_KEY_PREFIX}{}-", from_meeting.to_lowercase());
        self.to_lines()
            .into_iter()
            .map(|line| Line { key: format!("{prefix}{}", line.key), speaker: renumber_anonymous(&line.speaker, offset), ..line })
            .collect()
    }

    pub fn to_lines(&self) -> Vec<Line> {
        self.lines
            .iter()
            .enumerate()
            .map(|(index, line)| Line {
                key: format!("{IMPORTED_KEY_PREFIX}{:05}", index + 1),
                speaker: self.speakers.get(&line.speaker).cloned().unwrap_or_else(|| format!("Pessoa {}", line.speaker + 1)),
                text: line.text.clone(),
                seen_at: line.at,
            })
            .collect()
    }
}

pub fn anonymous_number(name: &str) -> Option<u32> {
    name.strip_prefix(ANONYMOUS_PREFIX)?.parse().ok()
}

pub fn renumber_anonymous(name: &str, offset: u32) -> String {
    match anonymous_number(name) {
        Some(number) if offset > 0 => format!("{ANONYMOUS_PREFIX}{}", number + offset),
        _ => name.to_string(),
    }
}

fn domain_of(email: &str) -> Option<String> {
    let normalized = normalized(email);
    let (_, domain) = normalized.rsplit_once('@')?;
    (!domain.is_empty()).then(|| domain.to_string())
}

pub fn same_domain(left: &str, right: &str) -> bool {
    matches!((domain_of(left), domain_of(right)), (Some(one), Some(other)) if one == other)
}

fn length_prefixed(parts: &[&[u8]]) -> Vec<u8> {
    let mut message = Vec::new();
    for part in parts {
        message.extend_from_slice(&u32::try_from(part.len()).unwrap_or(u32::MAX).to_be_bytes());
        message.extend_from_slice(part);
    }
    message
}

fn signed_message(to_meeting: &str, from_meeting: &str, key_version: u32, wrap: &[u8], sealed: &str) -> Vec<u8> {
    length_prefixed(&[to_meeting.to_lowercase().as_bytes(), from_meeting.to_lowercase().as_bytes(), &key_version.to_be_bytes(), wrap, sealed.as_bytes()])
}

pub fn seal_delivery(identity: &Identity, from_meeting: &str, to: &Sibling, to_public: &PublicIdentity, payload: &Payload) -> Result<DeliveryOut> {
    seal_for(identity, SIGNATURE_PURPOSE, from_meeting, to, to_public, payload)
}

pub fn seal_merge(identity: &Identity, from_meeting: &str, to: &Sibling, to_public: &PublicIdentity, payload: &Payload) -> Result<DeliveryOut> {
    seal_for(identity, MERGE_SIGNATURE_PURPOSE, from_meeting, to, to_public, payload)
}

fn seal_for(identity: &Identity, purpose: &str, from_meeting: &str, to: &Sibling, to_public: &PublicIdentity, payload: &Payload) -> Result<DeliveryOut> {
    let scope = to.meeting_id.to_lowercase();
    let key = SymmetricKey::generate();
    let body = serde_json::to_string(payload)?;
    let sealed = ContentCipher::new(&key).seal_text(Context::new(&scope, PAYLOAD_FIELD), &body).map_err(|_| anyhow!("não consegui cifrar a transcrição"))?;
    let wrap = wrap_key_for(&to_public.encryption, &key).map_err(|_| anyhow!("não consegui embrulhar a chave da transcrição"))?;
    let signature = identity.sign(purpose, &signed_message(&scope, from_meeting, to.key_version, &wrap, &sealed));
    Ok(DeliveryOut { meeting_id: to.meeting_id.clone(), key_version: to.key_version, wrap: encode(&wrap), sealed, signature: encode(&signature) })
}

pub fn open_delivery(identity: &Identity, to_meeting: &str, sender: &PublicIdentity, delivery: &Delivery) -> Result<Payload> {
    open_for(identity, SIGNATURE_PURPOSE, to_meeting, sender, delivery)
}

fn open_for(identity: &Identity, purpose: &str, to_meeting: &str, sender: &PublicIdentity, delivery: &Delivery) -> Result<Payload> {
    let scope = to_meeting.to_lowercase();
    let wrap = decode(&delivery.wrap)?;
    let signature = decode(&delivery.signature)?;
    sender
        .verify(purpose, &signed_message(&scope, &delivery.from_meeting_id, delivery.key_version, &wrap, &delivery.sealed), &signature)
        .map_err(|_| Refused("a transcrição não veio assinada por quem gravou a chamada".to_string()))?;
    let key = identity.unwrap_key(&wrap).map_err(|_| Refused("a chave deste computador não abre a transcrição recebida".to_string()))?;
    let body = ContentCipher::new(&key).open_text(Context::new(&scope, PAYLOAD_FIELD), &delivery.sealed).map_err(|_| Refused("não consegui abrir a transcrição recebida".to_string()))?;
    let payload: Payload = serde_json::from_str(&body).map_err(|_| Refused("a transcrição recebida veio num formato inesperado".to_string()))?;
    if payload.version != PAYLOAD_VERSION {
        return Err(Refused("a transcrição recebida veio de uma versão do app que este não conhece".to_string()).into());
    }
    Ok(payload)
}

pub fn refused(error: &anyhow::Error) -> bool {
    error.downcast_ref::<Refused>().is_some()
}

pub fn not_on_server(error: &anyhow::Error) -> bool {
    error.downcast_ref::<ApiError>().is_some_and(|found| found.status == 404)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StepBody {
    held_tab: bool,
    one_meeting: bool,
    shared_call: bool,
    delivering: bool,
}

#[derive(Serialize)]
struct SettledBody<'a> {
    imported: &'a [String],
    refused: &'a [String],
}

#[derive(Serialize)]
struct DoneBody {
    done: bool,
}

impl AveiaClient {
    pub async fn capture_step(&self, meeting_id: &str, held_tab: bool) -> Result<Step> {
        self.ask_step(meeting_id, held_tab, false).await
    }

    pub async fn capture_takers(&self, meeting_id: &str, held_tab: bool) -> Result<Vec<Sibling>> {
        match self.ask_step(meeting_id, held_tab, true).await? {
            Step::Transcribe { siblings, .. } => Ok(siblings),
            _ => Ok(Vec::new()),
        }
    }

    async fn ask_step(&self, meeting_id: &str, held_tab: bool, delivering: bool) -> Result<Step> {
        if !valid_id(meeting_id) {
            return Err(anyhow!("id de reunião inválido"));
        }
        let response = self.write(reqwest::Method::POST, &format!("/api/app/e2e/meetings/{meeting_id}/capture"), Some(&StepBody { held_tab, one_meeting: true, shared_call: true, delivering })).await?;
        response.json::<Step>().await.context("resposta inesperada do servidor")
    }

    pub async fn capture_done(&self, meeting_id: &str) -> Result<()> {
        if !valid_id(meeting_id) {
            return Err(anyhow!("id de reunião inválido"));
        }
        self.write(reqwest::Method::POST, &format!("/api/app/e2e/meetings/{meeting_id}/capture"), Some(&DoneBody { done: true })).await?;
        Ok(())
    }

    pub async fn deliver_capture(&self, chosen_id: &str, delivery: &DeliveryOut) -> Result<()> {
        if !valid_id(chosen_id) || !valid_id(&delivery.meeting_id) {
            return Err(anyhow!("id de reunião inválido"));
        }
        self.write(reqwest::Method::PUT, &format!("/api/app/e2e/meetings/{chosen_id}/capture/deliveries"), Some(delivery)).await?;
        Ok(())
    }

    pub async fn pending_captures(&self) -> Result<(Vec<PendingDelivery>, Vec<PendingDelivery>)> {
        let answer = self.read::<PendingAnswer>(PENDING_PATH, &[]).await?;
        Ok((answer.deliveries, answer.merges))
    }

    pub async fn deliver_merge(&self, own_id: &str, delivery: &DeliveryOut) -> Result<()> {
        if !valid_id(own_id) || !valid_id(&delivery.meeting_id) {
            return Err(anyhow!("id de reunião inválido"));
        }
        self.write(reqwest::Method::PUT, &format!("/api/app/e2e/meetings/{own_id}/capture/merge"), Some(delivery)).await?;
        Ok(())
    }

    pub async fn settle_merges(&self, chosen_id: &str, imported: &[String], refused: &[String]) -> Result<()> {
        if !valid_id(chosen_id) || imported.iter().chain(refused).any(|id| !valid_id(id)) {
            return Err(anyhow!("id de reunião inválido"));
        }
        if imported.is_empty() && refused.is_empty() {
            return Ok(());
        }
        self.write(reqwest::Method::POST, &format!("/api/app/e2e/meetings/{chosen_id}/capture/merges"), Some(&SettledBody { imported, refused })).await?;
        Ok(())
    }
}

pub async fn deliver(client: &AveiaClient, identity: &Identity, pins: &mut Pins, own_email: &str, from_meeting: &str, siblings: &[Sibling], payload: &Payload) -> Delivered {
    let mut outcome = Delivered::default();
    let wanted: Vec<&Sibling> = siblings
        .iter()
        .filter(|sibling| {
            let same = same_domain(&sibling.email, own_email);
            if !same {
                outcome.skipped.push((sibling.meeting_id.clone(), "fora do domínio da conta".to_string()));
            }
            same
        })
        .collect();
    if wanted.is_empty() {
        return outcome;
    }
    let emails: Vec<String> = wanted.iter().map(|sibling| normalized(&sibling.email)).collect();
    let people = match client.people_keys(&emails).await {
        Ok(people) => people,
        Err(error) => {
            outcome.skipped.extend(wanted.iter().map(|sibling| (sibling.meeting_id.clone(), error.to_string())));
            return outcome;
        }
    };
    for sibling in wanted {
        let email = normalized(&sibling.email);
        let Some(person) = people.iter().find(|person| normalized(&person.email) == email) else {
            outcome.skipped.push((sibling.meeting_id.clone(), "sem chave pública".to_string()));
            continue;
        };
        let verified = match verify_person(person, pins.get(&email)) {
            Ok(verified) => verified,
            Err(_) => {
                outcome.skipped.push((sibling.meeting_id.clone(), "a chave não está assinada para a conta".to_string()));
                continue;
            }
        };
        if verified.status == PersonStatus::ChangedWithoutEndorsement {
            outcome.skipped.push((sibling.meeting_id.clone(), "a chave mudou sem ser assinada pela anterior".to_string()));
            continue;
        }
        if verified.version != sibling.key_version {
            outcome.skipped.push((sibling.meeting_id.clone(), "a chave mudou desde a escolha".to_string()));
            continue;
        }
        if matches!(verified.status, PersonStatus::New | PersonStatus::ChangedWithEndorsement) {
            pins.accept(&verified);
        }
        let own_time = if sibling.windows.is_empty() { payload.clone() } else { payload.within(&sibling.windows) };
        if own_time.lines.is_empty() {
            outcome.skipped.push((sibling.meeting_id.clone(), "sem fala no horário dela".to_string()));
            continue;
        }
        let sent = match seal_delivery(identity, from_meeting, sibling, &verified.public, &own_time) {
            Ok(sealed) => client.deliver_capture(from_meeting, &sealed).await,
            Err(error) => Err(error),
        };
        match sent {
            Ok(()) => outcome.delivered.push(sibling.meeting_id.clone()),
            Err(error) => outcome.skipped.push((sibling.meeting_id.clone(), error.to_string())),
        }
    }
    outcome
}

async fn verified_key(client: &AveiaClient, pins: &mut Pins, own_email: &str, to: &Sibling) -> Result<crate::keys::VerifiedPerson> {
    if !same_domain(&to.email, own_email) {
        return Err(Refused("a reunião escolhida é de fora do domínio da conta".to_string()).into());
    }
    let email = normalized(&to.email);
    let people = client.people_keys(std::slice::from_ref(&email)).await?;
    let person = people.iter().find(|person| normalized(&person.email) == email).ok_or_else(|| Refused("o dono da reunião escolhida não tem chave pública".to_string()))?;
    let verified = verify_person(person, pins.get(&email)).map_err(|_| Refused("a chave do dono da reunião escolhida não está assinada para a conta".to_string()))?;
    if verified.status == PersonStatus::ChangedWithoutEndorsement {
        return Err(Refused("a chave do dono da reunião escolhida mudou sem ser assinada pela anterior".to_string()).into());
    }
    if verified.version != to.key_version {
        return Err(anyhow!("a chave do dono da reunião escolhida mudou desde a escolha"));
    }
    if matches!(verified.status, PersonStatus::New | PersonStatus::ChangedWithEndorsement) {
        pins.accept(&verified);
    }
    Ok(verified)
}

pub async fn deliver_merge(client: &AveiaClient, identity: &Identity, pins: &mut Pins, own_email: &str, own_meeting: &str, into: &Sibling, payload: &Payload) -> Result<()> {
    let verified = verified_key(client, pins, own_email, into).await?;
    let sealed = seal_merge(identity, own_meeting, into, &verified.public, payload)?;
    client.deliver_merge(own_meeting, &sealed).await
}

pub async fn open_merge(client: &AveiaClient, identity: &Identity, pins: &mut Pins, own_email: &str, my_meeting: &str, delivery: &Delivery) -> Result<Payload> {
    open_signed(client, identity, pins, own_email, my_meeting, delivery, MERGE_SIGNATURE_PURPOSE).await
}

pub async fn open_from(client: &AveiaClient, identity: &Identity, pins: &mut Pins, own_email: &str, my_meeting: &str, delivery: &Delivery) -> Result<Payload> {
    open_signed(client, identity, pins, own_email, my_meeting, delivery, SIGNATURE_PURPOSE).await
}

async fn open_signed(client: &AveiaClient, identity: &Identity, pins: &mut Pins, own_email: &str, my_meeting: &str, delivery: &Delivery, purpose: &str) -> Result<Payload> {
    if !same_domain(&delivery.from_email, own_email) {
        return Err(Refused("a transcrição veio de fora do domínio da conta".to_string()).into());
    }
    let email = normalized(&delivery.from_email);
    let people = client.people_keys(std::slice::from_ref(&email)).await?;
    let person = people.iter().find(|person| normalized(&person.email) == email).ok_or_else(|| Refused("quem gravou a chamada não tem chave pública".to_string()))?;
    let verified = verify_person(person, pins.get(&email)).map_err(|_| Refused("a chave de quem gravou a chamada não está assinada para a conta".to_string()))?;
    if verified.status == PersonStatus::ChangedWithoutEndorsement {
        return Err(Refused("a chave de quem gravou a chamada mudou sem ser assinada pela anterior".to_string()).into());
    }
    let payload = open_for(identity, purpose, my_meeting, &verified.public, delivery)?;
    if matches!(verified.status, PersonStatus::New | PersonStatus::ChangedWithEndorsement) {
        pins.accept(&verified);
    }
    Ok(payload)
}

pub fn load_pins() -> (Option<std::path::PathBuf>, Pins) {
    match Pins::path() {
        Ok(path) => {
            let pins = Pins::load_from(&path).unwrap_or_default();
            (Some(path), pins)
        }
        Err(_) => (None, Pins::default()),
    }
}

pub fn save_pins(path: Option<&std::path::Path>, pins: &Pins) {
    if let Some(path) = path {
        if let Err(error) = pins.save_to(path) {
            log::warn!("the key pins were not saved: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sealed_recording::BlockLine;
    use crate::upload::stub::serve;

    const TOKEN: &str = "token-de-teste-com-tamanho";
    const LIA: &str = "lia.moreira@exemplo.com";
    const CAIO: &str = "caio.tavares@exemplo.com";
    const BIA: &str = "bia.nunes@exemplo.com";

    fn person_json(identity: &Identity, email: &str, version: u32) -> serde_json::Value {
        serde_json::json!({ "email": email, "version": version, "publicIdentity": encode(&identity.public().to_bytes()), "accountSignature": encode(&identity.certify_account(email)), "endorsement": null })
    }

    fn finished() -> Finished {
        Finished {
            meeting_id: "m-lia".to_string(),
            title: String::new(),
            keys: aveia_e2e::MeetingKeys::generate(),
            started_at: 1_000_000,
            speakers: BTreeMap::from([(0, "Você".to_string()), (1, "Pessoa 1".to_string())]),
            lines: vec![
                BlockLine { speaker: 0, text: "vamos fechar o piloto".to_string(), start_ms: 2_000, end_ms: 4_000 },
                BlockLine { speaker: 1, text: "combinado, amanhã".to_string(), start_ms: 65_000, end_ms: 65_000 },
            ],
            prints: Vec::new(),
            merged_into: None,
            prior_notes: String::new(),
        }
    }

    fn delivery_of(out: &DeliveryOut, from_meeting: &str, from_email: &str) -> Delivery {
        Delivery { from_meeting_id: from_meeting.to_string(), from_email: from_email.to_string(), key_version: out.key_version, wrap: out.wrap.clone(), sealed: out.sealed.clone(), signature: out.signature.clone() }
    }

    #[test]
    fn the_server_steps_parse_from_the_contract() {
        let wait: Step = serde_json::from_str(r#"{"step":"wait"}"#).unwrap();
        assert_eq!(wait, Step::Wait);
        let transcribe: Step = serde_json::from_str(r#"{"step":"transcribe","siblings":[{"meetingId":"m-caio","email":"caio.tavares@exemplo.com","keyVersion":2}]}"#).unwrap();
        assert_eq!(transcribe, Step::Transcribe { siblings: vec![Sibling { meeting_id: "m-caio".into(), email: CAIO.into(), key_version: 2, windows: Vec::new() }], one_meeting: None });
        let import: Step = serde_json::from_str(r#"{"step":"import","delivery":{"fromMeetingId":"m-lia","fromEmail":"lia.moreira@exemplo.com","keyVersion":1,"wrap":"w","sealed":"s","signature":"g"}}"#).unwrap();
        assert!(matches!(import, Step::Import { delivery } if delivery.from_meeting_id == "m-lia"));
        let pending: PendingAnswer = serde_json::from_str(r#"{"deliveries":[{"meetingId":"m-caio","startedAt":5,"fromMeetingId":"m-lia","fromEmail":"lia.moreira@exemplo.com","keyVersion":1,"wrap":"w","sealed":"s","signature":"g"}]}"#).unwrap();
        assert_eq!(pending.deliveries[0].meeting_id, "m-caio");
        assert_eq!(pending.deliveries[0].started_at, 5);
        assert_eq!(pending.deliveries[0].delivery.from_email, LIA);
    }

    #[test]
    fn the_payload_names_the_recorder_instead_of_you_and_keeps_the_real_time() {
        let payload = Payload::from_finished(&finished(), "Lia Moreira");
        assert_eq!(payload.speakers.get(&0).map(String::as_str), Some("Lia Moreira"));
        assert_eq!(payload.lines[1].at, 1_065_000);
        let lines = payload.to_lines();
        assert_eq!(lines[0].key, "cap-00001");
        assert_eq!(lines[0].speaker, "Lia Moreira");
        assert_eq!(lines[1].speaker, "Pessoa 1");
        assert_eq!(lines[1].seen_at, 1_065_000);
        assert_eq!(Payload::from_finished(&finished(), " ").speakers.get(&0).map(String::as_str), Some("Você"));
    }

    #[test]
    fn only_the_sibling_opens_the_delivery_and_only_when_the_recorder_signed_it() {
        let lia = Identity::generate();
        let caio = Identity::generate();
        let bia = Identity::generate();
        let payload = Payload::from_finished(&finished(), "Lia Moreira");
        let sibling = Sibling { meeting_id: "M-CAIO".into(), email: CAIO.into(), key_version: 1, windows: Vec::new() };
        let out = seal_delivery(&lia, "m-lia", &sibling, &caio.public(), &payload).unwrap();
        assert!(out.sealed.starts_with("e2e:v1:"));
        assert!(!out.sealed.contains("piloto"));
        assert_eq!(decode(&out.wrap).unwrap().len(), 80);
        let delivery = delivery_of(&out, "m-lia", LIA);
        assert_eq!(open_delivery(&caio, "m-caio", &lia.public(), &delivery).unwrap(), payload);
        assert!(open_delivery(&bia, "m-caio", &lia.public(), &delivery).is_err());
        assert!(open_delivery(&caio, "m-outra", &lia.public(), &delivery).is_err());
        let forged = open_delivery(&caio, "m-caio", &bia.public(), &delivery).unwrap_err();
        assert!(refused(&forged));
        let moved = Delivery { from_meeting_id: "m-bia".into(), ..delivery.clone() };
        assert!(open_delivery(&caio, "m-caio", &lia.public(), &moved).is_err());
        let server_made = seal_delivery(&bia, "m-lia", &sibling, &caio.public(), &payload).unwrap();
        assert!(open_delivery(&caio, "m-caio", &lia.public(), &delivery_of(&server_made, "m-lia", LIA)).is_err());
    }

    #[test]
    fn the_one_meeting_steps_parse_from_the_contract() {
        let merge: Step = serde_json::from_str(r#"{"step":"merge","into":{"meetingId":"m-lia","email":"lia.moreira@exemplo.com","keyVersion":1},"windows":[{"from":10,"to":20}]}"#).unwrap();
        assert_eq!(merge, Step::Merge { into: Sibling { meeting_id: "m-lia".into(), email: LIA.into(), key_version: 1, windows: Vec::new() }, windows: vec![Window { from: 10, to: 20 }] });
        let merged: Step = serde_json::from_str(r#"{"step":"merged","meetingId":"m-lia"}"#).unwrap();
        assert_eq!(merged, Step::Merged { meeting_id: "m-lia".into() });
        let chosen: Step = serde_json::from_str(r#"{"step":"transcribe","siblings":[],"oneMeeting":{"awaiting":2,"merges":[],"audience":["caio.tavares@exemplo.com"]}}"#).unwrap();
        assert_eq!(chosen, Step::Transcribe { siblings: Vec::new(), one_meeting: Some(OneMeeting { awaiting: 2, merges: Vec::new(), audience: vec![CAIO.into()] }) });
        let pending: PendingAnswer = serde_json::from_str(r#"{"deliveries":[]}"#).unwrap();
        assert!(pending.merges.is_empty());
    }

    #[test]
    fn only_the_lines_inside_the_windows_join_and_anonymous_voices_get_new_numbers() {
        let payload = Payload::from_finished(&finished(), "Lia Moreira");
        let inside = payload.within(&[Window { from: 1_060_000, to: 1_070_000 }]);
        assert_eq!(inside.lines.len(), 1);
        let lines = inside.to_merged_lines("M-LIA", &["Pessoa 1".to_string(), "Pessoa 3".to_string(), "Caio Tavares".to_string()]);
        assert_eq!(lines[0].key, "mrg-m-lia-cap-00001");
        assert_eq!(lines[0].speaker, "Pessoa 4");
        assert_eq!(payload.to_merged_lines("m-lia", &[])[0].speaker, "Lia Moreira");
        assert_eq!(renumber_anonymous("Pessoa 2", 0), "Pessoa 2");
    }

    #[test]
    fn a_merge_never_opens_as_a_delivery_and_the_other_way_around() {
        let lia = Identity::generate();
        let caio = Identity::generate();
        let payload = Payload::from_finished(&finished(), "Caio Tavares");
        let to_lia = Sibling { meeting_id: "m-lia".into(), email: LIA.into(), key_version: 1, windows: Vec::new() };
        let merge = seal_merge(&caio, "m-caio", &to_lia, &lia.public(), &payload).unwrap();
        let as_delivery = delivery_of(&merge, "m-caio", CAIO);
        assert!(open_delivery(&lia, "m-lia", &caio.public(), &as_delivery).is_err());
        assert_eq!(open_for(&lia, MERGE_SIGNATURE_PURPOSE, "m-lia", &caio.public(), &as_delivery).unwrap(), payload);
        let delivery = seal_delivery(&caio, "m-caio", &to_lia, &lia.public(), &payload).unwrap();
        assert!(open_for(&lia, MERGE_SIGNATURE_PURPOSE, "m-lia", &caio.public(), &delivery_of(&delivery, "m-caio", CAIO)).is_err());
    }

    #[test]
    fn delivery_stays_inside_the_account_domain() {
        assert!(same_domain(LIA, " Caio.Tavares@Exemplo.com "));
        assert!(!same_domain(LIA, "caio@outro.com"));
        assert!(!same_domain(LIA, "sem-arroba"));
    }

    #[tokio::test]
    async fn the_chosen_app_delivers_to_verified_siblings_and_skips_a_changed_key() {
        let lia = Identity::generate();
        let caio = Identity::generate();
        let bia_old = Identity::generate();
        let bia_new = Identity::generate();
        let people = serde_json::json!({ "people": [person_json(&caio, CAIO, 1), person_json(&bia_new, BIA, 2)] }).to_string();
        let server = serve(move |seen| match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
            ("GET", "/api/app/keys/people") => (200, people.clone()),
            ("PUT", "/api/app/e2e/meetings/m-lia/capture/deliveries") => (200, r#"{"meetingId":"m-caio"}"#.to_string()),
            _ => (404, "{}".to_string()),
        });
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let mut pins = Pins::default();
        pins.accept(&verify_person(&serde_json::from_value(person_json(&bia_old, BIA, 1)).unwrap(), None).unwrap());
        let siblings = vec![
            Sibling { meeting_id: "m-caio".into(), email: CAIO.into(), key_version: 1, windows: Vec::new() },
            Sibling { meeting_id: "m-bia".into(), email: BIA.into(), key_version: 2, windows: Vec::new() },
            Sibling { meeting_id: "m-fora".into(), email: "ana@outro.com".into(), key_version: 1, windows: Vec::new() },
        ];
        let payload = Payload::from_finished(&finished(), "Lia Moreira");
        let outcome = deliver(&client, &lia, &mut pins, LIA, "m-lia", &siblings, &payload).await;
        assert_eq!(outcome.delivered, vec!["m-caio".to_string()]);
        assert_eq!(outcome.skipped.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), vec!["m-fora", "m-bia"]);
        assert!(pins.get(CAIO).is_some());
        assert_eq!(pins.get(BIA).unwrap().version, 1);
        let sent: Vec<serde_json::Value> = server.seen.lock().unwrap().iter().filter(|seen| seen.method == "PUT").map(|seen| serde_json::from_slice(&seen.body).unwrap()).collect();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["meetingId"], "m-caio");
        let out = DeliveryOut {
            meeting_id: "m-caio".into(),
            key_version: 1,
            wrap: sent[0]["wrap"].as_str().unwrap().into(),
            sealed: sent[0]["sealed"].as_str().unwrap().into(),
            signature: sent[0]["signature"].as_str().unwrap().into(),
        };
        assert_eq!(open_delivery(&caio, "m-caio", &lia.public(), &delivery_of(&out, "m-lia", LIA)).unwrap(), payload);
    }

    #[tokio::test]
    async fn the_sibling_checks_the_recorder_key_before_opening() {
        let lia = Identity::generate();
        let caio = Identity::generate();
        let impostor = Identity::generate();
        let payload = Payload::from_finished(&finished(), "Lia Moreira");
        let out = seal_delivery(&lia, "m-lia", &Sibling { meeting_id: "m-caio".into(), email: CAIO.into(), key_version: 1, windows: Vec::new() }, &caio.public(), &payload).unwrap();
        let delivery = delivery_of(&out, "m-lia", LIA);
        let honest = serde_json::json!({ "people": [person_json(&lia, LIA, 1)] }).to_string();
        let server = serve(move |seen| match seen.path.split('?').next().unwrap() {
            "/api/app/keys/people" => (200, honest.clone()),
            _ => (404, "{}".to_string()),
        });
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let mut pins = Pins::default();
        assert_eq!(open_from(&client, &caio, &mut pins, CAIO, "m-caio", &delivery).await.unwrap(), payload);
        assert!(pins.get(LIA).is_some());

        let swapped = serde_json::json!({ "people": [person_json(&impostor, LIA, 2)] }).to_string();
        let lying = serve(move |seen| match seen.path.split('?').next().unwrap() {
            "/api/app/keys/people" => (200, swapped.clone()),
            _ => (404, "{}".to_string()),
        });
        let client = AveiaClient::new(&lying.base, TOKEN).unwrap();
        let error = open_from(&client, &caio, &mut pins, CAIO, "m-caio", &delivery).await.unwrap_err();
        assert!(refused(&error));
        let outsider = Delivery { from_email: "lia@outro.com".into(), ..delivery };
        assert!(refused(&open_from(&client, &caio, &mut Pins::default(), CAIO, "m-caio", &outsider).await.unwrap_err()));
    }

    #[test]
    fn a_meeting_is_imported_by_one_flow_at_a_time() {
        assert!(claim("M-UM"));
        assert!(!claim("m-um"));
        release("m-um");
        assert!(claim("m-um"));
        release("m-um");
    }
}
