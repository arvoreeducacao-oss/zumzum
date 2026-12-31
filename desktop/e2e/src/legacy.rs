use crate::{Error, Result, SymmetricKey};
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hkdf::Hkdf;
use sha2::Sha256;
use zeroize::Zeroizing;

pub const LEGACY_PREFIX: &str = "enc:v1:";
const NONCE_BYTES: usize = 12;
const TAG_BYTES: usize = 16;
const ENCRYPT_INFO: &[u8] = b"aveia/content/v1/encrypt";

pub struct LegacyCipher {
    cipher: Aes256Gcm,
}

impl LegacyCipher {
    pub fn from_data_key(data_key: &SymmetricKey) -> Result<Self> {
        let mut derived = Zeroizing::new([0u8; 32]);
        Hkdf::<Sha256>::new(None, data_key.as_bytes()).expand(ENCRYPT_INFO, derived.as_mut()).map_err(|_| Error::KeyDerivation)?;
        Ok(Self { cipher: Aes256Gcm::new(derived.as_ref().into()) })
    }

    fn open_body(&self, body: &[u8]) -> Result<Vec<u8>> {
        if body.len() < NONCE_BYTES + TAG_BYTES {
            return Err(Error::Malformed);
        }
        let (nonce, encrypted) = body.split_at(NONCE_BYTES);
        self.cipher.decrypt(Nonce::from_slice(nonce), encrypted).map_err(|_| Error::Unreadable)
    }

    pub fn open_text(&self, sealed: &str) -> Result<String> {
        let encoded = sealed.strip_prefix(LEGACY_PREFIX).ok_or(Error::Malformed)?;
        let body = URL_SAFE_NO_PAD.decode(encoded).map_err(|_| Error::Malformed)?;
        String::from_utf8(self.open_body(&body)?).map_err(|_| Error::Malformed)
    }

    pub fn open_bytes(&self, sealed: &[u8]) -> Result<Vec<u8>> {
        let body = sealed.strip_prefix(LEGACY_PREFIX.as_bytes()).ok_or(Error::Malformed)?;
        self.open_body(body)
    }
}

pub fn is_legacy_text(value: &str) -> bool {
    value.starts_with(LEGACY_PREFIX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD;

    fn server_key() -> LegacyCipher {
        let bytes: [u8; 32] = std::array::from_fn(|index| index as u8);
        LegacyCipher::from_data_key(&SymmetricKey::from_bytes(bytes)).unwrap()
    }

    #[test]
    fn text_sealed_by_the_server_opens() {
        let sealed = "enc:v1:dnvuerv1FgKJvMkhsSyNGtbPLuA35pCxUF4pG5zrMzM8FBKCLMAIEtK_LZJfZKUe0PnILQ";
        assert!(is_legacy_text(sealed));
        assert_eq!(server_key().open_text(sealed).unwrap(), "Olá, reunião de quinta");
    }

    #[test]
    fn a_label_sealed_by_the_server_opens() {
        assert_eq!(server_key().open_text("enc:v1:0_xWwFT5vM9VYK-H2-a-AwvDT0nGYQo36fZk-FqIuyCEmCa0").unwrap(), "Pessoa 1");
    }

    #[test]
    fn bytes_sealed_by_the_server_open() {
        let sealed = STANDARD.decode("ZW5jOnYxOrRcfj0dJ0P85wFKIgRu4TJUnP98YVKaFvJ/NGMWLVfQAA==").unwrap();
        assert_eq!(server_key().open_bytes(&sealed).unwrap(), vec![1, 2, 3, 4, 250]);
    }

    #[test]
    fn generated_notes_sealed_by_the_server_open() {
        let sealed = "enc:v1:uqmxmMk8F5Xu8OHKvxY75To6PxI7ajdFJ-TuQVgpOeP01nFC6CCijfvH4xfkQWuWFmW9EueCdMdU9Qtd";
        assert_eq!(server_key().open_text(sealed).unwrap(), r#"{"summary":"Resumo","tasks":[1]}"#);
    }

    #[test]
    fn another_data_key_does_not_open() {
        let other = LegacyCipher::from_data_key(&SymmetricKey::from_bytes([3u8; 32])).unwrap();
        let sealed = "enc:v1:dnvuerv1FgKJvMkhsSyNGtbPLuA35pCxUF4pG5zrMzM8FBKCLMAIEtK_LZJfZKUe0PnILQ";
        assert_eq!(other.open_text(sealed).unwrap_err(), Error::Unreadable);
    }

    #[test]
    fn the_new_format_is_not_read_as_legacy() {
        assert_eq!(server_key().open_text("e2e:v1:AAAA").unwrap_err(), Error::Malformed);
    }
}
