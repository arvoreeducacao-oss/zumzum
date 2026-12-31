use aveia_e2e::{BoxKeyPair, ContentCipher, Context, Identity, SymmetricKey};

const SECRET: [u8; 32] = [7; 32];
const SIGNING_SEED: [u8; 32] = [9; 32];
const MEETING_KEY: [u8; 32] = [5; 32];
const MEETING_KEY_WRAP: &str = "bef9e5b80ffbaf660036ae464a560d76682a08ed9fbd726aa52f8b65c57c6734fd8a653c55a18b8c5e7f6d546e8432e1002704b5b6686591f0c8e81c3a89bc3e8676a368183411e42df6b4b86e62d6d3";
const PUBLIC_IDENTITY: &str = "13be4feaeaf204c7fd3358fc9c00721881d174278128227ec674f37f7fe97b6dfd1724385aa0c75b64fb78cd602fa1d991fdebf76b13c58ed702eac835e9f618";
const SAFETY_CODE: &str = "19395 13586 75255 50424 30663 97787";
const MEETING: &str = "0b6c1f4e-6b3a-4d0e-9c3e-2f1a7d5e8c90";
const PLAIN: &str = r#"{"v":1,"take":0,"lines":[{"speaker":1,"text":"Hello, is everyone here?","startMs":0,"endMs":1200}]}"#;
const SEALED: &str = "c806063c9491c5b360aa12f6fba5112e775e1613773c232b6f8e0841e0bd850c2ba94514ac4b5586e2e55398df08a355c8e457cd4233ba8cb04e03946123a76da17317fb1b4bf7846a32664f9d3f8b8d6532653a76313a458e4b1a56a91a5986ef1cd789cd3f46fbcf46af5a1103582bf8595f6a41ace8d6ec586519550f05b9c424fb52be7f0fa222d4830beadeba2317449de003ce1a204753b6abe0067420bfcd2f71ca1ce929639af335401f50a4f0d52cc3e7e5d61e251cb951dcb3e79ffb85ca02e6bf98c1e9a64dc6474ddbbccae4a4bf3a62790424b066fff48774eba7c4";

fn hex(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|index| u8::from_str_radix(&text[index..index + 2], 16).unwrap()).collect()
}

fn owner() -> Identity {
    let mut secret = [0u8; 64];
    secret[..32].copy_from_slice(&SECRET);
    secret[32..].copy_from_slice(&SIGNING_SEED);
    Identity::from_secret_bytes(&secret).unwrap()
}

fn part_key() -> (Vec<u8>, SymmetricKey) {
    let sealed = hex(SEALED);
    let key = owner().unwrap_key(&sealed[..80]).unwrap();
    (sealed, key)
}

#[test]
fn a_part_sealed_by_the_browser_opens_in_the_app() {
    let (sealed, key) = part_key();
    let plain = ContentCipher::new(&key).open_bytes(Context::new(MEETING, "web/transcript/mic/0"), &sealed[80..]).unwrap();
    assert_eq!(String::from_utf8(plain).unwrap(), PLAIN);
}

#[test]
fn a_browser_part_moved_to_another_slot_does_not_open() {
    let (sealed, key) = part_key();
    let cipher = ContentCipher::new(&key);
    assert!(cipher.open_bytes(Context::new(MEETING, "web/transcript/mic/1"), &sealed[80..]).is_err());
    assert!(cipher.open_bytes(Context::new(MEETING, "web/audio/mic/0"), &sealed[80..]).is_err());
    assert!(cipher.open_bytes(Context::new("another-meeting", "web/transcript/mic/0"), &sealed[80..]).is_err());
}

#[test]
fn a_browser_part_does_not_open_with_another_key() {
    let sealed = hex(SEALED);
    assert!(BoxKeyPair::generate().unwrap_key(&sealed[..80]).is_err());
}

#[test]
fn a_meeting_key_wrapped_by_the_browser_opens_with_the_owner_identity() {
    let key = owner().unwrap_key(&hex(MEETING_KEY_WRAP)).unwrap();
    let context = Context::new("0b6c1f4e-6b3a-4d0e-9c3e-2f1a7d5e8c90", "title");
    let sealed = ContentCipher::new(&SymmetricKey::from_bytes(MEETING_KEY)).seal_bytes(context, b"Weekly sync").unwrap();
    assert_eq!(ContentCipher::new(&key).open_bytes(context, &sealed).unwrap(), b"Weekly sync");
}

#[test]
fn the_browser_shows_the_same_safety_code_as_the_app() {
    let public = owner().public();
    assert_eq!(public.to_bytes().to_vec(), hex(PUBLIC_IDENTITY));
    assert_eq!(public.safety_code(), SAFETY_CODE);
}
