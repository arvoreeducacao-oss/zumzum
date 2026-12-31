use crate::{Error, Result, SymmetricKey, KEY_BYTES};
use crypto_box::{PublicKey, SecretKey};
use rand_core::OsRng;
use std::fmt;
use zeroize::Zeroizing;

pub const PUBLIC_KEY_BYTES: usize = 32;
pub const SEAL_OVERHEAD: usize = 48;

pub struct BoxKeyPair {
    secret: SecretKey,
}

impl BoxKeyPair {
    pub fn generate() -> Self {
        Self { secret: SecretKey::generate(&mut OsRng) }
    }

    pub fn from_secret_bytes(bytes: [u8; KEY_BYTES]) -> Self {
        Self { secret: SecretKey::from_bytes(bytes) }
    }

    pub fn secret_bytes(&self) -> Zeroizing<[u8; KEY_BYTES]> {
        Zeroizing::new(self.secret.to_bytes())
    }

    pub fn public_bytes(&self) -> [u8; PUBLIC_KEY_BYTES] {
        *self.secret.public_key().as_bytes()
    }

    pub fn open(&self, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        if sealed.len() < SEAL_OVERHEAD {
            return Err(Error::Malformed);
        }
        self.secret.unseal(sealed).map(Zeroizing::new).map_err(|_| Error::Unreadable)
    }

    pub fn unwrap_key(&self, sealed: &[u8]) -> Result<SymmetricKey> {
        SymmetricKey::from_slice(&self.open(sealed)?)
    }
}

impl fmt::Debug for BoxKeyPair {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("BoxKeyPair").field("public", &self.public_bytes()).finish_non_exhaustive()
    }
}

pub fn seal_for(recipient: &[u8; PUBLIC_KEY_BYTES], plain: &[u8]) -> Result<Vec<u8>> {
    PublicKey::from_bytes(*recipient).seal(&mut OsRng, plain).map_err(|_| Error::TooLarge)
}

pub fn wrap_key_for(recipient: &[u8; PUBLIC_KEY_BYTES], key: &SymmetricKey) -> Result<Vec<u8>> {
    seal_for(recipient, key.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha512};

    fn hex(text: &str) -> Vec<u8> {
        (0..text.len()).step_by(2).map(|index| u8::from_str_radix(&text[index..index + 2], 16).unwrap()).collect()
    }

    #[test]
    fn a_wrapped_key_opens_only_for_its_recipient() {
        let recipient = BoxKeyPair::generate();
        let key = SymmetricKey::generate();
        let sealed = wrap_key_for(&recipient.public_bytes(), &key).unwrap();
        assert_eq!(sealed.len(), KEY_BYTES + SEAL_OVERHEAD);
        assert_eq!(recipient.unwrap_key(&sealed).unwrap().as_bytes(), key.as_bytes());
        assert_eq!(BoxKeyPair::generate().unwrap_key(&sealed).unwrap_err(), Error::Unreadable);
    }

    #[test]
    fn a_box_sealed_by_libsodium_opens() {
        let seed: Vec<u8> = (0..32u8).map(|index| 255 - index).collect();
        let derived = Sha512::digest(&seed);
        let pair = BoxKeyPair::from_secret_bytes(derived[..32].try_into().unwrap());
        assert_eq!(pair.public_bytes().to_vec(), hex("70f4e49243478752384d91bcc1330d740e7353667eb1f5fa02dc1488a2403112"));
        let sealed = hex("8ef4b6dae9fc09f61fd074e30c2f6dd808e0b65401e6ab4ae24f1412293f801e82d186fa84656cd61e8fccf1fdf9d0c7ea30a373e3901c161b53ab105315b51fe51897ee85f6bafd26818abe4ec85612");
        assert_eq!(pair.open(&sealed).unwrap().to_vec(), hex("000306090c0f1215181b1e2124272a2d303336393c3f4245484b4e5154575a5d"));
    }

    #[test]
    fn the_secret_bytes_rebuild_the_same_pair() {
        let pair = BoxKeyPair::generate();
        let copy = BoxKeyPair::from_secret_bytes(*pair.secret_bytes());
        assert_eq!(copy.public_bytes(), pair.public_bytes());
    }

    #[test]
    fn a_short_or_changed_box_is_refused() {
        let pair = BoxKeyPair::generate();
        assert_eq!(pair.open(&[0u8; 10]).unwrap_err(), Error::Malformed);
        let mut sealed = seal_for(&pair.public_bytes(), b"key").unwrap();
        sealed[50] ^= 1;
        assert_eq!(pair.open(&sealed).unwrap_err(), Error::Unreadable);
    }

    #[test]
    fn a_wrapped_value_that_is_not_a_key_is_refused_as_a_key() {
        let pair = BoxKeyPair::generate();
        let sealed = seal_for(&pair.public_bytes(), b"short").unwrap();
        assert_eq!(pair.unwrap_key(&sealed).unwrap_err(), Error::Malformed);
    }

    #[test]
    fn the_debug_output_shows_only_the_public_key() {
        let pair = BoxKeyPair::from_secret_bytes([5u8; 32]);
        let shown = format!("{pair:?}");
        assert!(shown.starts_with("BoxKeyPair"));
        assert!(!shown.contains("secret"));
    }
}
