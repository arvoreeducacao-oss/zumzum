use crate::wrap::{seal_for, BoxKeyPair, PUBLIC_KEY_BYTES};
use crate::{Error, Result, SymmetricKey, KEY_BYTES};
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};
use std::fmt;
use zeroize::Zeroizing;

pub const IDENTITY_SECRET_BYTES: usize = 64;
pub const PUBLIC_IDENTITY_BYTES: usize = 64;
pub const SIGNATURE_BYTES: usize = 64;
const FINGERPRINT_LABEL: &[u8] = b"zumzum/identity/v1";
const SIGNATURE_LABEL: &[u8] = b"zumzum/signature/v1";
const ACCOUNT_PURPOSE: &str = "account";
const KEY_CHANGE_PURPOSE: &str = "key-change";
const SAFETY_GROUPS: usize = 6;
const SAFETY_GROUP_BYTES: usize = 5;

pub struct Identity {
    encryption: BoxKeyPair,
    signing: SigningKey,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PublicIdentity {
    pub encryption: [u8; PUBLIC_KEY_BYTES],
    pub signing: [u8; PUBLIC_KEY_BYTES],
}

fn signed_message(purpose: &str, message: &[u8]) -> Vec<u8> {
    let mut data = Vec::with_capacity(SIGNATURE_LABEL.len() + 8 + purpose.len() + message.len());
    data.extend_from_slice(SIGNATURE_LABEL);
    for part in [purpose.as_bytes(), message] {
        data.extend_from_slice(&(part.len() as u32).to_be_bytes());
        data.extend_from_slice(part);
    }
    data
}

impl Identity {
    pub fn generate() -> Self {
        let mut seed = Zeroizing::new([0u8; KEY_BYTES]);
        OsRng.fill_bytes(seed.as_mut());
        Self { encryption: BoxKeyPair::generate(), signing: SigningKey::from_bytes(&seed) }
    }

    pub fn from_secret_bytes(bytes: &[u8]) -> Result<Self> {
        if bytes.len() != IDENTITY_SECRET_BYTES {
            return Err(Error::Malformed);
        }
        let mut encryption = Zeroizing::new([0u8; KEY_BYTES]);
        let mut signing = Zeroizing::new([0u8; KEY_BYTES]);
        encryption.copy_from_slice(&bytes[..KEY_BYTES]);
        signing.copy_from_slice(&bytes[KEY_BYTES..]);
        Ok(Self { encryption: BoxKeyPair::from_secret_bytes(*encryption), signing: SigningKey::from_bytes(&signing) })
    }

    pub fn secret_bytes(&self) -> Zeroizing<[u8; IDENTITY_SECRET_BYTES]> {
        let mut bytes = Zeroizing::new([0u8; IDENTITY_SECRET_BYTES]);
        bytes[..KEY_BYTES].copy_from_slice(self.encryption.secret_bytes().as_ref());
        bytes[KEY_BYTES..].copy_from_slice(&self.signing.to_bytes());
        bytes
    }

    pub fn public(&self) -> PublicIdentity {
        PublicIdentity { encryption: self.encryption.public_bytes(), signing: self.signing.verifying_key().to_bytes() }
    }

    pub fn open(&self, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        self.encryption.open(sealed)
    }

    pub fn unwrap_key(&self, sealed: &[u8]) -> Result<SymmetricKey> {
        self.encryption.unwrap_key(sealed)
    }

    pub fn sign(&self, purpose: &str, message: &[u8]) -> [u8; SIGNATURE_BYTES] {
        self.signing.sign(&signed_message(purpose, message)).to_bytes()
    }

    pub fn certify_account(&self, account: &str) -> [u8; SIGNATURE_BYTES] {
        self.sign(ACCOUNT_PURPOSE, &self.public().account_statement(account))
    }

    pub fn endorse_key_change(&self, next: &PublicIdentity, version: u32) -> [u8; SIGNATURE_BYTES] {
        self.sign(KEY_CHANGE_PURPOSE, &next.key_change_statement(version))
    }

    pub fn export_to_device(&self, device: &[u8; PUBLIC_KEY_BYTES]) -> Result<Vec<u8>> {
        seal_for(device, self.secret_bytes().as_ref())
    }

    pub fn import_from_device(device: &BoxKeyPair, sealed: &[u8]) -> Result<Self> {
        Self::from_secret_bytes(&device.open(sealed)?)
    }
}

impl fmt::Debug for Identity {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("Identity").field("public", &self.public()).finish_non_exhaustive()
    }
}

impl PublicIdentity {
    pub fn to_bytes(&self) -> [u8; PUBLIC_IDENTITY_BYTES] {
        let mut bytes = [0u8; PUBLIC_IDENTITY_BYTES];
        bytes[..PUBLIC_KEY_BYTES].copy_from_slice(&self.encryption);
        bytes[PUBLIC_KEY_BYTES..].copy_from_slice(&self.signing);
        bytes
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self> {
        if bytes.len() != PUBLIC_IDENTITY_BYTES {
            return Err(Error::Malformed);
        }
        let encryption: [u8; PUBLIC_KEY_BYTES] = bytes[..PUBLIC_KEY_BYTES].try_into().map_err(|_| Error::Malformed)?;
        let signing: [u8; PUBLIC_KEY_BYTES] = bytes[PUBLIC_KEY_BYTES..].try_into().map_err(|_| Error::Malformed)?;
        VerifyingKey::from_bytes(&signing).map_err(|_| Error::Malformed)?;
        Ok(Self { encryption, signing })
    }

    pub fn fingerprint(&self) -> [u8; 32] {
        let mut hasher = Sha256::new();
        hasher.update(FINGERPRINT_LABEL);
        hasher.update(self.to_bytes());
        hasher.finalize().into()
    }

    pub fn safety_code(&self) -> String {
        let fingerprint = self.fingerprint();
        fingerprint
            .chunks(SAFETY_GROUP_BYTES)
            .take(SAFETY_GROUPS)
            .map(|chunk| {
                let value = chunk.iter().fold(0u64, |total, byte| (total << 8) | u64::from(*byte));
                format!("{:05}", value % 100_000)
            })
            .collect::<Vec<_>>()
            .join(" ")
    }

    pub fn verify(&self, purpose: &str, message: &[u8], signature: &[u8]) -> Result<()> {
        let key = VerifyingKey::from_bytes(&self.signing).map_err(|_| Error::Malformed)?;
        let signature = Signature::from_slice(signature).map_err(|_| Error::Malformed)?;
        key.verify_strict(&signed_message(purpose, message), &signature).map_err(|_| Error::InvalidSignature)
    }

    pub fn verify_account(&self, account: &str, signature: &[u8]) -> Result<()> {
        self.verify(ACCOUNT_PURPOSE, &self.account_statement(account), signature)
    }

    pub fn verify_key_change(&self, next: &PublicIdentity, version: u32, signature: &[u8]) -> Result<()> {
        self.verify(KEY_CHANGE_PURPOSE, &next.key_change_statement(version), signature)
    }

    fn key_change_statement(&self, version: u32) -> Vec<u8> {
        let mut statement = Vec::with_capacity(PUBLIC_IDENTITY_BYTES + 4);
        statement.extend_from_slice(&self.to_bytes());
        statement.extend_from_slice(&version.to_be_bytes());
        statement
    }

    fn account_statement(&self, account: &str) -> Vec<u8> {
        let normalized = account.trim().to_lowercase();
        let mut statement = Vec::with_capacity(PUBLIC_IDENTITY_BYTES + normalized.len());
        statement.extend_from_slice(&self.to_bytes());
        statement.extend_from_slice(normalized.as_bytes());
        statement
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wrap::wrap_key_for;

    #[test]
    fn the_secret_bytes_rebuild_the_same_identity() {
        let identity = Identity::generate();
        let copy = Identity::from_secret_bytes(identity.secret_bytes().as_ref()).unwrap();
        assert_eq!(copy.public(), identity.public());
        assert_eq!(Identity::from_secret_bytes(&[1u8; 63]).unwrap_err(), Error::Malformed);
    }

    #[test]
    fn a_meeting_key_wrapped_for_the_identity_opens() {
        let identity = Identity::generate();
        let key = SymmetricKey::generate();
        let sealed = wrap_key_for(&identity.public().encryption, &key).unwrap();
        assert_eq!(identity.unwrap_key(&sealed).unwrap().as_bytes(), key.as_bytes());
    }

    #[test]
    fn a_signature_holds_only_for_its_purpose_and_message() {
        let identity = Identity::generate();
        let public = identity.public();
        let signature = identity.sign("grant", b"meeting m1");
        assert!(public.verify("grant", b"meeting m1", &signature).is_ok());
        assert_eq!(public.verify("grant", b"meeting m2", &signature).unwrap_err(), Error::InvalidSignature);
        assert_eq!(public.verify("member", b"meeting m1", &signature).unwrap_err(), Error::InvalidSignature);
        assert_eq!(Identity::generate().public().verify("grant", b"meeting m1", &signature).unwrap_err(), Error::InvalidSignature);
    }

    #[test]
    fn the_account_certificate_binds_the_email_to_the_keys() {
        let identity = Identity::generate();
        let signature = identity.certify_account("Ana@Northwind.example ");
        assert!(identity.public().verify_account("ana@northwind.example", &signature).is_ok());
        assert_eq!(identity.public().verify_account("bia@northwind.example", &signature).unwrap_err(), Error::InvalidSignature);
        let mut swapped = identity.public();
        swapped.encryption = BoxKeyPair::generate().public_bytes();
        assert_eq!(swapped.verify_account("ana@northwind.example", &signature).unwrap_err(), Error::InvalidSignature);
    }

    fn identity_from_pattern(multiplier: u8, offset: u8) -> Identity {
        let bytes: Vec<u8> = (0..IDENTITY_SECRET_BYTES as u8).map(|index| index.wrapping_mul(multiplier).wrapping_add(offset)).collect();
        Identity::from_secret_bytes(&bytes).unwrap()
    }

    #[test]
    fn a_key_change_is_endorsed_by_the_previous_key_for_one_version() {
        let previous = Identity::generate();
        let next = Identity::generate().public();
        let endorsement = previous.endorse_key_change(&next, 2);
        assert!(previous.public().verify_key_change(&next, 2, &endorsement).is_ok());
        assert_eq!(previous.public().verify_key_change(&next, 3, &endorsement).unwrap_err(), Error::InvalidSignature);
        assert_eq!(next.verify_key_change(&next, 2, &endorsement).unwrap_err(), Error::InvalidSignature);
        let account = previous.certify_account("ana@northwind.example");
        assert_eq!(previous.public().verify_key_change(&next, 2, &account).unwrap_err(), Error::InvalidSignature);
    }

    #[test]
    fn the_signatures_match_the_vectors_the_server_checks() {
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use base64::Engine;
        let identity = identity_from_pattern(7, 3);
        let next = identity_from_pattern(11, 5).public();
        assert_eq!(URL_SAFE_NO_PAD.encode(identity.public().to_bytes()), "u1D_noKldM-_gg6X9g-5wUPsdBXPUU-M_Zjv9Z4FlhR0fSsyYT3s206BMD_TcG12Skfta1QBH7eC5LDcXAeQwg");
        assert_eq!(URL_SAFE_NO_PAD.encode(identity.certify_account("lia.moreira@exemplo.com")), "WZUIv7BWaCMbB3YJAcLHWhuc-w6twC98ZIU1fwTNq2IeGKk6ccSlJrLT3hnFsQEBWcO47bihXi5WgfzkJsUlCw");
        assert_eq!(URL_SAFE_NO_PAD.encode(next.to_bytes()), "FO4OB_NOOhcDDG7s9m03BegNHhU_egyls0XoPOnWJkPAYp-552L4B798rG29Wv4mw7gGdb_Z-Jrw6PutUP9E3Q");
        assert_eq!(URL_SAFE_NO_PAD.encode(identity.endorse_key_change(&next, 2)), "7mIJcFv_ro6CfZhWtOfDelDGBi2qaXsVyPyZkh7Louzw-Ybcd9k6MgFQf7bRIzTUP_YkD12XGveQZgEnq6SCDA");
    }

    #[test]
    fn the_public_identity_round_trips_and_rejects_bad_sizes() {
        let public = Identity::generate().public();
        assert_eq!(PublicIdentity::from_bytes(&public.to_bytes()).unwrap(), public);
        assert_eq!(PublicIdentity::from_bytes(&[0u8; 10]).unwrap_err(), Error::Malformed);
    }

    #[test]
    fn the_safety_code_is_six_groups_of_five_digits_and_follows_the_keys() {
        let first = Identity::generate().public();
        let code = first.safety_code();
        let groups: Vec<&str> = code.split(' ').collect();
        assert_eq!(groups.len(), 6);
        assert!(groups.iter().all(|group| group.len() == 5 && group.chars().all(|digit| digit.is_ascii_digit())));
        assert_eq!(first.safety_code(), code);
        assert_ne!(Identity::generate().public().safety_code(), code);
    }

    #[test]
    fn a_second_device_receives_the_identity_sealed_to_its_own_key() {
        let identity = Identity::generate();
        let device = BoxKeyPair::generate();
        let sealed = identity.export_to_device(&device.public_bytes()).unwrap();
        assert_eq!(Identity::import_from_device(&device, &sealed).unwrap().public(), identity.public());
        assert_eq!(Identity::import_from_device(&BoxKeyPair::generate(), &sealed).unwrap_err(), Error::Unreadable);
    }

    #[test]
    fn the_debug_output_hides_the_secrets() {
        let identity = Identity::generate();
        let shown = format!("{identity:?}");
        assert!(shown.starts_with("Identity"));
        assert!(!shown.contains("signing: SigningKey"));
    }
}
