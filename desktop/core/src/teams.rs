use crate::api::AveiaClient;
use crate::keys::{current_identity, decode, encode, normalized, public_from_text, verify_person, PersonKey, PersonStatus, Pins, VerifiedPerson};
use crate::library::valid_id;
use crate::sealed::SealedTeamWrap;
use crate::settings;
use crate::sharing::{own_keys, Outcome, PendingMeeting};
use anyhow::{anyhow, bail, Result};
use aveia_e2e::wrap::wrap_key_for;
use aveia_e2e::{Certified, Identity, KeyKind, Member, PublicIdentity, SymmetricKey, TeamKey, TeamRelease};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const TEAMS_PATH: &str = "/api/app/e2e/teams";
const PUBLIC_KEY_BYTES: usize = 32;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Signer {
    pub email: String,
    pub key_version: u32,
    pub public_identity: String,
    pub account_signature: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamKeyInfo {
    pub version: u32,
    pub public_key: String,
    pub certificate: String,
    pub creator: Signer,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MyRelease {
    pub version: u32,
    pub user_key_version: u32,
    pub wrap: String,
    pub signature: String,
    pub releaser: Signer,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitingMember {
    pub email: String,
    #[serde(default)]
    pub name: String,
    pub key_version: u32,
    #[serde(default)]
    pub invited_by: Option<String>,
    #[serde(default)]
    pub joined_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamForKeys {
    pub folder_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub is_public: bool,
    #[serde(default)]
    pub keys: Vec<TeamKeyInfo>,
    #[serde(default)]
    pub my_releases: Vec<MyRelease>,
    #[serde(default)]
    pub waiting: Vec<WaitingMember>,
    #[serde(default)]
    pub holders: Vec<String>,
}

#[derive(Deserialize)]
struct TeamsAnswer {
    teams: Vec<TeamForKeys>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwedTeam {
    pub folder_id: String,
    pub team_key_version: u32,
    pub kinds: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseOut {
    pub email: String,
    pub user_key_version: u32,
    pub wrap: String,
    pub signature: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KeyCreation<'a> {
    version: u32,
    public_key: String,
    creator_key_version: u32,
    certificate: String,
    releases: &'a [ReleaseOut],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReleasesBody<'a> {
    releaser_key_version: u32,
    releases: &'a [ReleaseOut],
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamWrapOut {
    pub kind: &'static str,
    pub team_key_version: u32,
    pub wrap: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TeamWrapsBody<'a> {
    team_wraps: &'a [TeamWrapOut],
}

pub struct Holder<'a> {
    pub email: &'a str,
    pub key_version: u32,
    pub identity: &'a Identity,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TeamAccess {
    NoKeyYet,
    Open,
    Waiting,
}

impl TeamForKeys {
    pub fn latest(&self) -> Option<&TeamKeyInfo> {
        self.keys.iter().max_by_key(|key| key.version)
    }

    fn key(&self, version: u32) -> Option<&TeamKeyInfo> {
        self.keys.iter().find(|key| key.version == version)
    }

    pub fn access(&self, holder: &Holder<'_>) -> TeamAccess {
        match self.latest() {
            None => TeamAccess::NoKeyYet,
            Some(latest) if self.my_releases.iter().any(|release| release.version == latest.version && release.user_key_version == holder.key_version) => TeamAccess::Open,
            Some(_) => TeamAccess::Waiting,
        }
    }
}

fn signer_public(signer: &Signer, pins: &Pins) -> Result<PublicIdentity> {
    let person = PersonKey {
        email: signer.email.clone(),
        version: signer.key_version,
        public_identity: signer.public_identity.clone(),
        account_signature: signer.account_signature.clone(),
        endorsement: None,
    };
    let pinned = pins.get(&signer.email).filter(|pin| pin.version == signer.key_version);
    let verified = verify_person(&person, pinned)?;
    if verified.status == PersonStatus::ChangedWithoutEndorsement {
        bail!("A chave de {} não é a que este computador conhece.", signer.email);
    }
    Ok(verified.public)
}

fn public_key(info: &TeamKeyInfo) -> Result<[u8; PUBLIC_KEY_BYTES]> {
    decode(&info.public_key)?.try_into().map_err(|_| anyhow!("a chave do time veio num formato que não conheço"))
}

pub fn certified_public(team_id: &str, info: &TeamKeyInfo, pins: &Pins) -> Result<[u8; PUBLIC_KEY_BYTES]> {
    let public = public_key(info)?;
    let creator = signer_public(&info.creator, pins)?;
    TeamKey::verify_certificate(team_id, info.version, &public, &creator, &decode(&info.certificate)?).map_err(|_| anyhow!("a chave do time não tem a assinatura de quem a criou"))?;
    Ok(public)
}

pub fn open_latest(team: &TeamForKeys, holder: &Holder<'_>, pins: &Pins) -> Result<Option<TeamKey>> {
    let Some(latest) = team.latest() else { return Ok(None) };
    open_version(team, latest.version, holder, pins)
}

pub fn open_version(team: &TeamForKeys, version: u32, holder: &Holder<'_>, pins: &Pins) -> Result<Option<TeamKey>> {
    let Some(info) = team.key(version) else { return Ok(None) };
    let Some(release) = team.my_releases.iter().find(|release| release.version == version && release.user_key_version == holder.key_version) else {
        return Ok(None);
    };
    let public = public_key(info)?;
    let creator = signer_public(&info.creator, pins)?;
    let certificate = decode(&info.certificate)?;
    let releaser = signer_public(&release.releaser, pins)?;
    let signature = decode(&release.signature)?.try_into().map_err(|_| anyhow!("a liberação da chave do time veio num formato que não conheço"))?;
    let sealed = TeamRelease { wrap: decode(&release.wrap)?, signature };
    let certified = Certified { team_id: &team.folder_id, version, public: &public, creator: &creator, certificate: &certificate };
    let key = TeamKey::open_release(certified, &sealed, &releaser, holder.identity, &normalized(holder.email), holder.key_version).map_err(|_| anyhow!("a chave do time não abre com a chave deste computador"))?;
    Ok(Some(key))
}

pub fn open_team_wraps(wraps: &[SealedTeamWrap], teams: &[TeamForKeys], holder: &Holder<'_>, pins: &Pins) -> Vec<(KeyKind, SymmetricKey)> {
    let mut opened: Vec<(KeyKind, SymmetricKey)> = Vec::new();
    let mut team_keys: Vec<(String, u32, TeamKey)> = Vec::new();
    for wrap in wraps {
        let Some(kind) = KeyKind::parse(&wrap.kind).filter(|kind| *kind != KeyKind::Owner) else { continue };
        if opened.iter().any(|(held, _)| *held == kind) {
            continue;
        }
        if !team_keys.iter().any(|(team, version, _)| *team == wrap.folder_id && *version == wrap.team_key_version) {
            let Some(team) = teams.iter().find(|team| team.folder_id == wrap.folder_id) else { continue };
            match open_version(team, wrap.team_key_version, holder, pins) {
                Ok(Some(key)) => team_keys.push((wrap.folder_id.clone(), wrap.team_key_version, key)),
                Ok(None) => continue,
                Err(error) => {
                    log::warn!("a team key did not open: {error}");
                    continue;
                }
            }
        }
        let Some((_, _, team_key)) = team_keys.iter().find(|(team, version, _)| *team == wrap.folder_id && *version == wrap.team_key_version) else { continue };
        match decode(&wrap.wrap).and_then(|bytes| team_key.unwrap_meeting_key(&bytes).map_err(|_| anyhow!("wrap"))) {
            Ok(key) => opened.push((kind, key)),
            Err(_) => log::warn!("a {} key of a team meeting did not open with the team key", kind.as_str()),
        }
    }
    opened
}

pub async fn open_team_meeting_keys(client: &AveiaClient, wraps: &[SealedTeamWrap]) -> Result<Vec<(KeyKind, SymmetricKey)>> {
    if wraps.is_empty() {
        return Ok(Vec::new());
    }
    let Some(me) = me(client).await? else { return Ok(Vec::new()) };
    let teams = client.teams_for_keys().await?;
    let pins = Pins::load_from(&Pins::path()?)?;
    Ok(open_team_wraps(wraps, &teams, &me.holder(), &pins))
}

pub async fn open_team_meeting_keys_each(client: &AveiaClient, meetings: &[(String, Vec<SealedTeamWrap>)]) -> Result<HashMap<String, Vec<(KeyKind, SymmetricKey)>>> {
    if meetings.iter().all(|(_, wraps)| wraps.is_empty()) {
        return Ok(HashMap::new());
    }
    let Some(me) = me(client).await? else { return Ok(HashMap::new()) };
    let teams = client.teams_for_keys().await?;
    let pins = Pins::load_from(&Pins::path()?)?;
    let holder = me.holder();
    Ok(meetings.iter().map(|(id, wraps)| (id.clone(), open_team_wraps(wraps, &teams, &holder, &pins))).collect())
}

pub fn release_for(key: &TeamKey, person: &VerifiedPerson, releaser: &Identity) -> Result<ReleaseOut> {
    let member = Member { account: &person.email, key_version: person.version, public: &person.public };
    let release = key.release_to(member, releaser).map_err(|_| anyhow!("não consegui liberar a chave do time"))?;
    Ok(ReleaseOut { email: person.email.clone(), user_key_version: person.version, wrap: encode(&release.wrap), signature: encode(&release.signature) })
}

pub fn first_key(team_id: &str, holder: &Holder<'_>) -> Result<(TeamKey, ReleaseOut)> {
    let key = TeamKey::generate(team_id, 1);
    let me = VerifiedPerson { email: normalized(holder.email), version: holder.key_version, public: holder.identity.public(), status: PersonStatus::Same };
    let release = release_for(&key, &me, holder.identity)?;
    Ok((key, release))
}

impl AveiaClient {
    pub async fn teams_for_keys(&self) -> Result<Vec<TeamForKeys>> {
        Ok(self.read::<TeamsAnswer>(TEAMS_PATH, &[]).await?.teams)
    }

    pub async fn create_team_key(&self, key: &TeamKey, holder: &Holder<'_>, releases: &[ReleaseOut]) -> Result<()> {
        if !valid_id(key.team_id()) {
            bail!("id inválido");
        }
        let body = KeyCreation {
            version: key.version(),
            public_key: encode(&key.public_bytes()),
            creator_key_version: holder.key_version,
            certificate: encode(&key.certify(holder.identity)),
            releases,
        };
        self.write(reqwest::Method::POST, &format!("/api/app/e2e/teams/{}/keys", key.team_id()), Some(&body)).await?;
        Ok(())
    }

    pub async fn release_team_key(&self, key: &TeamKey, releaser_key_version: u32, releases: &[ReleaseOut]) -> Result<()> {
        if !valid_id(key.team_id()) {
            bail!("id inválido");
        }
        let path = format!("/api/app/e2e/teams/{}/keys/{}/releases", key.team_id(), key.version());
        self.write(reqwest::Method::PUT, &path, Some(&ReleasesBody { releaser_key_version, releases })).await?;
        Ok(())
    }

    pub async fn save_team_wraps(&self, meeting_id: &str, wraps: &[TeamWrapOut]) -> Result<()> {
        if !valid_id(meeting_id) {
            bail!("id inválido");
        }
        self.write(reqwest::Method::PUT, &format!("/api/app/e2e/meetings/{meeting_id}"), Some(&TeamWrapsBody { team_wraps: wraps })).await?;
        Ok(())
    }
}

pub async fn create_missing_keys(client: &AveiaClient, teams: &[TeamForKeys], holder: &Holder<'_>) -> usize {
    let mut created = 0;
    for team in teams.iter().filter(|team| team.keys.is_empty()) {
        let outcome = match first_key(&team.folder_id, holder) {
            Ok((key, release)) => client.create_team_key(&key, holder, &[release]).await,
            Err(error) => Err(error),
        };
        match outcome {
            Ok(()) => created += 1,
            Err(error) => log::info!("team key was not created: {error}"),
        }
    }
    created
}

pub async fn my_key_version(client: &AveiaClient, identity: &Identity) -> Result<Option<u32>> {
    let Some(key) = client.own_key().await? else { return Ok(None) };
    let public = public_from_text(&key.public_identity)?;
    Ok((public == identity.public()).then_some(key.version))
}

pub async fn create_my_missing_keys(client: &AveiaClient) -> Result<usize> {
    let Some(me) = me(client).await? else { return Ok(0) };
    let teams = client.teams_for_keys().await?;
    Ok(create_missing_keys(client, &teams, &me.holder()).await)
}

pub fn team_wraps_for(identity: &Identity, meeting: &PendingMeeting, owed: &OwedTeam, teams: &[TeamForKeys], pins: &Pins) -> Result<Vec<TeamWrapOut>> {
    let team = teams.iter().find(|team| team.folder_id == owed.folder_id).ok_or_else(|| anyhow!("este computador não vê o time da reunião"))?;
    let info = team.key(owed.team_key_version).ok_or_else(|| anyhow!("a chave do time mudou; tento de novo depois"))?;
    let public = certified_public(&team.folder_id, info, pins)?;
    let keys = own_keys(identity, meeting);
    let mut wraps = Vec::new();
    for name in &owed.kinds {
        let Some(kind) = KeyKind::parse(name) else { continue };
        if kind == KeyKind::Owner || (kind == KeyKind::Transcript && !meeting.share_transcript) {
            continue;
        }
        if let Some((_, key)) = keys.iter().find(|(own, _)| *own == kind) {
            let wrap = wrap_key_for(&public, key).map_err(|error| anyhow!("não consegui embrulhar a chave: {error}"))?;
            wraps.push(TeamWrapOut { kind: kind.as_str(), team_key_version: owed.team_key_version, wrap: encode(&wrap) });
        }
    }
    Ok(wraps)
}

pub async fn wrap_for_teams(client: &AveiaClient, identity: &Identity, pins: &Pins, items: &[PendingMeeting], outcome: &mut Outcome) -> Result<()> {
    if items.iter().all(|meeting| meeting.team.is_none()) {
        return Ok(());
    }
    let teams = client.teams_for_keys().await?;
    for meeting in items {
        let Some(owed) = &meeting.team else { continue };
        let wraps = match team_wraps_for(identity, meeting, owed, &teams, pins) {
            Ok(wraps) => wraps,
            Err(error) => {
                outcome.failed.push((meeting.meeting_id.clone(), error.to_string()));
                continue;
            }
        };
        if wraps.is_empty() {
            continue;
        }
        match client.save_team_wraps(&meeting.meeting_id, &wraps).await {
            Ok(()) => outcome.wrapped += wraps.len(),
            Err(error) => outcome.failed.push((meeting.meeting_id.clone(), error.to_string())),
        }
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReleaseRequest {
    pub email: String,
    pub name: String,
    pub invited_by: Option<String>,
    pub joined_at: String,
    pub key_version: u32,
    pub safety_code: String,
    pub key_changed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TeamKeysView {
    pub access: TeamAccess,
    pub requests: Vec<ReleaseRequest>,
    pub my_safety_code: String,
    pub holders: Vec<String>,
}

struct Me {
    identity: Identity,
    email: String,
    key_version: u32,
}

impl Me {
    fn holder(&self) -> Holder<'_> {
        Holder { email: &self.email, key_version: self.key_version, identity: &self.identity }
    }
}

async fn me(client: &AveiaClient) -> Result<Option<Me>> {
    let Some(identity) = current_identity()? else { return Ok(None) };
    let Some(key_version) = my_key_version(client, &identity).await? else { return Ok(None) };
    let email = normalized(&settings::load().email);
    if email.is_empty() {
        return Ok(None);
    }
    Ok(Some(Me { identity, email, key_version }))
}

async fn team_of(client: &AveiaClient, team_id: &str) -> Result<Option<TeamForKeys>> {
    Ok(client.teams_for_keys().await?.into_iter().find(|team| team.folder_id == team_id))
}

pub async fn waiting_in_team(client: &AveiaClient, team_id: &str) -> Result<bool> {
    let Some(me) = me(client).await? else { return Ok(false) };
    let Some(team) = team_of(client, team_id).await? else { return Ok(false) };
    Ok(team.access(&me.holder()) == TeamAccess::Waiting)
}

pub fn requests_from(waiting: &[WaitingMember], people: &[PersonKey], pins: &Pins) -> Vec<ReleaseRequest> {
    waiting
        .iter()
        .filter_map(|member| {
            let email = normalized(&member.email);
            let person = people.iter().find(|person| normalized(&person.email) == email && person.version == member.key_version)?;
            let verified = verify_person(person, pins.get(&email)).ok()?;
            Some(ReleaseRequest {
                email,
                name: member.name.clone(),
                invited_by: member.invited_by.clone(),
                joined_at: member.joined_at.clone(),
                key_version: member.key_version,
                safety_code: verified.public.safety_code(),
                key_changed: verified.status == PersonStatus::ChangedWithoutEndorsement,
            })
        })
        .collect()
}

pub async fn team_keys_view(client: &AveiaClient, team_id: &str) -> Result<Option<TeamKeysView>> {
    let Some(me) = me(client).await? else { return Ok(None) };
    let holder = me.holder();
    let Some(mut team) = team_of(client, team_id).await? else { return Ok(None) };
    if team.keys.is_empty() && create_missing_keys(client, std::slice::from_ref(&team), &holder).await > 0 {
        let Some(fresh) = team_of(client, team_id).await? else { return Ok(None) };
        team = fresh;
    }
    let pins = Pins::load_from(&Pins::path()?)?;
    let mut access = team.access(&holder);
    if access == TeamAccess::Open && open_latest(&team, &holder, &pins).is_err() {
        access = TeamAccess::Waiting;
    }
    let mut requests = Vec::new();
    if access == TeamAccess::Open && !team.waiting.is_empty() {
        let emails: Vec<String> = team.waiting.iter().map(|member| normalized(&member.email)).collect();
        requests = requests_from(&team.waiting, &client.people_keys(&emails).await?, &pins);
    }
    let holders = team.holders.iter().map(|email| normalized(email)).collect();
    Ok(Some(TeamKeysView { access, requests, my_safety_code: me.identity.public().safety_code(), holders }))
}

pub async fn release_member(client: &AveiaClient, team_id: &str, email: &str, key_version: u32) -> Result<()> {
    let Some(me) = me(client).await? else { bail!("Este computador ainda não tem a chave da sua conta.") };
    let holder = me.holder();
    let Some(team) = team_of(client, team_id).await? else { bail!("Você não está mais neste time.") };
    let pins_path = Pins::path()?;
    let mut pins = Pins::load_from(&pins_path)?;
    let Some(key) = open_latest(&team, &holder, &pins)? else { bail!("Você ainda não tem a chave deste time.") };
    let email = normalized(email);
    let people = client.people_keys(std::slice::from_ref(&email)).await?;
    let person = people.iter().find(|person| normalized(&person.email) == email && person.version == key_version).ok_or_else(|| anyhow!("A chave dessa pessoa mudou. Atualize a página e confira o código de novo."))?;
    let verified = verify_person(person, pins.get(&email))?;
    let release = release_for(&key, &verified, &me.identity)?;
    client.release_team_key(&key, holder.key_version, &[release]).await?;
    pins.accept(&verified);
    pins.save_to(&pins_path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use aveia_e2e::MeetingKeys;

    const TEAM: &str = "3f1c2b8a9d7e4f60a1b2c3d4e5f60718";
    const MARINA: &str = "marina.souza@exemplo.com";
    const RAFAEL: &str = "rafael.lima@exemplo.com";

    fn signer(identity: &Identity, email: &str, version: u32) -> Signer {
        Signer { email: email.into(), key_version: version, public_identity: encode(&identity.public().to_bytes()), account_signature: encode(&identity.certify_account(email)) }
    }

    fn person(identity: &Identity, email: &str, version: u32) -> PersonKey {
        PersonKey { email: email.into(), version, public_identity: encode(&identity.public().to_bytes()), account_signature: encode(&identity.certify_account(email)), endorsement: None }
    }

    fn verified(identity: &Identity, email: &str, version: u32) -> VerifiedPerson {
        VerifiedPerson { email: email.into(), version, public: identity.public(), status: PersonStatus::New }
    }

    fn key_info(key: &TeamKey, creator: &Identity, email: &str) -> TeamKeyInfo {
        TeamKeyInfo { version: key.version(), public_key: encode(&key.public_bytes()), certificate: encode(&key.certify(creator)), creator: signer(creator, email, 1) }
    }

    fn released(release: &ReleaseOut, version: u32, releaser: &Identity, email: &str) -> MyRelease {
        MyRelease { version, user_key_version: release.user_key_version, wrap: release.wrap.clone(), signature: release.signature.clone(), releaser: signer(releaser, email, 1) }
    }

    fn team(keys: Vec<TeamKeyInfo>, my_releases: Vec<MyRelease>) -> TeamForKeys {
        TeamForKeys { folder_id: TEAM.into(), name: "Produto".into(), is_public: false, keys, my_releases, waiting: Vec::new(), holders: Vec::new() }
    }

    #[test]
    fn the_first_key_comes_released_to_whoever_created_it() {
        let marina = Identity::generate();
        let holder = Holder { email: MARINA, key_version: 1, identity: &marina };
        let (key, release) = first_key(TEAM, &holder).unwrap();
        assert_eq!(key.version(), 1);
        assert_eq!(release.email, MARINA);
        let mine = team(vec![key_info(&key, &marina, MARINA)], vec![released(&release, 1, &marina, MARINA)]);
        assert_eq!(mine.access(&holder), TeamAccess::Open);
        let opened = open_latest(&mine, &holder, &Pins::default()).unwrap().unwrap();
        assert_eq!(opened.public_bytes(), key.public_bytes());
    }

    #[test]
    fn a_newcomer_opens_the_key_a_member_released_and_waits_before_that() {
        let marina = Identity::generate();
        let rafael = Identity::generate();
        let (key, _) = first_key(TEAM, &Holder { email: MARINA, key_version: 1, identity: &marina }).unwrap();
        let newcomer = Holder { email: RAFAEL, key_version: 2, identity: &rafael };
        let waiting = team(vec![key_info(&key, &marina, MARINA)], Vec::new());
        assert_eq!(waiting.access(&newcomer), TeamAccess::Waiting);
        assert!(open_latest(&waiting, &newcomer, &Pins::default()).unwrap().is_none());
        let release = release_for(&key, &verified(&rafael, RAFAEL, 2), &marina).unwrap();
        let open = team(vec![key_info(&key, &marina, MARINA)], vec![released(&release, 1, &marina, MARINA)]);
        assert_eq!(open.access(&newcomer), TeamAccess::Open);
        let opened = open_latest(&open, &newcomer, &Pins::default()).unwrap().unwrap();
        assert_eq!(opened.public_bytes(), key.public_bytes());
    }

    fn team_wrap(key: &TeamKey, kind: KeyKind, meeting_key: &aveia_e2e::SymmetricKey) -> SealedTeamWrap {
        SealedTeamWrap { kind: kind.as_str().into(), folder_id: TEAM.into(), team_key_version: key.version(), wrap: encode(&key.wrap_meeting_key(meeting_key).unwrap()) }
    }

    #[test]
    fn a_member_opens_the_meeting_keys_wrapped_to_a_team_key_released_to_them() {
        let marina = Identity::generate();
        let holder = Holder { email: MARINA, key_version: 1, identity: &marina };
        let (key, release) = first_key(TEAM, &holder).unwrap();
        let teams = vec![team(vec![key_info(&key, &marina, MARINA)], vec![released(&release, 1, &marina, MARINA)])];
        let meeting = MeetingKeys::generate();
        let wraps = vec![team_wrap(&key, KeyKind::Summary, meeting.key(KeyKind::Summary)), team_wrap(&key, KeyKind::Owner, meeting.key(KeyKind::Owner))];
        let opened = open_team_wraps(&wraps, &teams, &holder, &Pins::default());
        assert_eq!(opened.len(), 1);
        assert_eq!(opened[0].0, KeyKind::Summary);
        assert_eq!(opened[0].1.as_bytes(), meeting.key(KeyKind::Summary).as_bytes());
        let rafael = Identity::generate();
        let waiting = Holder { email: RAFAEL, key_version: 1, identity: &rafael };
        assert!(open_team_wraps(&wraps, &teams, &waiting, &Pins::default()).is_empty());
        let mut other_team = wraps.clone();
        other_team[0].folder_id = "outro-time".into();
        assert!(open_team_wraps(&other_team[..1], &teams, &holder, &Pins::default()).is_empty());
    }

    #[test]
    fn a_team_with_no_key_asks_for_one() {
        let marina = Identity::generate();
        assert_eq!(team(Vec::new(), Vec::new()).access(&Holder { email: MARINA, key_version: 1, identity: &marina }), TeamAccess::NoKeyYet);
    }

    #[test]
    fn a_key_certified_by_someone_else_does_not_open() {
        let marina = Identity::generate();
        let intruder = Identity::generate();
        let holder = Holder { email: MARINA, key_version: 1, identity: &marina };
        let (key, release) = first_key(TEAM, &holder).unwrap();
        let mut info = key_info(&key, &marina, MARINA);
        info.certificate = encode(&key.certify(&intruder));
        let forged = team(vec![info.clone()], vec![released(&release, 1, &marina, MARINA)]);
        assert!(open_latest(&forged, &holder, &Pins::default()).is_err());
        assert!(certified_public(TEAM, &info, &Pins::default()).is_err());
    }

    #[test]
    fn a_signer_unlike_the_known_key_is_refused() {
        let marina = Identity::generate();
        let other = Identity::generate();
        let holder = Holder { email: MARINA, key_version: 1, identity: &marina };
        let (key, release) = first_key(TEAM, &holder).unwrap();
        let mut pins = Pins::default();
        pins.accept(&verified(&other, MARINA, 1));
        let known = team(vec![key_info(&key, &marina, MARINA)], vec![released(&release, 1, &marina, MARINA)]);
        assert!(open_latest(&known, &holder, &pins).is_err());
    }

    #[test]
    fn team_wraps_use_the_certified_key_and_leave_the_transcript_out_unless_shared() {
        let owner = Identity::generate();
        let marina = Identity::generate();
        let (key, _) = first_key(TEAM, &Holder { email: MARINA, key_version: 1, identity: &marina }).unwrap();
        let keys = MeetingKeys::generate();
        let own = |kind: KeyKind| crate::sharing::OwnWrap { kind: kind.as_str().into(), key_version: 1, wrap: encode(&wrap_key_for(&owner.public().encryption, keys.key(kind)).unwrap()) };
        let meeting = PendingMeeting {
            meeting_id: "m-1".into(),
            share_transcript: false,
            own_wraps: vec![own(KeyKind::Summary), own(KeyKind::Transcript)],
            recipients: Vec::new(),
            team: Some(OwedTeam { folder_id: TEAM.into(), team_key_version: 1, kinds: vec!["summary".into(), "transcript".into()] }),
        };
        let teams = vec![team(vec![key_info(&key, &marina, MARINA)], Vec::new())];
        let owed = meeting.team.clone().unwrap();
        let wraps = team_wraps_for(&owner, &meeting, &owed, &teams, &Pins::default()).unwrap();
        assert_eq!(wraps.len(), 1);
        assert_eq!(wraps[0].kind, "summary");
        assert_eq!(wraps[0].team_key_version, 1);
        assert_eq!(key.unwrap_meeting_key(&decode(&wraps[0].wrap).unwrap()).unwrap().as_bytes(), keys.summary.as_bytes());
        let stale = OwedTeam { team_key_version: 2, ..owed };
        assert!(team_wraps_for(&owner, &meeting, &stale, &teams, &Pins::default()).is_err());
    }

    #[test]
    fn requests_carry_the_safety_code_and_flag_a_changed_key() {
        let rafael = Identity::generate();
        let first = Identity::generate();
        let waiting = vec![WaitingMember { email: RAFAEL.to_uppercase(), name: "Rafael Lima".into(), key_version: 2, invited_by: Some("Gabriela Costa".into()), joined_at: "2026-12-15T17:20:00.000Z".into() }];
        let people = vec![person(&rafael, RAFAEL, 2)];
        let fresh = requests_from(&waiting, &people, &Pins::default());
        assert_eq!(fresh.len(), 1);
        assert_eq!(fresh[0].email, RAFAEL);
        assert_eq!(fresh[0].safety_code, rafael.public().safety_code());
        assert!(!fresh[0].key_changed);
        let mut pins = Pins::default();
        pins.accept(&verified(&first, RAFAEL, 1));
        assert!(requests_from(&waiting, &people, &pins)[0].key_changed);
        assert!(requests_from(&waiting, &[person(&rafael, RAFAEL, 3)], &Pins::default()).is_empty());
    }
}
