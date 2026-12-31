use super::{client, current, go, shared, spawn, with_pages, Pages};
use crate::{AgendaState, FolderChoice, FolderPage, FolderPicker, MainWindow, NewFolder, NoteState};
use aveia_core::library::PreparedFolder;
use slint::{ComponentHandle, ModelRc, VecModel};
use std::cell::RefCell;

pub const NAME_CHARS: usize = 60;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Choice {
    pub id: String,
    pub name: String,
    pub count: i64,
    pub holds: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    Note(String),
    Row(String),
    Agenda(String),
}

impl Target {
    fn meeting(&self) -> Option<&str> {
        match self {
            Target::Note(id) | Target::Row(id) => Some(id),
            Target::Agenda(_) => None,
        }
    }
}

#[derive(Default)]
pub struct FolderState {
    target: RefCell<Option<Target>>,
    choices: RefCell<Vec<Choice>>,
    query: RefCell<String>,
    busy: RefCell<bool>,
    generation: RefCell<u64>,
    note: RefCell<(String, Vec<Choice>)>,
    agenda: RefCell<(String, Vec<Choice>)>,
}

pub fn plain_name(name: &str) -> String {
    super::text::fold(&name.split_whitespace().collect::<Vec<_>>().join(" "))
}

pub fn clean_name(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(NAME_CHARS).collect::<String>().trim().to_string()
}

pub fn shown(choices: &[Choice], query: &str) -> Vec<Choice> {
    let wanted = plain_name(query);
    if wanted.is_empty() {
        return choices.to_vec();
    }
    choices.iter().filter(|choice| plain_name(&choice.name).contains(&wanted)).cloned().collect()
}

pub fn can_create(choices: &[Choice], query: &str) -> bool {
    let wanted = plain_name(query);
    !wanted.is_empty() && !choices.iter().any(|choice| plain_name(&choice.name) == wanted)
}

pub fn held_label(choices: &[Choice]) -> (String, String, bool) {
    let held: Vec<&Choice> = choices.iter().filter(|choice| choice.holds).collect();
    let names = held.iter().map(|choice| choice.name.as_str()).collect::<Vec<_>>().join(", ");
    match held.as_slice() {
        [] => ("Pasta".to_string(), String::new(), false),
        [only] => (only.name.clone(), names, true),
        [first, rest @ ..] => (format!("{} +{}", first.name, rest.len()), names, true),
    }
}

pub fn with_membership(choices: &[Choice], id: &str, holds: bool, counts: bool) -> Vec<Choice> {
    choices
        .iter()
        .map(|choice| {
            if choice.id != id || choice.holds == holds {
                return choice.clone();
            }
            let count = if counts { (choice.count + if holds { 1 } else { -1 }).max(0) } else { choice.count };
            Choice { holds, count, ..choice.clone() }
        })
        .collect()
}

pub fn choices_of(folders: &[PreparedFolder]) -> Vec<Choice> {
    folders.iter().map(|folder| Choice { id: folder.id.clone(), name: folder.name.clone(), count: folder.meeting_count, holds: folder.holds_meeting }).collect()
}

fn show_chip(window: &MainWindow, target: &Target, choices: &[Choice]) {
    let (label, hint, held) = held_label(choices);
    match target {
        Target::Note(_) => {
            let state = window.global::<NoteState>();
            state.set_folder_label(shared(label));
            state.set_folder_hint(shared(hint));
            state.set_folder_held(held);
        }
        Target::Agenda(_) => {
            let state = window.global::<AgendaState>();
            state.set_folder_label(shared(label));
            state.set_folder_hint(shared(hint));
            state.set_folder_held(held);
        }
        Target::Row(_) => {}
    }
}

pub fn note_loaded(pages: &Pages, window: &MainWindow, meeting: &str, folders: &[PreparedFolder]) {
    let choices = choices_of(folders);
    show_chip(window, &Target::Note(meeting.to_string()), &choices);
    pages.folders.note.replace((meeting.to_string(), choices.clone()));
    if *pages.folders.target.borrow() == Some(Target::Note(meeting.to_string())) && !*pages.folders.busy.borrow() {
        pages.folders.choices.replace(choices);
        render(pages, window);
    }
}

pub fn agenda_loaded(pages: &Pages, window: &MainWindow, event: &str, folders: &[PreparedFolder]) {
    let choices = choices_of(folders);
    show_chip(window, &Target::Agenda(event.to_string()), &choices);
    pages.folders.agenda.replace((event.to_string(), choices));
}

fn render(pages: &Pages, window: &MainWindow) {
    let state = window.global::<FolderPicker>();
    let choices = pages.folders.choices.borrow();
    let query = pages.folders.query.borrow();
    let rows: Vec<FolderChoice> = shown(&choices, &query)
        .iter()
        .map(|choice| FolderChoice { id: shared(&choice.id), name: shared(&choice.name), count: choice.count as i32, on: choice.holds })
        .collect();
    state.set_shown(ModelRc::new(VecModel::from(rows)));
    state.set_has_choices(!choices.is_empty());
    state.set_can_create(can_create(&choices, &query));
    state.set_create_name(shared(clean_name(&query)));
    state.set_busy(*pages.folders.busy.borrow());
}

fn remember(pages: &Pages, window: &MainWindow, choices: Vec<Choice>) {
    let Some(target) = pages.folders.target.borrow().clone() else { return };
    show_chip(window, &target, &choices);
    match &target {
        Target::Note(id) => {
            pages.folders.note.replace((id.clone(), choices.clone()));
        }
        Target::Agenda(id) => {
            pages.folders.agenda.replace((id.clone(), choices.clone()));
            super::agenda::folders_changed(pages, choices.iter().filter(|choice| choice.holds).map(|choice| choice.id.clone()).collect());
        }
        Target::Row(_) => {}
    }
    pages.folders.choices.replace(choices);
    render(pages, window);
}

fn opened(kind: &str, id: &str) {
    let Some((pages, window)) = current() else { return };
    let target = match kind {
        "note" => Target::Note(id.to_string()),
        "agenda" => Target::Agenda(id.to_string()),
        _ => Target::Row(id.to_string()),
    };
    let generation = {
        let mut current = pages.folders.generation.borrow_mut();
        *current += 1;
        *current
    };
    pages.folders.query.replace(String::new());
    pages.folders.busy.replace(false);
    let state = window.global::<FolderPicker>();
    state.set_query(Default::default());
    state.set_error(Default::default());
    state.set_loading(false);
    let known = match &target {
        Target::Note(meeting) => {
            let note = pages.folders.note.borrow();
            (note.0 == *meeting).then(|| note.1.clone())
        }
        Target::Agenda(event) => {
            let agenda = pages.folders.agenda.borrow();
            (agenda.0 == *event).then(|| agenda.1.clone())
        }
        Target::Row(_) => None,
    };
    pages.folders.target.replace(Some(target.clone()));
    pages.folders.choices.replace(known.clone().unwrap_or_default());
    render(&pages, &window);
    if known.is_some() {
        return;
    }
    let Some(meeting) = target.meeting().map(str::to_string) else { return };
    if !aveia_core::library::valid_id(&meeting) {
        return;
    }
    state.set_loading(true);
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.folder_choices(&meeting).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if *pages.folders.generation.borrow() != generation {
                return;
            }
            let state = window.global::<FolderPicker>();
            state.set_loading(false);
            match outcome {
                Ok(folders) => {
                    pages.folders.choices.replace(choices_of(&folders));
                    render(pages, window);
                }
                Err(error) => state.set_error(shared(error)),
            }
        });
    });
}

fn filter(text: String) {
    let Some((pages, window)) = current() else { return };
    let kept: String = text.chars().take(NAME_CHARS).collect();
    if kept != text {
        window.global::<FolderPicker>().set_query(shared(&kept));
    }
    pages.folders.query.replace(kept);
    render(&pages, &window);
}

fn toggle(id: String) {
    let Some((pages, window)) = current() else { return };
    let Some(target) = pages.folders.target.borrow().clone() else { return };
    let Some(choice) = pages.folders.choices.borrow().iter().find(|choice| choice.id == id).cloned() else { return };
    let holds = !choice.holds;
    let counts = target.meeting().is_some();
    window.global::<FolderPicker>().set_error(Default::default());
    let before = pages.folders.choices.borrow().clone();
    remember(&pages, &window, with_membership(&before, &id, holds, counts));
    let Some(meeting) = target.meeting().map(str::to_string) else { return };
    let generation = *pages.folders.generation.borrow();
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.hold_in_personal_folder(&id, &meeting, holds).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            match outcome {
                Ok(()) => (pages.host.refresh_folders)(),
                Err(error) => {
                    if *pages.folders.generation.borrow() == generation {
                        let current = pages.folders.choices.borrow().clone();
                        remember(pages, window, with_membership(&current, &id, !holds, counts));
                        window.global::<FolderPicker>().set_error(shared(error));
                    }
                }
            }
        });
    });
}

fn create() {
    let Some((pages, window)) = current() else { return };
    let Some(target) = pages.folders.target.borrow().clone() else { return };
    let name = clean_name(&pages.folders.query.borrow());
    if name.is_empty() || *pages.folders.busy.borrow() {
        return;
    }
    pages.folders.busy.replace(true);
    window.global::<FolderPicker>().set_error(Default::default());
    render(&pages, &window);
    let generation = *pages.folders.generation.borrow();
    let meeting = target.meeting().map(str::to_string);
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.create_personal_folder(&name, meeting.as_deref()).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            pages.folders.busy.replace(false);
            if *pages.folders.generation.borrow() != generation {
                return;
            }
            match outcome {
                Ok(id) => {
                    let mut choices: Vec<Choice> = pages.folders.choices.borrow().iter().filter(|choice| choice.id != id).cloned().collect();
                    choices.insert(0, Choice { id, name, count: if meeting.is_some() { 1 } else { 0 }, holds: true });
                    pages.folders.query.replace(String::new());
                    window.global::<FolderPicker>().set_query(Default::default());
                    remember(pages, window, choices);
                    (pages.host.refresh_folders)();
                }
                Err(error) => {
                    window.global::<FolderPicker>().set_error(shared(error));
                    render(pages, window);
                }
            }
        });
    });
}

fn accept() {
    let Some((pages, _)) = current() else { return };
    let (creatable, single) = {
        let choices = pages.folders.choices.borrow();
        let query = pages.folders.query.borrow();
        let visible = shown(&choices, &query);
        (can_create(&choices, &query), if visible.len() == 1 { visible.first().map(|choice| choice.id.clone()) } else { None })
    };
    if creatable {
        create();
    } else if let Some(id) = single {
        toggle(id);
    }
}

pub fn show_folder(window: &MainWindow, id: &str, name: &str, count: i64) {
    let state = window.global::<FolderPage>();
    if state.get_id() != id {
        state.set_renaming(false);
        state.set_deleting(false);
        state.set_busy(false);
        state.set_error(Default::default());
    }
    state.set_id(shared(id));
    state.set_name(shared(name));
    state.set_count(count as i32);
}

fn folder_action(work: impl FnOnce(aveia_core::AveiaClient, String) -> std::pin::Pin<Box<dyn std::future::Future<Output = anyhow::Result<()>> + Send>> + Send + 'static, after: impl FnOnce(&Pages, &MainWindow) + Send + 'static) {
    let Some((_, window)) = current() else { return };
    let state = window.global::<FolderPage>();
    let id = state.get_id().to_string();
    if id.is_empty() || state.get_busy() {
        return;
    }
    state.set_busy(true);
    state.set_error(Default::default());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => work(client, id).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<FolderPage>();
            state.set_busy(false);
            match outcome {
                Ok(()) => after(pages, window),
                Err(error) => state.set_error(shared(error)),
            }
        });
    });
}

fn save_folder_name(name: String) {
    let name = clean_name(&name);
    if name.is_empty() {
        return;
    }
    let shown_name = name.clone();
    folder_action(
        move |client, id| Box::pin(async move { client.rename_personal_folder(&id, &name).await }),
        move |pages, window| {
            let state = window.global::<FolderPage>();
            state.set_renaming(false);
            state.set_name(shared(&shown_name));
            (pages.host.refresh_folders)();
        },
    );
}

fn delete_folder() {
    folder_action(
        |client, id| Box::pin(async move { client.delete_personal_folder(&id).await }),
        |pages, window| {
            window.global::<FolderPage>().set_deleting(false);
            (pages.host.refresh_folders)();
            go("inicio", "");
        },
    );
}

fn create_from_sidebar(name: String) {
    let Some((_, window)) = current() else { return };
    let state = window.global::<NewFolder>();
    let name = clean_name(&name);
    if name.is_empty() || state.get_busy() {
        return;
    }
    state.set_busy(true);
    state.set_error(Default::default());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.create_personal_folder(&name, None).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<NewFolder>();
            state.set_busy(false);
            match outcome {
                Ok(id) => {
                    state.set_open(false);
                    show_folder(window, &id, &name, 0);
                    (pages.host.refresh_folders)();
                    go("pasta", &id);
                }
                Err(error) => state.set_error(shared(error)),
            }
        });
    });
}

pub fn wire(window: &MainWindow) {
    let picker = window.global::<FolderPicker>();
    picker.on_opened(|kind, id| opened(&kind, &id));
    picker.on_filter(|text| filter(text.to_string()));
    picker.on_toggle(|id| toggle(id.to_string()));
    picker.on_create(create);
    picker.on_accept(accept);

    let page = window.global::<FolderPage>();
    page.on_rename(|| {
        if let Some((_, window)) = current() {
            let state = window.global::<FolderPage>();
            state.set_error(Default::default());
            state.set_draft(state.get_name());
            state.set_renaming(true);
        }
    });
    page.on_ask_delete(|| {
        if let Some((_, window)) = current() {
            let state = window.global::<FolderPage>();
            state.set_error(Default::default());
            state.set_deleting(true);
        }
    });
    page.on_close_dialog(|| {
        if let Some((_, window)) = current() {
            let state = window.global::<FolderPage>();
            if !state.get_busy() {
                state.set_renaming(false);
                state.set_deleting(false);
            }
        }
    });
    page.on_save_name(|name| save_folder_name(name.to_string()));
    page.on_confirm_delete(delete_folder);

    let new_folder = window.global::<NewFolder>();
    new_folder.on_start(|| {
        if let Some((_, window)) = current() {
            let state = window.global::<NewFolder>();
            state.set_draft(Default::default());
            state.set_error(Default::default());
            state.set_busy(false);
            state.set_open(true);
        }
    });
    new_folder.on_close(|| {
        if let Some((_, window)) = current() {
            let state = window.global::<NewFolder>();
            if !state.get_busy() {
                state.set_open(false);
            }
        }
    });
    new_folder.on_save(|name| create_from_sidebar(name.to_string()));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn choice(id: &str, name: &str, count: i64, holds: bool) -> Choice {
        Choice { id: id.into(), name: name.into(), count, holds }
    }

    #[test]
    fn the_filter_ignores_accents_case_and_extra_spaces_like_the_site() {
        let choices = vec![choice("a", "Reuniões com Escolas", 3, false), choice("b", "1:1s", 48, true)];
        assert_eq!(shown(&choices, "  reunioes   COM ").iter().map(|item| item.id.as_str()).collect::<Vec<_>>(), vec!["a"]);
        assert_eq!(shown(&choices, "").len(), 2);
        assert!(!can_create(&choices, "reuniões com escolas"));
        assert!(can_create(&choices, "Reuniões"));
        assert!(!can_create(&choices, "   "));
    }

    #[test]
    fn the_chip_reads_pasta_the_folder_or_the_first_folder_and_how_many_more() {
        assert_eq!(held_label(&[choice("a", "Ciclo 2026", 1, false)]), ("Pasta".to_string(), String::new(), false));
        assert_eq!(held_label(&[choice("a", "Ciclo 2026", 1, true)]).0, "Ciclo 2026");
        let many = held_label(&[choice("a", "Ciclo 2026", 1, true), choice("b", "Clientes", 1, false), choice("c", "1:1s", 1, true)]);
        assert_eq!(many, ("Ciclo 2026 +1".to_string(), "Ciclo 2026, 1:1s".to_string(), true));
    }

    #[test]
    fn holding_a_meeting_moves_the_count_only_when_the_meeting_exists() {
        let choices = vec![choice("a", "Ciclo 2026", 4, false)];
        assert_eq!(with_membership(&choices, "a", true, true)[0], choice("a", "Ciclo 2026", 5, true));
        assert_eq!(with_membership(&choices, "a", true, false)[0], choice("a", "Ciclo 2026", 4, true));
        assert_eq!(with_membership(&[choice("a", "x", 0, true)], "a", false, true)[0].count, 0);
    }

    #[test]
    fn a_new_name_is_trimmed_to_sixty_characters() {
        assert_eq!(clean_name("  Entrevistas   com  professores "), "Entrevistas com professores");
        assert_eq!(clean_name(&"a".repeat(80)).chars().count(), NAME_CHARS);
    }
}
