use crate::{ContentCipher, Context, Error, KeyKind, Result, SymmetricKey};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use zeroize::Zeroizing;

pub const FRAGMENT_PREFIX: &str = "k=";
pub fn link_field(kind: KeyKind) -> Result<String> {
    match kind {
        KeyKind::Summary | KeyKind::Transcript => Ok(format!("link/{}", kind.as_str())),
        KeyKind::Owner => Err(Error::Malformed),
    }
}

pub fn seal_link_wrap(secret: &SymmetricKey, meeting_id: &str, kind: KeyKind, key: &SymmetricKey) -> Result<String> {
    let scope = meeting_id.to_lowercase();
    let field = link_field(kind)?;
    let encoded = Zeroizing::new(URL_SAFE_NO_PAD.encode(key.as_bytes()));
    ContentCipher::new(secret).seal_text(Context::new(&scope, &field), &encoded)
}

pub fn open_link_wrap(secret: &SymmetricKey, meeting_id: &str, kind: KeyKind, sealed: &str) -> Result<SymmetricKey> {
    let scope = meeting_id.to_lowercase();
    let field = link_field(kind)?;
    let encoded = Zeroizing::new(ContentCipher::new(secret).open_text(Context::new(&scope, &field), sealed)?);
    let bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(encoded.as_bytes()).map_err(|_| Error::Malformed)?);
    SymmetricKey::from_slice(&bytes)
}

pub fn link_fragment(secret: &SymmetricKey) -> String {
    format!("{FRAGMENT_PREFIX}{}", URL_SAFE_NO_PAD.encode(secret.as_bytes()))
}

pub fn secret_from_fragment(fragment: &str) -> Result<SymmetricKey> {
    let encoded = fragment.trim_start_matches('#').strip_prefix(FRAGMENT_PREFIX).ok_or(Error::Malformed)?;
    let bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(encoded).map_err(|_| Error::Malformed)?);
    SymmetricKey::from_slice(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content::is_sealed_text;
    use crate::MeetingKeys;

    #[test]
    fn the_secret_in_the_link_opens_only_its_meeting_and_kind() {
        let secret = SymmetricKey::generate();
        let keys = MeetingKeys::generate();
        let sealed = seal_link_wrap(&secret, "Meeting0000001", KeyKind::Summary, keys.key(KeyKind::Summary)).unwrap();
        assert!(is_sealed_text(&sealed));
        assert!(sealed.len() <= 512);
        let opened = open_link_wrap(&secret, "meeting0000001", KeyKind::Summary, &sealed).unwrap();
        assert_eq!(opened.as_bytes(), keys.key(KeyKind::Summary).as_bytes());
        assert!(open_link_wrap(&secret, "meeting0000001", KeyKind::Transcript, &sealed).is_err());
        assert!(open_link_wrap(&secret, "meeting0000002", KeyKind::Summary, &sealed).is_err());
        assert!(open_link_wrap(&SymmetricKey::generate(), "meeting0000001", KeyKind::Summary, &sealed).is_err());
    }

    #[test]
    fn the_owner_key_never_goes_in_a_link() {
        let keys = MeetingKeys::generate();
        assert!(seal_link_wrap(&SymmetricKey::generate(), "meeting0000001", KeyKind::Owner, keys.key(KeyKind::Owner)).is_err());
    }

    #[test]
    fn the_fragment_carries_the_secret_and_nothing_else() {
        let secret = SymmetricKey::generate();
        let fragment = link_fragment(&secret);
        assert!(fragment.starts_with("k="));
        assert_eq!(secret_from_fragment(&format!("#{fragment}")).unwrap().as_bytes(), secret.as_bytes());
        assert!(secret_from_fragment("#x=abc").is_err());
        assert!(secret_from_fragment("#k=short").is_err());
    }
}
