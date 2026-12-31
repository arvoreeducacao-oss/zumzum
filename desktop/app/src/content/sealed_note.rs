use super::text;
use aveia_core::library::{LiveLine, NoteParticipant, NotePage as NoteData, Task};
use aveia_core::sealed::{note_body, OpenedMeeting};
use aveia_core::api::{MeetingSummary, Search};
use aveia_core::AveiaClient;
use std::collections::HashSet;

pub const NO_KEY: &str = "Esta reunião abre só com a chave da sua conta, e este computador ainda não tem essa chave. Entre com um dos seus códigos de recuperação em Configurações.";
const KEY_WAITING_TITLE: &str = "Falta a chave desta reunião";
const TEAM_KEY_WAITING_TITLE: &str = "Falta a chave do time";
const TEAM_KEY_WAITING_DETAIL: &str = "Alguém do time precisa liberar a chave para você no app do computador. Depois disso, a reunião abre aqui sozinha.";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WaitingKey {
    pub title: String,
    pub detail: String,
}

impl WaitingKey {
    fn from_person(owner: &str) -> Self {
        let owner = owner.trim();
        let detail = match owner.split_whitespace().next() {
            Some(first) => format!("Quem gravou foi {owner}. A chave chega quando o ZumZum abrir no computador de {first}, e a reunião abre aqui sozinha."),
            None => "A chave chega quando o ZumZum abrir no computador de quem gravou, e a reunião abre aqui sozinha.".to_string(),
        };
        Self { title: KEY_WAITING_TITLE.to_string(), detail }
    }

    fn from_team() -> Self {
        Self { title: TEAM_KEY_WAITING_TITLE.to_string(), detail: TEAM_KEY_WAITING_DETAIL.to_string() }
    }
}

#[derive(Debug)]
pub enum Opening {
    Lines(Vec<LiveLine>),
    Waiting(WaitingKey),
}

pub fn untitled(started_at: &str) -> String {
    let clock = text::clock_of(started_at);
    if clock.is_empty() {
        "Reunião".to_string()
    } else {
        format!("Reunião das {clock}")
    }
}

fn first_token(name: &str) -> String {
    text::fold(name).split_whitespace().next().unwrap_or_default().to_string()
}

pub fn task_is_mine(task: &Task, viewer: &str, viewer_owns_meeting: bool) -> bool {
    if viewer_owns_meeting && task.mine {
        return true;
    }
    let owner = task.owner.as_deref().unwrap_or_default().trim();
    if owner.is_empty() || viewer.trim().is_empty() {
        return false;
    }
    if text::fold(owner) == text::fold(viewer) {
        return true;
    }
    owner.split_whitespace().count() == 1 && first_token(owner) == first_token(viewer)
}

fn initials(name: &str) -> String {
    name.split_whitespace().filter_map(|part| part.chars().next()).take(2).flat_map(char::to_uppercase).collect()
}

pub fn unseal(data: &mut NoteData, opened: &OpenedMeeting, viewer: &str) -> Vec<LiveLine> {
    let owner = data.access.role == "owner";
    data.meeting.title = opened.title.as_deref().map(str::trim).filter(|title| !title.is_empty()).map(str::to_string).unwrap_or_else(|| untitled(&data.meeting.started_at));
    data.generated = opened.summary.as_deref().and_then(note_body);
    let done: HashSet<&str> = data.done_task_ids.iter().map(String::as_str).collect();
    data.tasks = opened.tasks.iter().map(|task| Task { done: done.contains(task.id.as_str()), mine: task_is_mine(task, viewer, owner), ..task.clone() }).collect();
    data.my_notes = if owner { opened.owner_notes.clone().unwrap_or_default() } else { String::new() };
    if data.participants.is_empty() {
        data.participants = opened
            .participants
            .iter()
            .filter(|person| !person.name.trim().is_empty())
            .map(|person| NoteParticipant { name: person.name.clone(), initials: initials(&person.name), email: person.email.clone(), tone: "plain".to_string(), ..NoteParticipant::default() })
            .collect();
    }
    data.can_edit_participants = false;
    let started = chrono::DateTime::parse_from_rfc3339(&data.meeting.started_at).ok().map(|moment| moment.with_timezone(&chrono::Utc));
    opened.live_lines(started)
}

async fn waiting_key(client: &AveiaClient, data: &NoteData) -> WaitingKey {
    let team = data.meeting.folder_id.as_deref().filter(|_| data.meeting.visibility == "folder");
    if let Some(team) = team {
        match aveia_core::teams::waiting_in_team(client, team).await {
            Ok(true) => return WaitingKey::from_team(),
            Ok(false) => {}
            Err(error) => log::warn!("could not check the team key: {error}"),
        }
    }
    WaitingKey::from_person(&data.meeting.owner)
}

fn wait(data: &mut NoteData, key: WaitingKey) -> Opening {
    data.meeting.title = untitled(&data.meeting.started_at);
    data.generated = None;
    data.tasks.clear();
    Opening::Waiting(key)
}

pub async fn open(client: &AveiaClient, data: &mut NoteData, viewer: &str) -> Result<Opening, String> {
    aveia_core::sealed::remember(&data.meeting.id);
    let by_link = aveia_core::sealed::link_secret_for(&data.meeting.id).is_some();
    let identity = match aveia_core::keys::current_identity() {
        Ok(identity) => identity,
        Err(error) if by_link => {
            log::warn!("could not read the device key, opening by the link only: {error}");
            None
        }
        Err(error) => return Err(error.to_string()),
    };
    if identity.is_none() && !by_link {
        return Err(NO_KEY.to_string());
    }
    let opened = match aveia_core::sealed::open_meeting(client, identity.as_ref(), &data.meeting.id).await {
        Ok(Some(opened)) => opened,
        Ok(None) => {
            let key = waiting_key(client, data).await;
            return Ok(wait(data, key));
        }
        Err(error) if error.to_string() == aveia_core::sealed::TEAM_KEY_WAITING => return Ok(wait(data, WaitingKey::from_team())),
        Err(error) => return Err(error.to_string()),
    };
    if data.access.role == "owner" && data.meeting.visibility == "link" && !data.meeting.url.contains('#') {
        match aveia_core::sealed::ensure_link(client, &opened, data.meeting.share_transcript).await {
            Ok(Some(fragment)) => data.meeting.url = format!("{}#{fragment}", data.meeting.url),
            Ok(None) => {}
            Err(error) => log::warn!("could not make the link of a sealed meeting: {error}"),
        }
    }
    aveia_core::local_search::remember(&data.meeting.id, &data.meeting.started_at, &opened);
    Ok(Opening::Lines(unseal(data, &opened, viewer)))
}

pub async fn fill_titles(client: &AveiaClient, meetings: Vec<&mut MeetingSummary>) {
    if !meetings.iter().any(|meeting| meeting.sealed) {
        return;
    }
    let identity = aveia_core::keys::current_identity().map_err(|error| log::warn!("could not read the device key: {error}")).ok().flatten();
    if let Err(error) = aveia_core::sealed::fill_titles(client, identity.as_ref(), meetings).await {
        log::warn!("could not open the sealed titles: {error}");
    }
}

pub async fn fill_search_titles(client: &AveiaClient, search: &mut Search) {
    fill_titles(client, search.groups.iter_mut().flat_map(|group| group.results.iter_mut().map(|hit| &mut hit.meeting)).collect()).await;
}

pub async fn reseal(client: &AveiaClient, meeting: &str, field: aveia_core::sealed::SealedField, value: &str) -> anyhow::Result<()> {
    let identity = aveia_core::keys::current_identity()?.ok_or_else(|| anyhow::anyhow!(NO_KEY))?;
    aveia_core::sealed::reseal(client, &identity, meeting, field, value).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use aveia_core::sealed::SealedMeeting;
    use aveia_e2e::{ContentCipher, Context, Identity, KeyKind, MeetingKeys};
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;

    const MEETING: &str = "5f0c2a4e-1b7d-4c8e-9f3a-6d2b1e0c7a95";

    fn opened(identity: &Identity, fields: &[(&str, KeyKind, &str)], blocks: Option<Vec<(u32, &str)>>) -> OpenedMeeting {
        let keys = MeetingKeys::generate();
        let seal = |kind: KeyKind, field: &str, text: &str| ContentCipher::new(keys.key(kind)).seal_text(Context::new(MEETING, field), text).unwrap();
        let wraps = KeyKind::ALL
            .iter()
            .map(|kind| serde_json::json!({ "kind": kind.as_str(), "keyVersion": 1, "wrap": URL_SAFE_NO_PAD.encode(aveia_e2e::wrap::wrap_key_for(&identity.public().encryption, keys.key(*kind)).unwrap()) }))
            .collect::<Vec<_>>();
        let meeting = serde_json::json!({
            "id": MEETING,
            "fields": fields.iter().map(|(name, kind, text)| (name.to_string(), serde_json::Value::String(seal(*kind, name, text)))).collect::<serde_json::Map<_, _>>(),
            "wraps": wraps,
            "blocks": blocks.map(|found| found.into_iter().map(|(minute, text)| serde_json::json!({ "minute": minute, "sealed": seal(KeyKind::Transcript, &format!("transcript/{minute}"), text) })).collect::<Vec<_>>()),
        });
        let meeting: SealedMeeting = serde_json::from_value(meeting).unwrap();
        OpenedMeeting::open(identity, MEETING, &meeting).unwrap()
    }

    fn note(role: &str) -> NoteData {
        serde_json::from_value(serde_json::json!({
            "meeting": { "id": MEETING, "title": "Sem título", "startedAt": "2026-12-15T13:00:00.000Z", "sealed": true },
            "access": { "role": role, "canEdit": role == "owner", "canReadTranscript": true },
            "myNotes": "",
            "doneTaskIds": ["00000000000000a1"],
            "canEditParticipants": true
        }))
        .unwrap()
    }

    #[test]
    fn the_owner_sees_the_note_tasks_notes_and_transcript_like_any_other_meeting() {
        let identity = Identity::generate();
        let opened = opened(
            &identity,
            &[
                ("title", KeyKind::Summary, "Revisão de metas"),
                ("summary", KeyKind::Summary, r#"{"summary":"Metas revistas.","sections":[{"title":"Decisões","items":[{"text":"Lançar em março","mine":false}]}],"templateName":"Padrão","model":"m"}"#),
                ("tasks", KeyKind::Summary, r#"[{"id":"00000000000000a1","text":"Mandar a proposta","owner":"Lia","kind":"explicit","mine":false},{"id":"00000000000000b2","text":"Revisar","owner":"Caio","kind":"inferred","mine":true}]"#),
                ("participants", KeyKind::Summary, r#"[{"name":"Lia Moreira","email":"lia.moreira@exemplo.com"}]"#),
                ("speakers", KeyKind::Transcript, r#"{"0":"Lia Moreira"}"#),
                ("ownerNotes", KeyKind::Owner, "**lembrar** do contrato"),
            ],
            Some(vec![(0, r#"[{"speaker":0,"text":"Bom dia.","startMs":1500,"endMs":2500}]"#)]),
        );
        let mut data = note("owner");
        let lines = unseal(&mut data, &opened, "Lia Moreira");
        assert_eq!(data.meeting.title, "Revisão de metas");
        let generated = data.generated.as_ref().unwrap();
        assert_eq!(generated.summary, "Metas revistas.");
        assert_eq!(generated.sections[0].title, "Decisões");
        assert_eq!(data.tasks.len(), 2);
        assert!(data.tasks[0].done && data.tasks[0].mine);
        assert!(!data.tasks[1].done && data.tasks[1].mine);
        assert_eq!(data.my_notes, "**lembrar** do contrato");
        assert_eq!(data.participants[0].initials, "LM");
        assert!(!data.can_edit_participants);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].speaker, "Lia Moreira");
        assert_eq!(lines[0].at, "2026-12-15T13:00:01.500+00:00");
    }

    #[test]
    fn a_shared_person_never_gets_the_owner_notes_and_an_untitled_meeting_shows_its_time() {
        let identity = Identity::generate();
        let opened = opened(&identity, &[("ownerNotes", KeyKind::Owner, "privado")], None);
        let mut data = note("folder");
        let lines = unseal(&mut data, &opened, "Caio Tavares");
        assert_eq!(data.my_notes, "");
        assert!(data.meeting.title.starts_with("Reunião das "));
        assert!(data.generated.is_none());
        assert!(lines.is_empty());
    }

    #[test]
    fn a_task_belongs_to_whoever_it_names() {
        let task = |owner: &str, mine: bool| Task { id: "1".into(), owner: Some(owner.into()), mine, ..Task::default() };
        assert!(task_is_mine(&task("Lia Moreira", false), "lia moreira", false));
        assert!(task_is_mine(&task("Lia", false), "Lia Moreira", false));
        assert!(task_is_mine(&task("João", false), "Joao Lopes", false));
        assert!(!task_is_mine(&task("Lia Souza", false), "Lia Moreira", false));
        assert!(!task_is_mine(&task("", false), "Lia Moreira", false));
        assert!(task_is_mine(&task("", true), "Lia Moreira", true));
        assert!(!task_is_mine(&task("", true), "Lia Moreira", false));
    }

    #[test]
    fn a_meeting_without_its_key_says_who_recorded_it_and_shows_nothing_of_it() {
        assert_eq!(WaitingKey::from_person(" Lia Moreira ").detail, "Quem gravou foi Lia Moreira. A chave chega quando o ZumZum abrir no computador de Lia, e a reunião abre aqui sozinha.");
        assert_eq!(WaitingKey::from_person("").detail, "A chave chega quando o ZumZum abrir no computador de quem gravou, e a reunião abre aqui sozinha.");
        let mut data = note("people");
        data.tasks = vec![Task { id: "1".into(), ..Task::default() }];
        let Opening::Waiting(key) = wait(&mut data, WaitingKey::from_team()) else { panic!("the note opened without a key") };
        assert_eq!(key.title, "Falta a chave do time");
        assert!(data.meeting.title.starts_with("Reunião das "));
        assert!(data.tasks.is_empty() && data.generated.is_none());
    }

    #[test]
    fn untitled_meetings_read_like_the_site() {
        assert_eq!(untitled("not a date"), "Reunião");
    }
}
