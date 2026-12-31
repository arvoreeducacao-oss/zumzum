use crate::identity::{Identity, PublicIdentity, SIGNATURE_BYTES};
use crate::wrap::PUBLIC_KEY_BYTES;
use crate::{Error, Result};
use sha2::{Digest, Sha256};

pub const CONNECTOR_PURPOSE: &str = "connector-relay";
const CODE_LABEL: &[u8] = b"zumzum/connector-code/v1";
const CODE_MODULUS: u32 = 1_000_000;

pub fn statement(connector_id: &str, client: &str) -> Vec<u8> {
    format!("{}\n{}", connector_id.to_lowercase(), client.trim()).into_bytes()
}

pub fn approve(identity: &Identity, connector_id: &str, client: &str) -> [u8; SIGNATURE_BYTES] {
    identity.sign(CONNECTOR_PURPOSE, &statement(connector_id, client))
}

pub fn verify(owner: &PublicIdentity, connector_id: &str, client: &str, signature: &[u8]) -> Result<()> {
    owner.verify(CONNECTOR_PURPOSE, &statement(connector_id, client), signature)
}

pub fn public_key(bytes: &[u8]) -> Result<[u8; PUBLIC_KEY_BYTES]> {
    bytes.try_into().map_err(|_| Error::Malformed)
}

pub fn match_code(browser: &[u8; PUBLIC_KEY_BYTES]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(CODE_LABEL);
    hasher.update(browser);
    let digest = hasher.finalize();
    let value = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]) % CODE_MODULUS;
    let digits = format!("{value:06}");
    format!("{} {}", &digits[..3], &digits[3..])
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "9F1C2D3E-0000-4000-8000-000000000001";

    #[test]
    fn the_statement_matches_the_server() {
        assert_eq!(String::from_utf8(statement(ID, " Pólen ")).unwrap(), "9f1c2d3e-0000-4000-8000-000000000001\nPólen");
    }

    #[test]
    fn the_signature_binds_the_connector_to_the_person_and_the_client() {
        let identity = Identity::generate();
        let signature = approve(&identity, ID, "Pólen");
        assert!(verify(&identity.public(), ID, "Pólen", &signature).is_ok());
        assert!(verify(&identity.public(), &ID.to_lowercase(), " Pólen ", &signature).is_ok());
        assert_eq!(verify(&identity.public(), ID, "Outro", &signature).unwrap_err(), Error::InvalidSignature);
        assert_eq!(verify(&identity.public(), "9f1c2d3e-0000-4000-8000-000000000002", "Pólen", &signature).unwrap_err(), Error::InvalidSignature);
        assert_eq!(verify(&Identity::generate().public(), ID, "Pólen", &signature).unwrap_err(), Error::InvalidSignature);
    }

    #[test]
    fn the_match_code_has_six_digits_and_follows_the_browser_key() {
        let key = [7u8; PUBLIC_KEY_BYTES];
        let code = match_code(&key);
        assert_eq!(code.len(), 7);
        assert!(code.chars().enumerate().all(|(index, letter)| if index == 3 { letter == ' ' } else { letter.is_ascii_digit() }));
        assert_eq!(code, match_code(&key));
        assert_ne!(code, match_code(&[8u8; PUBLIC_KEY_BYTES]));
        assert_eq!(match_code(&[0u8; PUBLIC_KEY_BYTES]), "198 958");
    }
}
