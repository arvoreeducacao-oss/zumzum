use super::sealed_note::{Opening, WaitingKey};
use super::{client, copy_text, shared, spawn, text, with_pages, Pages};
use crate::{AskTurn, ChoiceRow, FaceAvatar, MainWindow, NoteItem, NoteSection, NoteState, ParticipantRow, PeopleRow, PersonRow, ProgressRow, ShotRow, SpeakerRow, TaskRow, ThermoGroup, TranscriptRow, VoiceExcerptRow};
use aveia_core::library::{LiveLine, MeetingPatch, NoteParticipant, NotePage as NoteData, NoteScreenshot, PersonResult, ProgressStep, Share, SharedPerson, Speaker, SpeakerAssignment, SpeakerSaved, Task, Thermometer, VoiceDetails, VoiceInvitee};
use aveia_core::sharing;
use slint::{ComponentHandle, Model, ModelRc, Rgba8Pixel, SharedPixelBuffer, SharedString, VecModel};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

const POLL_EVERY: Duration = Duration::from_secs(3);
const KEY_POLL_EVERY: Duration = Duration::from_secs(15);
const COPIED_FOR: Duration = Duration::from_millis(2000);
const PEOPLE_MIN_CHARS: usize = 2;
const SHARE_SUGGESTIONS: usize = 6;
const PARTICIPANT_SUGGESTIONS: usize = 5;
const PARTICIPANT_SEARCH_DELAY: Duration = Duration::from_millis(250);
const THUMB_WIDTH: u32 = 336;
const THUMB_HEIGHT: u32 = 210;
const FULL_SIDE: u32 = 2200;
const FACE_LIMIT: usize = 4;
const RECIPE_SAVED: &str = "Receita salva, ela aparece quando você clica na caixa de pergunta";

struct Shot {
    thumb: SharedPixelBuffer<Rgba8Pixel>,
    bytes: Arc<Vec<u8>>,
}

type Downloaded = Vec<(String, SharedPixelBuffer<Rgba8Pixel>, Arc<Vec<u8>>)>;

fn current_step(progress: &[ProgressStep]) -> &str {
    progress.iter().find(|step| step.state == "now").map(|step| step.step.as_str()).unwrap_or("write-note")
}

fn progress_rows(progress: &[ProgressStep]) -> Vec<ProgressRow> {
    if progress.len() < 2 {
        return Vec::new();
    }
    progress.iter().map(|step| ProgressRow { label: shared(text::summary_step_label(&step.step)), state: shared(&step.state) }).collect()
}

fn show_progress(state: &NoteState, meeting: &str, progress: &[ProgressStep]) {
    let step = current_step(progress);
    let (title, detail) = text::summary_now(step);
    let retry = step == aveia_core::notes::TRANSCRIBE_RETRY_STEP;
    let why = if retry { super::retry_detail(meeting) } else { None };
    state.set_progress_retry(retry);
    state.set_progress_title(shared(title));
    state.set_progress_detail(shared(why.as_deref().unwrap_or(detail)));
    state.set_progress(ModelRc::new(VecModel::from(progress_rows(progress))));
}

const SUMMARIZING: &str = "summarizing";

const TASK_GROUPS: [(&str, &str, &str); 2] = [("explicit", "Pedidas na reunião", "Alguém pediu ou assumiu em voz alta."), ("inferred", "Inferidas", "O ZumZum deduziu da conversa. Confira antes de cobrar.")];

#[derive(Default)]
pub struct NotePage {
    id: RefCell<String>,
    data: RefCell<Option<NoteData>>,
    lines: RefCell<Vec<LiveLine>>,
    generation: RefCell<u64>,
    poll: RefCell<Option<(Duration, slint::Timer)>>,
    viewer: RefCell<String>,
    ask_generation: RefCell<u64>,
    search_generation: RefCell<u64>,
    share_search_generation: RefCell<u64>,
    shots: RefCell<HashMap<String, Shot>>,
    share_on_load: RefCell<bool>,
    participant_search_generation: RefCell<u64>,
}

fn show_thermometer(state: &NoteState, thermometer: Option<&Thermometer>) {
    let shown = thermometer.filter(|found| !text::thermometer_label(&found.level).is_empty());
    state.set_thermometer_level(shared(shown.map(|found| found.level.as_str()).unwrap_or_default()));
    state.set_thermometer_label(shared(shown.map(|found| text::thermometer_label(&found.level)).unwrap_or_default()));
    state.set_thermometer_reason(shared(shown.map(|found| found.reason.as_str()).unwrap_or_default()));
    let groups: Vec<ThermoGroup> = shown
        .map(|found| {
            text::thermometer_groups(found)
                .into_iter()
                .map(|(title, items)| ThermoGroup { title: shared(title), items: ModelRc::new(VecModel::from(items.iter().map(shared).collect::<Vec<_>>())) })
                .collect()
        })
        .unwrap_or_default();
    state.set_thermometer_groups(ModelRc::new(VecModel::from(groups)));
}

fn choice(id: &str, label: &str, hint: &str) -> ChoiceRow {
    ChoiceRow { id: shared(id), label: shared(label), hint: shared(hint) }
}

pub fn task_rows(tasks: &[Task], meeting: &str, grouped: bool) -> Vec<TaskRow> {
    let mut rows = Vec::new();
    for (kind, title, hint) in TASK_GROUPS {
        for (index, task) in tasks.iter().filter(|task| task.kind == kind || (kind == "explicit" && task.kind != "inferred")).enumerate() {
            rows.push(TaskRow {
                id: shared(&task.id),
                meeting_id: shared(meeting),
                text: text::styled(&task.text),
                plain: shared(text::plain_inline(&task.text)),
                owner: shared(task.owner.as_deref().unwrap_or_default()),
                kind: shared(&task.kind),
                mine: task.mine,
                done: task.done,
                busy: false,
                error: Default::default(),
                header: shared(if grouped && index == 0 { title } else { "" }),
                header_meta: Default::default(),
                group_hint: shared(if grouped && index == 0 { hint } else { "" }),
            });
        }
    }
    rows
}

fn millis_of(iso: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(iso).ok().map(|moment| moment.timestamp_millis())
}

fn shot_after(lines: &[LiveLine], at: &str) -> i64 {
    let Some(taken) = millis_of(at) else { return lines.len() as i64 - 1 };
    let mut after = -1;
    for (index, line) in lines.iter().enumerate() {
        match millis_of(&line.at) {
            Some(said) if said <= taken => after = index as i64,
            _ => break,
        }
    }
    after
}

fn resume_before(lines: &[LiveLine], resumed_at: &str) -> Option<usize> {
    let resumed = millis_of(resumed_at)?;
    Some(lines.iter().position(|line| millis_of(&line.at).is_some_and(|said| said >= resumed)).unwrap_or(lines.len()))
}

fn transcript_rows(lines: &[LiveLine], screenshots: &[NoteScreenshot], resumed_at: &[String]) -> Vec<TranscriptRow> {
    let placed: Vec<i64> = screenshots.iter().map(|shot| shot_after(lines, &shot.at)).collect();
    let shots_after = |after: i64| {
        placed.iter().enumerate().filter(move |(_, place)| **place == after).map(|(index, _)| TranscriptRow { key: shared(format!("print-{index}")), shot_index: index as i32, ..TranscriptRow::default() })
    };
    let mut resumes: Vec<(usize, i64, &String)> = resumed_at.iter().filter_map(|at| Some((resume_before(lines, at)?, millis_of(at)?, at))).collect();
    resumes.sort();
    let marks_before = |before: usize| {
        resumes.iter().filter(move |(place, _, _)| *place == before).map(|(_, at, iso)| TranscriptRow { key: shared(format!("resume-{at}")), text: shared(format!("Retomada às {}", text::clock_of(iso))), mark: true, shot_index: -1, ..TranscriptRow::default() })
    };
    let mut rows: Vec<TranscriptRow> = shots_after(-1).collect();
    for (index, line) in lines.iter().enumerate() {
        rows.extend(marks_before(index));
        rows.push(TranscriptRow { key: shared(&line.key), speaker: shared(text::speaker_label(line)), time: shared(text::clock_of(&line.at)), text: shared(&line.text), live: false, shot_index: -1, mark: false });
        rows.extend(shots_after(index as i64));
    }
    rows.extend(marks_before(lines.len()));
    rows
}

fn print_refs(text: &str) -> (String, Vec<String>) {
    let mut kept = String::with_capacity(text.len());
    let mut labels = Vec::new();
    let mut rest = text;
    while let Some(open) = rest.find("[P") {
        let tail = &rest[open + 2..];
        let digits: String = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
        let valid = (1..=3).contains(&digits.len()) && !digits.starts_with('0') && tail[digits.len()..].starts_with(']');
        if valid {
            kept.push_str(rest[..open].trim_end());
            labels.push(format!("P{digits}"));
            rest = &tail[digits.len() + 1..];
        } else {
            kept.push_str(&rest[..open + 2]);
            rest = tail;
        }
    }
    kept.push_str(rest);
    (kept, labels)
}

pub fn without_print_refs(text: &str) -> String {
    print_refs(text).0
}

fn picture_of(pages: &Pages, id: &str) -> slint::Image {
    pages.note.shots.borrow().get(id).map(|shot| slint::Image::from_rgba8(shot.thumb.clone())).unwrap_or_default()
}

fn shot_rows(pages: &Pages, screenshots: &[NoteScreenshot]) -> Vec<ShotRow> {
    screenshots
        .iter()
        .map(|shot| ShotRow {
            id: shared(&shot.id),
            picture: picture_of(pages, &shot.id),
            time: shared(text::clock_of(&shot.at)),
            app: shared(&shot.app),
            place: shared([shot.app.as_str(), shot.window.as_str()].iter().filter(|part| !part.is_empty()).copied().collect::<Vec<_>>().join(" · ")),
        })
        .collect()
}

fn show_lines(pages: &Pages, window: &MainWindow) {
    let (screenshots, resumed_at) = pages.note.data.borrow().as_ref().map(|data| (data.screenshots.clone(), data.meeting.resumed_at.clone())).unwrap_or_default();
    let rows = transcript_rows(&pages.note.lines.borrow(), &screenshots, &resumed_at);
    window.global::<NoteState>().set_lines(ModelRc::new(VecModel::from(rows)));
}

fn thumbnail(bytes: &[u8]) -> Option<SharedPixelBuffer<Rgba8Pixel>> {
    let picture = image::load_from_memory(bytes).ok()?.thumbnail(THUMB_WIDTH, THUMB_HEIGHT).into_rgba8();
    Some(SharedPixelBuffer::<Rgba8Pixel>::clone_from_slice(picture.as_raw(), picture.width(), picture.height()))
}

fn full_picture(bytes: &[u8]) -> Option<SharedPixelBuffer<Rgba8Pixel>> {
    let decoded = image::load_from_memory(bytes).ok()?;
    let picture = if decoded.width().max(decoded.height()) > FULL_SIDE { decoded.thumbnail(FULL_SIDE, FULL_SIDE) } else { decoded }.into_rgba8();
    Some(SharedPixelBuffer::<Rgba8Pixel>::clone_from_slice(picture.as_raw(), picture.width(), picture.height()))
}

async fn download_shots(client: &aveia_core::AveiaClient, meeting: &str, wanted: Vec<String>) -> Downloaded {
    let mut found = Vec::new();
    for id in wanted {
        let Ok(bytes) = client.screenshot(meeting, &id).await else { continue };
        let bytes = Arc::new(bytes);
        let source = bytes.clone();
        if let Ok(Some(thumb)) = tokio::task::spawn_blocking(move || thumbnail(&source)).await {
            found.push((id, thumb, bytes));
        }
    }
    found
}

fn show_shot(index: i32) {
    let Some((pages, window)) = super::current() else { return };
    let state = window.global::<NoteState>();
    let id = pages.note.data.borrow().as_ref().and_then(|data| data.screenshots.get(index.max(0) as usize).map(|shot| shot.id.clone()));
    let Some(id) = id else { return };
    let bytes = pages.note.shots.borrow().get(&id).map(|shot| shot.bytes.clone());
    state.set_open_loading(true);
    state.set_open_shot(index);
    let Some(bytes) = bytes else { return };
    spawn(async move {
        let picture = tokio::task::spawn_blocking(move || full_picture(&bytes)).await.ok().flatten();
        with_pages(move |_, window| {
            let state = window.global::<NoteState>();
            if state.get_open_shot() != index {
                return;
            }
            if let Some(picture) = picture {
                state.set_open_picture(slint::Image::from_rgba8(picture));
                state.set_open_loading(false);
            }
        });
    });
}

fn initial_of(name: &str) -> String {
    name.chars().next().map(|first| first.to_uppercase().to_string()).unwrap_or_default()
}

fn speaker_status(speaker: &Speaker) -> (&'static str, &'static str) {
    if speaker.confirmed {
        return ("Confirmado", "g");
    }
    if speaker.anonymous {
        return ("Sem nome", "w");
    }
    match speaker.origin.as_deref() {
        Some("recorder") => ("Quem gravou", ""),
        Some("meet") => ("Pelo Meet", ""),
        Some("calendar") => ("Pela agenda", ""),
        Some("ai") => ("Pela conversa", ""),
        _ => ("Sem confirmar", ""),
    }
}

fn speaker_detail(speaker: &Speaker, can_edit: bool, organization: &str) -> String {
    if let Some(email) = speaker.email.as_deref().filter(|email| !email.is_empty()) {
        return email.to_string();
    }
    if speaker.user_id.is_some() {
        return format!("Pessoa da {organization}");
    }
    if speaker.anonymous {
        return "O ZumZum não descobriu quem é.".to_string();
    }
    if can_edit { "Sem e-mail".to_string() } else { String::new() }
}

fn voice_detail(speaker: &Speaker, owns_meeting: bool) -> Option<(String, &'static str)> {
    let known = speaker.email.as_deref().is_some_and(|email| !email.is_empty()) || speaker.user_id.is_some();
    if !speaker.anonymous || known {
        return None;
    }
    let voice = speaker.voice.as_ref()?;
    let from_call = voice.source == "call";
    let origin = if from_call {
        "Da chamada"
    } else if owns_meeting {
        "Do seu microfone"
    } else {
        "Do microfone de quem gravou"
    };
    let detail = match voice.sample.as_deref().filter(|sample| !sample.is_empty()) {
        Some(sample) => format!("{origin} · “{sample}”"),
        None => origin.to_string(),
    };
    Some((detail, if from_call { "call" } else { "mic" }))
}

fn speaker_rows(speakers: &[Speaker], can_edit: bool, owns_meeting: bool, organization: &str) -> Vec<SpeakerRow> {
    speakers
        .iter()
        .map(|speaker| {
            let (status, tone) = speaker_status(speaker);
            let photo = speaker.avatar_url.clone().unwrap_or_default();
            let (detail, source) = voice_detail(speaker, owns_meeting).unwrap_or_else(|| (speaker_detail(speaker, can_edit, organization), ""));
            SpeakerRow {
                speaker: shared(&speaker.speaker),
                initials: shared(if speaker.anonymous { "?".to_string() } else { initial_of(&speaker.speaker) }),
                picture: crate::photos::picture(Some(photo.as_str())),
                photo: shared(photo),
                detail: shared(detail),
                status: shared(status),
                tone: shared(tone),
                anonymous: speaker.anonymous,
                source: shared(source),
                recorder: speaker.origin.as_deref() == Some("recorder"),
            }
        })
        .collect()
}

fn voice_window(voice: &VoiceDetails) -> String {
    let lines = crate::home::count_label(voice.line_count.max(0) as usize, "fala", "falas");
    let (Some(first), Some(last)) = (voice.first_at.as_deref(), voice.last_at.as_deref()) else {
        return lines;
    };
    let (first, last) = (text::clock_of(first), text::clock_of(last));
    if first == last {
        format!("{lines}, às {first}")
    } else {
        format!("{lines}, das {first} às {last}")
    }
}

fn excerpt_rows(voice: &VoiceDetails) -> Vec<VoiceExcerptRow> {
    voice
        .excerpts
        .iter()
        .map(|excerpt| {
            let before = excerpt.before.clone().unwrap_or_default();
            VoiceExcerptRow { key: shared(&excerpt.key), time: shared(text::clock_of(&excerpt.at)), before_speaker: shared(before.speaker), before_text: shared(before.text), text: shared(&excerpt.text) }
        })
        .collect()
}

fn invitee_rows(invitees: &[VoiceInvitee]) -> Vec<PeopleRow> {
    invitees
        .iter()
        .map(|invitee| {
            let photo = invitee.avatar_url.clone().unwrap_or_default();
            PeopleRow {
                user_id: shared(invitee.user_id.clone().unwrap_or_default()),
                name: shared(&invitee.name),
                email: shared(&invitee.email),
                initials: shared(initial_of(&invitee.name)),
                tone: Default::default(),
                picture: crate::photos::picture(Some(photo.as_str())),
                photo: shared(photo),
            }
        })
        .collect()
}

fn ordered_voices(voices: Vec<SpeakerRow>, source: Option<&str>) -> Vec<SpeakerRow> {
    let Some(source) = source else { return voices };
    let (recorder, others): (Vec<SpeakerRow>, Vec<SpeakerRow>) = voices.into_iter().partition(|voice| voice.recorder);
    if source == "call" {
        others.into_iter().chain(recorder).collect()
    } else {
        recorder.into_iter().chain(others).collect()
    }
}

fn invitee_assignment(from: String, invitee: &PeopleRow) -> SpeakerAssignment {
    if invitee.user_id.is_empty() {
        SpeakerAssignment { from, name: Some(invitee.name.to_string()), email: Some(invitee.email.to_string()), ..SpeakerAssignment::default() }
    } else {
        SpeakerAssignment { from, user_id: Some(invitee.user_id.to_string()), ..SpeakerAssignment::default() }
    }
}

fn people_rows(people: &[PersonResult]) -> Vec<PeopleRow> {
    people
        .iter()
        .map(|person| {
            let photo = person.avatar_url.clone().unwrap_or_default();
            PeopleRow {
                user_id: shared(&person.user_id),
                name: shared(&person.name),
                email: shared(&person.email),
                initials: shared(initial_of(&person.name)),
                tone: Default::default(),
                picture: crate::photos::picture(Some(photo.as_str())),
                photo: shared(photo),
            }
        })
        .collect()
}

fn share_rows<'a>(people: impl Iterator<Item = (&'a str, &'a str, Option<&'a str>)>) -> Vec<PeopleRow> {
    people
        .map(|(name, email, photo)| {
            let shown = if name.trim().is_empty() { email } else { name };
            PeopleRow {
                user_id: Default::default(),
                name: shared(name.trim()),
                email: shared(email),
                initials: shared(crate::home::initials(shown)),
                tone: shared(crate::home::tone_of(shown)),
                picture: crate::photos::picture(photo),
                photo: shared(photo.unwrap_or_default()),
            }
        })
        .collect()
}

fn shared_people_rows(people: &[SharedPerson]) -> (Vec<PeopleRow>, usize) {
    let locked = people.iter().filter(|person| !person.can_remove).count();
    let ordered = people.iter().filter(|person| !person.can_remove).chain(people.iter().filter(|person| person.can_remove));
    (share_rows(ordered.map(|person| (person.name.as_str(), person.email.as_str(), person.avatar_url.as_deref()))), locked)
}

fn share_description(data: &NoteData) -> String {
    if data.access.role == "owner" {
        "Vale para as notas e para a transcrição. Você troca quando quiser.".to_string()
    } else {
        format!("{} escolhe quem vê. Como você participou da chamada, também pode adicionar pessoas.", data.meeting.owner)
    }
}

fn suggestion_rows(found: &[PersonResult], chosen: &[PeopleRow]) -> Vec<PeopleRow> {
    let fresh = found.iter().filter(|person| !person.email.trim().is_empty() && !chosen.iter().any(|row| row.email.eq_ignore_ascii_case(&person.email))).take(SHARE_SUGGESTIONS);
    share_rows(fresh.map(|person| (person.name.as_str(), person.email.as_str(), person.avatar_url.as_deref())))
}

fn with_pictures<T: Clone + 'static>(model: ModelRc<T>, photo_of: impl Fn(&T) -> SharedString, picture_of: impl Fn(&mut T) -> &mut slint::Image) -> Option<ModelRc<T>> {
    let mut changed = false;
    let rows: Vec<T> = model
        .iter()
        .map(|mut row| {
            let photo = photo_of(&row);
            let picture = picture_of(&mut row);
            if !photo.is_empty() && picture.size().width == 0 {
                let fresh = crate::photos::picture(Some(photo.as_str()));
                if fresh.size().width > 0 {
                    *picture = fresh;
                    changed = true;
                }
            }
            row
        })
        .collect();
    changed.then(|| ModelRc::new(VecModel::from(rows)))
}

fn refill_pictures(state: &NoteState) {
    if let Some(rows) = with_pictures(state.get_audience(), |row| row.photo.clone(), |row| &mut row.picture) {
        state.set_audience(rows);
    }
    if let Some(rows) = with_pictures(state.get_speakers(), |row| row.photo.clone(), |row| &mut row.picture) {
        state.set_speakers(rows);
    }
    if let Some(rows) = with_pictures(state.get_naming_voices(), |row| row.photo.clone(), |row| &mut row.picture) {
        state.set_naming_voices(rows);
    }
    if let Some(rows) = with_pictures(state.get_naming_people(), |row| row.photo.clone(), |row| &mut row.picture) {
        state.set_naming_people(rows);
    }
    if let Some(rows) = with_pictures(state.get_naming_invitees(), |row| row.photo.clone(), |row| &mut row.picture) {
        state.set_naming_invitees(rows);
    }
    if let Some(rows) = with_pictures(state.get_share_people(), |row| row.photo.clone(), |row| &mut row.picture) {
        state.set_share_people(rows);
    }
    if let Some(rows) = with_pictures(state.get_share_suggestions(), |row| row.photo.clone(), |row| &mut row.picture) {
        state.set_share_suggestions(rows);
    }
    if let Some(rows) = with_pictures(state.get_participant_suggestions(), |row| row.photo.clone(), |row| &mut row.picture) {
        state.set_participant_suggestions(rows);
    }
}

fn reset_share(note: &NotePage, state: &NoteState, data: &NoteData) {
    state.set_share_visibility(shared(if data.meeting.visibility.is_empty() { "private" } else { &data.meeting.visibility }));
    state.set_share_folder_index(data.meeting.folder_id.as_ref().and_then(|id| data.folders.iter().position(|folder| &folder.id == id)).unwrap_or(0) as i32);
    let (people, locked) = shared_people_rows(&data.share_people);
    state.set_share_locked(locked as i32);
    state.set_share_people(ModelRc::new(VecModel::from(people)));
    clear_share_search(note, state);
}

fn clear_share_search(note: &NotePage, state: &NoteState) {
    *note.share_search_generation.borrow_mut() += 1;
    state.set_share_query(Default::default());
    state.set_share_suggestions(ModelRc::new(VecModel::<PeopleRow>::default()));
    state.set_share_searched(false);
}

fn search_share_people(query: String) {
    let Some((pages, window)) = super::current() else { return };
    *pages.note.share_search_generation.borrow_mut() += 1;
    let generation = *pages.note.share_search_generation.borrow();
    let term = query.trim().to_string();
    if term.chars().count() < PEOPLE_MIN_CHARS {
        let state = window.global::<NoteState>();
        state.set_share_suggestions(ModelRc::new(VecModel::<PeopleRow>::default()));
        state.set_share_searched(false);
        return;
    }
    spawn(async move {
        let found = match client().await {
            Ok(client) => client.people(&term).await.unwrap_or_default(),
            Err(_) => Vec::new(),
        };
        with_pages(move |pages, window| {
            if *pages.note.share_search_generation.borrow() != generation {
                return;
            }
            let state = window.global::<NoteState>();
            let chosen: Vec<PeopleRow> = state.get_share_people().iter().collect();
            state.set_share_suggestions(ModelRc::new(VecModel::from(suggestion_rows(&found, &chosen))));
            state.set_share_searched(true);
        });
    });
}

pub fn looks_like_email(term: &str) -> bool {
    let Some((local, domain)) = term.split_once('@') else { return false };
    let clean = |part: &str| !part.is_empty() && !part.chars().any(|letter| letter.is_whitespace() || letter == '@');
    clean(local) && clean(domain) && domain.char_indices().any(|(index, letter)| letter == '.' && index > 0 && index + 1 < domain.len())
}

#[derive(Debug, Default, PartialEq)]
pub struct ParticipantSearch {
    pub suggestions: Vec<PeopleRow>,
    pub typed_email: String,
    pub note: String,
}

pub fn participant_search(query: &str, found: Option<&[PersonResult]>, listed: &[NoteParticipant]) -> ParticipantSearch {
    let term = query.trim();
    let listed: HashSet<String> = listed.iter().filter_map(|person| person.email.as_deref()).map(str::to_lowercase).collect();
    let fresh: Vec<&PersonResult> = found.unwrap_or(&[]).iter().filter(|person| !person.email.trim().is_empty() && !listed.contains(&person.email.to_lowercase())).take(PARTICIPANT_SUGGESTIONS).collect();
    let email_like = looks_like_email(term);
    let typed_email = if email_like && !listed.contains(&term.to_lowercase()) && !fresh.iter().any(|person| person.email.eq_ignore_ascii_case(term)) { term.to_string() } else { String::new() };
    let already = (email_like && listed.contains(&term.to_lowercase())) || found.is_some_and(|found| found.iter().any(|person| listed.contains(&person.email.to_lowercase())));
    let note = match found {
        Some(_) if fresh.is_empty() && typed_email.is_empty() && already => "Essa pessoa já está na lista.",
        Some(_) if fresh.is_empty() && typed_email.is_empty() => "Ninguém com esse nome no ZumZum. Escreva o e-mail para adicionar.",
        _ => "",
    };
    ParticipantSearch { suggestions: share_rows(fresh.iter().map(|person| (person.name.as_str(), person.email.as_str(), person.avatar_url.as_deref()))), typed_email, note: note.to_string() }
}

fn show_participant_search(state: &NoteState, search: ParticipantSearch) {
    state.set_participant_suggestions(ModelRc::new(VecModel::from(search.suggestions)));
    state.set_participant_typed_email(shared(search.typed_email));
    state.set_participant_note(shared(search.note));
}

fn clear_participant_search(note: &NotePage, state: &NoteState) {
    *note.participant_search_generation.borrow_mut() += 1;
    state.set_participant_query(Default::default());
    show_participant_search(state, ParticipantSearch::default());
}

fn listed_participants(pages: &Pages) -> Vec<NoteParticipant> {
    pages.note.data.borrow().as_ref().map(|data| data.participants.clone()).unwrap_or_default()
}

fn search_participants(query: String) {
    let Some((pages, window)) = super::current() else { return };
    let generation = {
        let mut current = pages.note.participant_search_generation.borrow_mut();
        *current += 1;
        *current
    };
    let state = window.global::<NoteState>();
    state.set_participant_error(Default::default());
    show_participant_search(&state, participant_search(&query, None, &listed_participants(&pages)));
    let term = query.trim().to_string();
    if term.chars().count() < PEOPLE_MIN_CHARS {
        return;
    }
    super::after(PARTICIPANT_SEARCH_DELAY, move || {
        let Some((pages, _)) = super::current() else { return };
        if *pages.note.participant_search_generation.borrow() != generation {
            return;
        }
        spawn(async move {
            let found = match client().await {
                Ok(client) => client.people(&term).await.map_err(|error| error.to_string()),
                Err(error) => Err(error),
            };
            with_pages(move |pages, window| {
                if *pages.note.participant_search_generation.borrow() != generation {
                    return;
                }
                let state = window.global::<NoteState>();
                let listed = listed_participants(pages);
                match found {
                    Ok(found) => show_participant_search(&state, participant_search(&term, Some(&found), &listed)),
                    Err(error) => {
                        show_participant_search(&state, participant_search(&term, None, &listed));
                        state.set_participant_error(shared(format!("Não consegui buscar pessoas agora: {error}")));
                    }
                }
            });
        });
    });
}

fn change_participants(clears_search: bool, work: impl FnOnce(aveia_core::AveiaClient, String) -> std::pin::Pin<Box<dyn std::future::Future<Output = anyhow::Result<()>> + Send>> + Send + 'static) {
    let Some(id) = current_id() else { return };
    let Some((_, window)) = super::current() else { return };
    let state = window.global::<NoteState>();
    if state.get_participant_busy() || !state.get_can_edit_participants() {
        return;
    }
    state.set_participant_busy(true);
    state.set_participant_error(Default::default());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => work(client, id).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<NoteState>();
            state.set_participant_busy(false);
            match outcome {
                Ok(()) => {
                    if clears_search {
                        clear_participant_search(&pages.note, &state);
                    }
                    refresh_now(pages);
                }
                Err(error) => state.set_participant_error(shared(error)),
            }
        });
    });
}

fn add_participant(email: String, name: String) {
    if email.trim().is_empty() {
        return;
    }
    change_participants(true, move |client, id| Box::pin(async move { client.add_participant(&id, email.trim(), name.trim()).await }));
}

fn remove_participant(email: String) {
    if email.trim().is_empty() {
        return;
    }
    change_participants(false, move |client, id| Box::pin(async move { client.remove_participant(&id, &email).await }));
}

fn add_share_person(index: i32) {
    let Some((pages, window)) = super::current() else { return };
    let state = window.global::<NoteState>();
    let Some(person) = usize::try_from(index).ok().and_then(|index| state.get_share_suggestions().row_data(index)) else { return };
    let mut chosen: Vec<PeopleRow> = state.get_share_people().iter().collect();
    if !chosen.iter().any(|row| row.email.eq_ignore_ascii_case(&person.email)) {
        chosen.push(person);
    }
    state.set_share_people(ModelRc::new(VecModel::from(chosen)));
    state.set_share_visibility(shared("people"));
    clear_share_search(&pages.note, &state);
}

fn remove_share_person(index: i32) {
    let Some((_, window)) = super::current() else { return };
    let state = window.global::<NoteState>();
    let Ok(index) = usize::try_from(index) else { return };
    if index < usize::try_from(state.get_share_locked()).unwrap_or(0) {
        return;
    }
    let chosen: Vec<PeopleRow> = state.get_share_people().iter().enumerate().filter(|(position, _)| *position != index).map(|(_, row)| row).collect();
    state.set_share_people(ModelRc::new(VecModel::from(chosen)));
}

fn show_speakers(window: &MainWindow, speakers: &[Speaker]) {
    let state = window.global::<NoteState>();
    let can_edit = state.get_can_name_speakers();
    state.set_unnamed_speakers(speakers.iter().filter(|speaker| speaker.anonymous && !speaker.confirmed).count() as i32);
    state.set_speakers(ModelRc::new(VecModel::from(speaker_rows(speakers, can_edit, state.get_owner(), &window.global::<crate::Organization>().get_name()))));
}

fn folder_hint(member_count: i64, is_public: bool) -> String {
    if is_public {
        "O time é público: toda a empresa lê e acha pela busca.".to_string()
    } else if member_count == 1 {
        "Aparece para a 1 pessoa do time e entra na busca dela.".to_string()
    } else {
        format!("Aparece para as {member_count} pessoas do time e entra na busca delas.")
    }
}

fn visible_people<T: Clone>(people: &[T], total: usize) -> (Vec<T>, usize) {
    if total <= FACE_LIMIT && people.len() <= FACE_LIMIT {
        return (people.iter().take(total).cloned().collect(), 0);
    }
    let shown: Vec<T> = people.iter().take(FACE_LIMIT - 1).cloned().collect();
    let rest = total.max(people.len()) - shown.len();
    (shown, rest)
}

fn face_of(person: &NoteParticipant) -> FaceAvatar {
    FaceAvatar { initials: shared(&person.initials), tone: shared(&person.tone), picture: crate::photos::picture(person.photo_url.as_deref()) }
}

fn faces(people: &[NoteParticipant], total: usize) -> (ModelRc<FaceAvatar>, i32) {
    let (shown, rest) = visible_people(people, total);
    (ModelRc::new(VecModel::from(shown.iter().map(face_of).collect::<Vec<_>>())), rest as i32)
}

pub(super) fn received_label(iso: &str) -> String {
    format!("recebeu a transcrição às {}", text::clock_of(iso))
}

pub(super) fn participant_models(people: &[NoteParticipant]) -> (ModelRc<ParticipantRow>, ModelRc<FaceAvatar>, i32) {
    let rows: Vec<ParticipantRow> = people
        .iter()
        .map(|person| ParticipantRow {
            name: shared(&person.name),
            initials: shared(&person.initials),
            tone: shared(&person.tone),
            picture: crate::photos::picture(person.photo_url.as_deref()),
            email: shared(person.email.as_deref().unwrap_or_default()),
            recorded: person.recorded,
            added: person.added,
            invited: person.invited,
            received: shared(&person.received_at.as_deref().map(received_label).unwrap_or_default()),
        })
        .collect();
    let (shown, rest) = faces(people, people.len());
    (ModelRc::new(VecModel::from(rows)), shown, rest)
}

fn show_participants(state: &NoteState, data: &NoteData) {
    let (rows, shown, rest) = participant_models(&data.participants);
    state.set_participants(rows);
    state.set_participant_faces(shown);
    state.set_participant_rest(rest);
    show_speaker_faces(state, data);
}

fn show_speaker_faces(state: &NoteState, data: &NoteData) {
    let spoke: Vec<NoteParticipant> = data.participants.iter().filter(|person| person.spoke).cloned().collect();
    let total = (state.get_speakers().row_count()).max(spoke.len());
    let (shown, rest) = faces(&spoke, total);
    state.set_speaker_faces(shown);
    state.set_speaker_rest(rest);
}

pub fn photos_arrived(window: &MainWindow) {
    let Some((pages, _)) = super::current() else { return };
    let state = window.global::<NoteState>();
    let data = pages.note.data.borrow();
    if let Some(data) = data.as_ref() {
        show_participants(&state, data);
    }
    refill_pictures(&state);
}

fn crumb(data: &NoteData) -> (String, &'static str, String) {
    let role = data.access.role.as_str();
    match (data.meeting.visibility.as_str(), data.meeting.folder_id.as_ref()) {
        ("folder", Some(folder)) if role == "owner" || role == "folder" => (data.meeting.folder_name.clone().unwrap_or_else(|| "Time".to_string()), "time", folder.clone()),
        _ if role == "owner" => ("Minhas notas".to_string(), "minhas", String::new()),
        _ => ("Compartilhadas comigo".to_string(), "compartilhadas", String::new()),
    }
}

fn shared_by(data: &NoteData) -> String {
    match data.access.role.as_str() {
        "folder" => format!("{} compartilhou com o time {}", data.meeting.owner, data.meeting.folder_name.clone().unwrap_or_default()).trim().to_string(),
        "link" => format!("{} compartilhou por link", data.meeting.owner),
        "people" => format!("{} compartilhou com você", data.meeting.owner),
        _ => String::new(),
    }
}

fn apply(pages: &Pages, window: &MainWindow, data: NoteData) {
    super::folders::note_loaded(pages, window, &data.meeting.id, &data.personal_folders);
    let state = window.global::<NoteState>();
    let owner = data.access.role == "owner";
    let viewer = text::first_name(&pages.note.viewer.borrow());
    state.set_loading(false);
    state.set_load_error(Default::default());
    state.set_id(shared(&data.meeting.id));
    let (crumb_label, crumb_page, crumb_arg) = crumb(&data);
    state.set_crumb_label(shared(crumb_label));
    state.set_crumb_page(shared(crumb_page));
    state.set_crumb_arg(shared(crumb_arg));
    let title_changed = pages.note.data.borrow().as_ref().map(|previous| previous.meeting.title != data.meeting.title).unwrap_or(true);
    if title_changed {
        state.set_title(shared(&data.meeting.title));
    }
    state.set_owner(owner);
    state.set_can_edit(data.access.can_edit);
    state.set_can_share((owner && data.access.can_edit) || data.access.can_share);
    state.set_can_edit_participants(data.can_edit_participants);
    state.set_in_trash(data.access.in_trash);
    state.set_can_continue(can_continue(&data));
    state.set_shared_by(shared(shared_by(&data)));
    state.set_started_label(shared(&data.meeting.started_label));
    show_participants(&state, &data);
    let audience: Vec<PersonRow> = data
        .audience
        .iter()
        .map(|person| {
            let photo = person.avatar_url.clone().unwrap_or_default();
            PersonRow { name: shared(&person.name), initials: shared(&person.initials), picture: crate::photos::picture(Some(photo.as_str())), photo: shared(photo) }
        })
        .collect();
    state.set_audience(ModelRc::new(VecModel::from(audience)));
    state.set_audience_extra(data.audience_extra as i32);
    state.set_state(shared(&data.meeting.state));
    state.set_ended_reason(shared(data.meeting.ended_reason.as_deref().unwrap_or_default()));
    show_progress(&state, &data.meeting.id, data.meeting.summary_progress.as_deref().unwrap_or_default());
    state.set_inactivity_minutes(data.inactivity_minutes.unwrap_or(0) as i32);
    let failure = data.meeting.summary_failure.clone().unwrap_or_default();
    state.set_failure_title(shared(if failure.title.is_empty() { "Não consegui montar o resumo." } else { &failure.title }));
    state.set_failure_detail(shared(&failure.detail));
    let sealed = data.meeting.sealed;
    state.set_sealed(sealed);
    state.set_failure_retry(data.access.can_edit && failure.kind != "no-speech" && !sealed);
    let generated = data.generated.clone();
    state.set_has_generated(generated.is_some());
    state.set_summary(shared(generated.as_ref().map(|found| found.summary.as_str()).unwrap_or_default()));
    show_thermometer(&state, generated.as_ref().and_then(|found| found.thermometer.as_ref()));
    let sections: Vec<NoteSection> = generated
        .as_ref()
        .map(|found| {
            found
                .sections
                .iter()
                .filter(|section| !section.items.is_empty())
                .map(|section| NoteSection {
                    title: shared(&section.title),
                    items: ModelRc::new(VecModel::from(
                        section
                            .items
                            .iter()
                            .map(|item| {
                                let (clean, labels) = print_refs(&item.text);
                                let you = text::addressed_to(&clean, &viewer);
                                let shown = if you { format!("{clean} (você)") } else { clean };
                                let shot = labels.iter().find_map(|label| {
                                    let id = found.prints.get(label)?;
                                    data.screenshots.iter().position(|shot| &shot.id == id).map(|index| (index, &data.screenshots[index]))
                                });
                                let (shot_index, picture, shot_time) = match shot {
                                    Some((index, screenshot)) => (index as i32, picture_of(pages, &screenshot.id), shared(text::clock_of(&screenshot.at))),
                                    None => (-1, slint::Image::default(), Default::default()),
                                };
                                NoteItem { text: text::styled(&shown), plain: shared(text::plain_inline(&shown)), mine: item.mine, you, shot_index, shot: picture, shot_time }
                            })
                            .collect::<Vec<_>>(),
                    )),
                })
                .collect()
        })
        .unwrap_or_default();
    state.set_sections(ModelRc::new(VecModel::from(sections)));
    state.set_shots(ModelRc::new(VecModel::from(if data.access.can_read_transcript { shot_rows(pages, &data.screenshots) } else { Vec::new() })));
    state.set_tasks(ModelRc::new(VecModel::from(if generated.is_some() { task_rows(&data.tasks, &data.meeting.id, true) } else { Vec::new() })));
    state.set_my_notes(shared(if owner { data.my_notes.as_str() } else { "" }));
    state.set_can_read_transcript(data.access.can_read_transcript);
    state.set_transcript_blocked(shared(format!("{} compartilhou só as notas. A transcrição não veio junto.", data.meeting.owner)));
    state.set_pending_chunks(data.pending_chunks as i32);
    let templates: Vec<ChoiceRow> = if sealed { Vec::new() } else { data.templates.iter().map(|template| choice(&template.id, &template.name, "")).collect() };
    let chosen = data.meeting.template_id.clone().or(data.suggested_template_id.clone()).unwrap_or_default();
    state.set_template_index(data.templates.iter().position(|template| template.id == chosen).unwrap_or(0) as i32);
    state.set_templates(ModelRc::new(VecModel::from(templates)));
    let folders: Vec<ChoiceRow> = data.folders.iter().map(|folder| choice(&folder.id, &folder.name, &folder_hint(folder.member_count, folder.is_public))).collect();
    state.set_share_people_available(data.can_share_with_people);
    state.set_share_add_only(!owner);
    state.set_share_description(shared(share_description(&data)));
    if !state.get_sharing() {
        reset_share(&pages.note, &state, &data);
    }
    state.set_share_folders(ModelRc::new(VecModel::from(folders)));
    state.set_share_link(shared(data.meeting.url.trim_start_matches("https://").trim_start_matches("http://")));
    state.set_can_name_speakers(data.access.can_edit && !sealed && data.meeting.state != "recording" && data.meeting.state != "summarizing");
    let watching = data.meeting.state == "summarizing" || data.meeting.state == "recording";
    let shots_changed = pages.note.data.borrow().as_ref().map(|previous| previous.screenshots != data.screenshots).unwrap_or(true);
    pages.note.data.replace(Some(data));
    if shots_changed {
        show_lines(pages, window);
    }
    if !state.get_waiting_title().is_empty() {
        start_poll(pages, KEY_POLL_EVERY);
    } else if watching {
        start_poll(pages, POLL_EVERY);
    } else {
        pages.note.poll.replace(None);
    }
}

fn show_waiting(state: &NoteState, waiting: Option<&WaitingKey>) {
    state.set_waiting_title(shared(waiting.map(|key| key.title.as_str()).unwrap_or_default()));
    state.set_waiting_detail(shared(waiting.map(|key| key.detail.as_str()).unwrap_or_default()));
    state.set_waiting_checked(shared(waiting.map(|_| format!("Última conferida às {}", chrono::Local::now().format("%H:%M"))).unwrap_or_default()));
    state.set_waiting_busy(false);
}

fn start_poll(pages: &Pages, every: Duration) {
    if pages.note.poll.borrow().as_ref().is_some_and(|(running, _)| *running == every) {
        return;
    }
    let timer = slint::Timer::default();
    timer.start(slint::TimerMode::Repeated, every, || {
        if let Some((pages, _)) = super::current() {
            let id = pages.note.id.borrow().clone();
            if !id.is_empty() {
                let recording = pages.note.data.borrow().as_ref().is_some_and(|data| data.meeting.state == "recording");
                fetch(&pages, &id, recording);
            }
        }
    });
    pages.note.poll.replace(Some((every, timer)));
}

fn merged_elsewhere(data: &NoteData) -> Option<&str> {
    data.meeting.merged_into.as_deref().filter(|target| !target.eq_ignore_ascii_case(&data.meeting.id))
}

fn fetch(pages: &Pages, id: &str, with_lines: bool) {
    let generation = *pages.note.generation.borrow();
    let id = id.to_string();
    let known: HashSet<String> = pages.note.shots.borrow().keys().cloned().collect();
    let viewer = pages.note.viewer.borrow().clone();
    spawn(async move {
        let outcome = async {
            let client = client().await?;
            let mut data = client.note(&id).await.map_err(|error| error.to_string())?;
            if merged_elsewhere(&data).is_some() {
                return Ok::<_, String>((data, None, None, Vec::new(), None));
            }
            if data.meeting.sealed {
                let lines = match super::sealed_note::open(&client, &mut data, &viewer).await? {
                    Opening::Lines(lines) => lines,
                    Opening::Waiting(key) => return Ok::<_, String>((data, Some(Vec::new()), None, Vec::new(), Some(key))),
                };
                if let Some(progress) = super::sealed_progress(&id) {
                    data.meeting.state = SUMMARIZING.to_string();
                    data.meeting.summary_progress = Some(progress);
                } else if lines.is_empty() && data.access.role == "owner" && data.meeting.state != "recording" && client.has_web_parts(&id).await.unwrap_or(false) {
                    data.meeting.state = SUMMARIZING.to_string();
                    data.meeting.summary_progress = Some(aveia_core::notes::sealed_progress(aveia_core::notes::TRANSCRIBE_STEP));
                }
                let lines = data.access.can_read_transcript.then_some(lines);
                return Ok::<_, String>((data, lines, None, Vec::new(), None));
            }
            let lines = if with_lines && data.access.can_read_transcript { client.live(&id, None).await.ok().map(|live| live.lines) } else { None };
            let speakers = if with_lines && data.access.can_read_transcript { client.speakers(&id).await.ok() } else { None };
            let wanted: Vec<String> = data.screenshots.iter().map(|shot| shot.id.clone()).filter(|shot| !known.contains(shot)).collect();
            let downloaded = if data.access.can_read_transcript { download_shots(&client, &id, wanted).await } else { Vec::new() };
            Ok::<_, String>((data, lines, speakers, downloaded, None))
        }
        .await;
        with_pages(move |pages, window| {
            if *pages.note.generation.borrow() != generation {
                return;
            }
            match outcome {
                Ok((data, ..)) if merged_elsewhere(&data).is_some() => {
                    let target = merged_elsewhere(&data).unwrap_or_default().to_string();
                    (pages.host.navigate)("nota", &target);
                }
                Ok((data, lines, speakers, downloaded, waiting)) => {
                    show_waiting(&window.global::<NoteState>(), waiting.as_ref());
                    {
                        let mut shots = pages.note.shots.borrow_mut();
                        for (shot, thumb, bytes) in downloaded {
                            shots.insert(shot, Shot { thumb, bytes });
                        }
                    }
                    let finished = pages.note.data.borrow().as_ref().is_some_and(|previous| previous.meeting.state != data.meeting.state && data.meeting.state == "ready");
                    if let Some(lines) = lines {
                        if *pages.note.lines.borrow() != lines {
                            pages.note.lines.replace(lines);
                            show_lines(pages, window);
                        }
                    }
                    if finished && !with_lines {
                        fetch(pages, &data.meeting.id, true);
                    }
                    apply(pages, window, data);
                    let wants_share = pages.note.share_on_load.replace(false);
                    let state = window.global::<NoteState>();
                    if wants_share && state.get_can_share() && !state.get_in_trash() {
                        state.invoke_open_share();
                    }
                    if let Some(speakers) = speakers {
                        show_speakers(window, &speakers);
                        if let Some(data) = pages.note.data.borrow().as_ref() {
                            show_speaker_faces(&window.global::<NoteState>(), data);
                        }
                    }
                }
                Err(error) => {
                    let state = window.global::<NoteState>();
                    state.set_loading(false);
                    state.set_waiting_busy(false);
                    if state.get_id().is_empty() {
                        state.set_load_error(shared(format!("Não consegui abrir a nota: {error}")));
                    }
                }
            }
        });
    });
}

fn reset(window: &MainWindow) {
    let state = window.global::<NoteState>();
    if let Some((pages, _)) = super::current() {
        clear_participant_search(&pages.note, &state);
    }
    state.set_participant_busy(false);
    state.set_participant_error(Default::default());
    state.set_can_edit_participants(false);
    state.set_can_share(false);
    state.set_id(Default::default());
    state.set_title(Default::default());
    state.set_load_error(Default::default());
    state.set_error(Default::default());
    state.set_panel(Default::default());
    state.set_panel_error(Default::default());
    state.set_showing_notes(false);
    state.set_sharing(false);
    state.set_confirming_delete(false);
    state.set_follow_up_open(false);
    state.set_follow_up_body(Default::default());
    state.set_follow_up_subject(Default::default());
    state.set_follow_up_error(Default::default());
    state.set_ask_turns(ModelRc::new(VecModel::<AskTurn>::default()));
    state.set_ask_notice(Default::default());
    state.set_ask_question(Default::default());
    state.set_ask_busy(false);
    state.set_lines(ModelRc::new(VecModel::<TranscriptRow>::default()));
    state.set_shots(ModelRc::new(VecModel::<ShotRow>::default()));
    state.set_open_shot(-1);
    state.set_open_picture(slint::Image::default());
    state.set_sections(ModelRc::new(VecModel::<NoteSection>::default()));
    state.set_tasks(ModelRc::new(VecModel::<TaskRow>::default()));
    state.set_my_notes(Default::default());
    state.set_participants(ModelRc::new(VecModel::<ParticipantRow>::default()));
    state.set_participant_faces(ModelRc::new(VecModel::<FaceAvatar>::default()));
    state.set_speaker_faces(ModelRc::new(VecModel::<FaceAvatar>::default()));
    state.set_summary(Default::default());
    show_thermometer(&state, None);
    state.set_speakers(ModelRc::new(VecModel::<SpeakerRow>::default()));
    state.set_unnamed_speakers(0);
    state.set_notes_renamed(false);
    state.set_naming(Default::default());
    state.set_focus_line(Default::default());
    state.set_sealed(false);
    show_waiting(&state, None);
}

pub fn show(pages: &Pages, window: &MainWindow, id: &str) {
    let same = *pages.note.id.borrow() == id;
    if !same {
        *pages.note.generation.borrow_mut() += 1;
        pages.note.id.replace(id.to_string());
        pages.note.data.replace(None);
        pages.note.lines.borrow_mut().clear();
        pages.note.shots.borrow_mut().clear();
        *pages.note.ask_generation.borrow_mut() += 1;
        reset(window);
    }
    if super::recording::live_meeting_id(pages).as_deref() == Some(id) {
        window.global::<NoteState>().set_showing_notes(true);
    }
    let core = pages.host.core.clone();
    let viewer = pages.host.runtime.block_on(async move { core.account().await.name });
    pages.note.viewer.replace(viewer);
    window.global::<NoteState>().set_loading(true);
    fetch(pages, id, true);
}

pub(super) fn recording_ended(pages: &Pages, window: &MainWindow) {
    window.global::<NoteState>().set_showing_notes(false);
    refresh_now(pages);
}

pub fn share_on_load(pages: &Pages) {
    pages.note.share_on_load.replace(true);
}

pub fn leave(pages: &Pages, _window: &MainWindow) {
    pages.note.poll.replace(None);
}

fn current_id() -> Option<String> {
    let (pages, _) = super::current()?;
    let id = pages.note.id.borrow().clone();
    (!id.is_empty()).then_some(id)
}

fn act(label: &'static str, work: impl FnOnce(aveia_core::AveiaClient, String) -> std::pin::Pin<Box<dyn std::future::Future<Output = anyhow::Result<()>> + Send>> + Send + 'static, after: impl FnOnce(&Pages, &MainWindow) + Send + 'static) {
    let Some(id) = current_id() else { return };
    if let Some((_, window)) = super::current() {
        let state = window.global::<NoteState>();
        state.set_busy(true);
        state.set_error(Default::default());
    }
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => work(client, id.clone()).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<NoteState>();
            state.set_busy(false);
            match outcome {
                Ok(()) => after(pages, window),
                Err(error) => state.set_error(shared(format!("{label}: {error}"))),
            }
        });
    });
}

fn refresh_now(pages: &Pages) {
    let id = pages.note.id.borrow().clone();
    if !id.is_empty() {
        fetch(pages, &id, false);
    }
}

fn flash_copied(window: &MainWindow, what: &'static str) {
    let state = window.global::<NoteState>();
    state.set_copied(shared(what));
    let weak = window.as_weak();
    super::after(COPIED_FOR, move || {
        if let Some(window) = weak.upgrade() {
            let state = window.global::<NoteState>();
            if state.get_copied() == what {
                state.set_copied(Default::default());
            }
        }
    });
}

fn open_naming(window: &MainWindow, speaker: &str) {
    let state = window.global::<NoteState>();
    state.set_naming_outside(false);
    state.set_naming_query(Default::default());
    state.set_naming_name(Default::default());
    state.set_naming_email(Default::default());
    state.set_naming_people(ModelRc::new(VecModel::<PeopleRow>::default()));
    state.set_naming_searched(false);
    state.set_naming_busy(false);
    state.set_naming_error(Default::default());
    state.set_naming_merge(Default::default());
    state.set_naming_merge_kept(Default::default());
    state.set_naming_searching(false);
    state.set_naming_dropping(false);
    state.set_naming_loading(true);
    state.set_naming_failed(false);
    state.set_naming_source(Default::default());
    state.set_naming_window(Default::default());
    state.set_naming_line_count(0);
    state.set_naming_first_key(Default::default());
    state.set_naming_excerpts(ModelRc::new(VecModel::<VoiceExcerptRow>::default()));
    state.set_naming_repeats(0);
    state.set_naming_repeats_from(Default::default());
    state.set_naming_invitees(ModelRc::new(VecModel::<PeopleRow>::default()));
    let voices: Vec<SpeakerRow> = state.get_speakers().iter().filter(|row| row.speaker.as_str() != speaker).collect();
    state.set_naming_voices(ModelRc::new(VecModel::from(voices)));
    state.set_naming(shared(speaker));
    load_voice(speaker.to_string());
}

fn load_voice(speaker: String) {
    let Some(id) = current_id() else { return };
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.voice(&id, &speaker).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |_, window| {
            let state = window.global::<NoteState>();
            if state.get_naming().as_str() != speaker {
                return;
            }
            state.set_naming_loading(false);
            match outcome {
                Ok(voice) => show_voice(&state, &voice),
                Err(_) => state.set_naming_failed(true),
            }
        });
    });
}

fn show_voice(state: &NoteState, voice: &VoiceDetails) {
    let repeats = voice.repeats.clone().unwrap_or_default();
    state.set_naming_source(shared(voice.source.clone().unwrap_or_default()));
    state.set_naming_window(shared(voice_window(voice)));
    state.set_naming_line_count(voice.line_count as i32);
    state.set_naming_first_key(shared(voice.first_key.clone().unwrap_or_default()));
    state.set_naming_excerpts(ModelRc::new(VecModel::from(excerpt_rows(voice))));
    state.set_naming_repeats(repeats.count as i32);
    state.set_naming_repeats_from(shared(repeats.speaker));
    state.set_naming_invitees(ModelRc::new(VecModel::from(invitee_rows(&voice.invitees))));
    let voices = ordered_voices(state.get_naming_voices().iter().collect(), voice.source.as_deref());
    state.set_naming_voices(ModelRc::new(VecModel::from(voices)));
}

fn kept_voice(current: &str, current_anonymous: bool, target: &str, target_anonymous: bool) -> String {
    if target_anonymous && !current_anonymous {
        current.to_string()
    } else {
        target.to_string()
    }
}

fn search_people(query: String) {
    let Some((pages, window)) = super::current() else { return };
    *pages.note.search_generation.borrow_mut() += 1;
    let generation = *pages.note.search_generation.borrow();
    let term = query.trim().to_string();
    let searching = term.chars().count() >= PEOPLE_MIN_CHARS;
    window.global::<NoteState>().set_naming_searching(searching);
    if !searching {
        let state = window.global::<NoteState>();
        state.set_naming_people(ModelRc::new(VecModel::<PeopleRow>::default()));
        state.set_naming_searched(false);
        return;
    }
    spawn(async move {
        let found = match client().await {
            Ok(client) => client.people(&term).await.unwrap_or_default(),
            Err(_) => Vec::new(),
        };
        with_pages(move |pages, window| {
            if *pages.note.search_generation.borrow() != generation {
                return;
            }
            let state = window.global::<NoteState>();
            state.set_naming_people(ModelRc::new(VecModel::from(people_rows(&found))));
            state.set_naming_searched(true);
        });
    });
}

fn start_naming_change() {
    if let Some((_, window)) = super::current() {
        let state = window.global::<NoteState>();
        state.set_naming_busy(true);
        state.set_naming_error(Default::default());
    }
}

fn finish_naming_change(pages: &Pages, window: &MainWindow, outcome: Result<SpeakerSaved, String>) {
    let state = window.global::<NoteState>();
    state.set_naming_busy(false);
    match outcome {
        Ok(saved) => {
            state.set_naming(Default::default());
            if saved.notes_changed {
                state.set_notes_renamed(true);
            }
            show_speakers(window, &saved.speakers);
            let id = pages.note.id.borrow().clone();
            fetch(pages, &id, true);
        }
        Err(error) => state.set_naming_error(shared(error)),
    }
}

fn save_speaker(assignment: SpeakerAssignment) {
    let Some(id) = current_id() else { return };
    start_naming_change();
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.assign_speaker(&id, &assignment).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| finish_naming_change(pages, window, outcome));
    });
}

fn drop_repeats() {
    let Some(id) = current_id() else { return };
    let Some((_, window)) = super::current() else { return };
    let speaker = window.global::<NoteState>().get_naming().to_string();
    if speaker.is_empty() {
        return;
    }
    start_naming_change();
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.drop_repeated_lines(&id, &speaker).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| finish_naming_change(pages, window, outcome));
    });
}

fn template_id_at(index: i32) -> Option<String> {
    let (pages, _) = super::current()?;
    let data = pages.note.data.borrow();
    data.as_ref()?.templates.get(index.max(0) as usize).map(|template| template.id.clone())
}

pub fn recording_changed(window: &MainWindow, recording: bool) {
    window.global::<NoteState>().set_app_recording(recording);
}

fn can_continue(data: &NoteData) -> bool {
    data.meeting.can_continue && data.access.role == "owner" && data.access.can_edit && !data.access.in_trash && data.meeting.merged_into.is_none() && data.meeting.source == "app" && data.meeting.state != "recording"
}

fn continued_title(data: &NoteData) -> String {
    if data.meeting.title == "Sem título" || (data.meeting.sealed && data.meeting.title == super::sealed_note::untitled(&data.meeting.started_at)) {
        return String::new();
    }
    data.meeting.title.clone()
}

pub fn wire(window: &MainWindow) {
    let state = window.global::<NoteState>();
    state.on_show_shot(show_shot);
    state.on_search_participants(|query| search_participants(query.to_string()));
    state.on_add_participant(|email, name| add_participant(email.to_string(), name.to_string()));
    state.on_remove_participant(|email| remove_participant(email.to_string()));
    state.on_continue_recording(|| {
        let Some((pages, _)) = super::current() else { return };
        let Some((id, title)) = pages.note.data.borrow().as_ref().filter(|data| can_continue(data)).map(|data| (data.meeting.id.clone(), continued_title(data))) else { return };
        (pages.host.continue_recording)(id, title);
    });
    state.on_retry_transcription(|| {
        let Some((pages, window)) = super::current() else { return };
        let id = pages.note.id.borrow().clone();
        show_progress(&window.global::<NoteState>(), &id, &aveia_core::notes::sealed_progress(aveia_core::notes::TRANSCRIBE_STEP));
        spawn(async move {
            super::retry_held_capture(&id).await;
            with_pages(|pages, _| refresh_now(pages));
        });
    });
    state.on_retry_load(|| {
        if let Some((pages, window)) = super::current() {
            let id = pages.note.id.borrow().clone();
            let state = window.global::<NoteState>();
            state.set_load_error(Default::default());
            state.set_waiting_busy(!state.get_waiting_title().is_empty());
            fetch(&pages, &id, true);
        }
    });
    state.on_rename(|title| {
        let title = title.trim().to_string();
        let unchanged = super::current().and_then(|(pages, _)| pages.note.data.borrow().as_ref().map(|data| data.meeting.title == title)).unwrap_or(true);
        if unchanged || title.is_empty() {
            return;
        }
        let saved = title.clone();
        act(
            "Não consegui trocar o título",
            move |client, id| {
                Box::pin(async move {
                    if aveia_core::sealed::is_sealed(&id) {
                        super::sealed_note::reseal(&client, &id, aveia_core::sealed::SealedField::Title, &title).await
                    } else {
                        client.patch_meeting(&id, &MeetingPatch { title: Some(title), ..MeetingPatch::default() }).await
                    }
                })
            },
            move |pages, _| {
                if let Some(data) = pages.note.data.borrow_mut().as_mut() {
                    data.meeting.title = saved;
                }
                refresh_now(pages);
            },
        );
    });
    state.on_copy(|| {
        let Some((pages, window)) = super::current() else { return };
        let state = window.global::<NoteState>();
        let data = pages.note.data.borrow();
        let Some(data) = data.as_ref() else { return };
        let notes = state.get_showing_notes() && !data.my_notes.trim().is_empty();
        let body = match (&data.generated, notes) {
            (Some(generated), false) => text::notes_plain_text(&data.meeting.title, generated, &data.tasks),
            _ => data.my_notes.clone(),
        };
        if copy_text(&body) {
            flash_copied(&window, "note");
        } else {
            state.set_error(shared(if notes { "Não consegui copiar as notas. Selecione o texto e copie à mão" } else { "Não consegui copiar o resumo. Selecione o texto e copie à mão" }));
        }
    });
    state.on_copy_transcript(|| {
        let Some((pages, window)) = super::current() else { return };
        let state = window.global::<NoteState>();
        let data = pages.note.data.borrow();
        let Some(data) = data.as_ref() else { return };
        state.set_panel_error(Default::default());
        if copy_text(&text::transcript_plain_text(&data.meeting.title, &pages.note.lines.borrow())) {
            flash_copied(&window, "transcript");
        } else {
            state.set_panel_error(shared("Não consegui copiar a transcrição. Selecione o texto e copie à mão"));
        }
    });
    state.on_trash(|| {
        act("Não consegui excluir", |client, id| Box::pin(async move { client.trash_meeting(&id).await }), |_, window| {
            window.global::<NoteState>().set_confirming_delete(false);
            super::go("minhas", "");
        });
    });
    state.on_restore(|| act("Não consegui tirar da lixeira", |client, id| Box::pin(async move { client.restore_meeting(&id).await }), |pages, _| refresh_now(pages)));
    state.on_pick_template(|index| {
        let Some(template) = template_id_at(index) else { return };
        let recording = super::current().is_some_and(|(_, window)| {
            let state = window.global::<NoteState>();
            state.set_template_index(index);
            state.get_state() == "recording"
        });
        if recording {
            act("Não consegui trocar o modelo", move |client, id| Box::pin(async move { client.patch_meeting(&id, &MeetingPatch { template_id: Some(template), ..MeetingPatch::default() }).await }), |_, _| {});
            return;
        }
        act("Não consegui refazer as notas", move |client, id| Box::pin(async move { client.regenerate(&id, Some(&template)).await }), |pages, _| refresh_now(pages));
    });
    state.on_regenerate(|| {
        let index = super::current().map(|(_, window)| window.global::<NoteState>().get_template_index()).unwrap_or(0);
        let template = template_id_at(index);
        act("Não consegui refazer as notas", move |client, id| Box::pin(async move { client.regenerate(&id, template.as_deref()).await }), |pages, _| refresh_now(pages));
    });
    state.on_pick_speaker(|speaker| {
        if let Some((_, window)) = super::current() {
            open_naming(&window, &speaker);
        }
    });
    state.on_search_people(|query| search_people(query.to_string()));
    state.on_search_share_people(|query| search_share_people(query.to_string()));
    state.on_add_share_person(add_share_person);
    state.on_remove_share_person(remove_share_person);
    state.on_open_share(|| {
        let Some((pages, window)) = super::current() else { return };
        let state = window.global::<NoteState>();
        if let Some(data) = pages.note.data.borrow().as_ref() {
            reset_share(&pages.note, &state, data);
        }
        state.set_share_error(Default::default());
        state.set_sharing(true);
    });
    state.on_choose_person(|user_id| {
        let Some((_, window)) = super::current() else { return };
        let from = window.global::<NoteState>().get_naming().to_string();
        save_speaker(SpeakerAssignment { from, user_id: Some(user_id.to_string()), ..SpeakerAssignment::default() });
    });
    state.on_save_outside(|| {
        let Some((_, window)) = super::current() else { return };
        let state = window.global::<NoteState>();
        let name = state.get_naming_name().trim().to_string();
        if name.is_empty() {
            return;
        }
        let email = state.get_naming_email().trim().to_string();
        save_speaker(SpeakerAssignment { from: state.get_naming().to_string(), name: Some(name), email: (!email.is_empty()).then_some(email), ..SpeakerAssignment::default() });
    });
    state.on_ask_merge(|target| {
        let Some((_, window)) = super::current() else { return };
        let state = window.global::<NoteState>();
        let current = state.get_naming().to_string();
        let speakers = state.get_speakers();
        let anonymous = |name: &str| speakers.iter().find(|row| row.speaker.as_str() == name).is_some_and(|row| row.anonymous);
        let kept = kept_voice(&current, anonymous(&current), target.as_str(), anonymous(target.as_str()));
        state.set_naming_error(Default::default());
        state.set_naming_merge_kept(shared(kept));
        state.set_naming_merge(target);
    });
    state.on_merge_speaker(|| {
        let Some((_, window)) = super::current() else { return };
        let state = window.global::<NoteState>();
        let into = state.get_naming_merge().to_string();
        if into.is_empty() {
            return;
        }
        save_speaker(SpeakerAssignment { from: state.get_naming().to_string(), into: Some(into), ..SpeakerAssignment::default() });
    });
    state.on_close_naming(|| {
        if let Some((_, window)) = super::current() {
            window.global::<NoteState>().set_naming(Default::default());
        }
    });
    state.on_drop_repeats(drop_repeats);
    state.on_choose_invitee(|index| {
        let Some((_, window)) = super::current() else { return };
        let state = window.global::<NoteState>();
        let Some(invitee) = usize::try_from(index).ok().and_then(|index| state.get_naming_invitees().row_data(index)) else { return };
        save_speaker(invitee_assignment(state.get_naming().to_string(), &invitee));
    });
    state.on_regenerate_after_rename(|| {
        if let Some((_, window)) = super::current() {
            let state = window.global::<NoteState>();
            state.set_notes_renamed(false);
            state.invoke_regenerate();
        }
    });
    state.on_toggle_task(|task| toggle_task(task, |window| window.global::<NoteState>().get_tasks(), |window, model| window.global::<NoteState>().set_tasks(model)));
    state.on_save_share(|| {
        let Some((pages, window)) = super::current() else { return };
        let state = window.global::<NoteState>();
        let visibility = state.get_share_visibility().to_string();
        let folder = pages.note.data.borrow().as_ref().and_then(|data| data.folders.get(state.get_share_folder_index().max(0) as usize).map(|folder| folder.id.clone()));
        let emails: Vec<String> = if visibility == "people" { state.get_share_people().iter().map(|person| person.email.to_string()).collect() } else { Vec::new() };
        let share = Share { folder_id: if visibility == "folder" { folder } else { None }, visibility, emails: emails.clone() };
        let Some(id) = current_id() else { return };
        state.set_share_saving(true);
        state.set_share_error(Default::default());
        spawn(async move {
            let outcome = match client().await {
                Ok(client) => match client.share(&id, &share).await {
                    Ok(answer) => Ok(match answer.pending_wraps {
                        Some(items) => match sharing::wrap_chosen(&client, &id, &emails, &items).await {
                            Ok(wrapped) => sharing::held_notice(&wrapped),
                            Err(error) => Some(format!("Salvo, mas não consegui entregar a reunião: {error}")),
                        },
                        None => None,
                    }),
                    Err(error) => Err(error.to_string()),
                },
                Err(error) => Err(error),
            };
            with_pages(move |pages, window| {
                let state = window.global::<NoteState>();
                state.set_share_saving(false);
                match outcome {
                    Ok(None) => {
                        state.set_sharing(false);
                        refresh_now(pages);
                    }
                    Ok(Some(notice)) => {
                        state.set_share_error(shared(notice));
                        refresh_now(pages);
                    }
                    Err(error) => state.set_share_error(shared(error)),
                }
            });
        });
    });
    state.on_copy_link(|| {
        let Some((pages, window)) = super::current() else { return };
        let url = pages.note.data.borrow().as_ref().map(|data| data.meeting.url.clone()).unwrap_or_default();
        if copy_text(&url) {
            flash_copied(&window, "link");
        } else {
            window.global::<NoteState>().set_share_error(shared("Não consegui copiar. Selecione o link e copie à mão."));
        }
    });
    state.on_write_follow_up(|| {
        let Some(id) = current_id() else { return };
        if let Some((_, window)) = super::current() {
            let state = window.global::<NoteState>();
            state.set_follow_up_busy(true);
            state.set_follow_up_error(Default::default());
            state.set_follow_up_copied(false);
        }
        spawn(async move {
            let outcome = match client().await {
                Ok(client) => client.follow_up(&id).await.map_err(|error| error.to_string()),
                Err(error) => Err(error),
            };
            with_pages(move |_, window| {
                let state = window.global::<NoteState>();
                state.set_follow_up_busy(false);
                match outcome {
                    Ok(draft) => {
                        state.set_follow_up_subject(shared(draft.subject));
                        state.set_follow_up_body(shared(draft.body));
                    }
                    Err(error) => state.set_follow_up_error(shared(error)),
                }
            });
        });
    });
    state.on_copy_follow_up(|| {
        let Some((_, window)) = super::current() else { return };
        let state = window.global::<NoteState>();
        let subject = state.get_follow_up_subject();
        let body = state.get_follow_up_body();
        let text = if subject.is_empty() { body.to_string() } else { format!("{subject}\n\n{body}") };
        if copy_text(&text) {
            state.set_follow_up_copied(true);
        } else {
            state.set_follow_up_error(shared("Não consegui copiar o rascunho. Selecione o texto e copie à mão."));
        }
    });
    state.on_ask(|question| ask(question.trim().to_string()));
    state.on_clear_conversation(|| {
        if let Some((pages, window)) = super::current() {
            *pages.note.ask_generation.borrow_mut() += 1;
            let state = window.global::<NoteState>();
            state.set_ask_turns(ModelRc::new(VecModel::<AskTurn>::default()));
            state.set_ask_busy(false);
        }
    });
    state.on_load_recipes(|| {
        let Some((_, window)) = super::current() else { return };
        if window.global::<NoteState>().get_recipes().row_count() > 0 {
            return;
        }
        spawn(async move {
            let Ok(client) = client().await else { return };
            let Ok(recipes) = client.recipes().await else { return };
            with_pages(move |_, window| {
                let rows: Vec<ChoiceRow> = recipes.builtin.iter().chain(recipes.recipes.iter()).map(|recipe| choice(&recipe.id, &recipe.title, &recipe.prompt)).collect();
                window.global::<NoteState>().set_recipes(ModelRc::new(VecModel::from(rows)));
            });
        });
    });
    state.on_save_recipe(|prompt| {
        let prompt = prompt.trim().to_string();
        if prompt.is_empty() {
            return;
        }
        let title: String = prompt.chars().take(40).collect();
        spawn(async move {
            let outcome = match client().await {
                Ok(client) => client.add_recipe(&title, &prompt).await.map_err(|error| error.to_string()),
                Err(error) => Err(error),
            };
            with_pages(move |_, window| {
                let state = window.global::<NoteState>();
                match outcome {
                    Ok(recipe) => {
                        let mut rows: Vec<ChoiceRow> = state.get_recipes().iter().collect();
                        rows.push(choice(&recipe.id, &recipe.title, &recipe.prompt));
                        state.set_recipes(ModelRc::new(VecModel::from(rows)));
                        state.set_ask_question(Default::default());
                        state.set_ask_notice(shared(RECIPE_SAVED));
                    }
                    Err(error) => state.set_ask_notice(shared(error)),
                }
            });
        });
    });
}

fn ask(question: String) {
    let Some((pages, window)) = super::current() else { return };
    let Some(id) = current_id() else { return };
    if question.is_empty() {
        return;
    }
    let generation = {
        let mut current = pages.note.ask_generation.borrow_mut();
        *current += 1;
        *current
    };
    let state = window.global::<NoteState>();
    let sealed = state.get_sealed() || aveia_core::sealed::is_sealed(&id);
    let mut turns: Vec<AskTurn> = state.get_ask_turns().iter().collect();
    let history = answered(&turns);
    turns.push(AskTurn { question: shared(&question), answer: Default::default(), failure: Default::default() });
    state.set_ask_turns(ModelRc::new(VecModel::from(turns)));
    state.set_ask_question(Default::default());
    state.set_ask_busy(true);
    spawn(async move {
        let outcome = match client().await {
            Ok(client) if sealed => aveia_core::local_search::ask(&client, Some(&id), &question, &history)
                .await
                .map(|answer| {
                    with_pages(move |pages, window| {
                        if *pages.note.ask_generation.borrow() == generation {
                            update_last_turn(window, |turn| turn.answer = shared(&answer));
                        }
                    });
                })
                .map_err(|error| error.to_string()),
            Ok(client) => client
                .ask_meeting(&id, &question, &history, |piece| {
                    let piece = piece.to_string();
                    with_pages(move |pages, window| {
                        if *pages.note.ask_generation.borrow() == generation {
                            update_last_turn(window, |turn| turn.answer = shared(format!("{}{piece}", turn.answer)));
                        }
                    });
                })
                .await
                .map(|_| ())
                .map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if *pages.note.ask_generation.borrow() != generation {
                return;
            }
            window.global::<NoteState>().set_ask_busy(false);
            if let Err(error) = outcome {
                let failure = if error.is_empty() { "Não consegui responder agora. Tente de novo.".to_string() } else { error };
                update_last_turn(window, |turn| turn.failure = shared(&failure));
            }
        });
    });
}

fn answered(turns: &[AskTurn]) -> Vec<(String, String)> {
    turns
        .iter()
        .filter(|turn| turn.failure.is_empty() && !turn.answer.trim().is_empty())
        .map(|turn| (turn.question.to_string(), turn.answer.to_string()))
        .collect()
}

fn update_last_turn(window: &MainWindow, change: impl FnOnce(&mut AskTurn)) {
    let model = window.global::<NoteState>().get_ask_turns();
    let count = model.row_count();
    if count == 0 {
        return;
    }
    if let Some(mut turn) = model.row_data(count - 1) {
        change(&mut turn);
        model.set_row_data(count - 1, turn);
    }
}

pub fn toggle_task(task: TaskRow, read: fn(&MainWindow) -> ModelRc<TaskRow>, write: fn(&MainWindow, ModelRc<TaskRow>)) {
    let Some((_, window)) = super::current() else { return };
    let next = !task.done;
    let meeting = task.meeting_id.to_string();
    let id = task.id.to_string();
    let (row_meeting, row_id) = (task.meeting_id.clone(), task.id.clone());
    let update = move |window: &MainWindow, done: bool, busy: bool, error: &str| {
        let model = read(window);
        let rows: Vec<TaskRow> = model
            .iter()
            .map(|mut row| {
                if row.id == row_id && row.meeting_id == row_meeting {
                    row.done = done;
                    row.busy = busy;
                    row.error = shared(error);
                }
                row
            })
            .collect();
        write(window, ModelRc::new(VecModel::from(rows)));
    };
    update(&window, next, true, "");
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.set_task_done(&meeting, &id, next).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            match outcome {
                Ok(()) => update(window, next, false, ""),
                Err(error) => update(window, !next, false, &error),
            }
            if let Some(data) = pages.note.data.borrow_mut().as_mut() {
                if data.meeting.id == meeting {
                    if let Some(found) = data.tasks.iter_mut().find(|found| found.id == id) {
                        found.done = next;
                    }
                }
            }
            super::tasks::changed(pages, window, &meeting, &id, next);
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn who_recorded_the_call_adds_people_after_the_ones_the_owner_chose() {
        let data: NoteData = serde_json::from_str(
            r#"{"meeting":{"id":"m1","visibility":"people","owner":"Lia Moreira"},"access":{"role":"people","canShare":true},"sharePeople":[{"email":"rui@exemplo.com","name":"Rui Prado","canRemove":true},{"email":"ana@exemplo.com","name":"Ana Luz","canRemove":false},{"email":"caio@exemplo.com","canRemove":false}],"canShareWithPeople":true}"#,
        )
        .unwrap();
        let (rows, locked) = shared_people_rows(&data.share_people);
        assert_eq!(locked, 2);
        assert_eq!(rows.iter().map(|row| row.email.to_string()).collect::<Vec<_>>(), vec!["ana@exemplo.com", "caio@exemplo.com", "rui@exemplo.com"]);
        assert_eq!(share_description(&data), "Lia Moreira escolhe quem vê. Como você participou da chamada, também pode adicionar pessoas.");
        let owned: NoteData = serde_json::from_str(r#"{"meeting":{"id":"m1","owner":"Lia Moreira"},"access":{"role":"owner","canEdit":true}}"#).unwrap();
        assert_eq!(share_description(&owned), "Vale para as notas e para a transcrição. Você troca quando quiser.");
    }

    #[test]
    fn a_person_who_received_the_transcript_shows_when() {
        let people: Vec<NoteParticipant> = serde_json::from_str(r#"[{"name":"Lia Moreira","recorded":true},{"name":"Caio Tavares","email":"caio@exemplo.com","receivedAt":"2026-12-16T14:54:49.000Z"}]"#).unwrap();
        assert_eq!(people[0].received_at, None);
        let at = people[1].received_at.as_deref().unwrap();
        assert_eq!(received_label(at), format!("recebeu a transcrição às {}", text::clock_of(at)));
        assert!(text::clock_of(at).len() == 5);
    }

    #[test]
    fn adding_a_person_suggests_who_is_not_listed_and_offers_a_typed_email() {
        let listed: Vec<NoteParticipant> = serde_json::from_str(r#"[{"name":"Lia Moreira","initials":"LM","email":"lia.moreira@exemplo.com"},{"name":"Caio Tavares","initials":"CT","email":null}]"#).unwrap();
        let found: Vec<PersonResult> = serde_json::from_str(r#"[{"name":"Lia Moreira","email":"LIA.MOREIRA@exemplo.com"},{"name":"Bruna Reis","email":"bruna.reis@exemplo.com"}]"#).unwrap();
        let search = participant_search("br", Some(&found), &listed);
        assert_eq!(search.suggestions.iter().map(|row| row.email.to_string()).collect::<Vec<_>>(), vec!["bruna.reis@exemplo.com"]);
        assert_eq!(search.typed_email, "");
        assert_eq!(search.note, "");
        let typed = participant_search(" marina.vaz@exemplo.com ", Some(&[]), &listed);
        assert_eq!(typed.typed_email, "marina.vaz@exemplo.com");
        assert_eq!(typed.note, "");
        let already = participant_search("lia.moreira@exemplo.com", Some(&found[..1]), &listed);
        assert_eq!((already.typed_email.as_str(), already.note.as_str()), ("", "Essa pessoa já está na lista."));
        assert_eq!(participant_search("zzz", Some(&[]), &listed).note, "Ninguém com esse nome no ZumZum. Escreva o e-mail para adicionar.");
        assert_eq!(participant_search("br", None, &listed), ParticipantSearch::default());
        assert!(looks_like_email("a@b.co") && !looks_like_email("a@b.") && !looks_like_email("a b@c.d") && !looks_like_email("a@.co") && !looks_like_email("@b.co"));
    }

    #[test]
    fn tasks_come_grouped_explicit_first_with_one_header_per_group() {
        let tasks: Vec<Task> = serde_json::from_str(r#"[{"id":"a","text":"x","kind":"inferred"},{"id":"b","text":"**Lia** y","kind":"explicit"},{"id":"c","text":"z","kind":"explicit"}]"#).unwrap();
        let rows = task_rows(&tasks, "m1", true);
        assert_eq!(rows.iter().map(|row| row.id.to_string()).collect::<Vec<_>>(), vec!["b", "c", "a"]);
        assert_eq!(rows.iter().map(|row| row.header.to_string()).collect::<Vec<_>>(), vec!["Pedidas na reunião", "", "Inferidas"]);
        assert_eq!(rows[0].plain, "Lia y");
    }

    #[test]
    fn merging_keeps_the_voice_that_has_a_name() {
        assert_eq!(kept_voice("Pessoa 3", true, "Lia Moreira", false), "Lia Moreira");
        assert_eq!(kept_voice("Lia Moreira", false, "Pessoa 3", true), "Lia Moreira");
        assert_eq!(kept_voice("Pessoa 2", true, "Pessoa 1", true), "Pessoa 1");
        assert_eq!(kept_voice("Lia", false, "Lia Moreira", false), "Lia Moreira");
    }

    fn unnamed(source: &str, sample: Option<&str>) -> Speaker {
        let voice = aveia_core::library::VoiceHint { source: source.to_string(), sample: sample.map(str::to_string) };
        Speaker { speaker: "Pessoa 2".into(), anonymous: true, voice: Some(voice), ..Speaker::default() }
    }

    fn voice_row(speaker: &str, recorder: bool) -> SpeakerRow {
        SpeakerRow { speaker: shared(speaker), recorder, ..SpeakerRow::default() }
    }

    #[test]
    fn an_unnamed_voice_shows_where_it_came_from_and_a_line_it_said() {
        let rows = speaker_rows(&[unnamed("mic", Some("eu levo as cadeiras")), unnamed("call", None)], true, true, "Northwind");
        assert_eq!(rows[0].detail.as_str(), "Do seu microfone · “eu levo as cadeiras”");
        assert_eq!(rows[0].source.as_str(), "mic");
        assert_eq!(rows[1].detail.as_str(), "Da chamada");
        assert_eq!(rows[1].source.as_str(), "call");
        assert_eq!(speaker_rows(&[unnamed("mic", None)], false, false, "Northwind")[0].detail.as_str(), "Do microfone de quem gravou");
        assert_eq!(speaker_rows(&[unnamed("mic", None)], true, false, "Northwind")[0].detail.as_str(), "Do microfone de quem gravou");
        let named = Speaker { speaker: "Lia Moreira".into(), email: Some("lia@exemplo.com".into()), origin: Some("recorder".into()), ..Speaker::default() };
        let row = &speaker_rows(&[named], true, true, "Northwind")[0];
        assert_eq!((row.detail.as_str(), row.source.as_str(), row.recorder), ("lia@exemplo.com", "", true));
    }

    #[test]
    fn the_voice_details_become_the_dialog_rows() {
        let voice: VoiceDetails = serde_json::from_str(
            r#"{"speaker":"Pessoa 2","source":"mic","lineCount":3,"firstAt":"2026-11-20T14:00:09.000Z","lastAt":"2026-11-20T14:31:00.000Z","firstKey":"m1","excerpts":[{"key":"m2","at":"2026-11-20T14:00:20.000Z","text":"eu levo as cadeiras","before":{"speaker":"Pessoa 1","text":"quem leva as cadeiras?"}},{"key":"m3","at":"2026-11-20T14:31:00.000Z","text":"fechado","before":null}],"repeats":null,"invitees":[]}"#,
        )
        .unwrap();
        let first = text::clock_of("2026-11-20T14:00:09.000Z");
        let last = text::clock_of("2026-11-20T14:31:00.000Z");
        assert_eq!(voice_window(&voice), format!("3 falas, das {first} às {last}"));
        let single = VoiceDetails { line_count: 1, last_at: voice.first_at.clone(), ..voice.clone() };
        assert_eq!(voice_window(&single), format!("1 fala, às {first}"));
        assert_eq!(voice_window(&VoiceDetails { first_at: None, ..voice.clone() }), "3 falas");
        let rows = excerpt_rows(&voice);
        assert_eq!((rows[0].before_speaker.as_str(), rows[0].before_text.as_str(), rows[0].text.as_str()), ("Pessoa 1", "quem leva as cadeiras?", "eu levo as cadeiras"));
        assert_eq!((rows[1].before_speaker.as_str(), rows[1].time.to_string()), ("", last));
    }

    #[test]
    fn the_recorder_comes_first_for_a_microphone_voice_and_last_for_a_call_voice() {
        let voices = || vec![voice_row("Pessoa 1", false), voice_row("Lia Moreira", true), voice_row("Pessoa 3", false)];
        let names = |rows: Vec<SpeakerRow>| rows.iter().map(|row| row.speaker.to_string()).collect::<Vec<_>>();
        assert_eq!(names(ordered_voices(voices(), Some("mic"))), vec!["Lia Moreira", "Pessoa 1", "Pessoa 3"]);
        assert_eq!(names(ordered_voices(voices(), Some("call"))), vec!["Pessoa 1", "Pessoa 3", "Lia Moreira"]);
        assert_eq!(names(ordered_voices(voices(), None)), vec!["Pessoa 1", "Lia Moreira", "Pessoa 3"]);
    }

    #[test]
    fn an_invitee_is_sent_as_a_person_of_the_company_or_by_name_and_email() {
        let invitees: Vec<VoiceInvitee> = serde_json::from_str(r#"[{"userId":"u7","name":"Caio Tavares","email":"caio@exemplo.com","avatarUrl":null},{"userId":null,"name":"Bruna Reis","email":"bruna@exemplo.com","avatarUrl":null}]"#).unwrap();
        let rows = invitee_rows(&invitees);
        assert_eq!(invitee_assignment("Pessoa 1".into(), &rows[0]), SpeakerAssignment { from: "Pessoa 1".into(), user_id: Some("u7".into()), ..SpeakerAssignment::default() });
        assert_eq!(
            invitee_assignment("Pessoa 1".into(), &rows[1]),
            SpeakerAssignment { from: "Pessoa 1".into(), name: Some("Bruna Reis".into()), email: Some("bruna@exemplo.com".into()), ..SpeakerAssignment::default() }
        );
    }

    #[test]
    fn faces_show_four_people_or_three_and_the_rest_like_the_site() {
        assert_eq!(visible_people(&[1, 2, 3, 4], 4), (vec![1, 2, 3, 4], 0));
        assert_eq!(visible_people(&[1, 2, 3, 4, 5], 5), (vec![1, 2, 3], 2));
        assert_eq!(visible_people(&[1, 2], 6), (vec![1, 2], 4));
        assert_eq!(visible_people(&[1, 2, 3], 2), (vec![1, 2], 0));
    }

    #[test]
    fn folder_hints_read_like_the_site() {
        assert_eq!(folder_hint(1, false), "Aparece para a 1 pessoa do time e entra na busca dela.");
        assert_eq!(folder_hint(4, false), "Aparece para as 4 pessoas do time e entra na busca delas.");
        assert!(folder_hint(4, true).contains("público"));
    }

    fn person(name: &str, email: &str) -> PersonResult {
        PersonResult { name: name.to_string(), email: email.to_string(), ..PersonResult::default() }
    }

    #[test]
    fn suggestions_skip_who_is_already_chosen_and_who_has_no_email() {
        let (chosen, _) = shared_people_rows(&[SharedPerson { email: "Rui@Exemplo.com".into(), name: "Rui Prado".into(), avatar_url: None, can_remove: true }]);
        let found = [person("Rui Prado", "rui@exemplo.com"), person("Sem E-mail", " "), person("Caio Tavares", "caio@exemplo.com"), person("", "ana@exemplo.com")];
        let rows = suggestion_rows(&found, &chosen);
        assert_eq!(rows.iter().map(|row| row.email.to_string()).collect::<Vec<_>>(), vec!["caio@exemplo.com", "ana@exemplo.com"]);
        assert_eq!((rows[0].initials.as_str(), rows[0].tone.as_str()), ("CT", crate::home::tone_of("Caio Tavares")));
        assert_eq!(rows[1].name, "");
        assert_eq!(rows[1].tone, crate::home::tone_of("ana@exemplo.com"));
    }

    #[test]
    fn a_chosen_viewer_is_told_who_shared_the_note() {
        let mut data: NoteData = serde_json::from_str(r#"{"meeting":{"id":"m1","owner":"Lia","visibility":"people"},"access":{"role":"people"}}"#).unwrap();
        assert_eq!(shared_by(&data), "Lia compartilhou com você");
        assert_eq!(crumb(&data).0, "Compartilhadas comigo");
        data.access.role = "owner".into();
        assert_eq!(crumb(&data).0, "Minhas notas");
    }

    #[test]
    fn a_team_member_sees_the_team_as_the_path_of_a_team_note() {
        let data: NoteData = serde_json::from_str(r#"{"meeting":{"id":"m1","owner":"Lia","visibility":"folder","folderId":"f1","folderName":"Engenharia"},"access":{"role":"folder"}}"#).unwrap();
        assert_eq!(crumb(&data), ("Engenharia".to_string(), "time", "f1".to_string()));
    }
}

#[cfg(test)]
mod print_tests {
    use super::*;

    fn line(at: &str) -> LiveLine {
        LiveLine { key: at.to_string(), at: at.to_string(), ..LiveLine::default() }
    }

    fn shot(id: &str, at: &str) -> NoteScreenshot {
        NoteScreenshot { id: id.to_string(), at: at.to_string(), ..NoteScreenshot::default() }
    }

    #[test]
    fn the_print_label_leaves_the_text_and_is_kept_apart() {
        assert_eq!(print_refs("O painel mostrou 42 escolas [P2]"), ("O painel mostrou 42 escolas".to_string(), vec!["P2".to_string()]));
        assert_eq!(print_refs("Antes [P1] e depois [P12]."), ("Antes e depois.".to_string(), vec!["P1".to_string(), "P12".to_string()]));
        assert_eq!(print_refs("Lista [P0] e [Px] ficam"), ("Lista [P0] e [Px] ficam".to_string(), Vec::<String>::new()));
    }

    #[test]
    fn a_print_lands_after_the_last_line_said_before_it() {
        let lines = [line("2026-11-04T03:19:09.004Z"), line("2026-11-04T03:19:17.281Z")];
        let rows = transcript_rows(&lines, &[shot("1", "2026-11-04T03:19:12.592Z"), shot("2", "2026-11-04T03:19:01.000Z")], &[]);
        let order: Vec<i32> = rows.iter().map(|row| row.shot_index).collect();
        assert_eq!(order, vec![1, -1, 0, -1]);
    }

    #[test]
    fn a_resumed_recording_marks_where_the_new_part_starts() {
        let lines = [line("2026-12-21T13:00:05.000Z"), line("2026-12-21T13:20:00.000Z"), line("2026-12-21T17:02:10.000Z")];
        let rows = transcript_rows(&lines, &[], &["2026-12-21T17:02:00.000Z".to_string(), "2026-12-21T18:00:00.000Z".to_string()]);
        let marks: Vec<(usize, bool)> = rows.iter().enumerate().map(|(index, row)| (index, row.mark)).filter(|(_, mark)| *mark).collect();
        assert_eq!(marks, vec![(2, true), (4, true)]);
        assert!(rows[2].text.starts_with("Retomada às "));
        assert_eq!(rows[3].key, "2026-12-21T17:02:10.000Z");
        assert_eq!(transcript_rows(&lines, &[], &["not a date".to_string()]).iter().filter(|row| row.mark).count(), 0);
    }
}
