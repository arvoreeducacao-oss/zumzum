use crate::api::AveiaClient;
use crate::keys::{current_identity, decode, encode, normalized, verify_person, PersonStatus, Pins, VerifiedPerson};
use crate::library::valid_id;
use crate::settings;
use anyhow::{anyhow, bail, Context, Result};
use aveia_e2e::wrap::wrap_key_for;
use aveia_e2e::{Identity, KeyKind, MeetingKeys, SymmetricKey};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const PENDING_PATH: &str = "/api/app/e2e/pending-wraps";
const CHOSEN_FILE: &str = "chosen-people.json";
pub const MAX_WRAPS_PER_SAVE: usize = 60;
pub const SYNC_EVERY_SECS: u64 = 600;

static LAST_SYNC: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnWrap {
    pub kind: String,
    pub key_version: u32,
    pub wrap: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingRecipient {
    pub email: String,
    pub key_version: u32,
    pub kinds: Vec<String>,
    #[serde(default)]
    pub recorded: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingMeeting {
    pub meeting_id: String,
    pub share_transcript: bool,
    #[serde(default)]
    pub own_wraps: Vec<OwnWrap>,
    #[serde(default)]
    pub recipients: Vec<PendingRecipient>,
    #[serde(default)]
    pub team: Option<crate::teams::OwedTeam>,
}

#[derive(Deserialize)]
struct PendingAnswer {
    items: Vec<PendingMeeting>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WrapOut {
    pub email: String,
    pub kind: &'static str,
    pub key_version: u32,
    pub wrap: String,
}

#[derive(Serialize)]
struct WrapsBody<'a> {
    wraps: &'a [WrapOut],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hold {
    NotChosenHere,
    KeyChanged,
    NoValidKey,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Held {
    pub meeting_id: String,
    pub email: String,
    pub hold: Hold,
    pub safety_code: Option<String>,
}

#[derive(Debug, Default)]
pub struct Outcome {
    pub wrapped: usize,
    pub held: Vec<Held>,
    pub failed: Vec<(String, String)>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChosenPeople(BTreeMap<String, BTreeSet<String>>);

impl ChosenPeople {
    pub fn path() -> Result<PathBuf> {
        Ok(settings::config_dir()?.join(CHOSEN_FILE))
    }

    pub fn load_from(path: &Path) -> Result<ChosenPeople> {
        match fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).context("a lista de pessoas escolhidas está corrompida"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(ChosenPeople::default()),
            Err(error) => Err(error).context("não consegui ler a lista de pessoas escolhidas"),
        }
    }

    pub fn save_to(&self, path: &Path) -> Result<()> {
        let temporary = path.with_extension("json.tmp");
        fs::write(&temporary, serde_json::to_string_pretty(self)?)?;
        fs::rename(temporary, path)?;
        Ok(())
    }

    pub fn choose(&mut self, meeting_id: &str, emails: &[String]) {
        let chosen: BTreeSet<String> = emails.iter().map(|email| normalized(email)).filter(|email| !email.is_empty()).collect();
        if chosen.is_empty() {
            self.0.remove(meeting_id);
        } else {
            self.0.insert(meeting_id.to_string(), chosen);
        }
    }

    pub fn allow(&mut self, meeting_id: &str, email: &str) {
        self.0.entry(meeting_id.to_string()).or_default().insert(normalized(email));
    }

    pub fn has(&self, meeting_id: &str, email: &str) -> bool {
        self.0.get(meeting_id).is_some_and(|chosen| chosen.contains(&normalized(email)))
    }
}

fn wrap_one(key: &SymmetricKey, kind: KeyKind, person: &VerifiedPerson) -> Result<WrapOut> {
    let wrap = wrap_key_for(&person.public.encryption, key).map_err(|error| anyhow!("não consegui embrulhar a chave: {error}"))?;
    Ok(WrapOut { email: person.email.clone(), kind: kind.as_str(), key_version: person.version, wrap: encode(&wrap) })
}

pub fn wraps_for(keys: &MeetingKeys, people: &[VerifiedPerson], share_transcript: bool) -> Result<Vec<WrapOut>> {
    let mut wraps = Vec::new();
    for person in people {
        if person.status == PersonStatus::ChangedWithoutEndorsement {
            bail!("A chave de {} mudou. Confira o código de segurança antes de compartilhar.", person.email);
        }
        for kind in MeetingKeys::shared_with(share_transcript) {
            wraps.push(wrap_one(keys.key(*kind), *kind, person)?);
        }
    }
    Ok(wraps)
}

pub(crate) fn own_keys(identity: &Identity, meeting: &PendingMeeting) -> Vec<(KeyKind, SymmetricKey)> {
    meeting
        .own_wraps
        .iter()
        .filter_map(|own| {
            let kind = KeyKind::parse(&own.kind).filter(|kind| *kind != KeyKind::Owner)?;
            let key = identity.unwrap_key(&decode(&own.wrap).ok()?).ok()?;
            Some((kind, key))
        })
        .collect()
}

impl AveiaClient {
    pub async fn pending_wraps(&self) -> Result<Vec<PendingMeeting>> {
        Ok(self.read::<PendingAnswer>(PENDING_PATH, &[]).await?.items)
    }

    pub async fn save_wraps(&self, meeting_id: &str, wraps: &[WrapOut]) -> Result<()> {
        if !valid_id(meeting_id) {
            bail!("id inválido");
        }
        let path = format!("/api/app/e2e/meetings/{meeting_id}");
        for chunk in wraps.chunks(MAX_WRAPS_PER_SAVE) {
            self.write(reqwest::Method::PUT, &path, Some(&WrapsBody { wraps: chunk })).await?;
        }
        Ok(())
    }
}

pub async fn wrap_pending(client: &AveiaClient, identity: &Identity, pins: &mut Pins, chosen: &ChosenPeople) -> Result<Outcome> {
    let items = client.pending_wraps().await?;
    wrap_items(client, identity, pins, chosen, &items).await
}

pub async fn wrap_items(client: &AveiaClient, identity: &Identity, pins: &mut Pins, chosen: &ChosenPeople, items: &[PendingMeeting]) -> Result<Outcome> {
    let mut outcome = Outcome::default();
    let emails: Vec<String> = items.iter().flat_map(|meeting| meeting.recipients.iter().map(|recipient| normalized(&recipient.email))).collect::<BTreeSet<_>>().into_iter().collect();
    if emails.is_empty() {
        return Ok(outcome);
    }
    let mut verified: BTreeMap<String, VerifiedPerson> = BTreeMap::new();
    for person in client.people_keys(&emails).await? {
        match verify_person(&person, pins.get(&person.email)) {
            Ok(found) => {
                if matches!(found.status, PersonStatus::New | PersonStatus::ChangedWithEndorsement) {
                    pins.accept(&found);
                }
                verified.insert(found.email.clone(), found);
            }
            Err(error) => log::warn!("a public key did not check out: {error}"),
        }
    }
    for meeting in items {
        let keys = own_keys(identity, meeting);
        if keys.is_empty() {
            outcome.failed.push((meeting.meeting_id.clone(), "Esta reunião não abre com a chave deste computador.".to_string()));
            continue;
        }
        let mut wraps = Vec::new();
        for recipient in &meeting.recipients {
            let email = normalized(&recipient.email);
            let held = |hold: Hold, person: Option<&VerifiedPerson>| Held { meeting_id: meeting.meeting_id.clone(), email: email.clone(), hold, safety_code: person.map(|found| found.public.safety_code()) };
            let Some(person) = verified.get(&email) else {
                outcome.held.push(held(Hold::NoValidKey, None));
                continue;
            };
            if person.version != recipient.key_version {
                continue;
            }
            if person.status == PersonStatus::ChangedWithoutEndorsement {
                outcome.held.push(held(Hold::KeyChanged, Some(person)));
                continue;
            }
            if !recipient.recorded && !chosen.has(&meeting.meeting_id, &email) {
                outcome.held.push(held(Hold::NotChosenHere, Some(person)));
                continue;
            }
            for name in &recipient.kinds {
                let Some(kind) = KeyKind::parse(name) else { continue };
                if kind == KeyKind::Owner || (kind == KeyKind::Transcript && !meeting.share_transcript) {
                    continue;
                }
                if let Some((_, key)) = keys.iter().find(|(own, _)| *own == kind) {
                    wraps.push(wrap_one(key, kind, person)?);
                }
            }
        }
        if wraps.is_empty() {
            continue;
        }
        match client.save_wraps(&meeting.meeting_id, &wraps).await {
            Ok(()) => outcome.wrapped += wraps.len(),
            Err(error) => outcome.failed.push((meeting.meeting_id.clone(), error.to_string())),
        }
    }
    Ok(outcome)
}

pub async fn wrap_chosen(client: &AveiaClient, meeting_id: &str, emails: &[String], items: &[PendingMeeting]) -> Result<Outcome> {
    let chosen_path = ChosenPeople::path()?;
    let mut chosen = ChosenPeople::load_from(&chosen_path)?;
    chosen.choose(meeting_id, emails);
    chosen.save_to(&chosen_path)?;
    if items.iter().all(|meeting| meeting.recipients.is_empty() && meeting.team.is_none()) {
        return Ok(Outcome::default());
    }
    wrap_with_saved_keys(client, &chosen, items).await
}

pub async fn wrap_saved_pending(client: &AveiaClient) -> Result<Outcome> {
    let chosen = ChosenPeople::load_from(&ChosenPeople::path()?)?;
    let items = client.pending_wraps().await?;
    if items.is_empty() {
        return Ok(Outcome::default());
    }
    wrap_with_saved_keys(client, &chosen, &items).await
}

pub async fn sync_now_and_then(client: &AveiaClient) -> Option<Outcome> {
    if !settings::load().end_to_end {
        return None;
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|elapsed| elapsed.as_secs()).unwrap_or_default();
    let last = LAST_SYNC.load(Ordering::Relaxed);
    if now.saturating_sub(last) < SYNC_EVERY_SECS || LAST_SYNC.compare_exchange(last, now, Ordering::Relaxed, Ordering::Relaxed).is_err() {
        return None;
    }
    if let Err(error) = crate::teams::create_my_missing_keys(client).await {
        log::info!("team keys were not checked: {error}");
    }
    match wrap_saved_pending(client).await {
        Ok(outcome) => {
            if outcome.wrapped > 0 || !outcome.held.is_empty() || !outcome.failed.is_empty() {
                log::info!("shared meeting keys: {} wrapped, {} held, {} failed", outcome.wrapped, outcome.held.len(), outcome.failed.len());
            }
            Some(outcome)
        }
        Err(error) => {
            log::info!("shared meeting keys were not synced: {error}");
            None
        }
    }
}

async fn wrap_with_saved_keys(client: &AveiaClient, chosen: &ChosenPeople, items: &[PendingMeeting]) -> Result<Outcome> {
    let Some(identity) = current_identity()? else { bail!("Este computador ainda não tem a chave da sua conta.") };
    let pins_path = Pins::path()?;
    let mut pins = Pins::load_from(&pins_path)?;
    let mut outcome = wrap_items(client, &identity, &mut pins, chosen, items).await?;
    pins.save_to(&pins_path)?;
    crate::teams::wrap_for_teams(client, &identity, &pins, items, &mut outcome).await?;
    Ok(outcome)
}

pub fn held_notice(outcome: &Outcome) -> Option<String> {
    let changed: Vec<&str> = outcome.held.iter().filter(|held| held.hold == Hold::KeyChanged).map(|held| held.email.as_str()).collect();
    if !changed.is_empty() {
        return Some(format!(
            "Salvo. A chave de {} mudou: o ZumZum só entrega a reunião depois que você conferir o código de segurança com a pessoa.",
            changed.join(", ")
        ));
    }
    if !outcome.failed.is_empty() {
        return Some("Salvo, mas não consegui entregar a reunião agora. O ZumZum tenta de novo sozinho.".to_string());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::upload::stub::serve;

    const TOKEN: &str = "token-de-teste-com-tamanho";
    const LIA: &str = "lia.moreira@exemplo.com";
    const CAIO: &str = "caio.tavares@exemplo.com";
    const BIA: &str = "bia.nunes@exemplo.com";

    fn person_json(identity: &Identity, email: &str, version: u32) -> serde_json::Value {
        serde_json::json!({ "email": email, "version": version, "publicIdentity": encode(&identity.public().to_bytes()), "accountSignature": encode(&identity.certify_account(email)), "endorsement": null })
    }

    fn pending_json(owner: &Identity, keys: &MeetingKeys, share_transcript: bool, recipients: serde_json::Value) -> String {
        let own = |kind: KeyKind| serde_json::json!({ "kind": kind.as_str(), "keyVersion": 1, "wrap": encode(&wrap_key_for(&owner.public().encryption, keys.key(kind)).unwrap()) });
        serde_json::json!({ "items": [{ "meetingId": "m-1", "shareTranscript": share_transcript, "ownWraps": [own(KeyKind::Summary), own(KeyKind::Transcript)], "recipients": recipients }] }).to_string()
    }

    fn opened(identity: &Identity, wrap: &serde_json::Value) -> [u8; 32] {
        *identity.unwrap_key(&decode(wrap["wrap"].as_str().unwrap()).unwrap()).unwrap().as_bytes()
    }

    fn sent_wraps(server: &crate::upload::stub::Stub) -> Vec<serde_json::Value> {
        server
            .seen
            .lock()
            .unwrap()
            .iter()
            .filter(|seen| seen.method == "PUT")
            .flat_map(|seen| serde_json::from_slice::<serde_json::Value>(&seen.body).unwrap()["wraps"].as_array().unwrap().clone())
            .collect()
    }

    #[tokio::test]
    async fn wraps_only_the_shared_parts_for_people_chosen_on_this_computer() {
        let owner = Identity::generate();
        let caio = Identity::generate();
        let bia = Identity::generate();
        let keys = MeetingKeys::generate();
        let pending = pending_json(&owner, &keys, false, serde_json::json!([
            { "email": CAIO, "keyVersion": 2, "kinds": ["summary"] },
            { "email": BIA, "keyVersion": 1, "kinds": ["summary"] }
        ]));
        let people = serde_json::json!({ "people": [person_json(&caio, CAIO, 2), person_json(&bia, BIA, 1)] }).to_string();
        let server = serve(move |seen| match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
            ("GET", "/api/app/e2e/pending-wraps") => (200, pending.clone()),
            ("GET", "/api/app/keys/people") => (200, people.clone()),
            ("PUT", "/api/app/e2e/meetings/m-1") => (200, r#"{"fields":[],"wraps":1}"#.to_string()),
            _ => (404, "{}".to_string()),
        });
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let mut pins = Pins::default();
        let mut chosen = ChosenPeople::default();
        chosen.choose("m-1", &[CAIO.to_uppercase()]);
        let outcome = wrap_pending(&client, &owner, &mut pins, &chosen).await.unwrap();
        assert_eq!(outcome.wrapped, 1);
        assert_eq!(outcome.held, vec![Held { meeting_id: "m-1".into(), email: BIA.into(), hold: Hold::NotChosenHere, safety_code: Some(bia.public().safety_code()) }]);
        let sent = sent_wraps(&server);
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["email"], CAIO);
        assert_eq!(sent[0]["kind"], "summary");
        assert_eq!(sent[0]["keyVersion"], 2);
        assert_eq!(&opened(&caio, &sent[0]), keys.summary.as_bytes());
        assert!(pins.get(CAIO).is_some());
    }

    #[tokio::test]
    async fn wraps_for_who_recorded_the_call_from_another_domain_without_a_choice_here() {
        const LEO: &str = "leo.bispo@outro.exemplo.com";
        let owner = Identity::generate();
        let leo = Identity::generate();
        let bia = Identity::generate();
        let keys = MeetingKeys::generate();
        let pending = pending_json(&owner, &keys, true, serde_json::json!([
            { "email": LEO, "keyVersion": 1, "kinds": ["summary", "transcript"], "recorded": true },
            { "email": BIA, "keyVersion": 1, "kinds": ["summary", "transcript"] }
        ]));
        let people = serde_json::json!({ "people": [person_json(&leo, LEO, 1), person_json(&bia, BIA, 1)] }).to_string();
        let server = serve(move |seen| match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
            ("GET", "/api/app/e2e/pending-wraps") => (200, pending.clone()),
            ("GET", "/api/app/keys/people") => (200, people.clone()),
            ("PUT", "/api/app/e2e/meetings/m-1") => (200, r#"{"fields":[],"wraps":2}"#.to_string()),
            _ => (404, "{}".to_string()),
        });
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let mut pins = Pins::default();
        let outcome = wrap_pending(&client, &owner, &mut pins, &ChosenPeople::default()).await.unwrap();
        assert_eq!(outcome.wrapped, 2);
        assert_eq!(outcome.held.iter().map(|held| (held.email.as_str(), held.hold)).collect::<Vec<_>>(), vec![(BIA, Hold::NotChosenHere)]);
        let sent = sent_wraps(&server);
        assert!(sent.iter().all(|wrap| wrap["email"] == LEO));
        assert_eq!(&opened(&leo, &sent[0]), keys.summary.as_bytes());
        assert_eq!(&opened(&leo, &sent[1]), keys.transcript.as_bytes());
    }

    #[tokio::test]
    async fn holds_a_person_whose_key_changed_without_the_old_key_signing_it() {
        let owner = Identity::generate();
        let first = Identity::generate();
        let replaced = Identity::generate();
        let keys = MeetingKeys::generate();
        let pending = pending_json(&owner, &keys, true, serde_json::json!([{ "email": CAIO, "keyVersion": 2, "kinds": ["summary", "transcript"] }]));
        let people = serde_json::json!({ "people": [person_json(&replaced, CAIO, 2)] }).to_string();
        let server = serve(move |seen| match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
            ("GET", "/api/app/e2e/pending-wraps") => (200, pending.clone()),
            ("GET", "/api/app/keys/people") => (200, people.clone()),
            _ => (500, "{}".to_string()),
        });
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let mut pins = Pins::default();
        pins.accept(&verify_person(&serde_json::from_value(person_json(&first, CAIO, 1)).unwrap(), None).unwrap());
        let mut chosen = ChosenPeople::default();
        chosen.allow("m-1", CAIO);
        let outcome = wrap_pending(&client, &owner, &mut pins, &chosen).await.unwrap();
        assert_eq!(outcome.wrapped, 0);
        assert_eq!(outcome.held[0].hold, Hold::KeyChanged);
        assert_eq!(outcome.held[0].safety_code, Some(replaced.public().safety_code()));
        assert!(sent_wraps(&server).is_empty());
        assert_eq!(pins.get(CAIO).unwrap().version, 1);
    }

    #[tokio::test]
    async fn reports_a_meeting_this_computer_cannot_open() {
        let stranger = Identity::generate();
        let owner = Identity::generate();
        let caio = Identity::generate();
        let keys = MeetingKeys::generate();
        let pending = pending_json(&stranger, &keys, false, serde_json::json!([{ "email": CAIO, "keyVersion": 1, "kinds": ["summary"] }]));
        let people = serde_json::json!({ "people": [person_json(&caio, CAIO, 1)] }).to_string();
        let server = serve(move |seen| match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
            ("GET", "/api/app/e2e/pending-wraps") => (200, pending.clone()),
            ("GET", "/api/app/keys/people") => (200, people.clone()),
            _ => (500, "{}".to_string()),
        });
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let mut chosen = ChosenPeople::default();
        chosen.allow("m-1", CAIO);
        let outcome = wrap_pending(&client, &owner, &mut Pins::default(), &chosen).await.unwrap();
        assert_eq!(outcome.failed.len(), 1);
        assert!(sent_wraps(&server).is_empty());
    }

    #[test]
    fn wraps_for_gives_people_the_shared_keys_and_never_the_owner_key() {
        let caio = Identity::generate();
        let person = VerifiedPerson { email: CAIO.into(), version: 3, public: caio.public(), status: PersonStatus::Same };
        let keys = MeetingKeys::generate();
        let wraps = wraps_for(&keys, std::slice::from_ref(&person), true).unwrap();
        assert_eq!(wraps.iter().map(|wrap| wrap.kind).collect::<Vec<_>>(), vec!["summary", "transcript"]);
        assert!(wraps.iter().all(|wrap| wrap.key_version == 3));
        let opened = caio.unwrap_key(&decode(&wraps[1].wrap).unwrap()).unwrap();
        assert_eq!(opened.as_bytes(), keys.transcript.as_bytes());
        let changed = VerifiedPerson { status: PersonStatus::ChangedWithoutEndorsement, ..person };
        assert!(wraps_for(&keys, &[changed], false).is_err());
    }

    #[test]
    fn chosen_people_survive_a_restart_and_forget_a_meeting_shared_with_nobody() {
        let folder = std::env::temp_dir().join(format!("zumzum-chosen-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join(CHOSEN_FILE);
        let mut chosen = ChosenPeople::default();
        chosen.choose("m-1", &[format!(" {LIA} "), CAIO.to_string()]);
        chosen.choose("m-2", &[BIA.to_string()]);
        chosen.choose("m-2", &[]);
        chosen.save_to(&path).unwrap();
        let loaded = ChosenPeople::load_from(&path).unwrap();
        assert!(loaded.has("m-1", LIA));
        assert!(loaded.has("m-1", &CAIO.to_uppercase()));
        assert!(!loaded.has("m-2", BIA));
        assert_eq!(ChosenPeople::load_from(&folder.join("missing.json")).unwrap(), ChosenPeople::default());
        fs::remove_dir_all(folder).unwrap();
    }
}
