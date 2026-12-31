use crate::{Error, Result};
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use curve25519_dalek::montgomery::MontgomeryPoint;
use hkdf::Hkdf;
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub const CHANNEL_SUITE: &str = "HPKE-Base-X25519-HKDF-SHA256-AES-256-GCM";
pub const CHANNEL_KEY_BYTES: usize = 32;
pub const AUDIO_IV_BYTES: usize = 12;
pub const AUDIO_TAG_BYTES: usize = 16;
pub const AUDIO_OVERHEAD: usize = AUDIO_IV_BYTES + AUDIO_TAG_BYTES;
pub const ENVELOPE_BYTES: usize = 80;

const KEM_SUITE: [u8; 5] = [b'K', b'E', b'M', 0x00, 0x20];
const HPKE_SUITE: [u8; 10] = [b'H', b'P', b'K', b'E', 0x00, 0x20, 0x00, 0x01, 0x00, 0x02];
const HPKE_VERSION: &[u8] = b"HPKE-v1";

pub struct SealedAudio {
    pub ciphertext: Vec<u8>,
    pub envelope: [u8; ENVELOPE_BYTES],
}

pub fn audio_aad(audio_id: &str) -> String {
    format!("colmeia:seal:v1:audio:{audio_id}:content")
}

pub fn envelope_info(audio_id: &str, key_id: &str) -> String {
    format!("colmeia:envelope:v1:audio:{audio_id}:content:channel:{key_id}")
}

pub fn fingerprint(public_key: &[u8; CHANNEL_KEY_BYTES]) -> String {
    use base64::Engine;
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(public_key);
    let digest = Sha256::digest(format!("colmeia:fingerprint:v1:{encoded}").as_bytes());
    let hex: String = digest[..10].iter().map(|byte| format!("{byte:02x}")).collect();
    hex.as_bytes().chunks(4).map(|group| std::str::from_utf8(group).unwrap_or_default()).collect::<Vec<_>>().join("-")
}

pub fn public_key_of(secret: &[u8; CHANNEL_KEY_BYTES]) -> [u8; CHANNEL_KEY_BYTES] {
    MontgomeryPoint::mul_base_clamped(*secret).to_bytes()
}

pub fn is_canonical_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(byte),
        })
}

fn labeled_extract(suite: &[u8], salt: &[u8], label: &[u8], ikm: &[u8]) -> Zeroizing<[u8; 32]> {
    let input = Zeroizing::new([HPKE_VERSION, suite, label, ikm].concat());
    let (prk, _) = Hkdf::<Sha256>::extract(Some(salt), &input);
    Zeroizing::new(prk.into())
}

fn labeled_expand(suite: &[u8], prk: &[u8], label: &[u8], info: &[u8], out: &mut [u8]) -> Result<()> {
    let length = u16::try_from(out.len()).map_err(|_| Error::KeyDerivation)?.to_be_bytes();
    let labeled = [&length[..], HPKE_VERSION, suite, label, info].concat();
    Hkdf::<Sha256>::from_prk(prk).map_err(|_| Error::KeyDerivation)?.expand(&labeled, out).map_err(|_| Error::KeyDerivation)
}

fn shared_point(secret: &[u8; 32], public: &[u8; 32]) -> Result<Zeroizing<[u8; 32]>> {
    let point = Zeroizing::new(MontgomeryPoint(*public).mul_clamped(*secret).to_bytes());
    if point.iter().all(|byte| *byte == 0) {
        return Err(Error::WrongKey);
    }
    Ok(point)
}

fn shared_secret(point: &[u8; 32], enc: &[u8; 32], recipient: &[u8; 32]) -> Result<Zeroizing<[u8; 32]>> {
    let prk = labeled_extract(&KEM_SUITE, b"", b"eae_prk", point);
    let mut secret = Zeroizing::new([0u8; 32]);
    labeled_expand(&KEM_SUITE, prk.as_ref(), b"shared_secret", &[&enc[..], &recipient[..]].concat(), secret.as_mut())?;
    Ok(secret)
}

fn key_schedule(shared: &[u8; 32], info: &[u8]) -> Result<(Zeroizing<[u8; 32]>, [u8; 12])> {
    let psk_id_hash = labeled_extract(&HPKE_SUITE, b"", b"psk_id_hash", b"");
    let info_hash = labeled_extract(&HPKE_SUITE, b"", b"info_hash", info);
    let context = [&[0u8][..], psk_id_hash.as_ref(), info_hash.as_ref()].concat();
    let secret = labeled_extract(&HPKE_SUITE, shared, b"secret", b"");
    let mut key = Zeroizing::new([0u8; 32]);
    let mut nonce = [0u8; 12];
    labeled_expand(&HPKE_SUITE, secret.as_ref(), b"key", &context, key.as_mut())?;
    labeled_expand(&HPKE_SUITE, secret.as_ref(), b"base_nonce", &context, &mut nonce)?;
    Ok((key, nonce))
}

fn gcm_seal(key: &[u8; 32], nonce: &[u8; 12], aad: &[u8], plain: &[u8]) -> Result<Vec<u8>> {
    Aes256Gcm::new(key.into()).encrypt(Nonce::from_slice(nonce), Payload { msg: plain, aad }).map_err(|_| Error::TooLarge)
}

fn gcm_open(key: &[u8; 32], nonce: &[u8], aad: &[u8], sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    if nonce.len() != AUDIO_IV_BYTES || sealed.len() < AUDIO_TAG_BYTES {
        return Err(Error::Malformed);
    }
    Aes256Gcm::new(key.into()).decrypt(Nonce::from_slice(nonce), Payload { msg: sealed, aad }).map(Zeroizing::new).map_err(|_| Error::Unreadable)
}

fn hpke_seal_with(ephemeral: &[u8; 32], recipient: &[u8; CHANNEL_KEY_BYTES], info: &[u8], aad: &[u8], plain: &[u8]) -> Result<Vec<u8>> {
    let enc = MontgomeryPoint::mul_base_clamped(*ephemeral).to_bytes();
    let point = shared_point(ephemeral, recipient)?;
    let shared = shared_secret(&point, &enc, recipient)?;
    let (key, nonce) = key_schedule(&shared, info)?;
    let mut sealed = enc.to_vec();
    sealed.extend(gcm_seal(&key, &nonce, aad, plain)?);
    Ok(sealed)
}

pub fn hpke_seal(recipient: &[u8; CHANNEL_KEY_BYTES], info: &[u8], aad: &[u8], plain: &[u8]) -> Result<Vec<u8>> {
    let mut ephemeral = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(ephemeral.as_mut());
    hpke_seal_with(&ephemeral, recipient, info, aad, plain)
}

pub fn hpke_open(secret: &[u8; CHANNEL_KEY_BYTES], info: &[u8], aad: &[u8], sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    if sealed.len() < 32 + AUDIO_TAG_BYTES {
        return Err(Error::Malformed);
    }
    let enc: [u8; 32] = sealed[..32].try_into().map_err(|_| Error::Malformed)?;
    let recipient = public_key_of(secret);
    let point = shared_point(secret, &enc)?;
    let shared = shared_secret(&point, &enc, &recipient)?;
    let (key, nonce) = key_schedule(&shared, info)?;
    gcm_open(&key, &nonce, aad, &sealed[32..])
}

pub fn seal_audio(audio: &[u8], audio_id: &str, key_id: &str, channel_key: &[u8; CHANNEL_KEY_BYTES]) -> Result<SealedAudio> {
    if audio.is_empty() || !is_canonical_uuid(audio_id) || !is_canonical_uuid(key_id) {
        return Err(Error::Malformed);
    }
    let aad = audio_aad(audio_id);
    let mut content_key = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(content_key.as_mut());
    let mut iv = [0u8; AUDIO_IV_BYTES];
    OsRng.fill_bytes(&mut iv);
    let mut ciphertext = iv.to_vec();
    ciphertext.extend(gcm_seal(&content_key, &iv, aad.as_bytes(), audio)?);
    let sealed_key = hpke_seal(channel_key, envelope_info(audio_id, key_id).as_bytes(), aad.as_bytes(), content_key.as_ref())?;
    let envelope: [u8; ENVELOPE_BYTES] = sealed_key.try_into().map_err(|_| Error::Malformed)?;
    Ok(SealedAudio { ciphertext, envelope })
}

pub fn open_audio(ciphertext: &[u8], envelope: &[u8], audio_id: &str, key_id: &str, channel_secret: &[u8; CHANNEL_KEY_BYTES]) -> Result<Zeroizing<Vec<u8>>> {
    if ciphertext.len() <= AUDIO_OVERHEAD {
        return Err(Error::Malformed);
    }
    let aad = audio_aad(audio_id);
    let opened = hpke_open(channel_secret, envelope_info(audio_id, key_id).as_bytes(), aad.as_bytes(), envelope)?;
    let content_key: Zeroizing<[u8; 32]> = Zeroizing::new(opened.as_slice().try_into().map_err(|_| Error::Malformed)?);
    gcm_open(&content_key, &ciphertext[..AUDIO_IV_BYTES], aad.as_bytes(), &ciphertext[AUDIO_IV_BYTES..])
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    const VECTOR_PUBLIC: &str = "u1D_noKldM-_gg6X9g-5wUPsdBXPUU-M_Zjv9Z4FlhQ";
    const VECTOR_FINGERPRINT: &str = "5272-4592-5fb1-29f3-3a0b";
    const VECTOR_KEY_ID: &str = "0b6f2d5e-8f0c-4c0e-9d36-5a4d4a7f0c11";
    const VECTOR_AUDIO_ID: &str = "7d3c1e8a-2b4f-4a6d-9c1e-5f2a8b3d4c6e";
    const VECTOR_AUDIO: &str = "UklGRiB0ZXN0IGF1ZGlvIGZvciB0aGUgY2hhbm5lbCB2YXVsdA==";
    const VECTOR_CIPHERTEXT: &str = "zw5DNo_Y3HJdinQrBLCjoL3Wn_tsoR1L5vleC4sI5WlmS4LSt5RjwtOWXZYmfhBpaMqu-yHLhqWjASqqyRcXMe8";
    const VECTOR_ENVELOPE: &str = "FVgDyUu9HwIkzUzFcyvK11Gtx0b4pRhfHsAYf4TpWFqpnE6OAmFjTXHCvW2Vvelgm68TR3JdeBIDxnsp4i861IM3JBlTwgD1g2kMHDkmg80";

    fn url(value: &str) -> Vec<u8> {
        base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(value).unwrap()
    }

    fn vector_secret() -> [u8; 32] {
        std::array::from_fn(|index| ((index * 7 + 3) & 255) as u8)
    }

    fn key32(value: &str) -> [u8; 32] {
        url(value).try_into().unwrap()
    }

    #[test]
    fn opens_audio_sealed_by_colmeia() {
        let audio = base64::engine::general_purpose::STANDARD.decode(VECTOR_AUDIO).unwrap();
        let opened = open_audio(&url(VECTOR_CIPHERTEXT), &url(VECTOR_ENVELOPE), VECTOR_AUDIO_ID, VECTOR_KEY_ID, &vector_secret()).unwrap();
        assert_eq!(opened.as_slice(), audio.as_slice());
    }

    #[test]
    fn matches_the_colmeia_public_key_and_fingerprint() {
        let public = public_key_of(&vector_secret());
        assert_eq!(public, key32(VECTOR_PUBLIC));
        assert_eq!(fingerprint(&public), VECTOR_FINGERPRINT);
    }

    #[test]
    fn seals_audio_that_opens_with_the_channel_secret() {
        let sealed = seal_audio(b"two tracks of a meeting", VECTOR_AUDIO_ID, VECTOR_KEY_ID, &key32(VECTOR_PUBLIC)).unwrap();
        assert_eq!(sealed.ciphertext.len(), b"two tracks of a meeting".len() + AUDIO_OVERHEAD);
        let opened = open_audio(&sealed.ciphertext, &sealed.envelope, VECTOR_AUDIO_ID, VECTOR_KEY_ID, &vector_secret()).unwrap();
        assert_eq!(opened.as_slice(), b"two tracks of a meeting");
    }

    #[test]
    fn binds_the_audio_and_key_ids() {
        let sealed = seal_audio(b"audio", VECTOR_AUDIO_ID, VECTOR_KEY_ID, &key32(VECTOR_PUBLIC)).unwrap();
        let other = "11111111-2222-4333-8444-555555555555";
        assert!(open_audio(&sealed.ciphertext, &sealed.envelope, other, VECTOR_KEY_ID, &vector_secret()).is_err());
        assert!(open_audio(&sealed.ciphertext, &sealed.envelope, VECTOR_AUDIO_ID, other, &vector_secret()).is_err());
    }

    #[test]
    fn refuses_ids_that_are_not_lowercase_uuids() {
        assert!(seal_audio(b"audio", &VECTOR_AUDIO_ID.to_uppercase(), VECTOR_KEY_ID, &key32(VECTOR_PUBLIC)).is_err());
        assert!(seal_audio(b"", VECTOR_AUDIO_ID, VECTOR_KEY_ID, &key32(VECTOR_PUBLIC)).is_err());
    }

    #[test]
    fn refuses_a_low_order_channel_key() {
        assert!(seal_audio(b"audio", VECTOR_AUDIO_ID, VECTOR_KEY_ID, &[0u8; 32]).is_err());
    }
}
