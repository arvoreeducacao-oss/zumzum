use crate::api::AveiaClient;
use crate::library::ApiError;
use crate::settings;
use anyhow::{anyhow, bail, Context, Result};
use aveia_e2e::{Identity, KdfParams, PublicIdentity, RecoveryCode, RecoveryWrap};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

const KEYS_PATH: &str = "/api/app/keys";
const RECOVERY_PATH: &str = "/api/app/keys/recovery";
const PEOPLE_PATH: &str = "/api/app/keys/people";
const PINS_FILE: &str = "known-keys.json";
pub const MAX_PEOPLE_PER_LOOKUP: usize = 50;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerKey {
    pub version: u32,
    pub public_identity: String,
    pub account_signature: String,
    #[serde(default)]
    pub endorsement: Option<String>,
    #[serde(default)]
    pub recovery_slots: Vec<u8>,
}

#[derive(Deserialize)]
struct KeyAnswer {
    key: ServerKey,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SealedCode {
    pub slot: u8,
    pub wrap: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Registration<'a> {
    public_identity: String,
    account_signature: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    endorsement: Option<String>,
    reset: bool,
    recovery_wraps: &'a [SealedCode],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Replacement<'a> {
    version: u32,
    recovery_wraps: &'a [SealedCode],
}

#[derive(Deserialize)]
struct WrapsAnswer {
    version: u32,
    wraps: Vec<SealedCode>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonKey {
    pub email: String,
    pub version: u32,
    pub public_identity: String,
    pub account_signature: String,
    #[serde(default)]
    pub endorsement: Option<String>,
}

#[derive(Deserialize)]
struct PeopleAnswer {
    people: Vec<PersonKey>,
}

pub enum Setup {
    Ready { version: u32, codes_left: usize },
    Created { version: u32, codes: Vec<RecoveryCode> },
    NeedsRecovery,
    Replaced { version: u32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PersonStatus {
    New,
    Same,
    ChangedWithEndorsement,
    ChangedWithoutEndorsement,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerifiedPerson {
    pub email: String,
    pub version: u32,
    pub public: PublicIdentity,
    pub status: PersonStatus,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub version: u32,
    pub public_identity: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pins(BTreeMap<String, Pin>);

pub trait IdentityStore: Send + Sync {
    fn load(&self) -> Result<Option<Identity>>;
    fn save(&self, identity: &Identity) -> Result<()>;
}

pub struct Keychain;

impl IdentityStore for Keychain {
    fn load(&self) -> Result<Option<Identity>> {
        let Some(text) = settings::e2e_identity() else { return Ok(None) };
        Ok(Some(identity_from_text(&text)?))
    }

    fn save(&self, identity: &Identity) -> Result<()> {
        settings::set_e2e_identity(&identity_to_text(identity))
    }
}

pub fn current_identity() -> Result<Option<Identity>> {
    Keychain.load()
}

pub(crate) fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub(crate) fn decode(text: &str) -> Result<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text).context("chave em formato inesperado")
}

pub fn identity_to_text(identity: &Identity) -> Zeroizing<String> {
    Zeroizing::new(encode(identity.secret_bytes().as_ref()))
}

pub fn identity_from_text(text: &str) -> Result<Identity> {
    let bytes = Zeroizing::new(decode(text)?);
    Identity::from_secret_bytes(&bytes).map_err(|_| anyhow!("a chave guardada neste computador não abre"))
}

pub fn public_from_text(text: &str) -> Result<PublicIdentity> {
    PublicIdentity::from_bytes(&decode(text)?).map_err(|_| anyhow!("chave pública inválida"))
}

fn not_found(error: &anyhow::Error) -> bool {
    error.downcast_ref::<ApiError>().is_some_and(|found| found.status == 404)
}

pub(crate) fn normalized(email: &str) -> String {
    email.trim().to_lowercase()
}

pub fn seal_codes(identity: &Identity, params: KdfParams) -> Result<(Vec<RecoveryCode>, Vec<SealedCode>)> {
    let codes = RecoveryCode::generate_set();
    let sealed = codes
        .iter()
        .enumerate()
        .map(|(slot, code)| {
            let wrap = RecoveryWrap::seal_with(identity, code, params)?;
            Ok(SealedCode { slot: u8::try_from(slot)?, wrap: encode(&wrap.to_bytes()) })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok((codes, sealed))
}

async fn seal_codes_off_thread(identity: &Identity, params: KdfParams) -> Result<(Vec<RecoveryCode>, Vec<SealedCode>)> {
    let secret = identity_to_text(identity);
    tokio::task::spawn_blocking(move || seal_codes(&identity_from_text(&secret)?, params)).await.context("recovery codes task stopped")?
}

fn open_with_code<'a>(wraps: &'a [SealedCode], code: &RecoveryCode) -> Option<(&'a SealedCode, Identity)> {
    wraps.iter().find_map(|sealed| {
        let wrap = RecoveryWrap::from_bytes(&decode(&sealed.wrap).ok()?).ok()?;
        wrap.open(code).ok().map(|identity| (sealed, identity))
    })
}

fn wrap_digest(sealed: &SealedCode) -> Result<String> {
    Ok(encode(&Sha256::digest(decode(&sealed.wrap)?)))
}

impl AveiaClient {
    pub async fn own_key(&self) -> Result<Option<ServerKey>> {
        match self.read::<KeyAnswer>(KEYS_PATH, &[]).await {
            Ok(answer) => Ok(Some(answer.key)),
            Err(error) if not_found(&error) => Ok(None),
            Err(error) => Err(error),
        }
    }

    async fn register_key(&self, identity: &Identity, email: &str, sealed: &[SealedCode]) -> Result<ServerKey> {
        let body = Registration {
            public_identity: encode(&identity.public().to_bytes()),
            account_signature: encode(&identity.certify_account(email)),
            endorsement: None,
            reset: false,
            recovery_wraps: sealed,
        };
        let response = self.write(reqwest::Method::PUT, KEYS_PATH, Some(&body)).await?;
        Ok(response.json::<KeyAnswer>().await.context("resposta inesperada do servidor")?.key)
    }

    async fn recovery_wraps(&self) -> Result<WrapsAnswer> {
        self.read(RECOVERY_PATH, &[]).await
    }

    async fn spend_recovery_code(&self, sealed: &SealedCode) -> Result<()> {
        let path = format!("{RECOVERY_PATH}/{}?wrap={}", sealed.slot, wrap_digest(sealed)?);
        match self.write::<()>(reqwest::Method::DELETE, &path, None).await {
            Ok(_) => Ok(()),
            Err(error) if not_found(&error) => {
                log::warn!("recovery slot {} was already spent or renewed", sealed.slot);
                Ok(())
            }
            Err(error) => Err(error),
        }
    }

    async fn replace_recovery_wraps(&self, version: u32, sealed: &[SealedCode]) -> Result<()> {
        self.write(reqwest::Method::PUT, RECOVERY_PATH, Some(&Replacement { version, recovery_wraps: sealed })).await?;
        Ok(())
    }

    pub async fn people_keys(&self, emails: &[String]) -> Result<Vec<PersonKey>> {
        let wanted: BTreeSet<String> = emails.iter().map(|email| normalized(email)).filter(|email| !email.is_empty()).collect();
        let wanted: Vec<String> = wanted.into_iter().collect();
        let mut found = Vec::new();
        for group in wanted.chunks(MAX_PEOPLE_PER_LOOKUP) {
            let query: Vec<(&str, String)> = group.iter().map(|email| ("email", email.clone())).collect();
            let answer: PeopleAnswer = self.read(PEOPLE_PATH, &query).await?;
            found.extend(answer.people.into_iter().filter(|person| group.contains(&normalized(&person.email))));
        }
        Ok(found)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyState {
    Ready,
    Missing,
    NeedsRecovery,
    Replaced,
}

pub async fn key_state(client: &AveiaClient, store: &dyn IdentityStore) -> Result<KeyState> {
    let local = store.load()?;
    let server = client.own_key().await?;
    Ok(match (local, server) {
        (_, None) => KeyState::Missing,
        (None, Some(_)) => KeyState::NeedsRecovery,
        (Some(identity), Some(key)) if public_from_text(&key.public_identity)? == identity.public() => KeyState::Ready,
        (Some(_), Some(_)) => KeyState::Replaced,
    })
}

pub fn code_matches(typed: &str, shown: &str) -> bool {
    match (RecoveryCode::parse(typed), RecoveryCode::parse(shown)) {
        (Ok(typed), Ok(shown)) => typed.display() == shown.display(),
        _ => false,
    }
}

pub async fn set_up(client: &AveiaClient, store: &dyn IdentityStore, email: &str) -> Result<Setup> {
    set_up_with(client, store, email, KdfParams::DEFAULT).await
}

async fn set_up_with(client: &AveiaClient, store: &dyn IdentityStore, email: &str, params: KdfParams) -> Result<Setup> {
    let local = store.load()?;
    let server = client.own_key().await?;
    match (local, server) {
        (Some(identity), Some(key)) => {
            if public_from_text(&key.public_identity)? == identity.public() {
                Ok(Setup::Ready { version: key.version, codes_left: key.recovery_slots.len() })
            } else {
                log::warn!("the account key on the server is not the one on this device");
                Ok(Setup::Replaced { version: key.version })
            }
        }
        (None, Some(_)) => Ok(Setup::NeedsRecovery),
        (local, None) => {
            let identity = match local {
                Some(identity) => identity,
                None => {
                    let identity = Identity::generate();
                    store.save(&identity)?;
                    identity
                }
            };
            let (codes, sealed) = seal_codes_off_thread(&identity, params).await?;
            let key = client.register_key(&identity, email, &sealed).await?;
            Ok(Setup::Created { version: key.version, codes })
        }
    }
}

pub async fn recover(client: &AveiaClient, store: &dyn IdentityStore, typed: &str) -> Result<Identity> {
    let code = RecoveryCode::parse(typed).map_err(|_| anyhow!("Esse código não está no formato certo. São 16 letras e números."))?;
    let key = client.own_key().await?.ok_or_else(|| anyhow!("Esta conta ainda não tem chave."))?;
    let expected = public_from_text(&key.public_identity)?;
    let answer = client.recovery_wraps().await?;
    if answer.version != key.version {
        bail!("A chave desta conta mudou agora há pouco. Tente de novo.");
    }
    let wraps = answer.wraps;
    let opened = tokio::task::spawn_blocking(move || open_with_code(&wraps, &code).map(|(sealed, identity)| (sealed.clone(), identity_to_text(&identity)))).await.context("recovery task stopped")?;
    let Some((sealed, secret)) = opened else { bail!("Esse código não abriu a chave. Confira as letras e tente de novo.") };
    let identity = identity_from_text(&secret)?;
    if identity.public() != expected {
        bail!("Esse código abre uma chave antiga desta conta, não a atual.");
    }
    store.save(&identity)?;
    client.spend_recovery_code(&sealed).await?;
    Ok(identity)
}

pub async fn renew_codes(client: &AveiaClient, identity: &Identity) -> Result<Vec<RecoveryCode>> {
    renew_codes_with(client, identity, KdfParams::DEFAULT).await
}

async fn renew_codes_with(client: &AveiaClient, identity: &Identity, params: KdfParams) -> Result<Vec<RecoveryCode>> {
    let key = client.own_key().await?.ok_or_else(|| anyhow!("Esta conta ainda não tem chave."))?;
    if public_from_text(&key.public_identity)? != identity.public() {
        bail!("A chave desta conta não é a deste computador.");
    }
    let (codes, sealed) = seal_codes_off_thread(identity, params).await?;
    client.replace_recovery_wraps(key.version, &sealed).await?;
    Ok(codes)
}

pub fn verify_person(person: &PersonKey, pinned: Option<&Pin>) -> Result<VerifiedPerson> {
    let public = public_from_text(&person.public_identity)?;
    let signature = decode(&person.account_signature)?;
    public.verify_account(&person.email, &signature).map_err(|_| anyhow!("a chave de {} não está assinada para essa conta", person.email))?;
    let status = match pinned {
        None => PersonStatus::New,
        Some(pin) if public_from_text(&pin.public_identity).ok() == Some(public) => PersonStatus::Same,
        Some(pin) => {
            let endorsed = person.version == pin.version.saturating_add(1)
                && match (&person.endorsement, public_from_text(&pin.public_identity)) {
                    (Some(endorsement), Ok(previous)) => decode(endorsement).is_ok_and(|bytes| previous.verify_key_change(&public, person.version, &bytes).is_ok()),
                    _ => false,
                };
            if endorsed {
                PersonStatus::ChangedWithEndorsement
            } else {
                PersonStatus::ChangedWithoutEndorsement
            }
        }
    };
    Ok(VerifiedPerson { email: normalized(&person.email), version: person.version, public, status })
}

impl Pins {
    pub fn path() -> Result<PathBuf> {
        Ok(settings::config_dir()?.join(PINS_FILE))
    }

    pub fn load_from(path: &Path) -> Result<Pins> {
        match fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).context("a lista de chaves conhecidas está corrompida"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Pins::default()),
            Err(error) => Err(error).context("não consegui ler a lista de chaves conhecidas"),
        }
    }

    pub fn save_to(&self, path: &Path) -> Result<()> {
        let temporary = path.with_extension("json.tmp");
        fs::write(&temporary, serde_json::to_string_pretty(self)?)?;
        fs::rename(temporary, path)?;
        Ok(())
    }

    pub fn get(&self, email: &str) -> Option<&Pin> {
        self.0.get(&normalized(email))
    }

    pub fn accept(&mut self, person: &VerifiedPerson) {
        self.0.insert(person.email.clone(), Pin { version: person.version, public_identity: encode(&person.public.to_bytes()) });
    }

    pub fn check(&mut self, people: &[PersonKey]) -> Vec<Result<VerifiedPerson>> {
        people
            .iter()
            .map(|person| {
                let verified = verify_person(person, self.get(&person.email))?;
                if verified.status != PersonStatus::ChangedWithoutEndorsement {
                    self.accept(&verified);
                }
                Ok(verified)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::upload::stub::{serve, Seen};
    use std::sync::Mutex;

    const TOKEN: &str = "token-de-teste-com-tamanho";
    const EMAIL: &str = "lia.moreira@exemplo.com";
    const FAST: KdfParams = KdfParams { memory_kib: 64, iterations: 1, parallelism: 1 };

    #[derive(Default)]
    struct Memory(Mutex<Option<Zeroizing<String>>>);

    impl IdentityStore for Memory {
        fn load(&self) -> Result<Option<Identity>> {
            self.0.lock().unwrap().as_ref().map(|text| identity_from_text(text)).transpose()
        }

        fn save(&self, identity: &Identity) -> Result<()> {
            *self.0.lock().unwrap() = Some(identity_to_text(identity));
            Ok(())
        }
    }

    fn holding(identity: &Identity) -> Memory {
        let store = Memory::default();
        store.save(identity).unwrap();
        store
    }

    fn key_json(identity: &Identity, version: u32, slots: &[u8]) -> String {
        serde_json::json!({ "key": { "version": version, "publicIdentity": encode(&identity.public().to_bytes()), "accountSignature": encode(&identity.certify_account(EMAIL)), "endorsement": null, "recoverySlots": slots } }).to_string()
    }

    fn not_found_json() -> String {
        r#"{"error":"not-found","message":"Esta conta ainda não tem chave."}"#.to_string()
    }

    fn body_of(seen: &Seen) -> serde_json::Value {
        serde_json::from_slice(&seen.body).unwrap()
    }

    #[tokio::test]
    async fn a_first_setup_keeps_the_key_here_and_sends_only_the_public_part_and_the_sealed_codes() {
        let server = serve(|seen| {
            if seen.method == "PUT" {
                let body = body_of(seen);
                (200, serde_json::json!({ "key": { "version": 1, "publicIdentity": body["publicIdentity"], "accountSignature": body["accountSignature"], "endorsement": null, "recoverySlots": [0,1,2,3,4,5,6,7,8,9] } }).to_string())
            } else {
                (404, not_found_json())
            }
        });
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let store = Memory::default();
        let Setup::Created { version, codes } = set_up_with(&client, &store, EMAIL, FAST).await.unwrap() else { panic!("expected a new key") };
        assert_eq!(version, 1);
        assert_eq!(codes.len(), 10);
        let identity = store.load().unwrap().unwrap();
        let seen = server.seen.lock().unwrap().clone();
        let put = seen.iter().find(|request| request.method == "PUT").unwrap();
        assert_eq!(put.path, KEYS_PATH);
        let body = body_of(put);
        let public = public_from_text(body["publicIdentity"].as_str().unwrap()).unwrap();
        assert_eq!(public, identity.public());
        assert!(public.verify_account(EMAIL, &decode(body["accountSignature"].as_str().unwrap()).unwrap()).is_ok());
        let secret = identity_to_text(&identity);
        assert!(!String::from_utf8_lossy(&put.body).contains(secret.as_str()));
        let wraps: Vec<SealedCode> = serde_json::from_value(body["recoveryWraps"].clone()).unwrap();
        assert_eq!(wraps.iter().map(|wrap| wrap.slot).collect::<Vec<_>>(), (0..10).collect::<Vec<u8>>());
        let (sealed, opened) = open_with_code(&wraps, &codes[6]).unwrap();
        assert_eq!(sealed.slot, 6);
        assert_eq!(opened.public(), identity.public());
    }

    #[tokio::test]
    async fn a_device_with_the_server_key_is_ready_and_another_key_is_reported() {
        let identity = Identity::generate();
        let answer = key_json(&identity, 2, &[0, 1, 5]);
        let server = serve(move |_| (200, answer.clone()));
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        assert!(matches!(set_up_with(&client, &holding(&identity), EMAIL, FAST).await.unwrap(), Setup::Ready { version: 2, codes_left: 3 }));
        assert!(matches!(set_up_with(&client, &holding(&Identity::generate()), EMAIL, FAST).await.unwrap(), Setup::Replaced { version: 2 }));
        assert!(matches!(set_up_with(&client, &Memory::default(), EMAIL, FAST).await.unwrap(), Setup::NeedsRecovery));
        assert!(server.seen.lock().unwrap().iter().all(|request| request.method == "GET"));
    }

    #[tokio::test]
    async fn the_key_state_reads_without_creating_anything() {
        let identity = Identity::generate();
        let answer = key_json(&identity, 2, &[0, 1]);
        let server = serve(move |_| (200, answer.clone()));
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        assert_eq!(key_state(&client, &holding(&identity)).await.unwrap(), KeyState::Ready);
        assert_eq!(key_state(&client, &holding(&Identity::generate())).await.unwrap(), KeyState::Replaced);
        assert_eq!(key_state(&client, &Memory::default()).await.unwrap(), KeyState::NeedsRecovery);
        let empty = serve(|_| (404, not_found_json()));
        let fresh = AveiaClient::new(&empty.base, TOKEN).unwrap();
        let store = Memory::default();
        assert_eq!(key_state(&fresh, &store).await.unwrap(), KeyState::Missing);
        assert!(store.load().unwrap().is_none());
        assert!(empty.seen.lock().unwrap().iter().all(|request| request.method == "GET"));
    }

    #[test]
    fn a_typed_code_matches_with_any_case_spacing_or_lookalike_letters() {
        let code = RecoveryCode::generate().display();
        let typed = code.to_lowercase().replace('-', " ").replace('0', "o").replace('1', "l");
        assert!(code_matches(&typed, &code));
        assert!(!code_matches(&RecoveryCode::generate().display(), &code));
        assert!(!code_matches("curto", &code));
    }

    #[tokio::test]
    async fn a_recovery_code_brings_the_key_back_and_is_spent() {
        let identity = Identity::generate();
        let (codes, sealed) = seal_codes(&identity, FAST).unwrap();
        let sealed_three = sealed[3].clone();
        let key = key_json(&identity, 1, &[0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        let wraps = serde_json::json!({ "version": 1, "wraps": sealed }).to_string();
        let server = serve(move |seen| match (seen.method.as_str(), seen.path.as_str()) {
            ("GET", KEYS_PATH) => (200, key.clone()),
            ("GET", RECOVERY_PATH) => (200, wraps.clone()),
            ("DELETE", _) => (200, r#"{"used":3}"#.to_string()),
            _ => (404, not_found_json()),
        });
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let store = Memory::default();
        let wrong = RecoveryCode::generate();
        assert!(recover(&client, &store, &wrong.display()).await.unwrap_err().to_string().contains("não abriu"));
        assert!(recover(&client, &store, "nada").await.unwrap_err().to_string().contains("formato"));
        assert!(store.load().unwrap().is_none());
        let typed = codes[3].display().to_lowercase().replace('-', " ");
        let recovered = recover(&client, &store, &typed).await.unwrap();
        assert_eq!(recovered.public(), identity.public());
        assert_eq!(store.load().unwrap().unwrap().public(), identity.public());
        let seen = server.seen.lock().unwrap().clone();
        let expected = format!("/api/app/keys/recovery/3?wrap={}", wrap_digest(&sealed_three).unwrap());
        assert_eq!(seen.iter().filter(|request| request.method == "DELETE").map(|request| request.path.clone()).collect::<Vec<_>>(), vec![expected]);
    }

    #[tokio::test]
    async fn a_slot_renewed_meanwhile_does_not_fail_the_recovery() {
        let identity = Identity::generate();
        let (codes, sealed) = seal_codes(&identity, FAST).unwrap();
        let key = key_json(&identity, 1, &[0]);
        let wraps = serde_json::json!({ "version": 1, "wraps": sealed }).to_string();
        let server = serve(move |seen| match (seen.method.as_str(), seen.path.as_str()) {
            ("GET", KEYS_PATH) => (200, key.clone()),
            ("GET", RECOVERY_PATH) => (200, wraps.clone()),
            _ => (404, r#"{"error":"not-found","message":"Esse código de recuperação já foi usado ou trocado."}"#.to_string()),
        });
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let store = Memory::default();
        assert_eq!(recover(&client, &store, &codes[0].display()).await.unwrap().public(), identity.public());
        assert!(store.load().unwrap().is_some());
    }

    #[tokio::test]
    async fn a_code_for_an_older_key_does_not_replace_the_current_one() {
        let old = Identity::generate();
        let current = Identity::generate();
        let (codes, sealed) = seal_codes(&old, FAST).unwrap();
        let key = key_json(&current, 2, &[0]);
        let wraps = serde_json::json!({ "version": 2, "wraps": sealed }).to_string();
        let server = serve(move |seen| if seen.path == RECOVERY_PATH { (200, wraps.clone()) } else { (200, key.clone()) });
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let store = Memory::default();
        assert!(recover(&client, &store, &codes[0].display()).await.unwrap_err().to_string().contains("antiga"));
        assert!(store.load().unwrap().is_none());
    }

    #[tokio::test]
    async fn new_codes_replace_the_set_for_the_current_version_only() {
        let identity = Identity::generate();
        let key = key_json(&identity, 4, &[2]);
        let server = serve(move |seen| if seen.method == "PUT" { (200, r#"{"version":4,"recoverySlots":[0,1,2,3,4,5,6,7,8,9]}"#.to_string()) } else { (200, key.clone()) });
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let codes = renew_codes_with(&client, &identity, FAST).await.unwrap();
        assert_eq!(codes.len(), 10);
        let seen = server.seen.lock().unwrap().clone();
        let put = seen.iter().find(|request| request.method == "PUT").unwrap();
        assert_eq!(put.path, RECOVERY_PATH);
        assert_eq!(body_of(put)["version"], 4);
        assert!(renew_codes_with(&client, &Identity::generate(), FAST).await.is_err());
    }

    fn person(identity: &Identity, email: &str, version: u32, endorsement: Option<[u8; 64]>) -> PersonKey {
        PersonKey {
            email: email.to_string(),
            version,
            public_identity: encode(&identity.public().to_bytes()),
            account_signature: encode(&identity.certify_account(email)),
            endorsement: endorsement.map(|signature| encode(&signature)),
        }
    }

    #[test]
    fn a_person_key_is_trusted_on_first_sight_and_changes_are_told_apart() {
        let first = Identity::generate();
        let mut pins = Pins::default();
        let seen = pins.check(&[person(&first, "Caio.Tavares@exemplo.com", 1, None)]);
        assert_eq!(seen[0].as_ref().unwrap().status, PersonStatus::New);
        assert_eq!(pins.check(&[person(&first, "caio.tavares@exemplo.com", 1, None)])[0].as_ref().unwrap().status, PersonStatus::Same);
        let second = Identity::generate();
        let endorsed = person(&second, "caio.tavares@exemplo.com", 2, Some(first.endorse_key_change(&second.public(), 2)));
        assert_eq!(pins.check(&[endorsed])[0].as_ref().unwrap().status, PersonStatus::ChangedWithEndorsement);
        assert_eq!(pins.get("caio.tavares@exemplo.com").unwrap().version, 2);
        let third = Identity::generate();
        let reset = person(&third, "caio.tavares@exemplo.com", 3, None);
        assert_eq!(pins.check(std::slice::from_ref(&reset))[0].as_ref().unwrap().status, PersonStatus::ChangedWithoutEndorsement);
        assert_eq!(pins.get("caio.tavares@exemplo.com").unwrap().version, 2);
        let skipped = person(&third, "caio.tavares@exemplo.com", 4, Some(first.endorse_key_change(&third.public(), 4)));
        assert_eq!(pins.check(&[skipped])[0].as_ref().unwrap().status, PersonStatus::ChangedWithoutEndorsement);
    }

    #[test]
    fn a_key_signed_for_another_account_is_refused() {
        let identity = Identity::generate();
        let mut forged = person(&identity, "caio.tavares@exemplo.com", 1, None);
        forged.email = "lia.moreira@exemplo.com".to_string();
        let mut pins = Pins::default();
        assert!(pins.check(&[forged])[0].is_err());
        assert!(pins.get("lia.moreira@exemplo.com").is_none());
    }

    #[test]
    fn the_pins_survive_a_restart() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(PINS_FILE);
        let mut pins = Pins::default();
        pins.check(&[person(&Identity::generate(), "caio.tavares@exemplo.com", 1, None)]);
        pins.save_to(&path).unwrap();
        assert_eq!(Pins::load_from(&path).unwrap(), pins);
        assert_eq!(Pins::load_from(&folder.path().join("missing.json")).unwrap(), Pins::default());
    }

    #[test]
    fn a_damaged_pin_file_is_an_error_and_not_an_empty_list() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(PINS_FILE);
        fs::write(&path, "{ nada").unwrap();
        assert!(Pins::load_from(&path).is_err());
        assert!(Pins::load_from(folder.path()).is_err());
    }

    #[tokio::test]
    async fn the_lookup_asks_by_normalized_email_and_drops_people_it_did_not_ask_for() {
        let caio = Identity::generate();
        let stranger = Identity::generate();
        let answer = serde_json::json!({ "people": [person(&caio, "caio.tavares@exemplo.com", 1, None).to_json(), person(&stranger, "alguem@exemplo.com", 1, None).to_json()] }).to_string();
        let server = serve(move |_| (200, answer.clone()));
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let found = client.people_keys(&[" Caio.Tavares@exemplo.com".to_string(), "caio.tavares@exemplo.com".to_string()]).await.unwrap();
        assert_eq!(found.iter().map(|person| person.email.as_str()).collect::<Vec<_>>(), vec!["caio.tavares@exemplo.com"]);
        let seen = server.seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].path, "/api/app/keys/people?email=caio.tavares%40exemplo.com");
        assert!(client.people_keys(&[]).await.unwrap().is_empty());
    }

    impl PersonKey {
        fn to_json(&self) -> serde_json::Value {
            serde_json::json!({ "email": self.email, "version": self.version, "publicIdentity": self.public_identity, "accountSignature": self.account_signature, "endorsement": self.endorsement })
        }
    }
}
