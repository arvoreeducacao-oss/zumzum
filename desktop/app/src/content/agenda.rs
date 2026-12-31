use super::{after, client, current, go, note, shared, spawn, with_pages, Pages};
use crate::{AgendaState, ChoiceRow, MainWindow};
use aveia_core::library::{AgendaEventPage, ApiError, PreparationDraft};
use slint::{ComponentHandle, ModelRc, VecModel};
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::time::Duration;

const AUTOSAVE_DELAY: Duration = Duration::from_millis(800);

static SENT_BY_EVENT: tokio::sync::Mutex<BTreeMap<String, u64>> = tokio::sync::Mutex::const_new(BTreeMap::new());

#[derive(Default)]
pub struct AgendaPage {
    event_id: RefCell<String>,
    data: RefCell<Option<AgendaEventPage>>,
    draft: RefCell<PreparationDraft>,
    generation: RefCell<u64>,
    typing: RefCell<u64>,
    sequence: RefCell<u64>,
    saved_notes: RefCell<String>,
}

pub enum Opened {
    Prepare(Box<AgendaEventPage>),
    Note(String),
    Unavailable(String),
}

pub fn opened(page: AgendaEventPage) -> Opened {
    match page.state.as_str() {
        "recorded" => match page.meeting_id {
            Some(id) if aveia_core::library::valid_id(&id) => Opened::Note(id),
            _ => Opened::Unavailable("Não encontrei a nota desta reunião.".to_string()),
        },
        "ready" if page.event.is_some() => Opened::Prepare(Box::new(page)),
        "disconnected" => Opened::Unavailable("Sua agenda não está ligada ao ZumZum. Ligue de novo nas configurações do site.".to_string()),
        _ => Opened::Unavailable("Não consegui ler sua agenda agora.".to_string()),
    }
}

pub fn draft_of(page: &AgendaEventPage) -> PreparationDraft {
    let event = page.event.clone().unwrap_or_default();
    PreparationDraft {
        title: event.title,
        starts_at: event.starts_at,
        on_end_chosen: page.on_end.chosen,
        on_end_folder_id: Some(page.on_end.folder_id.clone()).filter(|id| !id.is_empty()),
        personal_folder_ids: page.folders.iter().filter(|folder| folder.holds_meeting).map(|folder| folder.id.clone()).collect(),
        my_notes: page.notes.clone(),
    }
}

pub fn on_end_choices(page: &AgendaEventPage) -> (Vec<ChoiceRow>, i32) {
    let mut choices = vec![ChoiceRow { id: Default::default(), label: shared("só você"), hint: Default::default() }];
    choices.extend(page.teams.iter().map(|team| ChoiceRow { id: shared(&team.id), label: shared(format!("time {}", team.name)), hint: Default::default() }));
    let selected = page.teams.iter().position(|team| team.id == page.on_end.folder_id).map(|index| index as i32 + 1).unwrap_or(0);
    (choices, selected)
}

fn render_clock(window: &MainWindow, draft: &PreparationDraft) {
    let (lead, detail) = crate::home::meeting_start_label(&draft.starts_at, chrono::Local::now());
    let state = window.global::<AgendaState>();
    state.set_start_lead(shared(lead));
    state.set_start_detail(shared(detail));
}

fn render(pages: &Pages, window: &MainWindow, page: &AgendaEventPage) {
    let state = window.global::<AgendaState>();
    let event = page.event.clone().unwrap_or_default();
    let (rows, faces, rest) = note::participant_models(&page.participants);
    let (choices, selected) = on_end_choices(page);
    state.set_id(shared(&event.id));
    state.set_title(shared(&event.title));
    state.set_when_label(shared(&page.when_label));
    state.set_participants(rows);
    state.set_participant_faces(faces);
    state.set_participant_rest(rest);
    state.set_call_name(shared(if event.call_name.is_empty() { "Chamada" } else { event.call_name.as_str() }));
    state.set_call_address(shared(&event.call_address));
    state.set_join_url(shared(&event.join_url));
    state.set_on_end_choices(ModelRc::new(VecModel::from(choices)));
    state.set_on_end_index(selected);
    state.set_notes(shared(&page.notes));
    state.set_auto_start(page.auto_start);
    super::folders::agenda_loaded(pages, window, &event.id, &page.folders);
    render_clock(window, &pages.agenda.draft.borrow());
}

pub fn folders_changed(pages: &Pages, held: Vec<String>) {
    if pages.agenda.data.borrow().is_none() {
        return;
    }
    pages.agenda.draft.borrow_mut().personal_folder_ids = held;
    persist(pages);
}

fn clear(window: &MainWindow) {
    let state = window.global::<AgendaState>();
    state.set_id(Default::default());
    state.set_title(Default::default());
    state.set_notes(Default::default());
    state.set_error(Default::default());
    state.set_save_failed(false);
    state.set_load_error(Default::default());
}

pub fn show(pages: &Pages, window: &MainWindow, event_id: &str) {
    let generation = {
        let mut current = pages.agenda.generation.borrow_mut();
        *current += 1;
        *current
    };
    if *pages.agenda.event_id.borrow() != event_id {
        pages.agenda.event_id.replace(event_id.to_string());
        pages.agenda.data.replace(None);
        clear(window);
    }
    let state = window.global::<AgendaState>();
    state.set_loading(true);
    state.set_load_error(Default::default());
    let event_id = event_id.to_string();
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.agenda_event(&event_id).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if *pages.agenda.generation.borrow() != generation {
                return;
            }
            let state = window.global::<AgendaState>();
            state.set_loading(false);
            match outcome.map(opened) {
                Ok(Opened::Prepare(page)) => {
                    pages.agenda.draft.replace(draft_of(&page));
                    pages.agenda.saved_notes.replace(page.notes.clone());
                    render(pages, window, &page);
                    pages.agenda.data.replace(Some(*page));
                }
                Ok(Opened::Note(id)) => go("nota", &id),
                Ok(Opened::Unavailable(text)) => state.set_load_error(shared(text)),
                Err(error) => state.set_load_error(shared(format!("Não consegui abrir esta reunião: {error}"))),
            }
        });
    });
}

fn persist(pages: &Pages) {
    let event_id = pages.agenda.event_id.borrow().clone();
    let draft = pages.agenda.draft.borrow().clone();
    let sequence = {
        let mut current = pages.agenda.sequence.borrow_mut();
        *current += 1;
        *current
    };
    spawn(async move {
        let sent_notes = draft.my_notes.clone();
        let mut sent = SENT_BY_EVENT.lock().await;
        if sent.get(&event_id).is_some_and(|last| *last >= sequence) {
            return;
        }
        sent.insert(event_id.clone(), sequence);
        let outcome = match client().await {
            Ok(client) => client.save_preparation(&event_id, &draft).await.map_err(|error| (error.downcast_ref::<ApiError>().map(|api| api.code.clone()).unwrap_or_default(), error.to_string())),
            Err(error) => Err((String::new(), error)),
        };
        with_pages(move |pages, window| {
            if *pages.agenda.event_id.borrow() != event_id {
                return;
            }
            let state = window.global::<AgendaState>();
            match outcome {
                Ok(()) => {
                    pages.agenda.saved_notes.replace(sent_notes);
                    state.set_save_failed(false);
                }
                Err((code, _)) if code == "already-recorded" => show(pages, window, &event_id),
                Err(_) => state.set_save_failed(true),
            }
        });
    });
}

fn notes_edited(text: String) {
    let Some((pages, _)) = current() else { return };
    pages.agenda.draft.borrow_mut().my_notes = text;
    let typing = {
        let mut current = pages.agenda.typing.borrow_mut();
        *current += 1;
        *current
    };
    after(AUTOSAVE_DELAY, move || {
        let Some((pages, _)) = current() else { return };
        if *pages.agenda.typing.borrow() == typing {
            persist(&pages);
        }
    });
}

fn pick_on_end(index: i32) {
    let Some((pages, window)) = current() else { return };
    let folder_id = {
        let data = pages.agenda.data.borrow();
        let Some(page) = data.as_ref() else { return };
        if index > 0 { page.teams.get(index as usize - 1).map(|team| team.id.clone()) } else { None }
    };
    {
        let mut draft = pages.agenda.draft.borrow_mut();
        draft.on_end_chosen = true;
        draft.on_end_folder_id = folder_id;
    }
    window.global::<AgendaState>().set_on_end_index(index.max(0));
    persist(&pages);
}

fn record_now() {
    let Some((pages, _)) = current() else { return };
    let event_id = pages.agenda.event_id.borrow().clone();
    let title = pages.agenda.draft.borrow().title.clone();
    persist(&pages);
    (pages.host.record_agenda_event)(title, event_id);
}

fn join() {
    let Some((pages, window)) = current() else { return };
    let url = window.global::<AgendaState>().get_join_url().to_string();
    if !url.is_empty() {
        (pages.host.open_url)(&url);
    }
}

pub fn recording_changed(window: &MainWindow, recording: bool) {
    window.global::<AgendaState>().set_recording(recording);
}

pub fn leave(pages: &Pages) {
    *pages.agenda.typing.borrow_mut() += 1;
    let unsaved = pages.agenda.data.borrow().is_some() && *pages.agenda.saved_notes.borrow() != pages.agenda.draft.borrow().my_notes;
    if unsaved {
        persist(pages);
    }
}

pub fn wire(window: &MainWindow) {
    let state = window.global::<AgendaState>();
    state.on_notes_edited(|text| notes_edited(text.to_string()));
    state.on_pick_on_end(pick_on_end);
    state.on_record_now(record_now);
    state.on_join(join);
    state.on_retry_load(|| {
        if let Some((pages, window)) = current() {
            let event_id = pages.agenda.event_id.borrow().clone();
            show(&pages, &window, &event_id);
        }
    });
    state.on_tick(|| {
        if let Some((pages, window)) = current() {
            render_clock(&window, &pages.agenda.draft.borrow());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(json: &str) -> AgendaEventPage {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn a_recorded_event_opens_its_note_and_other_states_explain_themselves() {
        assert!(matches!(opened(page(r#"{"state":"recorded","meetingId":"m1abc"}"#)), Opened::Note(id) if id == "m1abc"));
        assert!(matches!(opened(page(r#"{"state":"recorded","meetingId":"../x"}"#)), Opened::Unavailable(_)));
        assert!(matches!(opened(page(r#"{"state":"disconnected"}"#)), Opened::Unavailable(text) if text.contains("agenda")));
        assert!(matches!(opened(page(r#"{"state":"failed"}"#)), Opened::Unavailable(_)));
        assert!(matches!(opened(page(r#"{"state":"ready"}"#)), Opened::Unavailable(_)));
        assert!(matches!(opened(page(r#"{"state":"ready","event":{"id":"evt42abc"}}"#)), Opened::Prepare(_)));
    }

    #[test]
    fn the_draft_and_the_team_choice_start_from_what_was_saved() {
        let ready = page(r#"{"state":"ready","event":{"id":"evt42abc","title":"Retro","startsAt":"2026-12-01T18:00:00Z"},"teams":[{"id":"t1","name":"Produto"},{"id":"t2","name":"Engenharia"}],"onEnd":{"chosen":true,"folderId":"t2"},"folders":[{"id":"p1","name":"1:1s","holdsMeeting":true},{"id":"p2","name":"Clientes","holdsMeeting":false}],"notes":"perguntar do piloto"}"#);
        let draft = draft_of(&ready);
        assert_eq!(draft.title, "Retro");
        assert_eq!(draft.on_end_folder_id.as_deref(), Some("t2"));
        assert!(draft.on_end_chosen);
        assert_eq!(draft.personal_folder_ids, vec!["p1".to_string()]);
        assert_eq!(draft.my_notes, "perguntar do piloto");
        let (choices, selected) = on_end_choices(&ready);
        assert_eq!(choices.iter().map(|choice| choice.label.to_string()).collect::<Vec<_>>(), vec!["só você", "time Produto", "time Engenharia"]);
        assert_eq!(selected, 2);
        let alone = page(r#"{"state":"ready","event":{"id":"evt42abc"},"teams":[{"id":"t1","name":"Produto"}],"onEnd":{"chosen":false,"folderId":""}}"#);
        assert_eq!(draft_of(&alone).on_end_folder_id, None);
        assert_eq!(on_end_choices(&alone).1, 0);
    }
}
