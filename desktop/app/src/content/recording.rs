use super::{client, copy_text, keep_sealed_notes, shared, spawn, text, with_pages, Pages, Route};
use crate::{ChoiceRow, FaceAvatar, MainWindow, ParticipantRow, RecordingState, TranscriptRow};
use aveia_core::hearing::Problem;
use aveia_core::library::{LiveLine, MeetingPatch};
use aveia_core::{LineEvent, StatusEvent};
use slint::{ComponentHandle, ModelRc, VecModel};
use std::cell::RefCell;
use std::time::Duration;

const SAVE_AFTER: Duration = Duration::from_millis(800);
const LIVE_FOR_MS: i64 = 6000;
const MAX_LINES: usize = 2000;
const COPIED_FOR: Duration = Duration::from_millis(2500);
const POLL_EVERY: Duration = Duration::from_secs(4);
const DEFAULT_CONSENT: &str = "Oi! Estou gravando esta conversa no ZumZum para não perder nada. Se preferir que eu não grave, me avise.";

#[derive(Default)]
pub struct RecordingPage {
    active: RefCell<bool>,
    meeting_id: RefCell<Option<String>>,
    lines: RefCell<Vec<LineEvent>>,
    saved_notes: RefCell<String>,
    save_timer: RefCell<Option<slint::Timer>>,
    stop_after_save: RefCell<bool>,
    folder_ids: RefCell<Vec<Option<String>>>,
    consent: RefCell<String>,
    title_sent: RefCell<String>,
    stopping_with: RefCell<Option<String>>,
    last_status: RefCell<StatusEvent>,
    clock: RefCell<Option<slint::Timer>>,
    polled: RefCell<Vec<LiveLine>>,
    polled_since: RefCell<String>,
    poll: RefCell<Option<slint::Timer>>,
}

fn line_rows(lines: &[LineEvent]) -> Vec<TranscriptRow> {
    let now = aveia_core::api::now_millis();
    let last = lines.last().map(|line| line.key.clone());
    lines
        .iter()
        .map(|line| TranscriptRow {
            key: shared(&line.key),
            speaker: shared(&line.speaker),
            time: shared(crate::format::line_time(line.seen_at).get(..5).unwrap_or_default()),
            text: shared(&line.text),
            live: Some(&line.key) == last.as_ref() && now - line.seen_at < LIVE_FOR_MS,
            shot_index: -1,
            mark: false,
        })
        .collect()
}

fn polled_rows(lines: &[LiveLine]) -> Vec<TranscriptRow> {
    let now = aveia_core::api::now_millis();
    let last = lines.last().map(|line| line.key.clone());
    lines
        .iter()
        .map(|line| TranscriptRow {
            key: shared(&line.key),
            speaker: shared(text::speaker_label(line)),
            time: shared(text::clock_of(&line.at)),
            text: shared(&line.text),
            live: Some(&line.key) == last.as_ref() && crate::format::instant_of(&line.updated_at).is_some_and(|updated| now - updated < LIVE_FOR_MS),
            shot_index: -1,
            mark: false,
        })
        .collect()
}

fn merge_polled(lines: &mut Vec<LiveLine>, since: &mut String, fresh: Vec<LiveLine>) {
    for line in fresh {
        if line.updated_at > *since {
            *since = line.updated_at.clone();
        }
        match lines.iter_mut().find(|existing| existing.key == line.key) {
            Some(existing) if line.updated_at >= existing.updated_at => *existing = line,
            Some(_) => {}
            None => lines.push(line),
        }
    }
    lines.sort_by(|left, right| left.at.cmp(&right.at));
    let extra = lines.len().saturating_sub(MAX_LINES);
    lines.drain(..extra);
}

pub(crate) fn notice_parts(message: &str) -> (String, String) {
    let message = message.trim();
    match message.split_once(". ") {
        Some((title, detail)) => (title.to_string(), detail.trim().trim_end_matches('.').to_string()),
        None => (message.trim_end_matches('.').to_string(), String::new()),
    }
}

fn show_error(state: &RecordingState, message: &str) {
    let (title, detail) = notice_parts(message);
    state.set_error(shared(if detail.is_empty() { title } else { format!("{title}. {detail}") }));
}

fn on_end_choices(folders: &[(String, String)]) -> Vec<ChoiceRow> {
    std::iter::once(ChoiceRow { id: Default::default(), label: shared("Ao terminar: só você"), hint: Default::default() })
        .chain(folders.iter().map(|(id, name)| ChoiceRow { id: shared(id), label: shared(format!("Ao terminar: time {name}")), hint: Default::default() }))
        .collect()
}

fn reset(pages: &Pages, window: &MainWindow, status: &StatusEvent) {
    let page = &pages.recording;
    page.meeting_id.replace(None);
    page.lines.borrow_mut().clear();
    page.polled.borrow_mut().clear();
    page.polled_since.replace(String::new());
    page.saved_notes.replace(String::new());
    page.save_timer.replace(None);
    page.folder_ids.replace(vec![None]);
    page.title_sent.replace(status.title.clone());
    page.stopping_with.replace(None);
    let state = window.global::<RecordingState>();
    state.set_title(shared(&status.title));
    state.set_my_notes(Default::default());
    state.set_save_state(Default::default());
    state.set_meeting_id(Default::default());
    state.set_lines(ModelRc::new(VecModel::<TranscriptRow>::default()));
    state.set_started_label(Default::default());
    state.set_participants(ModelRc::new(VecModel::<ParticipantRow>::default()));
    state.set_participant_faces(ModelRc::new(VecModel::<FaceAvatar>::default()));
    state.set_participant_rest(0);
    state.set_on_end_choices(ModelRc::new(VecModel::from(on_end_choices(&[]))));
    state.set_on_end_index(0);
    state.set_consent_copied(false);
    state.set_panel_open(false);
    state.set_transcribe_note(shared(if status.sealed {
        "O som vira texto pela ElevenLabs, que não guarda nada. O texto é cifrado neste computador antes de ir para o ZumZum."
    } else if window.get_server_transcribes() { "O áudio vai para o ZumZum transcrever e é apagado depois. Só o texto fica guardado." } else { "O som vira texto pela ElevenLabs, com a sua chave. Só o texto vai para o ZumZum." }));
    load_consent(pages);
}

fn load_consent(pages: &Pages) {
    if !pages.recording.consent.borrow().is_empty() {
        return;
    }
    spawn(async move {
        let Ok(client) = client().await else { return };
        let message = client.capture_preferences().await.ok().flatten().and_then(|preferences| preferences.capture.consent_message).filter(|text| !text.trim().is_empty());
        with_pages(move |pages, _| {
            pages.recording.consent.replace(message.unwrap_or_else(|| DEFAULT_CONSENT.to_string()));
        });
    });
}

pub(super) fn live_meeting_id(pages: &Pages) -> Option<String> {
    if !*pages.recording.active.borrow() {
        return None;
    }
    pages.recording.meeting_id.borrow().clone()
}

fn meeting_known(pages: &Pages, id: String) {
    pages.recording.meeting_id.replace(Some(id.clone()));
    if let Some(window) = pages.window.upgrade() {
        window.global::<RecordingState>().set_meeting_id(shared(&id));
    }
    if pages.route.borrow().as_ref() == Some(&Route::Recording) {
        let note = id.clone();
        super::after(Duration::ZERO, move || super::go("nota", &note));
    }
    let notes_pending = pages.window.upgrade().map(|window| window.global::<RecordingState>().get_my_notes().to_string()).unwrap_or_default();
    if !notes_pending.is_empty() {
        schedule_save(pages);
    }
    spawn(async move {
        let Ok(client) = client().await else { return };
        let Ok(data) = client.note(&id).await else { return };
        with_pages(move |pages, window| {
            if pages.recording.meeting_id.borrow().as_deref() != Some(data.meeting.id.as_str()) {
                return;
            }
            let state = window.global::<RecordingState>();
            let folders: Vec<(String, String)> = data.folders.iter().map(|folder| (folder.id.clone(), folder.name.clone())).collect();
            let mut ids: Vec<Option<String>> = vec![None];
            ids.extend(folders.iter().map(|(id, _)| Some(id.clone())));
            let on_end = data.meeting.on_end_folder_id.clone();
            state.set_on_end_index(ids.iter().position(|id| *id == on_end).unwrap_or(0) as i32);
            state.set_on_end_choices(ModelRc::new(VecModel::from(on_end_choices(&folders))));
            pages.recording.folder_ids.replace(ids);
            state.set_started_label(shared(&data.meeting.started_label));
            let (rows, faces, rest) = super::note::participant_models(&data.participants);
            state.set_participants(rows);
            state.set_participant_faces(faces);
            state.set_participant_rest(rest);
            if state.get_my_notes().is_empty() && !data.my_notes.is_empty() {
                state.set_my_notes(shared(&data.my_notes));
                pages.recording.saved_notes.replace(data.my_notes.clone());
            }
            if !pages.recording.last_status.borrow().sealed && data.meeting.title != *pages.recording.title_sent.borrow() && !data.meeting.title.is_empty() {
                state.set_title(shared(&data.meeting.title));
                pages.recording.title_sent.replace(data.meeting.title.clone());
            }
        });
    });
}

fn keep_notes_while_sealed(pages: &Pages, window: &MainWindow) {
    if !pages.recording.last_status.borrow().sealed {
        return;
    }
    if let Some(id) = pages.recording.meeting_id.borrow().as_deref() {
        keep_sealed_notes(id, &window.global::<RecordingState>().get_my_notes());
    }
}

fn schedule_save(pages: &Pages) {
    let timer = slint::Timer::default();
    timer.start(slint::TimerMode::SingleShot, SAVE_AFTER, || {
        if let Some((pages, _)) = super::current() {
            save_now(&pages);
        }
    });
    pages.recording.save_timer.replace(Some(timer));
}

fn finish_stop(pages: &Pages) {
    if pages.recording.stop_after_save.replace(false) {
        (pages.host.stop_recording)();
    }
}

fn save_now(pages: &Pages) {
    let Some(window) = pages.window.upgrade() else { return };
    let state = window.global::<RecordingState>();
    let notes = state.get_my_notes().to_string();
    let id = pages.recording.meeting_id.borrow().clone();
    let unchanged = *pages.recording.saved_notes.borrow() == notes;
    if pages.recording.last_status.borrow().sealed {
        if let Some(id) = id.as_deref() {
            keep_sealed_notes(id, &notes);
        }
        pages.recording.save_timer.replace(None);
        pages.recording.saved_notes.replace(notes);
        finish_stop(pages);
        return;
    }
    let Some(id) = id.filter(|_| !unchanged) else {
        finish_stop(pages);
        return;
    };
    pages.recording.save_timer.replace(None);
    spawn(async move {
        let outcome = match client().await {
            Ok(client) if aveia_core::sealed::is_sealed(&id) => super::sealed_note::reseal(&client, &id, aveia_core::sealed::SealedField::OwnerNotes, &notes).await.map_err(|error| error.to_string()),
            Ok(client) => client.save_my_notes(&id, &notes).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<RecordingState>();
            match outcome {
                Ok(()) => {
                    pages.recording.saved_notes.replace(notes.clone());
                    state.set_save_state(Default::default());
                    let current = state.get_my_notes().to_string();
                    if current != notes && !*pages.recording.stop_after_save.borrow() {
                        schedule_save(pages);
                    }
                }
                Err(_) => state.set_save_state(shared("Não consegui salvar agora. Tento de novo quando você escrever.")),
            }
            finish_stop(pages);
        });
    });
}

fn start_poll(pages: &Pages) {
    if pages.recording.poll.borrow().is_some() {
        return;
    }
    let timer = slint::Timer::default();
    timer.start(slint::TimerMode::Repeated, POLL_EVERY, || {
        if let Some((pages, window)) = super::current() {
            fetch_polled(&pages, &window);
        }
    });
    pages.recording.poll.replace(Some(timer));
}

fn fetch_polled(pages: &Pages, window: &MainWindow) {
    if window.get_live_transcript() {
        return;
    }
    let Some(id) = pages.recording.meeting_id.borrow().clone() else { return };
    let since = pages.recording.polled_since.borrow().clone();
    spawn(async move {
        let Ok(client) = client().await else { return };
        let Ok(live) = client.live(&id, Some(since.as_str())).await else { return };
        with_pages(move |pages, window| {
            if pages.recording.meeting_id.borrow().as_deref() != Some(id.as_str()) || live.lines.is_empty() {
                return;
            }
            merge_polled(&mut pages.recording.polled.borrow_mut(), &mut pages.recording.polled_since.borrow_mut(), live.lines);
            show(pages, window);
        });
    });
}

fn tick(state: &RecordingState, status: &StatusEvent) {
    state.set_clock(shared(crate::format::clock(status.elapsed_ms(aveia_core::api::now_millis()))));
}

pub fn status(pages: &Pages, window: &MainWindow, status: &StatusEvent) {
    let state = window.global::<RecordingState>();
    let was_active = *pages.recording.active.borrow();
    let active = status.recording || status.stopping;
    if active && !was_active {
        reset(pages, window, status);
        pages.recording.active.replace(true);
    }
    pages.recording.last_status.replace(status.clone());
    tick(&state, status);
    if active && pages.recording.clock.borrow().is_none() {
        let timer = slint::Timer::default();
        timer.start(slint::TimerMode::Repeated, Duration::from_millis(500), || {
            if let Some((pages, window)) = super::current() {
                tick(&window.global::<RecordingState>(), &pages.recording.last_status.borrow());
            }
        });
        pages.recording.clock.replace(Some(timer));
    } else if !active {
        pages.recording.clock.replace(None);
    }
    if active && !window.get_live_transcript() {
        start_poll(pages);
    } else if !active {
        pages.recording.poll.replace(None);
    }
    state.set_active(active);
    state.set_paused(status.paused);
    state.set_stopping(status.stopping);
    state.set_offline(status.offline);
    let (warning, warning_detail) = notice_parts(status.warning.as_deref().unwrap_or_default());
    state.set_warning(shared(warning));
    state.set_warning_detail(shared(warning_detail));
    let hearing = status.hearing.as_ref().map(|warning| warning.message());
    let (microphone, microphone_detail) = notice_parts(hearing.as_deref().or(status.microphone_notice.as_deref()).unwrap_or_default());
    state.set_microphone_blocked(status.hearing.as_ref().is_some_and(|warning| warning.problem == Problem::MicrophoneBlocked));
    state.set_microphone_notice(shared(microphone));
    state.set_microphone_detail(shared(microphone_detail));
    show_error(&state, status.error.as_deref().unwrap_or_default());
    if active {
        if let Some(id) = status.meeting_id.clone().filter(|id| pages.recording.meeting_id.borrow().as_ref() != Some(id)) {
            meeting_known(pages, id);
        }
    }
    if was_active && !active {
        pages.recording.active.replace(false);
        let id = pages.recording.meeting_id.borrow().clone().or(pages.recording.stopping_with.borrow().clone());
        let route = pages.route.borrow().clone();
        match (route, id) {
            (Some(Route::Recording), Some(id)) => super::go("nota", &id),
            (Some(Route::Recording), None) => super::go("minhas", ""),
            (Some(Route::Note(shown)), Some(id)) if shown == id => super::note::recording_ended(pages, window),
            _ => {}
        }
    }
}

pub fn line(pages: &Pages, window: &MainWindow, line: &LineEvent) {
    {
        let mut lines = pages.recording.lines.borrow_mut();
        if lines.iter().any(|existing| existing.key == line.key) {
            return;
        }
        lines.push(line.clone());
        lines.sort_by_key(|item| item.seen_at);
        let extra = lines.len().saturating_sub(MAX_LINES);
        lines.drain(..extra);
    }
    show(pages, window);
}

pub fn show(pages: &Pages, window: &MainWindow) {
    let rows = if window.get_live_transcript() { line_rows(&pages.recording.lines.borrow()) } else { polled_rows(&pages.recording.polled.borrow()) };
    window.global::<RecordingState>().set_lines(ModelRc::new(VecModel::from(rows)));
}

fn meeting_id() -> Option<String> {
    let (pages, _) = super::current()?;
    let id = pages.recording.meeting_id.borrow().clone();
    id
}

fn patch(patch: MeetingPatch) {
    let Some(id) = meeting_id() else { return };
    spawn(async move {
        let outcome = match client().await {
            Ok(client) if aveia_core::sealed::is_sealed(&id) => match patch.title.as_deref() {
                Some(title) => super::sealed_note::reseal(&client, &id, aveia_core::sealed::SealedField::Title, title).await.map_err(|error| error.to_string()),
                None => client.patch_meeting(&id, &patch).await.map_err(|error| error.to_string()),
            },
            Ok(client) => client.patch_meeting(&id, &patch).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        if let Err(error) = outcome {
            with_pages(move |_, window| show_error(&window.global::<RecordingState>(), &error));
        }
    });
}

pub fn wire(window: &MainWindow) {
    let state = window.global::<RecordingState>();
    state.on_notes_edited(|_| {
        if let Some((pages, window)) = super::current() {
            keep_notes_while_sealed(&pages, &window);
            schedule_save(&pages);
        }
    });
    state.on_rename(|title| {
        let title = title.trim().to_string();
        let Some((pages, _)) = super::current() else { return };
        if title.is_empty() || *pages.recording.title_sent.borrow() == title {
            return;
        }
        pages.recording.title_sent.replace(title.clone());
        patch(MeetingPatch { title: Some(title), ..MeetingPatch::default() });
    });
    state.on_pick_on_end(|index| {
        let Some((pages, window)) = super::current() else { return };
        window.global::<RecordingState>().set_on_end_index(index);
        let folder = pages.recording.folder_ids.borrow().get(index.max(0) as usize).cloned().unwrap_or(None);
        patch(MeetingPatch { on_end_folder_id: Some(folder), ..MeetingPatch::default() });
    });
    state.on_open_microphone_settings(crate::open_microphone_settings);
    state.on_copy_consent(|| {
        let Some((pages, window)) = super::current() else { return };
        let message = pages.recording.consent.borrow().clone();
        let message = if message.is_empty() { DEFAULT_CONSENT.to_string() } else { message };
        let state = window.global::<RecordingState>();
        if copy_text(&message) {
            state.set_consent_copied(true);
            let weak = window.as_weak();
            super::after(COPIED_FOR, move || {
                if let Some(window) = weak.upgrade() {
                    window.global::<RecordingState>().set_consent_copied(false);
                }
            });
        } else {
            show_error(&state, "Não consegui copiar o aviso");
        }
    });
    state.on_pause(|| {
        if let Some((pages, _)) = super::current() {
            (pages.host.pause_recording)(true);
        }
    });
    state.on_resume(|| {
        if let Some((pages, _)) = super::current() {
            (pages.host.pause_recording)(false);
        }
    });
    state.on_stop(|| {
        let Some((pages, window)) = super::current() else { return };
        window.global::<RecordingState>().set_stopping(true);
        pages.recording.stopping_with.replace(pages.recording.meeting_id.borrow().clone());
        pages.recording.stop_after_save.replace(true);
        save_now(&pages);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_end_choices_start_with_only_you() {
        let choices = on_end_choices(&[("f1".to_string(), "Produto".to_string())]);
        assert_eq!(choices.len(), 2);
        assert_eq!(choices[0].label, "Ao terminar: só você");
        assert_eq!(choices[1].label, "Ao terminar: time Produto");
        assert_eq!(choices[1].id, "f1");
    }

    #[test]
    fn a_polled_caption_line_grows_in_place() {
        let caption = |key: &str, at: &str, said: &str, updated_at: &str| LiveLine { key: key.into(), at: at.into(), source: Some("caption".into()), speaker: "Ana".into(), text: said.into(), updated_at: updated_at.into() };
        let mut lines = Vec::new();
        let mut since = String::new();
        merge_polled(&mut lines, &mut since, vec![caption("b", "2026-11-30T12:00:05.000Z", "Tudo", "2026-11-30T12:00:05.000Z"), caption("a", "2026-11-30T12:00:01.000Z", "Oi", "2026-11-30T12:00:02.000Z")]);
        assert_eq!(lines.iter().map(|line| line.key.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!(since, "2026-11-30T12:00:05.000Z");
        merge_polled(&mut lines, &mut since, vec![caption("b", "2026-11-30T12:00:05.000Z", "Tudo certo", "2026-11-30T12:00:07.000Z")]);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[1].text, "Tudo certo");
        assert_eq!(since, "2026-11-30T12:00:07.000Z");
        let rows = polled_rows(&lines);
        assert_eq!(rows[1].text, "Tudo certo");
        assert_eq!(rows[1].speaker, "Ana");
        assert!(!rows[0].live);
    }

    #[test]
    fn a_notice_splits_into_title_and_detail() {
        assert_eq!(notice_parts("O microfone saiu. A gravação continua pelo padrão do sistema."), ("O microfone saiu".to_string(), "A gravação continua pelo padrão do sistema".to_string()));
        assert_eq!(notice_parts("Gravando só o microfone: sem permissão"), ("Gravando só o microfone: sem permissão".to_string(), String::new()));
        assert_eq!(notice_parts(""), (String::new(), String::new()));
    }
}
