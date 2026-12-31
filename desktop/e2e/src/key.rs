use crate::{Error, Result};
use rand_core::{OsRng, RngCore};
use std::fmt;
use zeroize::{Zeroize, ZeroizeOnDrop};

pub const KEY_BYTES: usize = 32;

#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct SymmetricKey([u8; KEY_BYTES]);

impl SymmetricKey {
    pub fn generate() -> Self {
        let mut bytes = [0u8; KEY_BYTES];
        OsRng.fill_bytes(&mut bytes);
        Self(bytes)
    }

    pub fn from_bytes(bytes: [u8; KEY_BYTES]) -> Self {
        Self(bytes)
    }

    pub fn from_slice(bytes: &[u8]) -> Result<Self> {
        let array: [u8; KEY_BYTES] = bytes.try_into().map_err(|_| Error::Malformed)?;
        Ok(Self(array))
    }

    pub fn as_bytes(&self) -> &[u8; KEY_BYTES] {
        &self.0
    }
}

impl fmt::Debug for SymmetricKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("SymmetricKey(..)")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_generated_keys_differ() {
        assert_ne!(SymmetricKey::generate().as_bytes(), SymmetricKey::generate().as_bytes());
    }

    #[test]
    fn a_slice_of_the_wrong_size_is_refused() {
        assert_eq!(SymmetricKey::from_slice(&[1u8; 31]).unwrap_err(), Error::Malformed);
        assert_eq!(SymmetricKey::from_slice(&[1u8; 32]).unwrap().as_bytes(), &[1u8; 32]);
    }

    #[test]
    fn the_debug_output_hides_the_key() {
        assert_eq!(format!("{:?}", SymmetricKey::from_bytes([7u8; 32])), "SymmetricKey(..)");
    }
}
