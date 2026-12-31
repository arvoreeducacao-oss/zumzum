use crate::{Error, Result, SymmetricKey};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chacha20poly1305::aead::{Aead, AeadCore, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand_core::OsRng;

pub const SEALED_PREFIX: &str = "e2e:v1:";
const NONCE_BYTES: usize = 24;
const TAG_BYTES: usize = 16;
const AAD_LABEL: &[u8] = b"zumzum/content/v1";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Context<'a> {
    pub scope: &'a str,
    pub field: &'a str,
}

impl<'a> Context<'a> {
    pub fn new(scope: &'a str, field: &'a str) -> Self {
        Self { scope, field }
    }

    fn associated_data(&self) -> Vec<u8> {
        let mut data = Vec::with_capacity(AAD_LABEL.len() + 8 + self.scope.len() + self.field.len());
        data.extend_from_slice(AAD_LABEL);
        for part in [self.scope, self.field] {
            data.extend_from_slice(&(part.len() as u32).to_be_bytes());
            data.extend_from_slice(part.as_bytes());
        }
        data
    }
}

pub struct ContentCipher {
    cipher: XChaCha20Poly1305,
}

impl ContentCipher {
    pub fn new(key: &SymmetricKey) -> Self {
        Self { cipher: XChaCha20Poly1305::new(key.as_bytes().into()) }
    }

    fn seal_body(&self, context: Context<'_>, plain: &[u8]) -> Result<Vec<u8>> {
        let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
        let aad = context.associated_data();
        let body = self.cipher.encrypt(&nonce, Payload { msg: plain, aad: &aad }).map_err(|_| Error::TooLarge)?;
        let mut sealed = Vec::with_capacity(NONCE_BYTES + body.len());
        sealed.extend_from_slice(&nonce);
        sealed.extend_from_slice(&body);
        Ok(sealed)
    }

    fn open_body(&self, context: Context<'_>, body: &[u8]) -> Result<Vec<u8>> {
        if body.len() < NONCE_BYTES + TAG_BYTES {
            return Err(Error::Malformed);
        }
        let (nonce, encrypted) = body.split_at(NONCE_BYTES);
        let aad = context.associated_data();
        self.cipher.decrypt(XNonce::from_slice(nonce), Payload { msg: encrypted, aad: &aad }).map_err(|_| Error::Unreadable)
    }

    pub fn seal_bytes(&self, context: Context<'_>, plain: &[u8]) -> Result<Vec<u8>> {
        let body = self.seal_body(context, plain)?;
        let mut sealed = Vec::with_capacity(SEALED_PREFIX.len() + body.len());
        sealed.extend_from_slice(SEALED_PREFIX.as_bytes());
        sealed.extend_from_slice(&body);
        Ok(sealed)
    }

    pub fn open_bytes(&self, context: Context<'_>, sealed: &[u8]) -> Result<Vec<u8>> {
        let body = sealed.strip_prefix(SEALED_PREFIX.as_bytes()).ok_or(Error::Malformed)?;
        self.open_body(context, body)
    }

    pub fn seal_text(&self, context: Context<'_>, text: &str) -> Result<String> {
        let body = self.seal_body(context, text.as_bytes())?;
        Ok(format!("{SEALED_PREFIX}{}", URL_SAFE_NO_PAD.encode(body)))
    }

    pub fn open_text(&self, context: Context<'_>, sealed: &str) -> Result<String> {
        let encoded = sealed.strip_prefix(SEALED_PREFIX).ok_or(Error::Malformed)?;
        let body = URL_SAFE_NO_PAD.decode(encoded).map_err(|_| Error::Malformed)?;
        String::from_utf8(self.open_body(context, &body)?).map_err(|_| Error::Malformed)
    }
}

pub fn is_sealed_text(value: &str) -> bool {
    value.starts_with(SEALED_PREFIX)
}

pub fn is_sealed_bytes(value: &[u8]) -> bool {
    value.starts_with(SEALED_PREFIX.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line() -> Context<'static> {
        Context::new("meeting:m1", "transcript:block:0")
    }

    #[test]
    fn text_comes_back_with_the_same_key_and_context() {
        let cipher = ContentCipher::new(&SymmetricKey::generate());
        let sealed = cipher.seal_text(line(), "Thursday meeting, café included").unwrap();
        assert!(is_sealed_text(&sealed));
        assert!(!sealed.contains("meeting"));
        assert_eq!(cipher.open_text(line(), &sealed).unwrap(), "Thursday meeting, café included");
    }

    #[test]
    fn the_same_text_seals_differently_each_time() {
        let cipher = ContentCipher::new(&SymmetricKey::generate());
        assert_ne!(cipher.seal_text(line(), "same").unwrap(), cipher.seal_text(line(), "same").unwrap());
    }

    #[test]
    fn another_key_does_not_open() {
        let sealed = ContentCipher::new(&SymmetricKey::generate()).seal_text(line(), "secret").unwrap();
        let other = ContentCipher::new(&SymmetricKey::generate());
        assert_eq!(other.open_text(line(), &sealed).unwrap_err(), Error::Unreadable);
    }

    #[test]
    fn a_value_moved_to_another_meeting_or_field_does_not_open() {
        let cipher = ContentCipher::new(&SymmetricKey::generate());
        let sealed = cipher.seal_text(line(), "secret").unwrap();
        assert_eq!(cipher.open_text(Context::new("meeting:m2", "transcript:block:0"), &sealed).unwrap_err(), Error::Unreadable);
        assert_eq!(cipher.open_text(Context::new("meeting:m1", "transcript:block:1"), &sealed).unwrap_err(), Error::Unreadable);
    }

    #[test]
    fn scope_and_field_cannot_be_shifted_into_each_other() {
        let cipher = ContentCipher::new(&SymmetricKey::generate());
        let sealed = cipher.seal_text(Context::new("ab", "c"), "secret").unwrap();
        assert_eq!(cipher.open_text(Context::new("a", "bc"), &sealed).unwrap_err(), Error::Unreadable);
    }

    #[test]
    fn a_changed_byte_is_caught() {
        let cipher = ContentCipher::new(&SymmetricKey::generate());
        let mut sealed = cipher.seal_bytes(line(), &[1, 2, 3, 4]).unwrap();
        let last = sealed.len() - 1;
        sealed[last] ^= 1;
        assert_eq!(cipher.open_bytes(line(), &sealed).unwrap_err(), Error::Unreadable);
    }

    #[test]
    fn bytes_come_back_and_carry_the_prefix() {
        let cipher = ContentCipher::new(&SymmetricKey::generate());
        let sealed = cipher.seal_bytes(line(), &[9, 8, 7]).unwrap();
        assert!(is_sealed_bytes(&sealed));
        assert_eq!(cipher.open_bytes(line(), &sealed).unwrap(), vec![9, 8, 7]);
    }

    #[test]
    fn values_without_the_prefix_or_too_short_are_malformed() {
        let cipher = ContentCipher::new(&SymmetricKey::generate());
        assert_eq!(cipher.open_text(line(), "plain text").unwrap_err(), Error::Malformed);
        assert_eq!(cipher.open_text(line(), "e2e:v1:AAAA").unwrap_err(), Error::Malformed);
        assert_eq!(cipher.open_text(line(), "e2e:v1:***").unwrap_err(), Error::Malformed);
        assert_eq!(cipher.open_bytes(line(), b"enc:v1:abc").unwrap_err(), Error::Malformed);
    }

    #[test]
    fn empty_text_still_seals() {
        let cipher = ContentCipher::new(&SymmetricKey::generate());
        let sealed = cipher.seal_text(line(), "").unwrap();
        assert_eq!(cipher.open_text(line(), &sealed).unwrap(), "");
    }
}
