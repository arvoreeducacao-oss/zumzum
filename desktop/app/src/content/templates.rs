use super::{client, current, shared, spawn, text, with_pages};
use crate::{MainWindow, TeamRow, TemplateRow, TemplateSectionRow, TemplatesState};
use aveia_core::library::{ApiError, Template, TemplateDraft, TemplateFolder, TemplateSection};
use slint::{ComponentHandle, Model, ModelRc, SharedString, Timer, TimerMode, VecModel};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::time::Duration;

const SAVE_DELAY: Duration = Duration::from_millis(700);
const RETRY_DELAY: Duration = Duration::from_secs(5);
const MAX_SECTIONS: usize = 12;
const MAX_KEYWORDS: usize = 12;
const MAX_KEYWORD_CHARS: usize = 40;
const MAX_NAME_CHARS: usize = 80;
const MAX_CONTEXT_CHARS: usize = 4000;
const MAX_TITLE_CHARS: usize = 80;
const MAX_INSTRUCTION_CHARS: usize = 600;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Group {
    Mine,
    Team,
    Aveia,
}

impl Group {
    fn of(template: &Template) -> Group {
        if template.builtin {
            Group::Aveia
        } else if template.folder_id.is_some() {
            Group::Team
        } else {
            Group::Mine
        }
    }

    fn header(self) -> &'static str {
        match self {
            Group::Mine => "MEUS MODELOS",
            Group::Team => "DO TIME",
            Group::Aveia => "DO ZUMZUM",
        }
    }
}

fn hint(template: &Template) -> String {
    match Group::of(template) {
        Group::Aveia if template.is_default => "padrão".to_string(),
        Group::Aveia => String::new(),
        Group::Team => template.folder_name.clone().unwrap_or_default(),
        Group::Mine => match template.meeting_count {
            0 => String::new(),
            1 => "1 reunião".to_string(),
            count => format!("{count} reuniões"),
        },
    }
}

pub fn listed(templates: &[Template], filter: &str) -> Vec<Template> {
    let wanted = text::fold(filter);
    let mut found: Vec<Template> = templates.iter().filter(|template| wanted.is_empty() || text::fold(&template.name).contains(&wanted)).cloned().collect();
    found.sort_by_key(Group::of);
    found
}

pub fn rows(templates: &[Template]) -> Vec<TemplateRow> {
    let headers = text::headers(templates, |template| Group::of(template).header().to_string(), |template| Group::of(template).header().to_string());
    templates
        .iter()
        .zip(headers)
        .map(|(template, header)| TemplateRow { header: shared(header), id: shared(&template.id), name: shared(&template.name), hint: shared(hint(template)) })
        .collect()
}

pub fn draft_of(template: &Template) -> TemplateDraft {
    TemplateDraft {
        name: template.name.clone(),
        context: template.context.clone(),
        sections: template.sections.clone(),
        title_keywords: template.title_keywords.clone(),
        folder_id: template.folder_id.clone(),
        thermometer: template.thermometer,
    }
}

pub fn blank() -> TemplateDraft {
    TemplateDraft { sections: vec![TemplateSection::default()], ..TemplateDraft::default() }
}

pub fn copy_of(draft: &TemplateDraft) -> TemplateDraft {
    TemplateDraft {
        name: format!("{} (cópia)", draft.name.trim()).chars().take(MAX_NAME_CHARS).collect(),
        title_keywords: Vec::new(),
        folder_id: None,
        ..draft.clone()
    }
}

pub fn problem(draft: &TemplateDraft) -> Option<&'static str> {
    if draft.name.trim().is_empty() {
        Some("needs-name")
    } else if draft.sections.iter().all(|section| section.title.trim().is_empty()) {
        Some("needs-section")
    } else {
        None
    }
}

pub fn keyword(raw: &str) -> Option<String> {
    let word: String = raw.trim().to_lowercase().chars().take(MAX_KEYWORD_CHARS).collect();
    (!word.is_empty()).then_some(word)
}

fn cut(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
}

pub fn clamped(draft: &TemplateDraft) -> TemplateDraft {
    TemplateDraft {
        name: cut(&draft.name, MAX_NAME_CHARS),
        context: cut(&draft.context, MAX_CONTEXT_CHARS),
        sections: draft
            .sections
            .iter()
            .take(MAX_SECTIONS)
            .map(|section| TemplateSection { title: cut(&section.title, MAX_TITLE_CHARS), instruction: cut(&section.instruction, MAX_INSTRUCTION_CHARS) })
            .collect(),
        ..draft.clone()
    }
}

pub fn retryable(error: &anyhow::Error, creating: bool) -> bool {
    match error.downcast_ref::<ApiError>() {
        Some(api) if api.status == 408 || api.status == 429 => true,
        _ if creating => false,
        Some(api) => !(400..500).contains(&api.status),
        None => true,
    }
}

fn missing_instructions(from_granola: bool, draft: &TemplateDraft) -> bool {
    from_granola && draft.sections.iter().any(|section| section.instruction.trim().is_empty())
}

fn stored(id: &str, draft: &TemplateDraft, folders: &[TemplateFolder], previous: Option<&Template>) -> Template {
    let base = previous.cloned().unwrap_or_else(|| Template { editable: true, ..Template::default() });
    Template {
        id: id.to_string(),
        name: draft.name.trim().to_string(),
        context: draft.context.trim().to_string(),
        sections: draft
            .sections
            .iter()
            .filter(|section| !section.title.trim().is_empty())
            .map(|section| TemplateSection { title: section.title.trim().to_string(), instruction: section.instruction.trim().to_string() })
            .collect(),
        title_keywords: draft.title_keywords.clone(),
        folder_name: draft.folder_id.as_ref().and_then(|folder| folders.iter().find(|known| &known.id == folder)).map(|folder| folder.name.clone()),
        folder_id: draft.folder_id.clone(),
        thermometer: draft.thermometer,
        ..base
    }
}

struct Session {
    template_id: Option<String>,
    editable: bool,
    builtin: bool,
    from_granola: bool,
    saved: Option<TemplateDraft>,
    wanted: TemplateDraft,
    in_flight: bool,
}

impl Session {
    fn of(template: &Template) -> Session {
        let draft = draft_of(template);
        Session { template_id: Some(template.id.clone()), editable: template.editable, builtin: template.builtin, from_granola: template.from_granola, saved: Some(draft.clone()), wanted: draft, in_flight: false }
    }

    fn fresh(draft: TemplateDraft) -> Session {
        Session { template_id: None, editable: true, builtin: false, from_granola: false, saved: None, wanted: draft, in_flight: false }
    }

    fn pending(&self) -> bool {
        self.editable && !self.in_flight && problem(&self.wanted).is_none() && self.saved.as_ref() != Some(&self.wanted)
    }
}

#[derive(Default)]
struct Editor {
    templates: Vec<Template>,
    folders: Vec<TemplateFolder>,
    sessions: HashMap<u64, Session>,
    current: Option<u64>,
    next_key: u64,
}

impl Editor {
    fn add(&mut self, session: Session) -> u64 {
        self.next_key += 1;
        self.sessions.insert(self.next_key, session);
        self.next_key
    }

    fn session_for(&mut self, id: &str) -> Option<u64> {
        if let Some((key, _)) = self.sessions.iter().find(|(_, session)| session.template_id.as_deref() == Some(id)) {
            return Some(*key);
        }
        let template = self.templates.iter().find(|template| template.id == id)?.clone();
        Some(self.add(Session::of(&template)))
    }

    fn current_id(&self) -> Option<String> {
        self.current.and_then(|key| self.sessions.get(&key)).and_then(|session| session.template_id.clone())
    }
}

thread_local! {
    static EDITOR: RefCell<Editor> = RefCell::new(Editor::default());
    static SECTIONS: Rc<VecModel<TemplateSectionRow>> = Rc::new(VecModel::default());
    static KEYWORDS: Rc<VecModel<SharedString>> = Rc::new(VecModel::default());
    static DEBOUNCE: Timer = Timer::default();
    static RETRIES: RefCell<HashMap<u64, Timer>> = RefCell::new(HashMap::new());
}

fn sections() -> Rc<VecModel<TemplateSectionRow>> {
    SECTIONS.with(Rc::clone)
}

fn keywords() -> Rc<VecModel<SharedString>> {
    KEYWORDS.with(Rc::clone)
}

fn read_draft(state: &TemplatesState) -> TemplateDraft {
    let folder = state.get_folder_id().to_string();
    TemplateDraft {
        name: state.get_name().to_string(),
        context: state.get_context().to_string(),
        sections: sections().iter().map(|row| TemplateSection { title: row.title.to_string(), instruction: row.instruction.to_string() }).collect(),
        title_keywords: keywords().iter().map(|word| word.to_string()).collect(),
        folder_id: (!folder.is_empty()).then_some(folder),
        thermometer: state.get_thermometer(),
    }
}

fn write_back(state: &TemplatesState, typed: &TemplateDraft, draft: &TemplateDraft) {
    if typed.name != draft.name {
        state.set_name(shared(&draft.name));
    }
    if typed.context != draft.context {
        state.set_context(shared(&draft.context));
    }
    let rows = sections();
    for (index, (before, after)) in typed.sections.iter().zip(&draft.sections).enumerate() {
        if before != after {
            rows.set_row_data(index, TemplateSectionRow { title: shared(&after.title), instruction: shared(&after.instruction) });
        }
    }
}

fn folder_name(folders: &[TemplateFolder], id: Option<&str>) -> String {
    id.and_then(|id| folders.iter().find(|folder| folder.id == id)).map(|folder| folder.name.clone()).unwrap_or_default()
}

fn render_rows(window: &MainWindow) {
    let state = window.global::<TemplatesState>();
    let found = EDITOR.with(|editor| listed(&editor.borrow().templates, &state.get_filter()));
    state.set_rows(ModelRc::new(VecModel::from(rows(&found))));
}

fn display(window: &MainWindow) {
    let state = window.global::<TemplatesState>();
    let shown = EDITOR.with(|editor| {
        let editor = editor.borrow();
        let session = editor.current.and_then(|key| editor.sessions.get(&key))?;
        Some((session.template_id.clone(), session.editable, session.builtin, session.from_granola, session.wanted.clone(), folder_name(&editor.folders, session.wanted.folder_id.as_deref()), session.in_flight))
    });
    state.set_focus_section(-1);
    state.set_action_error(SharedString::new());
    let Some((id, editable, builtin, from_granola, draft, team, saving)) = shown else {
        state.set_shown(false);
        state.set_current_id(SharedString::new());
        state.set_creating(false);
        return;
    };
    state.set_shown(true);
    state.set_creating(id.is_none());
    state.set_current_id(shared(id.unwrap_or_default()));
    state.set_editable(editable);
    state.set_builtin(builtin);
    state.set_from_granola(from_granola);
    state.set_name(shared(&draft.name));
    state.set_context(shared(&draft.context));
    state.set_thermometer(draft.thermometer);
    state.set_folder_id(shared(draft.folder_id.clone().unwrap_or_default()));
    state.set_folder_name(shared(team));
    state.set_missing_instructions(missing_instructions(from_granola, &draft));
    state.set_save_state(if saving { shared("saving") } else { SharedString::new() });
    sections().set_vec(draft.sections.iter().map(|section| TemplateSectionRow { title: shared(&section.title), instruction: shared(&section.instruction) }).collect::<Vec<_>>());
    keywords().set_vec(draft.title_keywords.iter().map(shared).collect::<Vec<_>>());
}

fn changed(window: &MainWindow) {
    let state = window.global::<TemplatesState>();
    let typed = read_draft(&state);
    let draft = clamped(&typed);
    if draft != typed {
        write_back(&state, &typed, &draft);
    }
    let from_granola = EDITOR.with(|editor| {
        let mut editor = editor.borrow_mut();
        let key = editor.current?;
        let session = editor.sessions.get_mut(&key)?;
        session.wanted = draft.clone();
        Some(session.from_granola)
    });
    let Some(from_granola) = from_granola else { return };
    state.set_missing_instructions(missing_instructions(from_granola, &draft));
    match problem(&draft) {
        Some(reason) => state.set_save_state(shared(reason)),
        None if state.get_save_state().starts_with("needs-") => state.set_save_state(SharedString::new()),
        None => {}
    }
    DEBOUNCE.with(|timer| {
        timer.start(TimerMode::SingleShot, SAVE_DELAY, || {
            if let Some(key) = EDITOR.with(|editor| editor.borrow().current) {
                push(key);
            }
        })
    });
}

fn flush() {
    DEBOUNCE.with(Timer::stop);
    if let Some(key) = EDITOR.with(|editor| editor.borrow().current) {
        push(key);
    }
}

fn show_state(key: u64, value: &str) {
    if let Some((_, window)) = current() {
        if EDITOR.with(|editor| editor.borrow().current) == Some(key) {
            window.global::<TemplatesState>().set_save_state(shared(value));
        }
    }
}

fn push(key: u64) {
    let request = EDITOR.with(|editor| {
        let mut editor = editor.borrow_mut();
        let session = editor.sessions.get_mut(&key)?;
        if !session.pending() {
            return None;
        }
        session.in_flight = true;
        Some((session.template_id.clone(), session.wanted.clone()))
    });
    let Some((id, draft)) = request else { return };
    RETRIES.with(|retries| retries.borrow_mut().remove(&key));
    show_state(key, "saving");
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => {
                let result = match &id {
                    Some(id) => client.update_template(id, &draft).await.map(|()| id.clone()),
                    None => client.create_template(&draft).await,
                };
                result.map_err(|error| (error.to_string(), retryable(&error, id.is_none())))
            }
            Err(error) => Err((error, false)),
        };
        with_pages(move |_, window| landed(window, key, draft, outcome));
    });
}

fn landed(window: &MainWindow, key: u64, draft: TemplateDraft, outcome: Result<String, (String, bool)>) {
    let is_current = EDITOR.with(|editor| editor.borrow().current) == Some(key);
    let result = EDITOR.with(|editor| {
        let mut editor = editor.borrow_mut();
        let folders = editor.folders.clone();
        let session = editor.sessions.get_mut(&key)?;
        session.in_flight = false;
        Some(match outcome {
            Ok(id) => {
                let created = session.template_id.is_none();
                session.template_id = Some(id.clone());
                session.saved = Some(draft.clone());
                let again = session.pending();
                let position = editor.templates.iter().position(|template| template.id == id);
                let previous = position.map(|index| editor.templates[index].clone());
                let template = stored(&id, &draft, &folders, previous.as_ref());
                match position {
                    Some(index) => editor.templates[index] = template,
                    None => editor.templates.push(template),
                }
                Ok((id, created, again))
            }
            Err((message, retry)) => Err((message, retry)),
        })
    });
    match result {
        Some(Ok((id, created, again))) => {
            if is_current {
                let state = window.global::<TemplatesState>();
                if created {
                    state.set_creating(false);
                    state.set_current_id(shared(&id));
                }
                state.set_save_state(shared(if again { "saving" } else { "saved" }));
            }
            render_rows(window);
            if again {
                push(key);
            }
        }
        Some(Err((message, retry))) => {
            log::warn!("template save failed: {message}");
            show_state(key, "failed");
            if retry {
                let timer = Timer::default();
                timer.start(TimerMode::SingleShot, RETRY_DELAY, move || push(key));
                RETRIES.with(|retries| retries.borrow_mut().insert(key, timer));
            }
        }
        None => {}
    }
}

fn select(window: &MainWindow, key: Option<u64>) {
    EDITOR.with(|editor| {
        let mut editor = editor.borrow_mut();
        if let Some(previous) = editor.current.filter(|previous| Some(*previous) != key) {
            let abandoned = editor.sessions.get(&previous).is_some_and(|session| session.template_id.is_none() && !session.in_flight && problem(&session.wanted).is_some());
            if abandoned {
                editor.sessions.remove(&previous);
            }
        }
        editor.current = key;
    });
    display(window);
}

fn pick(window: &MainWindow, id: &str) {
    if EDITOR.with(|editor| editor.borrow().current_id()).as_deref() == Some(id) {
        return;
    }
    flush();
    let key = EDITOR.with(|editor| editor.borrow_mut().session_for(id));
    if key.is_some() {
        select(window, key);
    }
}

fn first_listed(window: &MainWindow) -> Option<String> {
    let state = window.global::<TemplatesState>();
    let rows = state.get_rows();
    let first = rows.row_data(0).map(|row| row.id.to_string());
    first
}

fn loaded(window: &MainWindow, wanted: &str) {
    flush();
    let state = window.global::<TemplatesState>();
    let teams = EDITOR.with(|editor| editor.borrow().folders.iter().map(|folder| TeamRow { id: shared(&folder.id), name: shared(&folder.name) }).collect::<Vec<_>>());
    state.set_teams(ModelRc::new(VecModel::from(teams)));
    render_rows(window);
    let first = first_listed(window);
    let key = EDITOR.with(|editor| {
        let mut editor = editor.borrow_mut();
        let current_id = editor.current_id();
        editor.sessions.retain(|_, session| session.in_flight || session.pending());
        if editor.current.is_some_and(|key| !editor.sessions.contains_key(&key)) {
            editor.current = current_id.and_then(|id| editor.session_for(&id));
        }
        let asked = (!wanted.is_empty()).then(|| editor.session_for(wanted)).flatten();
        asked.or(editor.current).or_else(|| first.and_then(|id| editor.session_for(&id)))
    });
    select(window, key);
}

pub fn open(wanted: &str) {
    let Some((_, window)) = current() else { return };
    let state = window.global::<TemplatesState>();
    state.set_focus_section(-1);
    state.set_confirming_delete(false);
    state.set_action_error(SharedString::new());
    state.set_message(SharedString::new());
    state.set_open(true);
    state.set_loading(true);
    let wanted = wanted.to_string();
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.templates().await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |_, window| {
            let state = window.global::<TemplatesState>();
            state.set_loading(false);
            match outcome {
                Ok(found) => {
                    EDITOR.with(|editor| {
                        let mut editor = editor.borrow_mut();
                        editor.templates = found.templates;
                        editor.folders = found.folders;
                    });
                    loaded(&window, &wanted);
                }
                Err(error) => state.set_message(shared(format!("Não consegui ler os modelos: {error}"))),
            }
        });
    });
}

fn close(window: &MainWindow) {
    flush();
    let state = window.global::<TemplatesState>();
    state.set_confirming_delete(false);
    state.set_open(false);
}

fn create(window: &MainWindow) {
    flush();
    let key = EDITOR.with(|editor| editor.borrow_mut().add(Session::fresh(blank())));
    select(window, Some(key));
}

fn add_keyword(window: &MainWindow, raw: &str) {
    let Some(word) = keyword(raw) else { return };
    let words = keywords();
    if words.row_count() >= MAX_KEYWORDS || words.iter().any(|known| known.as_str() == word) {
        return;
    }
    words.push(shared(word));
    changed(window);
}

fn remove_keyword(window: &MainWindow, index: usize) {
    let words = keywords();
    if index < words.row_count() {
        words.remove(index);
        changed(window);
    }
}

fn pick_folder(window: &MainWindow, id: &str) {
    let state = window.global::<TemplatesState>();
    let name = EDITOR.with(|editor| folder_name(&editor.borrow().folders, (!id.is_empty()).then_some(id)));
    state.set_folder_id(shared(id));
    state.set_folder_name(shared(name));
    changed(window);
}

fn add_section(window: &MainWindow) {
    let rows = sections();
    if rows.row_count() >= MAX_SECTIONS {
        return;
    }
    window.global::<TemplatesState>().set_focus_section(rows.row_count() as i32);
    rows.push(TemplateSectionRow::default());
    changed(window);
}

fn remove_section(window: &MainWindow, index: usize) {
    let rows = sections();
    if index < rows.row_count() {
        rows.remove(index);
        changed(window);
    }
}

pub fn moved<T: Clone>(items: &[T], from: usize, to: usize) -> Vec<T> {
    let mut reordered = items.to_vec();
    if from < reordered.len() && to < reordered.len() {
        let item = reordered.remove(from);
        reordered.insert(to, item);
    }
    reordered
}

fn move_section(window: &MainWindow, from: usize, to: usize) {
    let rows = sections();
    let count = rows.row_count();
    if from == to || from >= count || to >= count {
        return;
    }
    let current: Vec<TemplateSectionRow> = rows.iter().collect();
    for (index, row) in moved(&current, from, to).into_iter().enumerate() {
        if current[index] != row {
            rows.set_row_data(index, row);
        }
    }
    let state = window.global::<TemplatesState>();
    state.set_grip_section(to as i32);
    state.set_grip_request(state.get_grip_request() + 1);
    changed(window);
}

fn duplicate(window: &MainWindow) {
    flush();
    let Some(draft) = EDITOR.with(|editor| {
        let editor = editor.borrow();
        editor.current.and_then(|key| editor.sessions.get(&key)).map(|session| copy_of(&session.wanted))
    }) else {
        return;
    };
    let state = window.global::<TemplatesState>();
    state.set_busy(true);
    state.set_action_error(SharedString::new());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.create_template(&draft).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |_, window| {
            let state = window.global::<TemplatesState>();
            state.set_busy(false);
            match outcome {
                Ok(id) => {
                    let key = EDITOR.with(|editor| {
                        let mut editor = editor.borrow_mut();
                        let template = stored(&id, &draft, &editor.folders, None);
                        editor.templates.push(template.clone());
                        editor.add(Session::of(&template))
                    });
                    render_rows(&window);
                    select(&window, Some(key));
                }
                Err(error) => state.set_action_error(shared(format!("Não consegui duplicar: {error}"))),
            }
        });
    });
}

fn current_editable() -> bool {
    EDITOR.with(|editor| {
        let editor = editor.borrow();
        editor.current.and_then(|key| editor.sessions.get(&key)).is_some_and(|session| session.editable)
    })
}

fn ask_delete(window: &MainWindow) {
    if !current_editable() {
        return;
    }
    let state = window.global::<TemplatesState>();
    state.set_action_error(SharedString::new());
    state.set_confirming_delete(true);
}

fn forget(window: &MainWindow, key: u64, id: Option<&str>) {
    EDITOR.with(|editor| {
        let mut editor = editor.borrow_mut();
        editor.sessions.remove(&key);
        if let Some(id) = id {
            editor.templates.retain(|template| template.id != id);
        }
        if editor.current == Some(key) {
            editor.current = None;
        }
    });
    RETRIES.with(|retries| retries.borrow_mut().remove(&key));
    let state = window.global::<TemplatesState>();
    state.set_confirming_delete(false);
    render_rows(window);
    match first_listed(window) {
        Some(first) => pick(window, &first),
        None => select(window, None),
    }
}

fn confirm_delete(window: &MainWindow) {
    if !current_editable() {
        window.global::<TemplatesState>().set_confirming_delete(false);
        return;
    }
    DEBOUNCE.with(Timer::stop);
    let Some((key, id)) = EDITOR.with(|editor| {
        let editor = editor.borrow();
        let key = editor.current?;
        Some((key, editor.sessions.get(&key)?.template_id.clone()))
    }) else {
        return;
    };
    let Some(id) = id else {
        forget(window, key, None);
        return;
    };
    let state = window.global::<TemplatesState>();
    state.set_busy(true);
    state.set_action_error(SharedString::new());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.delete_template(&id).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |_, window| {
            let state = window.global::<TemplatesState>();
            state.set_busy(false);
            match outcome {
                Ok(()) => forget(&window, key, Some(&id)),
                Err(error) => state.set_action_error(shared(format!("Não consegui excluir: {error}"))),
            }
        });
    });
}

fn on_window(action: impl Fn(&MainWindow) + 'static) -> impl Fn() + 'static {
    move || {
        if let Some((_, window)) = current() {
            action(&window);
        }
    }
}

pub fn wire(window: &MainWindow) {
    let state = window.global::<TemplatesState>();
    state.set_sections(ModelRc::from(sections()));
    state.set_keywords(ModelRc::from(keywords()));
    state.on_refresh(|| {
        let wanted = current().map(|(_, window)| window.global::<TemplatesState>().get_current_id().to_string()).unwrap_or_default();
        open(&wanted);
    });
    state.on_close(on_window(close));
    state.on_create(on_window(create));
    state.on_changed(on_window(changed));
    state.on_duplicate(on_window(duplicate));
    state.on_ask_delete(on_window(ask_delete));
    state.on_cancel_delete(on_window(|window| window.global::<TemplatesState>().set_confirming_delete(false)));
    state.on_confirm_delete(on_window(confirm_delete));
    state.on_add_section(on_window(add_section));
    state.on_filter_edited(|_| {
        if let Some((_, window)) = current() {
            render_rows(&window);
        }
    });
    state.on_pick(|id| {
        if let Some((_, window)) = current() {
            pick(&window, &id);
        }
    });
    state.on_add_keyword(|raw| {
        if let Some((_, window)) = current() {
            add_keyword(&window, &raw);
        }
    });
    state.on_remove_keyword(|index| {
        if let Some((_, window)) = current() {
            remove_keyword(&window, index.max(0) as usize);
        }
    });
    state.on_pick_folder(|id| {
        if let Some((_, window)) = current() {
            pick_folder(&window, &id);
        }
    });
    state.on_remove_section(|index| {
        if let Some((_, window)) = current() {
            remove_section(&window, index.max(0) as usize);
        }
    });
    state.on_move_section(|from, to| {
        if let Some((_, window)) = current() {
            move_section(&window, from.max(0) as usize, to.max(0) as usize);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn templates() -> Vec<Template> {
        serde_json::from_str(r#"[
            {"id":"a","name":"Geral","builtin":true,"isDefault":true},
            {"id":"b","name":"Conversa com parceiro","builtin":true,"thermometer":true},
            {"id":"c","name":"1:1","folderId":"f1","folderName":"Produto"},
            {"id":"d","name":"Retro","meetingCount":3,"editable":true},
            {"id":"e","name":"Checkpoint","meetingCount":1,"editable":true},
            {"id":"f","name":"Rascunho","editable":true}
        ]"#)
        .unwrap()
    }

    #[test]
    fn templates_are_grouped_as_mine_then_the_team_then_the_aveia() {
        let found = rows(&listed(&templates(), ""));
        assert_eq!(found.iter().map(|row| row.id.to_string()).collect::<Vec<_>>(), vec!["d", "e", "f", "c", "a", "b"]);
        assert_eq!(found.iter().map(|row| row.header.to_string()).collect::<Vec<_>>(), vec!["MEUS MODELOS", "", "", "DO TIME", "DO ZUMZUM", ""]);
        assert_eq!(found.iter().map(|row| row.hint.to_string()).collect::<Vec<_>>(), vec!["3 reuniões", "1 reunião", "", "Produto", "padrão", ""]);
    }

    #[test]
    fn the_search_ignores_case_and_accents() {
        let mut list = templates();
        list.push(serde_json::from_str(r#"{"id":"g","name":"Reunião de vendas","editable":true}"#).unwrap());
        let found = rows(&listed(&list, "REUNIAO"));
        assert_eq!(found.iter().map(|row| (row.id.to_string(), row.header.to_string())).collect::<Vec<_>>(), vec![("g".to_string(), "MEUS MODELOS".to_string())]);
        assert!(listed(&list, "nada disso").is_empty());
    }

    #[test]
    fn a_draft_says_what_is_missing_before_it_can_be_saved() {
        assert_eq!(problem(&blank()), Some("needs-name"));
        let named = TemplateDraft { name: "Retro".to_string(), ..blank() };
        assert_eq!(problem(&named), Some("needs-section"));
        let ready = TemplateDraft { sections: vec![TemplateSection { title: "Combinados".to_string(), instruction: String::new() }], ..named };
        assert_eq!(problem(&ready), None);
    }

    #[test]
    fn a_copy_keeps_the_sections_but_not_the_words_or_the_team() {
        let draft = TemplateDraft {
            name: "x".repeat(79),
            context: "Contexto".to_string(),
            sections: vec![TemplateSection { title: "Resumo".to_string(), instruction: "curto".to_string() }],
            title_keywords: vec!["retro".to_string()],
            folder_id: Some("f1".to_string()),
            thermometer: true,
        };
        let copy = copy_of(&draft);
        assert_eq!(copy.name.chars().count(), 80);
        assert!(copy.name.starts_with(&"x".repeat(79)));
        assert_eq!(copy_of(&TemplateDraft { name: "Retro".to_string(), ..draft.clone() }).name, "Retro (cópia)");
        assert!(copy.title_keywords.is_empty());
        assert_eq!(copy.folder_id, None);
        assert_eq!((copy.sections, copy.context, copy.thermometer), (draft.sections, draft.context, draft.thermometer));
    }

    #[test]
    fn a_title_word_is_trimmed_lowercased_and_cut() {
        assert_eq!(keyword("  Checkpoint "), Some("checkpoint".to_string()));
        assert_eq!(keyword("   "), None);
        assert_eq!(keyword(&"a".repeat(50)).map(|word| word.len()), Some(40));
    }

    #[test]
    fn only_errors_that_can_pass_are_tried_again() {
        let api = |status| anyhow::Error::new(ApiError { status, code: String::new(), message: String::new() });
        assert!(!retryable(&api(400), false));
        assert!(!retryable(&api(403), false));
        assert!(retryable(&api(408), false));
        assert!(retryable(&api(429), false));
        assert!(retryable(&api(502), false));
        assert!(retryable(&anyhow::anyhow!("no network"), false));
    }

    #[test]
    fn a_new_template_is_only_tried_again_when_the_server_did_not_take_it() {
        let api = |status| anyhow::Error::new(ApiError { status, code: String::new(), message: String::new() });
        assert!(retryable(&api(408), true));
        assert!(retryable(&api(429), true));
        assert!(!retryable(&api(502), true));
        assert!(!retryable(&api(400), true));
        assert!(!retryable(&anyhow::anyhow!("no network"), true));
    }

    #[test]
    fn a_draft_keeps_to_the_limits_the_server_saves() {
        let draft = TemplateDraft {
            name: "n".repeat(90),
            context: "c".repeat(4100),
            sections: vec![TemplateSection { title: "t".repeat(85), instruction: "i".repeat(650) }; 13],
            ..TemplateDraft::default()
        };
        let kept = clamped(&draft);
        assert_eq!((kept.name.chars().count(), kept.context.chars().count(), kept.sections.len()), (80, 4000, 12));
        assert_eq!((kept.sections[0].title.chars().count(), kept.sections[0].instruction.chars().count()), (80, 600));
        let short = TemplateDraft { name: "Retro".to_string(), ..blank() };
        assert_eq!(clamped(&short), short);
    }

    #[test]
    fn a_section_moves_to_where_it_was_dropped() {
        assert_eq!(moved(&["a", "b", "c", "d"], 0, 2), vec!["b", "c", "a", "d"]);
        assert_eq!(moved(&["a", "b", "c", "d"], 3, 0), vec!["d", "a", "b", "c"]);
        assert_eq!(moved(&["a", "b"], 0, 5), vec!["a", "b"]);
    }

    #[test]
    fn a_granola_template_without_instructions_asks_for_them() {
        let draft = TemplateDraft { sections: vec![TemplateSection { title: "Resumo".to_string(), instruction: String::new() }], ..blank() };
        assert!(missing_instructions(true, &draft));
        assert!(!missing_instructions(false, &draft));
    }

    #[test]
    fn a_saved_draft_updates_the_listed_template() {
        let folders = vec![TemplateFolder { id: "f1".to_string(), name: "Produto".to_string() }];
        let draft = TemplateDraft {
            name: " Retro ".to_string(),
            sections: vec![TemplateSection { title: " Combinados ".to_string(), instruction: "o que ficou".to_string() }, TemplateSection::default()],
            folder_id: Some("f1".to_string()),
            ..TemplateDraft::default()
        };
        let template = stored("d", &draft, &folders, None);
        assert_eq!((template.name.as_str(), template.folder_name.as_deref(), template.sections.len(), template.editable), ("Retro", Some("Produto"), 1, true));
        assert_eq!(template.sections[0].title, "Combinados");
    }
}
