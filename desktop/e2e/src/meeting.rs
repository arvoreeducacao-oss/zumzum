use crate::SymmetricKey;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum KeyKind {
    Owner,
    Summary,
    Transcript,
}

impl KeyKind {
    pub const ALL: [KeyKind; 3] = [KeyKind::Owner, KeyKind::Summary, KeyKind::Transcript];

    pub fn as_str(self) -> &'static str {
        match self {
            KeyKind::Owner => "owner",
            KeyKind::Summary => "summary",
            KeyKind::Transcript => "transcript",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.as_str() == value)
    }
}

#[derive(Clone, Debug)]
pub struct MeetingKeys {
    pub owner: SymmetricKey,
    pub summary: SymmetricKey,
    pub transcript: SymmetricKey,
}

impl MeetingKeys {
    pub fn generate() -> Self {
        Self { owner: SymmetricKey::generate(), summary: SymmetricKey::generate(), transcript: SymmetricKey::generate() }
    }

    pub fn key(&self, kind: KeyKind) -> &SymmetricKey {
        match kind {
            KeyKind::Owner => &self.owner,
            KeyKind::Summary => &self.summary,
            KeyKind::Transcript => &self.transcript,
        }
    }

    pub fn shared_with(share_transcript: bool) -> &'static [KeyKind] {
        if share_transcript {
            &[KeyKind::Summary, KeyKind::Transcript]
        } else {
            &[KeyKind::Summary]
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_meeting_gets_three_different_keys() {
        let keys = MeetingKeys::generate();
        assert_ne!(keys.owner.as_bytes(), keys.summary.as_bytes());
        assert_ne!(keys.summary.as_bytes(), keys.transcript.as_bytes());
        assert_ne!(keys.owner.as_bytes(), keys.transcript.as_bytes());
    }

    #[test]
    fn kinds_round_trip_through_their_names() {
        for kind in KeyKind::ALL {
            assert_eq!(KeyKind::parse(kind.as_str()), Some(kind));
        }
        assert_eq!(KeyKind::parse("team"), None);
    }

    #[test]
    fn people_and_teams_never_get_the_owner_key() {
        assert_eq!(MeetingKeys::shared_with(false), &[KeyKind::Summary]);
        assert_eq!(MeetingKeys::shared_with(true), &[KeyKind::Summary, KeyKind::Transcript]);
    }
}
