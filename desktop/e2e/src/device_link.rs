use crate::identity::{IDENTITY_SECRET_BYTES, SIGNATURE_BYTES};
use crate::wrap::{BoxKeyPair, PUBLIC_KEY_BYTES, SEAL_OVERHEAD};
use crate::{Error, Identity, PublicIdentity, Result};
use hkdf::Hkdf;
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};
use std::fmt;
use zeroize::Zeroizing;

pub const NONCE_BYTES: usize = 32;
pub const COMMITMENT_BYTES: usize = 32;
pub const SEALED_IDENTITY_BYTES: usize = IDENTITY_SECRET_BYTES + SEAL_OVERHEAD;
pub const CODE_DIGITS: usize = 8;
pub const PURPOSE: &str = "device-link";
const COMMITMENT_LABEL: &[u8] = b"zumzum/device-link/commitment/v1";
const CODE_LABEL: &[u8] = b"zumzum/device-link/code/v1";
const APPROVER_NONCE_LABEL: &[u8] = b"zumzum/device-link/approver-nonce/v1";
const CODE_MODULUS: u64 = 100_000_000;
const CODE_GROUP: u64 = 10_000;

fn framed(parts: &[&[u8]]) -> Vec<u8> {
    let mut data = Vec::with_capacity(parts.iter().map(|part| part.len() + 4).sum());
    for part in parts {
        data.extend_from_slice(&(part.len() as u32).to_be_bytes());
        data.extend_from_slice(part);
    }
    data
}

fn array<const N: usize>(bytes: &[u8]) -> Result<[u8; N]> {
    bytes.try_into().map_err(|_| Error::Malformed)
}

pub fn commitment(ephemeral: &[u8; PUBLIC_KEY_BYTES], requester_nonce: &[u8; NONCE_BYTES]) -> [u8; COMMITMENT_BYTES] {
    let mut hasher = Sha256::new();
    hasher.update(COMMITMENT_LABEL);
    hasher.update(framed(&[ephemeral, requester_nonce]));
    hasher.finalize().into()
}

pub fn link_code(ephemeral: &[u8; PUBLIC_KEY_BYTES], requester_nonce: &[u8; NONCE_BYTES], approver_nonce: &[u8; NONCE_BYTES]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(CODE_LABEL);
    hasher.update(framed(&[ephemeral, requester_nonce, approver_nonce]));
    let digest = hasher.finalize();
    let mut head = [0u8; 8];
    head.copy_from_slice(&digest[..8]);
    let value = u64::from_be_bytes(head) % CODE_MODULUS;
    format!("{:04} {:04}", value / CODE_GROUP, value % CODE_GROUP)
}

pub fn approver_nonce(identity: &Identity, request_id: &str, ephemeral: &[u8; PUBLIC_KEY_BYTES], commitment: &[u8; COMMITMENT_BYTES]) -> Result<[u8; NONCE_BYTES]> {
    let secret = identity.secret_bytes();
    let derivation = Hkdf::<Sha256>::new(Some(APPROVER_NONCE_LABEL), secret.as_ref());
    let mut nonce = [0u8; NONCE_BYTES];
    derivation.expand(&framed(&[request_id.as_bytes(), ephemeral, commitment]), &mut nonce).map_err(|_| Error::KeyDerivation)?;
    Ok(nonce)
}

pub fn code_digits(typed: &str) -> String {
    typed.chars().filter(char::is_ascii_digit).collect()
}

pub fn code_matches(typed: &str, expected: &str) -> bool {
    let typed = code_digits(typed);
    typed.len() == CODE_DIGITS && typed == code_digits(expected)
}

fn statement(request_id: &str, ephemeral: &[u8; PUBLIC_KEY_BYTES], sealed: &[u8]) -> Vec<u8> {
    framed(&[request_id.as_bytes(), ephemeral, sealed])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Offer<'a> {
    pub request_id: &'a str,
    pub ephemeral: [u8; PUBLIC_KEY_BYTES],
    pub commitment: [u8; COMMITMENT_BYTES],
    pub requester_nonce: [u8; NONCE_BYTES],
}

impl<'a> Offer<'a> {
    pub fn from_slices(request_id: &'a str, ephemeral: &[u8], commitment: &[u8], requester_nonce: &[u8]) -> Result<Self> {
        Ok(Self { request_id, ephemeral: array(ephemeral)?, commitment: array(commitment)?, requester_nonce: array(requester_nonce)? })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Approval {
    pub sealed: Vec<u8>,
    pub signature: [u8; SIGNATURE_BYTES],
}

pub fn expected_code(identity: &Identity, offer: &Offer<'_>) -> Result<String> {
    if commitment(&offer.ephemeral, &offer.requester_nonce) != offer.commitment {
        return Err(Error::WrongCode);
    }
    let own = approver_nonce(identity, offer.request_id, &offer.ephemeral, &offer.commitment)?;
    Ok(link_code(&offer.ephemeral, &offer.requester_nonce, &own))
}

pub fn approve(identity: &Identity, offer: &Offer<'_>, typed: &str) -> Result<Approval> {
    if !code_matches(typed, &expected_code(identity, offer)?) {
        return Err(Error::WrongCode);
    }
    let sealed = identity.export_to_device(&offer.ephemeral)?;
    let signature = identity.sign(PURPOSE, &statement(offer.request_id, &offer.ephemeral, &sealed));
    Ok(Approval { sealed, signature })
}

pub struct LinkRequest {
    pair: BoxKeyPair,
    nonce: Zeroizing<[u8; NONCE_BYTES]>,
}

impl LinkRequest {
    pub fn generate() -> Self {
        let mut nonce = Zeroizing::new([0u8; NONCE_BYTES]);
        OsRng.fill_bytes(nonce.as_mut());
        Self { pair: BoxKeyPair::generate(), nonce }
    }

    pub fn ephemeral(&self) -> [u8; PUBLIC_KEY_BYTES] {
        self.pair.public_bytes()
    }

    pub fn commitment(&self) -> [u8; COMMITMENT_BYTES] {
        commitment(&self.ephemeral(), &self.nonce)
    }

    pub fn nonce(&self) -> [u8; NONCE_BYTES] {
        *self.nonce
    }

    pub fn code(&self, approver_nonce: &[u8]) -> Result<String> {
        Ok(link_code(&self.ephemeral(), &self.nonce, &array(approver_nonce)?))
    }

    pub fn open(&self, request_id: &str, account: &PublicIdentity, sealed: &[u8], signature: &[u8]) -> Result<Identity> {
        account.verify(PURPOSE, &statement(request_id, &self.ephemeral(), sealed), signature)?;
        let identity = Identity::import_from_device(&self.pair, sealed)?;
        if identity.public() != *account {
            return Err(Error::WrongKey);
        }
        Ok(identity)
    }
}

impl fmt::Debug for LinkRequest {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("LinkRequest").field("ephemeral", &self.ephemeral()).finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REQUEST: &str = "6f1d2c1e-8f3a-4a57-9c55-2b0f2d0c7a11";

    fn offer_for<'a>(request: &LinkRequest, request_id: &'a str) -> Offer<'a> {
        Offer { request_id, ephemeral: request.ephemeral(), commitment: request.commitment(), requester_nonce: request.nonce() }
    }

    fn approver_side(identity: &Identity, offer: &Offer<'_>) -> [u8; NONCE_BYTES] {
        approver_nonce(identity, offer.request_id, &offer.ephemeral, &offer.commitment).unwrap()
    }

    #[test]
    fn the_code_is_eight_digits_in_two_groups_and_repeats_for_the_same_inputs() {
        let code = link_code(&[1u8; 32], &[2u8; 32], &[3u8; 32]);
        let groups: Vec<&str> = code.split(' ').collect();
        assert_eq!(groups.len(), 2);
        assert!(groups.iter().all(|group| group.len() == 4 && group.chars().all(|digit| digit.is_ascii_digit())));
        assert_eq!(link_code(&[1u8; 32], &[2u8; 32], &[3u8; 32]), code);
    }

    #[test]
    fn a_swapped_key_or_nonce_gives_another_code() {
        let code = link_code(&[1u8; 32], &[2u8; 32], &[3u8; 32]);
        assert_ne!(link_code(&[9u8; 32], &[2u8; 32], &[3u8; 32]), code);
        assert_ne!(link_code(&[1u8; 32], &[9u8; 32], &[3u8; 32]), code);
        assert_ne!(link_code(&[1u8; 32], &[2u8; 32], &[9u8; 32]), code);
        let first = LinkRequest::generate();
        let second = LinkRequest::generate();
        assert_ne!(first.code(&[3u8; 32]).unwrap(), second.code(&[3u8; 32]).unwrap());
    }

    #[test]
    fn both_computers_compute_the_same_code() {
        let identity = Identity::generate();
        let request = LinkRequest::generate();
        let offer = offer_for(&request, REQUEST);
        let shown = request.code(&approver_side(&identity, &offer)).unwrap();
        assert_eq!(expected_code(&identity, &offer).unwrap(), shown);
        assert_eq!(request.code(&[0u8; 31]).unwrap_err(), Error::Malformed);
    }

    #[test]
    fn the_approver_nonce_survives_a_restart_and_follows_the_request() {
        let identity = Identity::generate();
        let request = LinkRequest::generate();
        let offer = offer_for(&request, REQUEST);
        let nonce = approver_side(&identity, &offer);
        let restarted = Identity::from_secret_bytes(identity.secret_bytes().as_ref()).unwrap();
        assert_eq!(approver_side(&restarted, &offer), nonce);
        assert_ne!(approver_side(&identity, &offer_for(&request, "another-request")), nonce);
        assert_ne!(approver_side(&identity, &offer_for(&LinkRequest::generate(), REQUEST)), nonce);
        assert_ne!(approver_side(&Identity::generate(), &offer), nonce);
    }

    #[test]
    fn an_approval_with_the_right_code_opens_on_the_new_computer() {
        let identity = Identity::generate();
        let request = LinkRequest::generate();
        let offer = offer_for(&request, REQUEST);
        let shown = request.code(&approver_side(&identity, &offer)).unwrap();
        let approval = approve(&identity, &offer, &shown.replace(' ', "-")).unwrap();
        assert_eq!(approval.sealed.len(), SEALED_IDENTITY_BYTES);
        let opened = request.open(REQUEST, &identity.public(), &approval.sealed, &approval.signature).unwrap();
        assert_eq!(opened.public(), identity.public());
        assert_eq!(opened.secret_bytes().as_ref(), identity.secret_bytes().as_ref());
    }

    #[test]
    fn a_wrong_code_seals_nothing() {
        let identity = Identity::generate();
        let request = LinkRequest::generate();
        let offer = offer_for(&request, REQUEST);
        let shown = request.code(&approver_side(&identity, &offer)).unwrap();
        let wrong = if shown.starts_with('0') { shown.replacen('0', "1", 1) } else { format!("0{}", &shown[1..]) };
        assert_eq!(approve(&identity, &offer, &wrong).unwrap_err(), Error::WrongCode);
        assert_eq!(approve(&identity, &offer, &shown[..4]).unwrap_err(), Error::WrongCode);
        assert_eq!(approve(&identity, &offer, "").unwrap_err(), Error::WrongCode);
    }

    #[test]
    fn a_key_swapped_by_the_server_shows_another_code_and_is_refused() {
        let identity = Identity::generate();
        let honest = LinkRequest::generate();
        let swapped = LinkRequest::generate();
        let honest_offer = offer_for(&honest, REQUEST);
        let shown = honest.code(&approver_side(&identity, &honest_offer)).unwrap();
        let swapped_offer = offer_for(&swapped, REQUEST);
        assert_ne!(expected_code(&identity, &swapped_offer).unwrap(), shown);
        assert_eq!(approve(&identity, &swapped_offer, &shown).unwrap_err(), Error::WrongCode);
        let mixed = Offer { ephemeral: swapped.ephemeral(), ..honest_offer };
        assert_eq!(approve(&identity, &mixed, &shown).unwrap_err(), Error::WrongCode);
    }

    #[test]
    fn a_nonce_that_does_not_match_the_commitment_is_refused() {
        let identity = Identity::generate();
        let request = LinkRequest::generate();
        let offer = Offer { requester_nonce: [7u8; NONCE_BYTES], ..offer_for(&request, REQUEST) };
        assert_eq!(expected_code(&identity, &offer).unwrap_err(), Error::WrongCode);
    }

    #[test]
    fn the_signature_binds_the_request_the_key_and_the_box() {
        let identity = Identity::generate();
        let request = LinkRequest::generate();
        let offer = offer_for(&request, REQUEST);
        let shown = request.code(&approver_side(&identity, &offer)).unwrap();
        let approval = approve(&identity, &offer, &shown).unwrap();
        let account = identity.public();
        assert_eq!(request.open("another-request", &account, &approval.sealed, &approval.signature).unwrap_err(), Error::InvalidSignature);
        let mut changed = approval.sealed.clone();
        changed[60] ^= 1;
        assert_eq!(request.open(REQUEST, &account, &changed, &approval.signature).unwrap_err(), Error::InvalidSignature);
        let forger = Identity::generate();
        let forged = forger.sign(PURPOSE, &statement(REQUEST, &request.ephemeral(), &approval.sealed));
        assert_eq!(request.open(REQUEST, &account, &approval.sealed, &forged).unwrap_err(), Error::InvalidSignature);
        let other_purpose = identity.sign("key-change", &statement(REQUEST, &request.ephemeral(), &approval.sealed));
        assert_eq!(request.open(REQUEST, &account, &approval.sealed, &other_purpose).unwrap_err(), Error::InvalidSignature);
        assert_eq!(request.open(REQUEST, &account, &approval.sealed, &[0u8; 10]).unwrap_err(), Error::Malformed);
    }

    #[test]
    fn a_box_for_another_computer_does_not_open() {
        let identity = Identity::generate();
        let request = LinkRequest::generate();
        let elsewhere = LinkRequest::generate();
        let sealed = identity.export_to_device(&elsewhere.ephemeral()).unwrap();
        let signature = identity.sign(PURPOSE, &statement(REQUEST, &request.ephemeral(), &sealed));
        assert_eq!(request.open(REQUEST, &identity.public(), &sealed, &signature).unwrap_err(), Error::Unreadable);
    }

    #[test]
    fn a_key_other_than_the_account_key_is_refused() {
        let account = Identity::generate();
        let other = Identity::generate();
        let request = LinkRequest::generate();
        let sealed = other.export_to_device(&request.ephemeral()).unwrap();
        let signature = account.sign(PURPOSE, &statement(REQUEST, &request.ephemeral(), &sealed));
        assert_eq!(request.open(REQUEST, &account.public(), &sealed, &signature).unwrap_err(), Error::WrongKey);
        let signed_by_other = other.sign(PURPOSE, &statement(REQUEST, &request.ephemeral(), &sealed));
        assert_eq!(request.open(REQUEST, &account.public(), &sealed, &signed_by_other).unwrap_err(), Error::InvalidSignature);
    }

    #[test]
    fn a_typed_code_ignores_spaces_and_dashes_but_needs_all_eight_digits() {
        assert!(code_matches(" 1234-5678 ", "1234 5678"));
        assert!(code_matches("12345678", "1234 5678"));
        assert!(!code_matches("1234 567", "1234 5678"));
        assert!(!code_matches("1234 5679", "1234 5678"));
        assert!(!code_matches("", ""));
    }

    #[test]
    fn the_offer_needs_exact_sizes() {
        let request = LinkRequest::generate();
        assert!(Offer::from_slices(REQUEST, &request.ephemeral(), &request.commitment(), &request.nonce()).is_ok());
        assert_eq!(Offer::from_slices(REQUEST, &[1u8; 31], &request.commitment(), &request.nonce()).unwrap_err(), Error::Malformed);
        assert_eq!(Offer::from_slices(REQUEST, &request.ephemeral(), &[1u8; 33], &request.nonce()).unwrap_err(), Error::Malformed);
    }

    #[test]
    fn the_debug_output_hides_the_nonce_and_the_secret() {
        let request = LinkRequest::generate();
        let shown = format!("{request:?}");
        assert!(shown.starts_with("LinkRequest"));
        assert!(!shown.contains("nonce"));
        assert!(!shown.contains("pair"));
    }
}
