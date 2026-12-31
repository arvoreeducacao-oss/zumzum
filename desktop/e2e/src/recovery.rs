use crate::{Error, Identity, Result, KEY_BYTES};
use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, AeadCore, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand_core::{OsRng, RngCore};
use std::fmt;
use zeroize::Zeroizing;

pub const CODE_COUNT: usize = 10;
pub const CODE_SYMBOLS: usize = 16;
const CODE_BYTES: usize = 10;
const GROUP_SYMBOLS: usize = 4;
const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const WRAP_VERSION: u8 = 1;
const SALT_BYTES: usize = 16;
const NONCE_BYTES: usize = 24;
const HEADER_BYTES: usize = 1 + 12 + SALT_BYTES + NONCE_BYTES;
const WRAP_LABEL: &[u8] = b"zumzum/recovery/v1";
const MAX_MEMORY_KIB: u32 = 256 * 1024;
const MAX_ITERATIONS: u32 = 8;
const MAX_PARALLELISM: u32 = 4;
const MAX_WORK_KIB: u64 = 512 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KdfParams {
    pub memory_kib: u32,
    pub iterations: u32,
    pub parallelism: u32,
}

impl KdfParams {
    pub const DEFAULT: KdfParams = KdfParams { memory_kib: 19 * 1024, iterations: 2, parallelism: 1 };

    fn bounded(self) -> Result<Self> {
        let fits = (1..=MAX_MEMORY_KIB).contains(&self.memory_kib)
            && (1..=MAX_ITERATIONS).contains(&self.iterations)
            && (1..=MAX_PARALLELISM).contains(&self.parallelism)
            && u64::from(self.memory_kib) * u64::from(self.iterations) <= MAX_WORK_KIB;
        if fits {
            Ok(self)
        } else {
            Err(Error::Malformed)
        }
    }
}

#[derive(Clone)]
pub struct RecoveryCode(Zeroizing<String>);

impl RecoveryCode {
    pub fn generate() -> Self {
        let mut bytes = Zeroizing::new([0u8; CODE_BYTES]);
        OsRng.fill_bytes(bytes.as_mut());
        let mut bits = Zeroizing::new(0u128);
        for byte in bytes.iter() {
            *bits = (*bits << 8) | u128::from(*byte);
        }
        let mut symbols = String::with_capacity(CODE_SYMBOLS);
        for position in (0..CODE_SYMBOLS).rev() {
            symbols.push(char::from(ALPHABET[((*bits >> (position * 5)) & 0x1f) as usize]));
        }
        Self(Zeroizing::new(symbols))
    }

    pub fn generate_set() -> Vec<RecoveryCode> {
        (0..CODE_COUNT).map(|_| Self::generate()).collect()
    }

    pub fn parse(input: &str) -> Result<Self> {
        let mut symbols = String::with_capacity(CODE_SYMBOLS);
        for character in input.chars() {
            let normalized = match character.to_ascii_uppercase() {
                '-' | ' ' => continue,
                'O' => '0',
                'I' | 'L' => '1',
                other => other,
            };
            if !normalized.is_ascii() || !ALPHABET.contains(&(normalized as u8)) {
                return Err(Error::InvalidRecoveryCode);
            }
            symbols.push(normalized);
        }
        if symbols.len() == CODE_SYMBOLS {
            Ok(Self(Zeroizing::new(symbols)))
        } else {
            Err(Error::InvalidRecoveryCode)
        }
    }

    pub fn display(&self) -> String {
        self.0.as_bytes().chunks(GROUP_SYMBOLS).map(|group| String::from_utf8_lossy(group).into_owned()).collect::<Vec<_>>().join("-")
    }

    fn derive(&self, salt: &[u8; SALT_BYTES], params: KdfParams) -> Result<Zeroizing<[u8; KEY_BYTES]>> {
        let argon_params = Params::new(params.memory_kib, params.iterations, params.parallelism, Some(KEY_BYTES)).map_err(|_| Error::KeyDerivation)?;
        let mut derived = Zeroizing::new([0u8; KEY_BYTES]);
        Argon2::new(Algorithm::Argon2id, Version::V0x13, argon_params).hash_password_into(self.0.as_bytes(), salt, derived.as_mut()).map_err(|_| Error::KeyDerivation)?;
        Ok(derived)
    }
}

impl fmt::Debug for RecoveryCode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("RecoveryCode(..)")
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecoveryWrap {
    pub params: KdfParams,
    salt: [u8; SALT_BYTES],
    nonce: [u8; NONCE_BYTES],
    ciphertext: Vec<u8>,
}

impl RecoveryWrap {
    fn header(params: KdfParams, salt: &[u8; SALT_BYTES], nonce: &[u8; NONCE_BYTES]) -> Vec<u8> {
        let mut header = Vec::with_capacity(HEADER_BYTES);
        header.push(WRAP_VERSION);
        header.extend_from_slice(&params.memory_kib.to_be_bytes());
        header.extend_from_slice(&params.iterations.to_be_bytes());
        header.extend_from_slice(&params.parallelism.to_be_bytes());
        header.extend_from_slice(salt);
        header.extend_from_slice(nonce);
        header
    }

    fn associated_data(header: &[u8]) -> Vec<u8> {
        let mut data = Vec::with_capacity(WRAP_LABEL.len() + header.len());
        data.extend_from_slice(WRAP_LABEL);
        data.extend_from_slice(header);
        data
    }

    pub fn seal(identity: &Identity, code: &RecoveryCode) -> Result<Self> {
        Self::seal_with(identity, code, KdfParams::DEFAULT)
    }

    pub fn seal_with(identity: &Identity, code: &RecoveryCode, params: KdfParams) -> Result<Self> {
        let params = params.bounded()?;
        let mut salt = [0u8; SALT_BYTES];
        OsRng.fill_bytes(&mut salt);
        let nonce: [u8; NONCE_BYTES] = XChaCha20Poly1305::generate_nonce(&mut OsRng).into();
        let derived = code.derive(&salt, params)?;
        let aad = Self::associated_data(&Self::header(params, &salt, &nonce));
        let identity_bytes = identity.secret_bytes();
        let ciphertext = XChaCha20Poly1305::new(derived.as_ref().into())
            .encrypt(XNonce::from_slice(&nonce), Payload { msg: identity_bytes.as_ref(), aad: &aad })
            .map_err(|_| Error::TooLarge)?;
        Ok(Self { params, salt, nonce, ciphertext })
    }

    pub fn open(&self, code: &RecoveryCode) -> Result<Identity> {
        let params = self.params.bounded()?;
        let derived = code.derive(&self.salt, params)?;
        let aad = Self::associated_data(&Self::header(params, &self.salt, &self.nonce));
        let identity_bytes = XChaCha20Poly1305::new(derived.as_ref().into())
            .decrypt(XNonce::from_slice(&self.nonce), Payload { msg: &self.ciphertext, aad: &aad })
            .map(Zeroizing::new)
            .map_err(|_| Error::InvalidRecoveryCode)?;
        Identity::from_secret_bytes(&identity_bytes)
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut bytes = Self::header(self.params, &self.salt, &self.nonce);
        bytes.extend_from_slice(&self.ciphertext);
        bytes
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self> {
        if bytes.len() <= HEADER_BYTES || bytes[0] != WRAP_VERSION {
            return Err(Error::Malformed);
        }
        let number = |offset: usize| u32::from_be_bytes([bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]]);
        let params = KdfParams { memory_kib: number(1), iterations: number(5), parallelism: number(9) }.bounded()?;
        let salt: [u8; SALT_BYTES] = bytes[13..13 + SALT_BYTES].try_into().map_err(|_| Error::Malformed)?;
        let nonce: [u8; NONCE_BYTES] = bytes[13 + SALT_BYTES..HEADER_BYTES].try_into().map_err(|_| Error::Malformed)?;
        Ok(Self { params, salt, nonce, ciphertext: bytes[HEADER_BYTES..].to_vec() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FAST: KdfParams = KdfParams { memory_kib: 64, iterations: 1, parallelism: 1 };

    #[test]
    fn a_code_has_sixteen_symbols_from_the_alphabet_in_four_groups() {
        let code = RecoveryCode::generate();
        let shown = code.display();
        assert_eq!(shown.len(), 19);
        assert_eq!(shown.split('-').count(), 4);
        assert!(shown.replace('-', "").bytes().all(|symbol| ALPHABET.contains(&symbol)));
    }

    #[test]
    fn a_set_has_ten_different_codes() {
        let codes = RecoveryCode::generate_set();
        assert_eq!(codes.len(), CODE_COUNT);
        let mut shown: Vec<String> = codes.iter().map(RecoveryCode::display).collect();
        shown.sort();
        shown.dedup();
        assert_eq!(shown.len(), CODE_COUNT);
    }

    #[test]
    fn typing_tolerates_case_dashes_spaces_and_lookalike_letters() {
        let code = RecoveryCode::parse("abcd-efgh-jkmn-pq01").unwrap();
        assert_eq!(code.display(), "ABCD-EFGH-JKMN-PQ01");
        assert_eq!(RecoveryCode::parse("ABCD EFGH JKMN PQOI").unwrap().display(), "ABCD-EFGH-JKMN-PQ01");
        assert_eq!(RecoveryCode::parse("ABCDEFGHJKMNPQ0L").unwrap().display(), "ABCD-EFGH-JKMN-PQ01");
    }

    #[test]
    fn a_short_long_or_foreign_code_is_refused() {
        assert_eq!(RecoveryCode::parse("ABCD-EFGH").unwrap_err(), Error::InvalidRecoveryCode);
        assert_eq!(RecoveryCode::parse("ABCD-EFGH-JKMN-PQ01-2").unwrap_err(), Error::InvalidRecoveryCode);
        assert_eq!(RecoveryCode::parse("ABCD-EFGH-JKMN-PQUU").unwrap_err(), Error::InvalidRecoveryCode);
        assert_eq!(RecoveryCode::parse("ABCD-EFGH-JKMN-PQ0ç").unwrap_err(), Error::InvalidRecoveryCode);
    }

    #[test]
    fn each_code_opens_its_own_wrap_of_the_identity() {
        let identity = Identity::generate();
        let codes = RecoveryCode::generate_set();
        let wraps: Vec<RecoveryWrap> = codes.iter().take(2).map(|code| RecoveryWrap::seal_with(&identity, code, FAST).unwrap()).collect();
        assert_eq!(wraps[0].open(&codes[0]).unwrap().public(), identity.public());
        assert_eq!(wraps[1].open(&codes[1]).unwrap().public(), identity.public());
        assert_eq!(wraps[0].open(&codes[1]).unwrap_err(), Error::InvalidRecoveryCode);
    }

    #[test]
    fn a_wrap_survives_storage_as_bytes() {
        let identity = Identity::generate();
        let code = RecoveryCode::generate();
        let stored = RecoveryWrap::seal_with(&identity, &code, FAST).unwrap().to_bytes();
        let typed = RecoveryCode::parse(&code.display().to_lowercase()).unwrap();
        assert_eq!(RecoveryWrap::from_bytes(&stored).unwrap().open(&typed).unwrap().public(), identity.public());
    }

    #[test]
    fn a_stored_wrap_with_changed_parameters_or_bytes_does_not_open() {
        let identity = Identity::generate();
        let code = RecoveryCode::generate();
        let stored = RecoveryWrap::seal_with(&identity, &code, FAST).unwrap().to_bytes();
        let mut changed_params = stored.clone();
        changed_params[8] = 2;
        assert_eq!(RecoveryWrap::from_bytes(&changed_params).unwrap().open(&code).unwrap_err(), Error::InvalidRecoveryCode);
        let mut changed_body = stored.clone();
        let last = changed_body.len() - 1;
        changed_body[last] ^= 1;
        assert_eq!(RecoveryWrap::from_bytes(&changed_body).unwrap().open(&code).unwrap_err(), Error::InvalidRecoveryCode);
    }

    #[test]
    fn a_wrap_asking_for_absurd_memory_or_another_version_is_refused() {
        let identity = Identity::generate();
        let code = RecoveryCode::generate();
        let mut stored = RecoveryWrap::seal_with(&identity, &code, FAST).unwrap().to_bytes();
        stored[1..5].copy_from_slice(&(MAX_MEMORY_KIB + 1).to_be_bytes());
        assert_eq!(RecoveryWrap::from_bytes(&stored).unwrap_err(), Error::Malformed);
        stored[1..5].copy_from_slice(&MAX_MEMORY_KIB.to_be_bytes());
        stored[5..9].copy_from_slice(&MAX_ITERATIONS.to_be_bytes());
        assert_eq!(RecoveryWrap::from_bytes(&stored).unwrap_err(), Error::Malformed);
        stored[5..9].copy_from_slice(&2u32.to_be_bytes());
        stored[9..13].copy_from_slice(&(MAX_PARALLELISM + 1).to_be_bytes());
        assert_eq!(RecoveryWrap::from_bytes(&stored).unwrap_err(), Error::Malformed);
        stored[9..13].copy_from_slice(&1u32.to_be_bytes());
        assert!(RecoveryWrap::from_bytes(&stored).is_ok());
        stored[0] = 2;
        assert_eq!(RecoveryWrap::from_bytes(&stored).unwrap_err(), Error::Malformed);
        assert_eq!(RecoveryWrap::from_bytes(&[1u8; 20]).unwrap_err(), Error::Malformed);
    }

    #[test]
    fn the_default_parameters_open_too() {
        let identity = Identity::generate();
        let code = RecoveryCode::generate();
        let wrap = RecoveryWrap::seal(&identity, &code).unwrap();
        assert_eq!(wrap.params, KdfParams::DEFAULT);
        assert_eq!(wrap.open(&code).unwrap().public(), identity.public());
    }

    #[test]
    fn the_debug_output_hides_the_code() {
        assert_eq!(format!("{:?}", RecoveryCode::generate()), "RecoveryCode(..)");
    }
}
