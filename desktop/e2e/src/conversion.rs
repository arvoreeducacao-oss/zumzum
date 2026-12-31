use crate::wrap::{wrap_key_for, PUBLIC_KEY_BYTES};
use crate::{ContentCipher, Context, Error, Identity, KeyKind, MeetingKeys, Result, SymmetricKey};

pub const LAST_MINUTE: u32 = 1439;

pub fn field_kind(field: &str) -> Option<KeyKind> {
    match field {
        "title" | "participants" | "summary" | "tasks" => Some(KeyKind::Summary),
        "speakers" => Some(KeyKind::Transcript),
        "ownerNotes" => Some(KeyKind::Owner),
        _ => None,
    }
}

pub fn block_field(minute: u32) -> String {
    format!("transcript/{minute}")
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Recipient {
    pub email: String,
    pub key_version: u32,
    pub encryption: [u8; PUBLIC_KEY_BYTES],
    pub kinds: Vec<KeyKind>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeyWrap {
    pub email: String,
    pub kind: KeyKind,
    pub key_version: u32,
    pub wrap: Vec<u8>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PlainMeeting {
    pub fields: Vec<(String, String)>,
    pub blocks: Vec<(u32, String)>,
}

pub struct ConvertedMeeting {
    pub keys: MeetingKeys,
    pub sealed: PlainMeeting,
    pub wraps: Vec<KeyWrap>,
}

fn wrap_for(person: &Recipient, keys: &MeetingKeys, kind: KeyKind) -> Result<KeyWrap> {
    Ok(KeyWrap { email: person.email.clone(), kind, key_version: person.key_version, wrap: wrap_key_for(&person.encryption, keys.key(kind))? })
}

pub fn convert_meeting(meeting_id: &str, plain: &PlainMeeting, owner: &Recipient, audience: &[Recipient]) -> Result<ConvertedMeeting> {
    let scope = meeting_id.to_lowercase();
    let meeting_id = scope.as_str();
    let keys = MeetingKeys::generate();
    let mut fields = Vec::with_capacity(plain.fields.len());
    for (name, text) in &plain.fields {
        let kind = field_kind(name).ok_or(Error::Malformed)?;
        fields.push((name.clone(), ContentCipher::new(keys.key(kind)).seal_text(Context::new(meeting_id, name), text)?));
    }
    let transcript = ContentCipher::new(keys.key(KeyKind::Transcript));
    let mut blocks = Vec::with_capacity(plain.blocks.len());
    for (minute, text) in &plain.blocks {
        if *minute > LAST_MINUTE {
            return Err(Error::Malformed);
        }
        blocks.push((*minute, transcript.seal_text(Context::new(meeting_id, &block_field(*minute)), text)?));
    }
    let mut wraps = Vec::with_capacity(KeyKind::ALL.len() + audience.len() * 2);
    for kind in KeyKind::ALL {
        wraps.push(wrap_for(owner, &keys, kind)?);
    }
    for person in audience.iter().filter(|person| person.email != owner.email) {
        for kind in person.kinds.iter().copied().filter(|kind| *kind != KeyKind::Owner) {
            wraps.push(wrap_for(person, &keys, kind)?);
        }
    }
    Ok(ConvertedMeeting { keys, sealed: PlainMeeting { fields, blocks }, wraps })
}

pub fn open_meeting(identity: &Identity, meeting_id: &str, wraps: &[(KeyKind, Vec<u8>)], sealed: &PlainMeeting) -> Result<PlainMeeting> {
    let scope = meeting_id.to_lowercase();
    let meeting_id = scope.as_str();
    let mut keys: Vec<(KeyKind, SymmetricKey)> = Vec::with_capacity(wraps.len());
    for (kind, wrap) in wraps {
        keys.push((*kind, identity.unwrap_key(wrap)?));
    }
    let key_of = |kind: KeyKind| keys.iter().find(|(found, _)| *found == kind).map(|(_, key)| key).ok_or(Error::Unreadable);
    let mut fields = Vec::with_capacity(sealed.fields.len());
    for (name, text) in &sealed.fields {
        let kind = field_kind(name).ok_or(Error::Malformed)?;
        fields.push((name.clone(), ContentCipher::new(key_of(kind)?).open_text(Context::new(meeting_id, name), text)?));
    }
    let mut blocks = Vec::with_capacity(sealed.blocks.len());
    if !sealed.blocks.is_empty() {
        let transcript = ContentCipher::new(key_of(KeyKind::Transcript)?);
        for (minute, text) in &sealed.blocks {
            blocks.push((*minute, transcript.open_text(Context::new(meeting_id, &block_field(*minute)), text)?));
        }
    }
    Ok(PlainMeeting { fields, blocks })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn person(identity: &Identity, email: &str, version: u32, kinds: &[KeyKind]) -> Recipient {
        Recipient { email: email.to_string(), key_version: version, encryption: identity.public().encryption, kinds: kinds.to_vec() }
    }

    fn plain() -> PlainMeeting {
        PlainMeeting {
            fields: vec![
                ("title".to_string(), "Revisão do piloto".to_string()),
                ("summary".to_string(), "O time fechou o piloto.\n\n## Decisões\n- Lançar em março".to_string()),
                ("speakers".to_string(), r#"{"0":"Lia Moreira"}"#.to_string()),
                ("ownerNotes".to_string(), "lembrar do contrato".to_string()),
            ],
            blocks: vec![(0, r#"[{"speaker":0,"text":"Bom dia","startMs":5000,"endMs":5000}]"#.to_string()), (12, "[]".to_string())],
        }
    }

    fn wraps_of(converted: &ConvertedMeeting, email: &str) -> Vec<(KeyKind, Vec<u8>)> {
        converted.wraps.iter().filter(|wrap| wrap.email == email).map(|wrap| (wrap.kind, wrap.wrap.clone())).collect()
    }

    #[test]
    fn the_owner_opens_every_part_exactly_as_it_was() {
        let lia = Identity::generate();
        let converted = convert_meeting("abcdefghjkmnpq", &plain(), &person(&lia, "lia@exemplo.com", 1, &KeyKind::ALL), &[]).unwrap();
        assert!(converted.sealed.fields.iter().all(|(_, text)| text.starts_with("e2e:v1:")));
        assert_eq!(converted.wraps.iter().map(|wrap| wrap.kind).collect::<Vec<_>>(), KeyKind::ALL.to_vec());
        assert!(converted.wraps.iter().all(|wrap| wrap.wrap.len() == 80));
        assert_eq!(open_meeting(&lia, "abcdefghjkmnpq", &wraps_of(&converted, "lia@exemplo.com"), &converted.sealed).unwrap(), plain());
    }

    #[test]
    fn shared_people_get_only_their_kinds_and_never_the_owner_key() {
        let lia = Identity::generate();
        let caio = Identity::generate();
        let audience = [person(&caio, "caio@exemplo.com", 2, &[KeyKind::Owner, KeyKind::Summary])];
        let converted = convert_meeting("abcdefghjkmnpq", &plain(), &person(&lia, "lia@exemplo.com", 1, &KeyKind::ALL), &audience).unwrap();
        let caio_wraps = wraps_of(&converted, "caio@exemplo.com");
        assert_eq!(caio_wraps.iter().map(|(kind, _)| *kind).collect::<Vec<_>>(), vec![KeyKind::Summary]);
        assert!(converted.wraps.iter().filter(|wrap| wrap.email == "caio@exemplo.com").all(|wrap| wrap.key_version == 2));
        let summary_only = PlainMeeting { fields: converted.sealed.fields.iter().filter(|(name, _)| field_kind(name) == Some(KeyKind::Summary)).cloned().collect(), blocks: vec![] };
        let opened = open_meeting(&caio, "abcdefghjkmnpq", &caio_wraps, &summary_only).unwrap();
        assert_eq!(opened.fields.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>(), vec!["title", "summary"]);
        assert_eq!(open_meeting(&caio, "abcdefghjkmnpq", &caio_wraps, &converted.sealed).unwrap_err(), Error::Unreadable);
    }

    #[test]
    fn a_part_moved_to_another_meeting_or_minute_does_not_open() {
        let lia = Identity::generate();
        let converted = convert_meeting("abcdefghjkmnpq", &plain(), &person(&lia, "lia@exemplo.com", 1, &KeyKind::ALL), &[]).unwrap();
        let wraps = wraps_of(&converted, "lia@exemplo.com");
        assert_eq!(open_meeting(&lia, "zzzzzzzzzzzzzz", &wraps, &converted.sealed).unwrap_err(), Error::Unreadable);
        let mut swapped = converted.sealed.clone();
        swapped.blocks[0].0 = 1;
        assert_eq!(open_meeting(&lia, "abcdefghjkmnpq", &wraps, &swapped).unwrap_err(), Error::Unreadable);
    }

    #[test]
    fn unknown_fields_and_minutes_past_the_day_are_refused() {
        let lia = person(&Identity::generate(), "lia@exemplo.com", 1, &KeyKind::ALL);
        let color = PlainMeeting { fields: vec![("color".to_string(), "azul".to_string())], blocks: vec![] };
        assert_eq!(convert_meeting("abcdefghjkmnpq", &color, &lia, &[]).err(), Some(Error::Malformed));
        let late = PlainMeeting { fields: vec![], blocks: vec![(1440, "[]".to_string())] };
        assert_eq!(convert_meeting("abcdefghjkmnpq", &late, &lia, &[]).err(), Some(Error::Malformed));
    }
}
