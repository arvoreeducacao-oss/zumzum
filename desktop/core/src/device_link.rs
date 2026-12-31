use crate::api::AveiaClient;
use crate::keys::{decode, encode, public_from_text, IdentityStore};
use crate::library::valid_id;
use anyhow::{anyhow, bail, Result};
use aveia_e2e::device_link::{self, code_digits, Approval, LinkRequest, Offer, CODE_DIGITS};
use aveia_e2e::Identity;
use serde::Deserialize;

const LINKS_PATH: &str = "/api/app/keys/links";
const MAX_LABEL_CHARS: usize = 80;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkView {
    pub id: String,
    pub label: String,
    pub mine: bool,
    #[serde(default)]
    pub requester_kind: Option<String>,
    pub ephemeral_public: String,
    pub commitment: String,
    #[serde(default)]
    pub approver_nonce: Option<String>,
    #[serde(default)]
    pub requester_nonce: Option<String>,
    pub approved: bool,
    pub attempts_left: u8,
    pub created_at: String,
    pub expires_at: String,
}

#[derive(Deserialize)]
struct CurrentAnswer {
    link: Option<LinkView>,
}

#[derive(Deserialize)]
struct LinkAnswer {
    link: LinkView,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MissAnswer {
    attempts_left: u8,
    cancelled: bool,
}

#[derive(Deserialize)]
struct Delivery {
    sealed: String,
    signature: String,
}

pub struct Pending {
    request: LinkRequest,
    pub id: String,
    pub expires_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NewStep {
    Waiting,
    Code(String),
    Linked,
    Gone,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Incoming {
    pub id: String,
    pub label: String,
    pub from_browser: bool,
    pub created_at: String,
    pub expires_at: String,
    pub attempts_left: u8,
    pub ready: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Approved,
    Incomplete,
    NotReady,
    WrongCode { attempts_left: u8 },
    Cancelled,
    Gone,
}

fn link_path(id: &str, action: &str) -> Result<String> {
    if !valid_id(id) {
        bail!("pedido inválido");
    }
    Ok(if action.is_empty() { format!("{LINKS_PATH}/{id}") } else { format!("{LINKS_PATH}/{id}/{action}") })
}

fn bytes32(text: &str) -> Result<[u8; 32]> {
    decode(text)?.try_into().map_err(|_| anyhow!("pedido em formato inesperado"))
}

pub fn device_label() -> String {
    let system = if cfg!(target_os = "macos") {
        "Mac"
    } else if cfg!(target_os = "windows") {
        "Windows"
    } else {
        "Linux"
    };
    let host = gethostname::gethostname().to_string_lossy().trim().to_string();
    let label = if host.is_empty() { system.to_string() } else { format!("{host} · {system}") };
    label.chars().take(MAX_LABEL_CHARS).collect()
}

impl AveiaClient {
    pub async fn current_link(&self) -> Result<Option<LinkView>> {
        Ok(self.read::<CurrentAnswer>(LINKS_PATH, &[]).await?.link)
    }

    async fn create_link(&self, request: &LinkRequest, label: &str) -> Result<LinkView> {
        let body = serde_json::json!({ "ephemeralPublic": encode(&request.ephemeral()), "commitment": encode(&request.commitment()), "label": label });
        Ok(self.write(reqwest::Method::POST, LINKS_PATH, Some(&body)).await?.json::<LinkAnswer>().await?.link)
    }

    async fn answer_link(&self, id: &str, nonce: &[u8]) -> Result<()> {
        self.write(reqwest::Method::PUT, &link_path(id, "answer")?, Some(&serde_json::json!({ "nonce": encode(nonce) }))).await?;
        Ok(())
    }

    async fn reveal_link(&self, id: &str, nonce: &[u8]) -> Result<()> {
        self.write(reqwest::Method::PUT, &link_path(id, "reveal")?, Some(&serde_json::json!({ "nonce": encode(nonce) }))).await?;
        Ok(())
    }

    async fn miss_link(&self, id: &str) -> Result<MissAnswer> {
        Ok(self.write::<()>(reqwest::Method::POST, &link_path(id, "miss")?, None).await?.json::<MissAnswer>().await?)
    }

    async fn approve_link(&self, id: &str, approval: &Approval) -> Result<()> {
        let body = serde_json::json!({ "sealed": encode(&approval.sealed), "signature": encode(&approval.signature) });
        self.write(reqwest::Method::PUT, &link_path(id, "approval")?, Some(&body)).await?;
        Ok(())
    }

    pub async fn cancel_link(&self, id: &str) -> Result<()> {
        self.write::<()>(reqwest::Method::DELETE, &link_path(id, "")?, None).await?;
        Ok(())
    }

    async fn claim_link(&self, id: &str) -> Result<Delivery> {
        Ok(self.write::<()>(reqwest::Method::POST, &link_path(id, "claim")?, None).await?.json::<Delivery>().await?)
    }
}

pub async fn ask(client: &AveiaClient, label: &str) -> Result<Pending> {
    let request = LinkRequest::generate();
    let view = client.create_link(&request, label).await?;
    if !view.mine || bytes32(&view.ephemeral_public)? != request.ephemeral() {
        bail!("O servidor devolveu outro pedido. Tente de novo.");
    }
    Ok(Pending { request, id: view.id, expires_at: view.expires_at })
}

pub async fn follow(client: &AveiaClient, pending: &Pending, store: &dyn IdentityStore) -> Result<NewStep> {
    let Some(view) = client.current_link().await? else { return Ok(NewStep::Gone) };
    if view.id != pending.id || !view.mine {
        return Ok(NewStep::Gone);
    }
    let Some(approver) = view.approver_nonce.as_deref() else { return Ok(NewStep::Waiting) };
    let code = pending.request.code(&decode(approver)?).map_err(|_| anyhow!("pedido em formato inesperado"))?;
    match view.requester_nonce.as_deref() {
        None => client.reveal_link(&pending.id, &pending.request.nonce()).await?,
        Some(revealed) if decode(revealed)? != pending.request.nonce() => bail!("O pedido mudou no servidor. Peça de novo."),
        Some(_) => {}
    }
    if !view.approved {
        return Ok(NewStep::Code(code));
    }
    let delivery = client.claim_link(&pending.id).await?;
    let key = client.own_key().await?.ok_or_else(|| anyhow!("Esta conta ainda não tem chave."))?;
    let account = public_from_text(&key.public_identity)?;
    let identity = pending
        .request
        .open(&pending.id, &account, &decode(&delivery.sealed)?, &decode(&delivery.signature)?)
        .map_err(|error| anyhow!("A chave que chegou não é a desta conta ({error}). Peça de novo."))?;
    store.save(&identity)?;
    Ok(NewStep::Linked)
}

pub async fn give_up(client: &AveiaClient, pending: &Pending) -> Result<()> {
    client.cancel_link(&pending.id).await
}

fn own_nonce(identity: &Identity, view: &LinkView) -> Result<[u8; 32]> {
    Ok(device_link::approver_nonce(identity, &view.id, &bytes32(&view.ephemeral_public)?, &bytes32(&view.commitment)?)?)
}

fn answered_by_us(view: &LinkView, nonce: &[u8; 32]) -> Result<bool> {
    Ok(match view.approver_nonce.as_deref() {
        Some(answered) => decode(answered)? == nonce,
        None => false,
    })
}

pub async fn incoming(client: &AveiaClient, identity: &Identity) -> Result<Option<Incoming>> {
    let Some(view) = client.current_link().await? else { return Ok(None) };
    if view.mine || view.approved {
        return Ok(None);
    }
    let nonce = own_nonce(identity, &view)?;
    if view.approver_nonce.is_none() {
        client.answer_link(&view.id, &nonce).await?;
    } else if !answered_by_us(&view, &nonce)? {
        log::warn!("a device link request was answered with a nonce this key does not make");
        return Ok(None);
    }
    let from_browser = view.requester_kind.as_deref() == Some("web");
    Ok(Some(Incoming { id: view.id, label: view.label, from_browser, created_at: view.created_at, expires_at: view.expires_at, attempts_left: view.attempts_left, ready: view.requester_nonce.is_some() }))
}

pub async fn approve(client: &AveiaClient, identity: &Identity, id: &str, typed: &str) -> Result<Verdict> {
    if code_digits(typed).len() != CODE_DIGITS {
        return Ok(Verdict::Incomplete);
    }
    let Some(view) = client.current_link().await? else { return Ok(Verdict::Gone) };
    if view.id != id || view.mine || view.approved {
        return Ok(Verdict::Gone);
    }
    let Some(requester_nonce) = view.requester_nonce.as_deref() else { return Ok(Verdict::NotReady) };
    let nonce = own_nonce(identity, &view)?;
    if !answered_by_us(&view, &nonce)? {
        return Ok(Verdict::Gone);
    }
    let offer = Offer::from_slices(&view.id, &decode(&view.ephemeral_public)?, &decode(&view.commitment)?, &decode(requester_nonce)?)?;
    match device_link::approve(identity, &offer, typed) {
        Ok(approval) => {
            client.approve_link(&view.id, &approval).await?;
            Ok(Verdict::Approved)
        }
        Err(aveia_e2e::Error::WrongCode) => {
            let miss = client.miss_link(&view.id).await?;
            Ok(if miss.cancelled { Verdict::Cancelled } else { Verdict::WrongCode { attempts_left: miss.attempts_left } })
        }
        Err(error) => Err(error.into()),
    }
}

pub async fn refuse(client: &AveiaClient, id: &str) -> Result<()> {
    client.cancel_link(id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::identity_to_text;
    use crate::upload::stub::{serve, Seen};
    use std::sync::{Arc, Mutex};
    use zeroize::Zeroizing;

    const NEWER: &str = "token-do-computador-novo-com-tamanho";
    const OLDER: &str = "token-do-computador-antigo-com-tamanho";
    const LINK_ID: &str = "6f1d2c1e-8f3a-4a57-9c55-2b0f2d0c7a11";

    #[derive(Default)]
    struct Memory(Mutex<Option<Zeroizing<String>>>);

    impl IdentityStore for Memory {
        fn load(&self) -> Result<Option<Identity>> {
            self.0.lock().unwrap().as_ref().map(|text| crate::keys::identity_from_text(text)).transpose()
        }

        fn save(&self, identity: &Identity) -> Result<()> {
            *self.0.lock().unwrap() = Some(identity_to_text(identity));
            Ok(())
        }
    }

    #[derive(Clone, Default)]
    struct Link {
        label: String,
        kind: Option<String>,
        ephemeral: String,
        commitment: String,
        approver_nonce: Option<String>,
        requester_nonce: Option<String>,
        sealed: Option<(String, String)>,
        failed: u8,
    }

    #[derive(Default)]
    struct Server {
        link: Option<Link>,
        swapped_ephemeral: Option<String>,
    }

    fn view(link: &Link, token: &str, swapped: Option<&String>) -> serde_json::Value {
        let mine = token.contains(NEWER);
        let ephemeral = if mine { link.ephemeral.clone() } else { swapped.cloned().unwrap_or_else(|| link.ephemeral.clone()) };
        serde_json::json!({ "id": LINK_ID, "label": link.label, "mine": mine, "requesterKind": link.kind, "ephemeralPublic": ephemeral, "commitment": link.commitment, "approverNonce": link.approver_nonce, "requesterNonce": link.requester_nonce, "approved": link.sealed.is_some(), "attemptsLeft": 3 - link.failed, "createdAt": "2026-12-16T13:00:00.000Z", "expiresAt": "2026-12-16T13:10:00.000Z" })
    }

    fn body(seen: &Seen) -> serde_json::Value {
        serde_json::from_slice(&seen.body).unwrap_or_default()
    }

    fn fake_server(account: &Identity, state: Arc<Mutex<Server>>) -> crate::upload::stub::Stub {
        let key = serde_json::json!({ "key": { "version": 1, "publicIdentity": encode(&account.public().to_bytes()), "accountSignature": encode(&account.certify_account("lia@exemplo.com")), "endorsement": null, "recoverySlots": [0] } }).to_string();
        serve(move |seen| {
            let mut server = state.lock().unwrap();
            let swapped = server.swapped_ephemeral.clone();
            let gone = (404, r#"{"error":"not-found","message":"Esse pedido não está mais aberto."}"#.to_string());
            let action = seen.path.trim_start_matches(LINKS_PATH).trim_start_matches('/').split('/').nth(1).unwrap_or_default().to_string();
            match (seen.method.as_str(), seen.path.as_str()) {
                ("GET", "/api/app/keys") => (200, key.clone()),
                ("GET", LINKS_PATH) => (200, serde_json::json!({ "link": server.link.as_ref().map(|link| view(link, &seen.authorization, swapped.as_ref())) }).to_string()),
                ("POST", LINKS_PATH) => {
                    let input = body(seen);
                    let link = Link { label: input["label"].as_str().unwrap().to_string(), kind: input["kind"].as_str().map(str::to_string), ephemeral: input["ephemeralPublic"].as_str().unwrap().to_string(), commitment: input["commitment"].as_str().unwrap().to_string(), ..Link::default() };
                    let answer = serde_json::json!({ "link": view(&link, &seen.authorization, None) }).to_string();
                    server.link = Some(link);
                    (201, answer)
                }
                (method, _) => {
                    let Some(link) = server.link.as_mut() else { return gone };
                    match (method, action.as_str()) {
                        ("PUT", "answer") => link.approver_nonce = body(seen)["nonce"].as_str().map(str::to_string),
                        ("PUT", "reveal") => link.requester_nonce = body(seen)["nonce"].as_str().map(str::to_string),
                        ("PUT", "approval") => {
                            let input = body(seen);
                            link.sealed = Some((input["sealed"].as_str().unwrap().to_string(), input["signature"].as_str().unwrap().to_string()));
                        }
                        ("POST", "miss") => {
                            link.failed += 1;
                            let cancelled = link.failed >= 3;
                            let answer = serde_json::json!({ "attemptsLeft": 3 - link.failed, "cancelled": cancelled }).to_string();
                            if cancelled {
                                server.link = None;
                            }
                            return (200, answer);
                        }
                        ("POST", "claim") => {
                            let Some((sealed, signature)) = link.sealed.clone() else { return (409, r#"{"error":"link-waiting"}"#.to_string()) };
                            server.link = None;
                            return (200, serde_json::json!({ "sealed": sealed, "signature": signature }).to_string());
                        }
                        ("DELETE", "") => {
                            server.link = None;
                            return (200, r#"{"cancelled":true}"#.to_string());
                        }
                        _ => return gone,
                    }
                    (200, serde_json::json!({ "link": view(link, &seen.authorization, swapped.as_ref()) }).to_string())
                }
            }
        })
    }

    fn clients(base: &str) -> (AveiaClient, AveiaClient) {
        (AveiaClient::new(base, NEWER).unwrap(), AveiaClient::new(base, OLDER).unwrap())
    }

    #[tokio::test]
    async fn the_new_computer_receives_the_key_after_the_old_one_types_the_code() {
        let account = Identity::generate();
        let state = Arc::new(Mutex::new(Server::default()));
        let server = fake_server(&account, state.clone());
        let (newer, older) = clients(&server.base);
        let store = Memory::default();
        let pending = ask(&newer, "Notebook novo · Linux").await.unwrap();
        assert_eq!(pending.id, LINK_ID);
        assert_eq!(follow(&newer, &pending, &store).await.unwrap(), NewStep::Waiting);
        let seen = incoming(&older, &account).await.unwrap().unwrap();
        assert_eq!(seen.label, "Notebook novo · Linux");
        assert!(!seen.from_browser);
        assert!(!seen.ready);
        assert_eq!(approve(&older, &account, LINK_ID, "1234 5678").await.unwrap(), Verdict::NotReady);
        let NewStep::Code(code) = follow(&newer, &pending, &store).await.unwrap() else { panic!("expected the code") };
        assert!(incoming(&older, &account).await.unwrap().unwrap().ready);
        assert_eq!(approve(&older, &account, LINK_ID, "123").await.unwrap(), Verdict::Incomplete);
        assert_eq!(follow(&newer, &pending, &store).await.unwrap(), NewStep::Code(code.clone()));
        assert_eq!(approve(&older, &account, LINK_ID, &code.replace(' ', "")).await.unwrap(), Verdict::Approved);
        assert!(store.load().unwrap().is_none());
        assert_eq!(follow(&newer, &pending, &store).await.unwrap(), NewStep::Linked);
        assert_eq!(store.load().unwrap().unwrap().public(), account.public());
        assert!(state.lock().unwrap().link.is_none());
        let secret = identity_to_text(&account);
        assert!(server.seen.lock().unwrap().iter().all(|request| !String::from_utf8_lossy(&request.body).contains(secret.as_str())));
    }

    #[tokio::test]
    async fn a_key_swapped_by_the_server_is_refused_and_the_request_ends_after_three_tries() {
        let account = Identity::generate();
        let state = Arc::new(Mutex::new(Server::default()));
        let server = fake_server(&account, state.clone());
        let (newer, older) = clients(&server.base);
        let store = Memory::default();
        let pending = ask(&newer, "Notebook").await.unwrap();
        state.lock().unwrap().swapped_ephemeral = Some(encode(&LinkRequest::generate().ephemeral()));
        incoming(&older, &account).await.unwrap().unwrap();
        let NewStep::Code(code) = follow(&newer, &pending, &store).await.unwrap() else { panic!("expected the code") };
        assert_eq!(approve(&older, &account, LINK_ID, &code).await.unwrap(), Verdict::WrongCode { attempts_left: 2 });
        assert_eq!(approve(&older, &account, LINK_ID, &code).await.unwrap(), Verdict::WrongCode { attempts_left: 1 });
        assert_eq!(approve(&older, &account, LINK_ID, &code).await.unwrap(), Verdict::Cancelled);
        assert_eq!(follow(&newer, &pending, &store).await.unwrap(), NewStep::Gone);
        assert!(server.seen.lock().unwrap().iter().all(|request| !request.path.ends_with("/approval")));
        assert!(store.load().unwrap().is_none());
    }

    #[tokio::test]
    async fn a_key_from_another_account_never_reaches_the_keychain() {
        let account = Identity::generate();
        let stranger = Identity::generate();
        let state = Arc::new(Mutex::new(Server::default()));
        let server = fake_server(&account, state.clone());
        let (newer, older) = clients(&server.base);
        let store = Memory::default();
        let pending = ask(&newer, "Notebook").await.unwrap();
        incoming(&older, &stranger).await.unwrap().unwrap();
        let NewStep::Code(code) = follow(&newer, &pending, &store).await.unwrap() else { panic!("expected the code") };
        assert_eq!(approve(&older, &stranger, LINK_ID, &code).await.unwrap(), Verdict::Approved);
        assert!(follow(&newer, &pending, &store).await.is_err());
        assert!(store.load().unwrap().is_none());
    }

    #[tokio::test]
    async fn the_old_computer_can_refuse_and_ignores_its_own_or_finished_requests() {
        let account = Identity::generate();
        let state = Arc::new(Mutex::new(Server::default()));
        let server = fake_server(&account, state.clone());
        let (newer, older) = clients(&server.base);
        assert!(incoming(&older, &account).await.unwrap().is_none());
        let pending = ask(&newer, "Notebook").await.unwrap();
        assert!(incoming(&newer, &account).await.unwrap().is_none());
        let seen = incoming(&older, &account).await.unwrap().unwrap();
        refuse(&older, &seen.id).await.unwrap();
        assert!(incoming(&older, &account).await.unwrap().is_none());
        assert_eq!(follow(&newer, &pending, &Memory::default()).await.unwrap(), NewStep::Gone);
        assert_eq!(approve(&older, &account, LINK_ID, "1234 5678").await.unwrap(), Verdict::Gone);
        assert!(refuse(&older, "../keys").await.is_err());
    }

    #[tokio::test]
    async fn a_request_from_a_browser_says_so() {
        let account = Identity::generate();
        let state = Arc::new(Mutex::new(Server::default()));
        let server = fake_server(&account, state.clone());
        let (newer, older) = clients(&server.base);
        ask(&newer, "Chrome no Linux").await.unwrap();
        state.lock().unwrap().link.as_mut().unwrap().kind = Some("web".to_string());
        let seen = incoming(&older, &account).await.unwrap().unwrap();
        assert_eq!(seen.label, "Chrome no Linux");
        assert!(seen.from_browser);
    }

    #[test]
    fn the_device_label_is_short_and_names_the_system() {
        let label = device_label();
        assert!(!label.is_empty());
        assert!(label.chars().count() <= MAX_LABEL_CHARS);
        assert!(["Mac", "Windows", "Linux"].iter().any(|system| label.ends_with(system)));
    }
}
