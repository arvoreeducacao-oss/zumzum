use crate::identity::{Identity, PublicIdentity, SIGNATURE_BYTES};
use crate::wrap::{seal_for, BoxKeyPair, PUBLIC_KEY_BYTES};
use crate::{Error, Result, SymmetricKey, KEY_BYTES};
use sha2::{Digest, Sha256};
use std::fmt;

const TEAM_KEY_PURPOSE: &str = "team-key";
const TEAM_RELEASE_PURPOSE: &str = "team-release";

pub struct TeamKey {
    team_id: String,
    version: u32,
    pair: BoxKeyPair,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TeamRelease {
    pub wrap: Vec<u8>,
    pub signature: [u8; SIGNATURE_BYTES],
}

#[derive(Clone, Copy, Debug)]
pub struct Certified<'a> {
    pub team_id: &'a str,
    pub version: u32,
    pub public: &'a [u8; PUBLIC_KEY_BYTES],
    pub creator: &'a PublicIdentity,
    pub certificate: &'a [u8],
}

#[derive(Clone, Copy, Debug)]
pub struct Member<'a> {
    pub account: &'a str,
    pub key_version: u32,
    pub public: &'a PublicIdentity,
}

fn push_part(statement: &mut Vec<u8>, part: &[u8]) {
    statement.extend_from_slice(&(part.len() as u32).to_be_bytes());
    statement.extend_from_slice(part);
}

fn key_statement(team_id: &str, version: u32, public: &[u8; PUBLIC_KEY_BYTES]) -> Vec<u8> {
    let mut statement = Vec::new();
    push_part(&mut statement, team_id.as_bytes());
    statement.extend_from_slice(&version.to_be_bytes());
    statement.extend_from_slice(public);
    statement
}

fn release_statement(team_id: &str, version: u32, public: &[u8; PUBLIC_KEY_BYTES], member: Member<'_>, wrap: &[u8]) -> Vec<u8> {
    let mut statement = key_statement(team_id, version, public);
    push_part(&mut statement, member.account.trim().to_lowercase().as_bytes());
    statement.extend_from_slice(&member.key_version.to_be_bytes());
    statement.extend_from_slice(&member.public.to_bytes());
    statement.extend_from_slice(&Sha256::digest(wrap));
    statement
}

impl TeamKey {
    pub fn generate(team_id: &str, version: u32) -> Self {
        Self { team_id: team_id.to_string(), version, pair: BoxKeyPair::generate() }
    }

    pub fn team_id(&self) -> &str {
        &self.team_id
    }

    pub fn version(&self) -> u32 {
        self.version
    }

    pub fn public_bytes(&self) -> [u8; PUBLIC_KEY_BYTES] {
        self.pair.public_bytes()
    }

    pub fn certify(&self, creator: &Identity) -> [u8; SIGNATURE_BYTES] {
        creator.sign(TEAM_KEY_PURPOSE, &key_statement(&self.team_id, self.version, &self.public_bytes()))
    }

    pub fn verify_certificate(team_id: &str, version: u32, public: &[u8; PUBLIC_KEY_BYTES], creator: &PublicIdentity, signature: &[u8]) -> Result<()> {
        creator.verify(TEAM_KEY_PURPOSE, &key_statement(team_id, version, public), signature)
    }

    pub fn release_to(&self, member: Member<'_>, releaser: &Identity) -> Result<TeamRelease> {
        let wrap = seal_for(&member.public.encryption, self.pair.secret_bytes().as_ref())?;
        let signature = releaser.sign(TEAM_RELEASE_PURPOSE, &release_statement(&self.team_id, self.version, &self.public_bytes(), member, &wrap));
        Ok(TeamRelease { wrap, signature })
    }

    pub fn open_release(certified: Certified<'_>, release: &TeamRelease, releaser: &PublicIdentity, me: &Identity, account: &str, key_version: u32) -> Result<Self> {
        Self::verify_certificate(certified.team_id, certified.version, certified.public, certified.creator, certified.certificate)?;
        let public = me.public();
        let member = Member { account, key_version, public: &public };
        releaser.verify(TEAM_RELEASE_PURPOSE, &release_statement(certified.team_id, certified.version, certified.public, member, &release.wrap), &release.signature)?;
        let secret = me.open(&release.wrap)?;
        let bytes: [u8; KEY_BYTES] = secret.as_slice().try_into().map_err(|_| Error::Malformed)?;
        let pair = BoxKeyPair::from_secret_bytes(bytes);
        if pair.public_bytes() != *certified.public {
            return Err(Error::InvalidSignature);
        }
        Ok(Self { team_id: certified.team_id.to_string(), version: certified.version, pair })
    }

    pub fn wrap_meeting_key(&self, key: &SymmetricKey) -> Result<Vec<u8>> {
        seal_for(&self.public_bytes(), key.as_bytes())
    }

    pub fn unwrap_meeting_key(&self, sealed: &[u8]) -> Result<SymmetricKey> {
        self.pair.unwrap_key(sealed)
    }
}

impl fmt::Debug for TeamKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("TeamKey").field("team_id", &self.team_id).field("version", &self.version).field("public", &self.public_bytes()).finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEAM: &str = "4b0f8a52-1d6e-4f0b-9a57-2f1c8d3e6a10";
    const RAFAEL: &str = "rafael.souza@exemplo.com";

    #[test]
    fn a_released_team_key_opens_the_meetings_wrapped_for_the_team() {
        let marina = Identity::generate();
        let rafael = Identity::generate();
        let team = TeamKey::generate(TEAM, 1);
        let certificate = team.certify(&marina);
        let public = team.public_bytes();
        assert!(TeamKey::verify_certificate(TEAM, 1, &public, &marina.public(), &certificate).is_ok());
        let meeting_key = SymmetricKey::generate();
        let wrapped = team.wrap_meeting_key(&meeting_key).unwrap();
        let release = team.release_to(Member { account: RAFAEL, key_version: 2, public: &rafael.public() }, &marina).unwrap();
        let creator = marina.public();
        let certified = Certified { team_id: TEAM, version: 1, public: &public, creator: &creator, certificate: &certificate };
        let opened = TeamKey::open_release(certified, &release, &marina.public(), &rafael, " Rafael.Souza@exemplo.com ", 2).unwrap();
        assert_eq!(opened.public_bytes(), public);
        assert_eq!(opened.version(), 1);
        assert_eq!(opened.team_id(), TEAM);
        assert_eq!(opened.unwrap_meeting_key(&wrapped).unwrap().as_bytes(), meeting_key.as_bytes());
    }

    #[test]
    fn a_certificate_holds_only_for_its_team_version_and_key() {
        let marina = Identity::generate();
        let team = TeamKey::generate(TEAM, 1);
        let certificate = team.certify(&marina);
        let public = team.public_bytes();
        assert_eq!(TeamKey::verify_certificate("outro-time", 1, &public, &marina.public(), &certificate).unwrap_err(), Error::InvalidSignature);
        assert_eq!(TeamKey::verify_certificate(TEAM, 2, &public, &marina.public(), &certificate).unwrap_err(), Error::InvalidSignature);
        assert_eq!(TeamKey::verify_certificate(TEAM, 1, &TeamKey::generate(TEAM, 1).public_bytes(), &marina.public(), &certificate).unwrap_err(), Error::InvalidSignature);
        assert_eq!(TeamKey::verify_certificate(TEAM, 1, &public, &Identity::generate().public(), &certificate).unwrap_err(), Error::InvalidSignature);
    }

    #[test]
    fn a_release_of_a_key_without_a_valid_certificate_is_refused() {
        let marina = Identity::generate();
        let rafael = Identity::generate();
        let server = Identity::generate();
        let team = TeamKey::generate(TEAM, 1);
        let public = team.public_bytes();
        let release = team.release_to(Member { account: RAFAEL, key_version: 1, public: &rafael.public() }, &marina).unwrap();
        let by_server = team.certify(&server);
        let creator = marina.public();
        let certified = Certified { team_id: TEAM, version: 1, public: &public, creator: &creator, certificate: &by_server };
        assert_eq!(TeamKey::open_release(certified, &release, &marina.public(), &rafael, RAFAEL, 1).unwrap_err(), Error::InvalidSignature);
    }

    #[test]
    fn a_release_signed_by_someone_else_or_for_someone_else_is_refused() {
        let marina = Identity::generate();
        let rafael = Identity::generate();
        let server = Identity::generate();
        let team = TeamKey::generate(TEAM, 1);
        let public = team.public_bytes();
        let certificate = team.certify(&marina);
        let creator = marina.public();
        let forged = team.release_to(Member { account: RAFAEL, key_version: 1, public: &rafael.public() }, &server).unwrap();
        assert_eq!(TeamKey::open_release(Certified { team_id: TEAM, version: 1, public: &public, creator: &creator, certificate: &certificate }, &forged, &marina.public(), &rafael, RAFAEL, 1).unwrap_err(), Error::InvalidSignature);
        let release = team.release_to(Member { account: RAFAEL, key_version: 1, public: &rafael.public() }, &marina).unwrap();
        assert_eq!(TeamKey::open_release(Certified { team_id: TEAM, version: 1, public: &public, creator: &creator, certificate: &certificate }, &release, &marina.public(), &rafael, "outra.pessoa@exemplo.com", 1).unwrap_err(), Error::InvalidSignature);
        assert_eq!(TeamKey::open_release(Certified { team_id: TEAM, version: 1, public: &public, creator: &creator, certificate: &certificate }, &release, &marina.public(), &rafael, RAFAEL, 2).unwrap_err(), Error::InvalidSignature);
        let mut changed = release.clone();
        changed.wrap[60] ^= 1;
        assert_eq!(TeamKey::open_release(Certified { team_id: TEAM, version: 1, public: &public, creator: &creator, certificate: &certificate }, &changed, &marina.public(), &rafael, RAFAEL, 1).unwrap_err(), Error::InvalidSignature);
    }

    #[test]
    fn a_release_of_a_key_other_than_the_certified_one_is_refused() {
        let marina = Identity::generate();
        let rafael = Identity::generate();
        let team = TeamKey::generate(TEAM, 1);
        let certified = team.public_bytes();
        let certificate = team.certify(&marina);
        let creator = marina.public();
        let swapped = TeamKey::generate(TEAM, 1);
        let release = TeamRelease {
            wrap: seal_for(&rafael.public().encryption, swapped.pair.secret_bytes().as_ref()).unwrap(),
            signature: [0u8; SIGNATURE_BYTES],
        };
        let member = Member { account: RAFAEL, key_version: 1, public: &rafael.public() };
        let signed = TeamRelease { signature: marina.sign(TEAM_RELEASE_PURPOSE, &release_statement(TEAM, 1, &certified, member, &release.wrap)), ..release };
        assert_eq!(TeamKey::open_release(Certified { team_id: TEAM, version: 1, public: &certified, creator: &creator, certificate: &certificate }, &signed, &marina.public(), &rafael, RAFAEL, 1).unwrap_err(), Error::InvalidSignature);
    }

    #[test]
    fn the_debug_output_hides_the_secret() {
        let shown = format!("{:?}", TeamKey::generate(TEAM, 3));
        assert!(shown.starts_with("TeamKey"));
        assert!(!shown.contains("secret"));
    }
}
