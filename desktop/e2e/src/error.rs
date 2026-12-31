use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    Malformed,
    Unreadable,
    TooLarge,
    InvalidRecoveryCode,
    InvalidSignature,
    KeyDerivation,
    WrongCode,
    WrongKey,
}

impl fmt::Display for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Error::Malformed => "the sealed value is malformed",
            Error::Unreadable => "the sealed value did not open with this key",
            Error::TooLarge => "the value is too large to seal",
            Error::InvalidRecoveryCode => "the recovery code is not valid",
            Error::InvalidSignature => "the signature does not match",
            Error::KeyDerivation => "the key could not be derived",
            Error::WrongCode => "the typed code does not match this request",
            Error::WrongKey => "the key does not belong to this account",
        })
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;
