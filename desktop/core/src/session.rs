use crate::audio::echo::EchoCanceller;
use crate::audio::{self, Block, ChunkKind, Chunker, Segment, Source, WholeAudio};
use crate::api::{now_millis, AveiaClient, BatchAnswer, Line, MeetingOrigin, SendError, StopReason};
use crate::audio::permission::{self, Permission};
use crate::hearing::{Hearing, Problem, Warning, TICK_MS};
use crate::events::{CoreEvent, Events, LevelEvent, LineEvent, StatusEvent};
use crate::queue::Queue;
use crate::keys::Pins;
use crate::sealed_recording::{KeyTranscriber, Owner, SealedRecording};
use crate::settings::Settings;
use crate::events::Transcription;
use crate::transcribe::{ElevenLabsTranscriber, Transcriber};
use crate::upload::{self, Outcome};
use anyhow::{anyhow, Result};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::{mpsc, Mutex};

const FLUSH_EVERY_MS: u64 = 1500;
const BATCH: usize = 200;
const CALL_AUDIO_RETRY_MS: u64 = 15_000;
const SESSION_KEY_CHARS: usize = 8;
const RECOVERY_SEQUENCE: u64 = 2_000_000;
const ANONYMOUS_SPEAKER: &str = "Pessoa";
const CAPTURE_POLL_MS: u64 = 5_000;
const CAPTURE_BEAT_SECS: u64 = 30;
const MERGE_WAIT_SECS: u64 = 10 * 60;
const RECORDING_BEAT_SECS: u64 = 60;
const SEALED_ONLY_REFUSAL: &str = "\"e2e-required\"";
const UPDATE_REFUSAL: &str = "\"update-required\"";
const UPDATE_NOTICE: &str = "Esta versão do ZumZum não grava mais. Atualize o ZumZum e comece a gravação de novo.";
const SEALED_ONLY_NOTICE: &str = "Esta gravação só pode sair cifrada. O áudio fica guardado neste computador e vai cifrado assim que a chave deste computador estiver pronta.";

pub struct Recording {
    stop: Arc<AtomicBool>,
    stopped_by_silence: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    microphone: audio::microphone::MicHandle,
    ended: Arc<AtomicBool>,
}

impl Recording {
    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::Relaxed)
    }

    pub fn has_ended(&self) -> bool {
        self.ended.load(Ordering::Relaxed)
    }
}

pub fn occupies(recording: Option<&Recording>) -> bool {
    recording.is_some_and(|recording| !recording.has_ended())
}

fn end(stop: &AtomicBool, ended: &AtomicBool) {
    stop.store(true, Ordering::Relaxed);
    ended.store(true, Ordering::Relaxed);
}

pub struct TranscriberCache {
    pub id: String,
    pub transcriber: Arc<dyn Transcriber>,
}

pub struct Shared {
    pub queue: Arc<Queue>,
    pub transcriber: Mutex<Option<TranscriberCache>>,
    pub status: Mutex<StatusEvent>,
    pub finishing: Mutex<HashSet<String>>,
}

impl Shared {
    pub fn audio_queued(&self) -> usize {
        match self.queue.audio_sessions() {
            Ok(sessions) => sessions.into_iter().filter(|session| !matches!(self.queue.pending_chunks(session), Ok(0))).count(),
            Err(error) => {
                log::warn!("the audio queue did not answer, so audio is counted as waiting: {error:#}");
                1
            }
        }
    }

    pub fn at_rest(&self) -> bool {
        let Ok(status) = self.status.try_lock() else { return false };
        let busy = status.recording || status.stopping || status.finishing > 0;
        drop(status);
        !busy && self.audio_queued() == 0
    }
}

pub fn build_transcriber(settings: &Settings) -> Result<(String, Arc<dyn Transcriber>)> {
    let key = crate::settings::elevenlabs_api_key().ok_or_else(|| anyhow!("coloque a chave da ElevenLabs em Configurações"))?;
    Ok((transcriber_id(settings), Arc::new(ElevenLabsTranscriber::new(&settings.elevenlabs_model, &key)?)))
}

fn transcriber_id(settings: &Settings) -> String {
    format!("elevenlabs:{}:{}", settings.elevenlabs_model, crate::settings::elevenlabs_api_key().map(|k| k.len()).unwrap_or(0))
}

async fn transcriber_for(shared: &Shared, settings: &Settings) -> Result<Arc<dyn Transcriber>> {
    let wanted = transcriber_id(settings);
    {
        let cached = shared.transcriber.lock().await;
        if let Some(entry) = cached.as_ref() {
            if entry.id == wanted {
                return Ok(entry.transcriber.clone());
            }
        }
    }
    let settings = settings.clone();
    let (id, transcriber) = tokio::task::spawn_blocking(move || build_transcriber(&settings)).await??;
    let mut cached = shared.transcriber.lock().await;
    *cached = Some(TranscriberCache { id, transcriber: transcriber.clone() });
    Ok(transcriber)
}

pub(crate) async fn emit_status(app: &Events, shared: &Shared) {
    let status = shared.status.lock().await.clone();
    app.emit(CoreEvent::Status(status));
}

async fn own_status<'a>(shared: &'a Shared, session: &str) -> Option<tokio::sync::MutexGuard<'a, StatusEvent>> {
    let status = shared.status.lock().await;
    (status.session.as_deref() == Some(session)).then_some(status)
}

pub(crate) async fn release(shared: &Shared) {
    let mut status = shared.status.lock().await;
    let Some(session) = status.session.take() else { return };
    let mut finishing = shared.finishing.lock().await;
    finishing.insert(session);
    *status = StatusEvent { finishing: finishing.len(), ..StatusEvent::default() };
}

async fn finished(app: &Events, shared: &Shared, session: &str) {
    let mut status = shared.status.lock().await;
    let mut finishing = shared.finishing.lock().await;
    finishing.remove(session);
    status.finishing = finishing.len();
    drop(finishing);
    drop(status);
    emit_status(app, shared).await;
}

async fn refuse_token(app: &Events, shared: &Shared, session: &str) {
    if let Some(mut status) = own_status(shared, session).await {
        status.error = Some("O servidor recusou o token. Conecte o app de novo em Conexões.".to_string());
        status.recording = false;
        status.stopping = false;
    }
    emit_status(app, shared).await;
}

async fn refuse_start(app: &Events, shared: &Shared, session: &str, reason: String) {
    if let Some(mut status) = own_status(shared, session).await {
        status.error = Some(reason);
        status.recording = false;
        status.stopping = false;
    }
    emit_status(app, shared).await;
}

pub(crate) async fn apply_outcomes(app: &Events, shared: &Shared, session: &str, outcomes: Vec<Outcome>) {
    if outcomes.is_empty() {
        return;
    }
    let mut status = shared.status.lock().await;
    for outcome in outcomes {
        match outcome {
            Outcome::Transcribed { source, at, heard, .. } => {
                status.sent += 1;
                for line in heard {
                    app.emit(CoreEvent::Line(LineEvent { key: line.key, speaker: line.speaker, text: line.text, seen_at: at, source }));
                }
            }
            Outcome::Superseded { .. } => {}
            Outcome::Dropped { reason, .. } => {
                status.error = Some(format!("O servidor recusou um trecho de áudio: {reason}"));
            }
            Outcome::Kept { reason, .. } => {
                status.warning = Some(format!("Um trecho de áudio não foi transcrito agora ({reason}). Ele fica guardado neste computador e vou tentar de novo."));
            }
        }
    }
    status.pending = shared.queue.pending_chunks(session).unwrap_or(0) + shared.queue.pending(session).unwrap_or(0);
}

#[derive(Default)]
struct FinishedAudio {
    call: Option<(std::path::PathBuf, i64)>,
    mic: Option<(std::path::PathBuf, i64)>,
}

fn keep_whole(whole: &mut Option<WholeAudio>, block: &Block) {
    if let Some(recording) = whole.as_mut() {
        recording.push(&block.samples, block.at);
    }
}

fn drop_whole_audio(held: &mut Option<(std::path::PathBuf, i64)>) -> bool {
    match held.take() {
        Some((path, _)) => {
            let _ = std::fs::remove_file(path);
            true
        }
        None => false,
    }
}

fn send_error_of(error: anyhow::Error) -> SendError {
    match error.downcast_ref::<crate::library::ApiError>() {
        Some(found) if found.status == 401 => SendError::Unauthorized,
        Some(found) if (400..500).contains(&found.status) && found.status != 408 && found.status != 429 => SendError::Rejected(found.message.clone()),
        _ => SendError::Offline(error.to_string()),
    }
}

#[allow(clippy::too_many_arguments)]
async fn sealed_round(client: &AveiaClient, queue: &Queue, owner: &Owner, keys: &aveia_e2e::MeetingKeys, recording: &mut Option<SealedRecording>, session: &str, command: &str, title: &str, lines: &[Line], sequence: u64, replace_call: bool, origin: &MeetingOrigin, started_at: i64) -> std::result::Result<BatchAnswer, SendError> {
    let mut answer = BatchAnswer { recording: true, started_at: None, meeting_started_at: None, url: None, meeting_id: None, audio_follows: false, sealed: false };
    if command == "start" {
        let continuing = origin.continue_meeting_id.is_some();
        let wraps = crate::sealed_recording::owner_wraps(keys, owner).map_err(|error| SendError::Rejected(error.to_string()))?;
        let body = crate::sealed_recording::start_body(&wraps);
        answer = client.start_sealed(session, sequence, origin, (!continuing).then_some(&body)).await?;
        let id = answer.meeting_id.clone().ok_or_else(|| SendError::Offline("o servidor não devolveu a reunião".to_string()))?;
        if !answer.sealed {
            return Err(SendError::Rejected("o ZumZum não confirmou que a reunião é cifrada, então nada foi enviado.".to_string()));
        }
        crate::sealed::remember(&id);
        let base = if continuing { answer.meeting_started_at.or(answer.started_at).unwrap_or(started_at) } else { started_at };
        let opened = if continuing {
            SealedRecording::resume_existing(client, owner, &id, base).await.map_err(|error| match send_error_of(error) {
                SendError::Unauthorized => SendError::Unauthorized,
                other => SendError::Rejected(other.to_string()),
            })?
        } else {
            SealedRecording::with_keys(&id, base, keys.clone())
        };
        *recording = Some(opened);
    }
    if origin.continue_meeting_id.is_none() {
        if let Some(opened) = recording.as_mut() {
            if let Err(error) = opened.keep_title(client, title).await {
                log::warn!("the title of {} stays on this computer for now: {error:#}", opened.meeting_id());
            }
        }
    }
    if !lines.is_empty() {
        let opened = recording.as_mut().ok_or_else(|| SendError::Offline("a reunião cifrada ainda não abriu".to_string()))?;
        let mut changed = std::collections::BTreeSet::new();
        if replace_call {
            changed.extend(opened.remove_prefix(&format!("{}-sys-", &session[..SESSION_KEY_CHARS])));
        }
        changed.extend(opened.add(lines));
        opened.send(client, &changed).await.map_err(send_error_of)?;
    }
    if command == "stop" {
        answer = client.send_continuing(session, "stop", "", &[], sequence, false, &MeetingOrigin::default()).await?;
        if let Some(done) = recording.as_ref() {
            let prints = crate::sealed_recording::take_prints(queue, session, done.started_at());
            crate::sealed_recording::hand_off(done.finished(title, prints));
        }
    }
    Ok(answer)
}

fn utterance_lines(prefix: &str, kind: &str, speaker: &dyn Fn(usize) -> String, started_at: i64, utterances: &[crate::transcribe::Utterance]) -> Vec<Line> {
    utterances
        .iter()
        .enumerate()
        .map(|(index, utterance)| Line { key: format!("{prefix}-{kind}-{:05}", index + 1), speaker: speaker(utterance.speaker), text: utterance.text.clone(), seen_at: started_at + utterance.start_ms })
        .collect()
}

async fn transcribe_held(client: &AveiaClient, language: &str, held: &(std::path::PathBuf, i64)) -> Result<Vec<crate::transcribe::Utterance>> {
    let path = held.0.clone();
    transcribe_audio(client, language, move || std::fs::read(&path).map_err(|_| anyhow!("não consegui ler o áudio guardado"))).await
}

async fn transcribe_audio(client: &AveiaClient, language: &str, read: impl Fn() -> Result<Vec<u8>> + Send + 'static) -> Result<Vec<crate::transcribe::Utterance>> {
    let scribe = crate::sealed_recording::SealedScribe::fetch(client, language).await?;
    let job_client = client.clone();
    let runtime = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || Ok(scribe.transcribe(&runtime, &job_client, read, true)?.utterances)).await?
}

fn finish_live_audio(session: &str, meeting: Option<&str>, lost: bool, audio: &mut HeldAudio) {
    if let Some(meeting) = meeting {
        crate::held_capture::forget(meeting);
        crate::held_capture::mark_recording(meeting, false);
    }
    if lost {
        log::warn!("part of the live transcript of {session} failed, so its whole audio stays in the recordings folder");
        return;
    }
    audio.drop_files(meeting);
}

#[derive(Default)]
struct HeldAudio {
    call: Option<(std::path::PathBuf, i64)>,
    mic: Option<(std::path::PathBuf, i64)>,
    reason: Option<crate::held_capture::HeldReason>,
}

impl HeldAudio {
    fn drop_files(&mut self, meeting: Option<&str>) {
        crate::colmeia_audio::keep_before_drop(meeting, self.mic.as_ref().map(|(path, at)| (path.as_path(), *at)), self.call.as_ref().map(|(path, at)| (path.as_path(), *at)));
        drop_whole_audio(&mut self.call);
        drop_whole_audio(&mut self.mic);
    }

    fn leave_files(&mut self) {
        self.call = None;
        self.mic = None;
    }

    fn of(capture: &crate::held_capture::HeldCapture) -> Self {
        let pair = |file: &crate::held_capture::HeldFile| (file.path.clone(), file.started_at);
        HeldAudio { call: capture.call.as_ref().map(pair), mic: capture.mic.as_ref().map(pair), reason: None }
    }

    fn keep_for_retry(&mut self, meeting: &str, session: &str, started_at: i64, title: &str, failure: &SendError) -> bool {
        let file = |held: &Option<(std::path::PathBuf, i64)>| held.as_ref().map(|(path, at)| crate::held_capture::HeldFile { path: path.clone(), started_at: *at });
        if self.call.is_none() && self.mic.is_none() {
            return false;
        }
        let mut capture = crate::held_capture::HeldCapture { meeting_id: meeting.to_string(), session: session.to_string(), started_at, title: title.to_string(), call: file(&self.call), mic: file(&self.mic), attempts: 0, next_at: 0, stopped: true, reason: self.reason.take().or_else(|| Some(crate::held_capture::HeldReason::of_send(failure))) };
        capture.failed_again(crate::held_capture::now());
        match crate::held_capture::keep(&capture) {
            Ok(()) => {
                self.call = None;
                self.mic = None;
                true
            }
            Err(error) => {
                log::warn!("the held audio of {meeting} could not be kept for a retry: {error:#}");
                false
            }
        }
    }
}

async fn transcribe_own_audio(client: &AveiaClient, settings: &Settings, session: &str, held: &HeldAudio) -> Result<Vec<Line>> {
    let prefix = &session[..SESSION_KEY_CHARS];
    let mut lines = Vec::new();
    if let Some(call) = held.call.as_ref() {
        let utterances = transcribe_held(client, &settings.language, call).await.map_err(|error| {
            log::warn!("the call audio was not transcribed: {error:#}");
            error
        })?;
        let separate = settings.separate_speakers;
        let speaker = move |index: usize| if separate { format!("{ANONYMOUS_SPEAKER} {index}") } else { Source::System.speaker().to_string() };
        lines.extend(utterance_lines(prefix, "dia", &speaker, call.1, &utterances));
    }
    if let Some(mic) = held.mic.as_ref() {
        let utterances = transcribe_held(client, &settings.language, mic).await.map_err(|error| {
            log::warn!("the microphone audio was not transcribed: {error:#}");
            error
        })?;
        lines.extend(utterance_lines(prefix, "mic", &|_| Source::Mic.speaker().to_string(), mic.1, &utterances));
    }
    Ok(lines)
}

async fn transcribe_windows(client: &AveiaClient, settings: &Settings, session: &str, held: &HeldAudio, windows: &[crate::sealed_capture::Window]) -> Result<Vec<Vec<Line>>> {
    let prefix = &session[..SESSION_KEY_CHARS];
    let mut parts = Vec::new();
    for (index, window) in windows.iter().enumerate() {
        let mut lines = Vec::new();
        for (source, kept) in [(Source::System, held.call.as_ref()), (Source::Mic, held.mic.as_ref())] {
            let Some((path, started_at)) = kept else { continue };
            let (path, from, to) = (path.clone(), window.from - started_at, window.to - started_at);
            if to <= 0 {
                continue;
            }
            let utterances = transcribe_audio(client, &settings.language, move || audio::cut_wav(&path, from, to)).await?;
            let separate = settings.separate_speakers && source == Source::System;
            let speaker = move |voice: usize| if separate { format!("{ANONYMOUS_SPEAKER} {voice}") } else { source.speaker().to_string() };
            let kind = if source == Source::System { format!("dia-{}", index + 1) } else { format!("mic-{}", index + 1) };
            lines.extend(utterance_lines(prefix, &kind, &speaker, window.from.max(*started_at), &utterances));
        }
        parts.push(lines);
    }
    Ok(parts)
}

async fn read_tracks(held: &HeldAudio) -> Result<Vec<crate::missed::Track>> {
    let kept: Vec<(std::path::PathBuf, i64)> = held.call.iter().chain(held.mic.iter()).cloned().collect();
    tokio::task::spawn_blocking(move || {
        kept.iter()
            .map(|(path, started_at)| audio::voiced_frames(path, crate::missed::FRAME_MS).map(|voiced| crate::missed::Track { started_at: *started_at, voiced }))
            .collect()
    })
    .await?
}

fn may_work_later(error: &anyhow::Error) -> bool {
    if let Some(refused) = error.downcast_ref::<crate::transcribe::ProviderRefused>() {
        return refused.status >= 500 || matches!(refused.status, 401 | 408 | 429);
    }
    use crate::held_capture::HeldReason;
    matches!(HeldReason::of(error), HeldReason::Connection | HeldReason::Service | HeldReason::SignedOut)
}

fn held_span(held: &HeldAudio) -> Option<crate::sealed_capture::Window> {
    let spans: Vec<(i64, i64)> = held.call.iter().chain(held.mic.iter()).filter_map(|(path, started_at)| Some((*started_at, started_at + audio::length_ms(path).ok()?))).collect();
    Some(crate::sealed_capture::Window { from: spans.iter().map(|span| span.0).min()?, to: spans.iter().map(|span| span.1).max()? })
}

async fn add_missed(client: &AveiaClient, meeting: &str, own_name: &str, lines: &mut Vec<Line>, parts: Vec<Vec<Line>>) {
    for part in parts {
        let offset = lines.iter().filter_map(|line| crate::sealed_capture::anonymous_number(&line.speaker)).max().unwrap_or(0);
        let named = crate::meet_names::name_call_voices(client, meeting, own_name, part).await;
        lines.extend(named.into_iter().map(|line| Line { speaker: crate::sealed_capture::renumber_anonymous(&line.speaker, offset), ..line }));
    }
}

async fn capture_step_until_decided(client: &AveiaClient, meeting: &str, held_tab: bool) -> std::result::Result<crate::sealed_capture::Step, SendError> {
    let mut backoff_ms = CAPTURE_POLL_MS;
    let mut waiting = None;
    loop {
        match client.capture_step(meeting, held_tab).await {
            Ok(crate::sealed_capture::Step::Wait) => {
                waiting.get_or_insert_with(|| crate::sealed_capture::WaitingForCall::start(meeting));
                backoff_ms = CAPTURE_POLL_MS;
                tokio::time::sleep(std::time::Duration::from_millis(CAPTURE_POLL_MS)).await;
            }
            Ok(step) => return Ok(step),
            Err(error) if crate::sealed_capture::not_on_server(&error) => return Ok(crate::sealed_capture::Step::Transcribe { siblings: Vec::new(), one_meeting: None }),
            Err(error) => match send_error_of(error) {
                SendError::Unauthorized => return Err(SendError::Unauthorized),
                SendError::Rejected(detail) => {
                    log::warn!("the server refused the capture choice: {detail}");
                    return Ok(crate::sealed_capture::Step::Transcribe { siblings: Vec::new(), one_meeting: None });
                }
                SendError::Offline(_) => {
                    backoff_ms = (backoff_ms * 2).min(60_000);
                    tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
                }
            },
        }
    }
}

async fn import_delivery(client: &AveiaClient, owner: &Owner, pins: &mut Pins, meeting: &str, own_name: &str, delivery: &crate::sealed_capture::Delivery) -> Result<(Vec<Line>, Option<crate::sealed_capture::Window>)> {
    let payload = crate::sealed_capture::open_from(client, &owner.identity, pins, &owner.email, meeting, delivery).await?;
    let own = own_name.trim().to_lowercase();
    let sender = delivery.from_email.split('@').next().unwrap_or_default();
    let named = |speaker: String| match speaker.trim().to_lowercase() {
        said if !own.is_empty() && said == own => Source::Mic.speaker().to_string(),
        _ if speaker == Source::Mic.speaker() => sender.to_string(),
        _ => speaker,
    };
    let lines = payload.to_lines().into_iter().map(|line| Line { speaker: named(line.speaker), ..line }).collect();
    Ok((lines, payload.covers))
}

trait CaptureHost {
    fn own_audio_lines(&self, client: &AveiaClient, settings: &Settings, session: &str, held: &HeldAudio) -> impl std::future::Future<Output = Result<Vec<Line>>> + Send;
    fn heard_call(&self, held: &HeldAudio) -> impl std::future::Future<Output = bool> + Send;
    fn missed_windows(&self, held: &HeldAudio, lines: &[Line], covers: Option<&crate::sealed_capture::Window>) -> impl std::future::Future<Output = Result<Option<Vec<crate::sealed_capture::Window>>>> + Send;
    fn missed_lines(&self, client: &AveiaClient, settings: &Settings, session: &str, held: &HeldAudio, windows: &[crate::sealed_capture::Window]) -> impl std::future::Future<Output = Result<Vec<Vec<Line>>>> + Send;
    fn chosen_people_path(&self) -> Result<std::path::PathBuf>;
}

struct ThisComputer;

impl CaptureHost for ThisComputer {
    async fn own_audio_lines(&self, client: &AveiaClient, settings: &Settings, session: &str, held: &HeldAudio) -> Result<Vec<Line>> {
        transcribe_own_audio(client, settings, session, held).await
    }

    async fn heard_call(&self, held: &HeldAudio) -> bool {
        let Some((path, _)) = held.call.clone() else { return false };
        tokio::task::spawn_blocking(move || audio::voiced_frames(&path, crate::missed::FRAME_MS).map_or(true, |voiced| crate::missed::has_speech(&voiced))).await.unwrap_or(true)
    }

    async fn missed_windows(&self, held: &HeldAudio, lines: &[Line], covers: Option<&crate::sealed_capture::Window>) -> Result<Option<Vec<crate::sealed_capture::Window>>> {
        Ok(crate::missed::missed_windows(lines, &read_tracks(held).await?, covers))
    }

    async fn missed_lines(&self, client: &AveiaClient, settings: &Settings, session: &str, held: &HeldAudio, windows: &[crate::sealed_capture::Window]) -> Result<Vec<Vec<Line>>> {
        transcribe_windows(client, settings, session, held, windows).await
    }

    fn chosen_people_path(&self) -> Result<std::path::PathBuf> {
        crate::sharing::ChosenPeople::path()
    }
}

fn unheard_lines(recording: &SealedRecording, payload: &crate::sealed_capture::Payload, from_meeting: &str) -> Vec<Line> {
    let known = recording.finished("", Vec::new());
    let taken: Vec<String> = known.speakers.values().cloned().collect();
    let heard: HashSet<(i64, &str)> = known.lines.iter().map(|line| (line.start_ms, line.text.as_str())).collect();
    payload
        .to_merged_lines(from_meeting, &taken)
        .into_iter()
        .filter(|line| !heard.contains(&((line.seen_at - recording.started_at()).max(0), line.text.as_str())))
        .collect()
}

#[derive(Default)]
struct JoinedParts {
    changed: std::collections::BTreeSet<u32>,
    imported: Vec<String>,
    refused: Vec<String>,
}

impl JoinedParts {
    fn settled(&self) -> bool {
        !self.imported.is_empty() || !self.refused.is_empty()
    }
}

async fn merge_deliveries(client: &AveiaClient, owner: &Owner, pins: &mut Pins, recording: &mut SealedRecording, meeting: &str, merges: &[crate::sealed_capture::Delivery]) -> JoinedParts {
    let mut parts = JoinedParts::default();
    for merge in merges {
        match crate::sealed_capture::open_merge(client, &owner.identity, pins, &owner.email, meeting, merge).await {
            Ok(payload) => {
                let lines = unheard_lines(recording, &payload, &merge.from_meeting_id);
                parts.changed.extend(recording.add(&lines));
                parts.imported.push(merge.from_meeting_id.clone());
            }
            Err(error) if crate::sealed_capture::refused(&error) => {
                log::warn!("the part {} recorded was refused and goes back to its own meeting: {error:#}", merge.from_meeting_id);
                parts.refused.push(merge.from_meeting_id.clone());
            }
            Err(error) => log::warn!("the part {} recorded stays for later: {error:#}", merge.from_meeting_id),
        }
    }
    parts
}

async fn plan_after_waiting(client: &AveiaClient, meeting: &str, held_tab: bool, mut plan: crate::sealed_capture::OneMeeting) -> crate::sealed_capture::OneMeeting {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(MERGE_WAIT_SECS);
    loop {
        if plan.awaiting == 0 || std::time::Instant::now() >= deadline {
            return plan;
        }
        tokio::time::sleep(std::time::Duration::from_millis(CAPTURE_POLL_MS)).await;
        match client.capture_step(meeting, held_tab).await {
            Ok(crate::sealed_capture::Step::Transcribe { one_meeting: Some(next), .. }) => plan = next,
            Ok(_) => return plan,
            Err(error) => log::info!("the parts of the other recordings were not checked now: {error:#}"),
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn hand_part(client: &AveiaClient, owner: &Owner, pins: &mut Pins, settings: &Settings, recording: &SealedRecording, meeting: &str, into: &crate::sealed_capture::Sibling, windows: &[crate::sealed_capture::Window]) -> std::result::Result<bool, SendError> {
    let payload = crate::sealed_capture::Payload::from_finished(&recording.finished("", Vec::new()), &settings.name).within(windows);
    if payload.lines.is_empty() {
        return Ok(true);
    }
    match crate::sealed_capture::deliver_merge(client, &owner.identity, pins, &owner.email, meeting, into, &payload).await {
        Ok(()) => {
            log::info!("one meeting per call: {meeting} handed {} lines to {}", payload.lines.len(), into.meeting_id);
            Ok(true)
        }
        Err(error) if crate::sealed_capture::refused(&error) => {
            log::warn!("the part only {meeting} recorded was not handed to {}, so it keeps its own notes: {error:#}", into.meeting_id);
            Ok(false)
        }
        Err(error) => match send_error_of(error) {
            SendError::Rejected(detail) => {
                log::warn!("the server did not take the part only {meeting} recorded, so it keeps its own notes: {detail}");
                Ok(false)
            }
            failure => Err(failure),
        },
    }
}

async fn share_with_call(client: &AveiaClient, owner: &Owner, pins: &mut Pins, chosen_path: Result<std::path::PathBuf>, meeting: &str, audience: &[String]) {
    let own = crate::keys::normalized(&owner.email);
    let emails: Vec<String> = audience
        .iter()
        .map(|email| crate::keys::normalized(email))
        .filter(|email| *email != own && crate::sealed_capture::same_domain(email, &own))
        .collect();
    let chosen = chosen_path.and_then(|path| {
        let mut chosen = crate::sharing::ChosenPeople::load_from(&path)?;
        if !emails.is_empty() {
            for email in &emails {
                chosen.allow(meeting, email);
            }
            chosen.save_to(&path)?;
        }
        Ok(chosen)
    });
    let chosen = match chosen {
        Ok(chosen) => chosen,
        Err(error) => {
            log::warn!("the people of the call were not saved for {meeting}: {error:#}");
            return;
        }
    };
    let items: Vec<_> = match client.pending_wraps().await {
        Ok(items) => items.into_iter().filter(|item| item.meeting_id.eq_ignore_ascii_case(meeting)).collect(),
        Err(error) => {
            log::warn!("the people of the call were not checked for {meeting}: {error:#}");
            return;
        }
    };
    match crate::sharing::wrap_items(client, &owner.identity, pins, &chosen, &items).await {
        Ok(outcome) => log::info!("one meeting per call: {meeting} opened with {} keys, {} people wait for a key", outcome.wrapped, outcome.held.len()),
        Err(error) => log::warn!("the meeting {meeting} was not opened for the people of the call: {error:#}"),
    }
}

#[allow(clippy::too_many_arguments)]
async fn finish_sealed_capture(client: &AveiaClient, queue: &Queue, owner: &Owner, pins: &mut Pins, settings: &Settings, recording: &mut SealedRecording, session: &str, meeting: &str, title: &str, held: &mut HeldAudio) -> std::result::Result<crate::sealed_recording::Finished, SendError> {
    finish_sealed_capture_on(&ThisComputer, client, queue, owner, pins, settings, recording, session, meeting, title, held).await
}

#[allow(clippy::too_many_arguments)]
async fn finish_sealed_capture_on(host: &impl CaptureHost, client: &AveiaClient, queue: &Queue, owner: &Owner, pins: &mut Pins, settings: &Settings, recording: &mut SealedRecording, session: &str, meeting: &str, title: &str, held: &mut HeldAudio) -> std::result::Result<crate::sealed_recording::Finished, SendError> {
    let held_tab = host.heard_call(held).await;
    let step = capture_step_until_decided(client, meeting, held_tab).await?;
    let mut lines = Vec::new();
    let mut siblings = Vec::new();
    let mut transcribe = false;
    let mut one_meeting = None;
    let mut merge_into = None;
    let mut merged_into = None;
    let mut missed = Vec::new();
    let mut shared = Vec::new();
    match step {
        crate::sealed_capture::Step::Import { delivery } => match import_delivery(client, owner, pins, meeting, &settings.name, &delivery).await {
            Ok((imported, covers)) => match host.missed_windows(held, &imported, covers.as_ref()).await {
                Ok(Some(windows)) => {
                    log::info!("one transcription per call: {meeting} received the transcript of {} and misses {} parts", delivery.from_meeting_id, windows.len());
                    lines = imported;
                    missed = windows;
                }
                Ok(None) => {
                    log::info!("one transcription per call: the transcript of {} covers too little of {meeting}, transcribing the own audio", delivery.from_meeting_id);
                    transcribe = true;
                }
                Err(error) => {
                    log::warn!("the own audio of {meeting} could not be compared with the shared transcript, transcribing it whole: {error:#}");
                    transcribe = true;
                    shared = imported;
                }
            },
            Err(error) => {
                log::warn!("the delivered transcript did not open, transcribing the own audio: {error:#}");
                transcribe = true;
            }
        },
        crate::sealed_capture::Step::Transcribe { siblings: chosen_for, one_meeting: plan } => {
            transcribe = true;
            siblings = chosen_for;
            one_meeting = plan;
        }
        crate::sealed_capture::Step::Merge { into, windows } => {
            transcribe = true;
            merged_into = Some(into.meeting_id.clone());
            merge_into = Some((into, windows));
        }
        crate::sealed_capture::Step::Merged { meeting_id } => merged_into = Some(meeting_id),
        crate::sealed_capture::Step::Wait | crate::sealed_capture::Step::Done => {}
    }
    let beat = (transcribe || !missed.is_empty()).then(|| {
        let client = client.clone();
        let meeting = meeting.to_string();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(CAPTURE_BEAT_SECS)).await;
                let _ = client.capture_step(&meeting, held_tab).await;
            }
        })
    });
    let heard = if transcribe {
        match host.own_audio_lines(client, settings, session, held).await {
            Ok(found) if !found.is_empty() || shared.is_empty() => {
                lines = crate::meet_names::name_call_voices(client, meeting, &settings.name, found).await;
                Ok(())
            }
            Ok(_) => {
                lines = shared;
                Ok(())
            }
            Err(error) if !shared.is_empty() && !may_work_later(&error) => {
                log::warn!("the own audio of {meeting} does not open, keeping the shared transcript: {error:#}");
                lines = shared;
                Ok(())
            }
            Err(error) => Err(error),
        }
    } else if !missed.is_empty() {
        match host.missed_lines(client, settings, session, held, &missed).await {
            Ok(parts) => {
                add_missed(client, meeting, &settings.name, &mut lines, parts).await;
                Ok(())
            }
            Err(error) => Err(error),
        }
    } else {
        Ok(())
    };
    if let Err(error) = heard {
        if let Some(beat) = beat {
            beat.abort();
        }
        held.reason = Some(crate::held_capture::HeldReason::of(&error));
        return Err(SendError::Offline(format!("a transcrição do áudio guardado falhou: {error:#}")));
    }
    let mut changed = if lines.is_empty() { std::collections::BTreeSet::new() } else { recording.remove_prefix(&format!("{}-", &session[..SESSION_KEY_CHARS])) };
    changed.extend(recording.add(&lines));
    let mut sent = recording.send(client, &changed).await.map_err(send_error_of);
    if sent.is_ok() {
        if let Some((into, windows)) = merge_into.as_ref() {
            match hand_part(client, owner, pins, settings, recording, meeting, into, windows).await {
                Ok(true) => {}
                Ok(false) => merged_into = None,
                Err(failure) => sent = Err(failure),
            }
        }
    }
    let mut joined_from = Vec::new();
    if sent.is_ok() {
        if let Some(plan) = one_meeting.take() {
            let plan = plan_after_waiting(client, meeting, held_tab, plan).await;
            let parts = merge_deliveries(client, owner, pins, recording, meeting, &plan.merges).await;
            if !parts.changed.is_empty() {
                sent = recording.send(client, &parts.changed).await.map_err(send_error_of);
            }
            if sent.is_ok() && parts.settled() {
                if let Err(error) = client.settle_merges(meeting, &parts.imported, &parts.refused).await {
                    log::warn!("the server did not record the parts that joined {meeting}: {error:#}");
                }
            }
            one_meeting = Some(plan);
            joined_from = parts.imported;
        }
    }
    if sent.is_ok() && !lines.is_empty() && one_meeting.is_none() && merge_into.is_none() {
        if let Ok(latest) = client.capture_takers(meeting, held_tab).await {
            siblings = latest;
        }
        if !siblings.is_empty() {
            let payload = crate::sealed_capture::Payload::from_finished(&recording.finished("", Vec::new()), &settings.name).covering(held_span(held));
            let outcome = crate::sealed_capture::deliver(client, &owner.identity, pins, &owner.email, meeting, &siblings, &payload).await;
            log::info!("one capture per call: {meeting} delivered to {} and skipped {}", outcome.delivered.len(), outcome.skipped.len());
            for (skipped, reason) in &outcome.skipped {
                log::warn!("the transcript was not delivered to {skipped}: {reason}");
            }
        }
    }
    if let Some(beat) = beat {
        beat.abort();
    }
    sent?;
    held.drop_files(Some(meeting));
    if let Err(error) = client.capture_done(meeting).await {
        if !crate::sealed_capture::not_on_server(&error) {
            log::warn!("the server did not close the capture of {meeting}: {error:#}");
        }
    }
    if let Some(plan) = one_meeting {
        if !joined_from.is_empty() {
            log::info!("one meeting per call: {} other recordings joined {meeting}", joined_from.len());
        }
        share_with_call(client, owner, pins, host.chosen_people_path(), meeting, &plan.audience).await;
    }
    let prints = crate::sealed_recording::take_prints(queue, session, recording.started_at());
    let mut finished = recording.finished(title, prints);
    finished.merged_into = merged_into;
    Ok(finished)
}

pub async fn retry_held_capture(client: &AveiaClient, queue: &Queue, owner: &Owner, settings: &Settings, capture: &mut crate::held_capture::HeldCapture) -> std::result::Result<crate::sealed_recording::Finished, SendError> {
    capture.reason = None;
    let outcome = try_held_capture(client, queue, owner, settings, capture).await;
    if let Err(failure) = &outcome {
        capture.reason.get_or_insert_with(|| crate::held_capture::HeldReason::of_send(failure));
    }
    outcome
}

async fn try_held_capture(client: &AveiaClient, queue: &Queue, owner: &Owner, settings: &Settings, capture: &mut crate::held_capture::HeldCapture) -> std::result::Result<crate::sealed_recording::Finished, SendError> {
    if !capture.stopped {
        for file in capture.call.iter().chain(capture.mic.iter()) {
            if let Err(error) = audio::repair_wav(&file.path) {
                log::warn!("the audio of {} cut off by a crash was not repaired: {error:#}", capture.meeting_id);
            }
        }
        match client.stop_with_audio_following(&capture.session, "", RECOVERY_SEQUENCE).await {
            Ok(_) | Err(SendError::Rejected(_)) => capture.stopped = true,
            Err(failure) => return Err(failure),
        }
    }
    let mut recording = SealedRecording::resume_existing(client, owner, &capture.meeting_id, capture.started_at).await.map_err(send_error_of)?;
    let mut held = HeldAudio::of(capture);
    let (pins_path, mut pins) = crate::sealed_capture::load_pins();
    let outcome = finish_sealed_capture(client, queue, owner, &mut pins, settings, &mut recording, &capture.session, &capture.meeting_id, &capture.title, &mut held).await;
    crate::sealed_capture::save_pins(pins_path.as_deref(), &pins);
    capture.reason = held.reason.take();
    outcome
}

pub async fn import_pending_captures(client: &AveiaClient, owner: &Owner, own_name: &str) -> Result<usize> {
    let (pending_list, merges) = client.pending_captures().await?;
    if pending_list.is_empty() && merges.is_empty() {
        return Ok(0);
    }
    let (pins_path, mut pins) = crate::sealed_capture::load_pins();
    let mut imported = 0;
    let mut by_meeting: std::collections::BTreeMap<String, (i64, Vec<crate::sealed_capture::Delivery>)> = std::collections::BTreeMap::new();
    for merge in merges {
        by_meeting.entry(merge.meeting_id.clone()).or_insert_with(|| (merge.started_at, Vec::new())).1.push(merge.delivery);
    }
    for (meeting, (started_at, deliveries)) in by_meeting {
        if !crate::sealed_capture::claim(&meeting) {
            continue;
        }
        let outcome = import_pending_merges(client, owner, &mut pins, &meeting, started_at, &deliveries).await;
        crate::sealed_capture::release(&meeting);
        match outcome {
            Ok(Some(finished)) => {
                imported += 1;
                crate::sealed_recording::hand_off(finished);
            }
            Ok(None) => {}
            Err(error) => log::warn!("the parts recorded by others for {meeting} stay for later: {error:#}"),
        }
    }
    for pending in pending_list {
        if crate::held_capture::find(&pending.meeting_id).is_some() || !crate::sealed_capture::claim(&pending.meeting_id) {
            continue;
        }
        let outcome = import_pending(client, owner, &mut pins, own_name, &pending).await;
        crate::sealed_capture::release(&pending.meeting_id);
        match outcome {
            Ok(finished) => {
                imported += 1;
                crate::sealed_recording::hand_off(finished);
            }
            Err(error) if crate::sealed_capture::refused(&error) => {
                log::warn!("the transcript delivered to {} was refused: {error:#}", pending.meeting_id);
                let _ = client.capture_done(&pending.meeting_id).await;
            }
            Err(error) => log::warn!("the transcript delivered to {} stays for later: {error:#}", pending.meeting_id),
        }
    }
    crate::sealed_capture::save_pins(pins_path.as_deref(), &pins);
    Ok(imported)
}

async fn import_pending_merges(client: &AveiaClient, owner: &Owner, pins: &mut Pins, meeting: &str, started_at: i64, deliveries: &[crate::sealed_capture::Delivery]) -> Result<Option<crate::sealed_recording::Finished>> {
    let mut recording = SealedRecording::resume_existing(client, owner, meeting, started_at).await?;
    let parts = merge_deliveries(client, owner, pins, &mut recording, meeting, deliveries).await;
    if !parts.changed.is_empty() {
        recording.send(client, &parts.changed).await?;
    }
    client.settle_merges(meeting, &parts.imported, &parts.refused).await?;
    Ok((!parts.changed.is_empty()).then(|| recording.finished("", Vec::new())))
}

async fn import_pending(client: &AveiaClient, owner: &Owner, pins: &mut Pins, own_name: &str, pending: &crate::sealed_capture::PendingDelivery) -> Result<crate::sealed_recording::Finished> {
    let (lines, _) = import_delivery(client, owner, pins, &pending.meeting_id, own_name, &pending.delivery).await?;
    let mut recording = SealedRecording::resume_existing(client, owner, &pending.meeting_id, pending.started_at).await?;
    let changed = recording.add(&lines);
    recording.send(client, &changed).await?;
    client.capture_done(&pending.meeting_id).await?;
    Ok(recording.finished("", Vec::new()))
}

pub async fn start(app: Events, shared: Arc<Shared>, settings: Settings, client: AveiaClient, title: String, transcription: Transcription, origin: MeetingOrigin) -> Result<Recording> {
    let owner = client.end_to_end_owner(&settings).await?.map(Arc::new);
    let deferred = owner.is_some() && !settings.live_transcript;
    let transcriber = match (owner.is_some(), transcription) {
        (true, _) => Some(Arc::new(KeyTranscriber::new(client.clone())) as Arc<dyn Transcriber>),
        (false, Transcription::Server) => None,
        (false, Transcription::PersonalKey) => Some(transcriber_for(&shared, &settings).await?),
        (false, Transcription::Unavailable) => return Err(anyhow!("coloque a chave da ElevenLabs em Configurações")),
    };
    let server = transcriber.is_none();
    let session = uuid::Uuid::new_v4().simple().to_string();
    let audio_folder = if server {
        shared.queue.open_audio_session(&session, &title)?;
        Some(upload::audio_folder(&session)?)
    } else {
        None
    };
    let stop = Arc::new(AtomicBool::new(false));
    let stopped_by_silence = Arc::new(AtomicBool::new(false));
    let paused = Arc::new(AtomicBool::new(false));
    let ended = Arc::new(AtomicBool::new(false));
    let done = Arc::new(tokio::sync::Notify::new());
    let started_at = now_millis();
    let (block_tx, mut block_rx) = mpsc::channel::<Block>(64);
    let (segment_tx, mut segment_rx) = mpsc::channel::<Segment>(32);

    shared.status.lock().await.microphone_notice = None;
    if permission::current() == Permission::Undecided {
        permission::ask();
    }
    let microphone = audio::start_mic(block_tx.clone(), settings.microphone.clone(), microphone_notices(app.clone(), shared.clone()), stop.clone())?;
    let mut system_audio = false;
    let mut warning: Option<String> = None;
    if settings.capture_system {
        match audio::start_system(block_tx.clone(), stop.clone()).await {
            Ok(()) => system_audio = true,
            Err(error) => warning = Some(format!("Gravando só o microfone: {error}")),
        }
    }
    drop(block_tx);
    let separates_speakers = system_audio && settings.separate_speakers && (!server || settings.speaker_separation);
    let whole = |kind: ChunkKind| match WholeAudio::create(&session, kind) {
        Ok(audio) => Some(audio),
        Err(error) => {
            log::warn!("the whole {} audio of {session} is not kept on disk, so it cannot be recovered: {error:#}", kind.key());
            None
        }
    };
    let mut call_audio = if system_audio && (separates_speakers || !server) { whole(ChunkKind::Tab) } else { None };
    let mut mic_audio = if !server || settings.speaker_separation { whole(ChunkKind::Mic) } else { None };
    let lost = Arc::new(AtomicBool::new(false));
    let kept_call = call_audio.is_some().then(|| audio::whole_audio_path(&session, ChunkKind::Tab).ok()).flatten();
    let kept_mic = mic_audio.is_some().then(|| audio::whole_audio_path(&session, ChunkKind::Mic).ok()).flatten();
    let (call_tx, call_rx) = tokio::sync::oneshot::channel::<FinishedAudio>();

    {
        let mut status = shared.status.lock().await;
        let microphone_notice = status.microphone_notice.take();
        let finishing = status.finishing;
        *status = StatusEvent { recording: true, session: Some(session.clone()), title: title.clone(), started_at: Some(started_at), system_audio, warning, microphone_notice, finishing, sealed: owner.is_some(), ..StatusEvent::default() };
    }
    emit_status(&app, &shared).await;

    let chunk_app = app.clone();
    let chunk_shared = shared.clone();
    let chunk_stop = stop.clone();
    let chunk_paused = paused.clone();
    let chunk_session = session.clone();
    let hearing = Arc::new(std::sync::Mutex::new(Hearing::default()));
    let chunk_hearing = hearing.clone();
    let chunk_microphone = microphone.clone();
    tokio::spawn(async move {
        let mut problem_shown = None;
        let mut ticks = tokio::time::interval(std::time::Duration::from_millis(TICK_MS));
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut chunkers: HashMap<&'static str, Chunker> = HashMap::new();
        chunkers.insert("mic", Chunker::new(Source::Mic));
        chunkers.insert("sys", Chunker::new(Source::System));
        let mut canceller = EchoCanceller::new();
        let mut levels = LevelEvent { mic: 0.0, system: 0.0 };
        let mut last_level = std::time::Instant::now();
        loop {
            let block = tokio::select! {
                block = block_rx.recv() => match block {
                    Some(block) => Some(block),
                    None => break,
                },
                _ = ticks.tick() => None,
            };
            if chunk_stop.load(Ordering::Relaxed) {
                break;
            }
            let Some(block) = block else {
                let problem = {
                    let paused = chunk_paused.load(Ordering::Relaxed);
                    let mut hearing = listen(&chunk_hearing);
                    hearing.tick(now_millis(), paused);
                    if hearing.permission(permission::current()) {
                        log::info!("the microphone permission came, opening the microphone again");
                        chunk_microphone.open_again();
                    }
                    if paused { None } else { hearing.problem() }
                };
                if problem != problem_shown {
                    problem_shown = problem;
                    show_hearing(&chunk_app, &chunk_shared, &chunk_session, problem, &chunk_microphone).await;
                }
                continue;
            };
            if chunk_paused.load(Ordering::Relaxed) {
                for held in canceller.flush() {
                    keep_whole(&mut mic_audio, &held);
                    if let Some(segment) = chunkers.get_mut(held.source.key()).and_then(|chunker| chunker.push(&held.samples, held.at)) {
                        let _ = segment_tx.send(segment).await;
                    }
                }
                for chunker in chunkers.values_mut() {
                    if let Some(segment) = chunker.take() {
                        let _ = segment_tx.send(segment).await;
                    }
                }
                if levels.mic != 0.0 || levels.system != 0.0 {
                    levels = LevelEvent { mic: 0.0, system: 0.0 };
                    chunk_app.emit(CoreEvent::Level(levels.clone()));
                }
                continue;
            }
            let level = audio::rms(&block.samples);
            listen(&chunk_hearing).hear(block.source, level);
            match block.source {
                Source::Mic => levels.mic = level,
                Source::System => {
                    levels.system = level;
                    canceller.hear_call(&block.samples);
                    keep_whole(&mut call_audio, &block);
                }
            }
            if last_level.elapsed().as_millis() > 150 {
                last_level = std::time::Instant::now();
                chunk_app.emit(CoreEvent::Level(levels.clone()));
            }
            let block = match block.source {
                Source::Mic => canceller.clean(block),
                Source::System => Some(block),
            };
            let Some(block) = block else { continue };
            if block.source == Source::Mic {
                keep_whole(&mut mic_audio, &block);
            }
            if let Some(chunker) = chunkers.get_mut(block.source.key()) {
                if let Some(segment) = chunker.push(&block.samples, block.at) {
                    let _ = segment_tx.send(segment).await;
                }
            }
        }
        for held in canceller.flush() {
            keep_whole(&mut mic_audio, &held);
            if let Some(segment) = chunkers.get_mut(held.source.key()).and_then(|chunker| chunker.push(&held.samples, held.at)) {
                let _ = segment_tx.send(segment).await;
            }
        }
        for chunker in chunkers.values_mut() {
            if let Some(segment) = chunker.take() {
                let _ = segment_tx.send(segment).await;
            }
        }
        let _ = call_tx.send(FinishedAudio { call: call_audio.and_then(WholeAudio::finish), mic: mic_audio.and_then(WholeAudio::finish) });
    });

    let worker_app = app.clone();
    let worker_shared = shared.clone();
    let worker_session = session.clone();
    let language = settings.language.clone();
    let counter = Arc::new(AtomicU64::new(0));
    let worker_done = done.clone();
    let worker_lost = lost.clone();
    let worker_hearing = hearing.clone();
    tokio::spawn(async move {
        while let Some(segment) = segment_rx.recv().await {
            if deferred {
                continue;
            }
            let Some(transcriber) = transcriber.clone() else {
                let stored = audio_folder.as_deref().ok_or_else(|| anyhow!("sem pasta")).and_then(|folder| audio::store_segment(folder, &segment));
                let queued = stored.and_then(|path| worker_shared.queue.push_chunk(&worker_session, ChunkKind::of(segment.source), segment.started_at, audio::duration_ms(&segment.pcm), &path));
                if let Some(mut status) = own_status(&worker_shared, &worker_session).await {
                    match queued {
                        Ok(()) => status.pending = worker_shared.queue.pending_chunks(&worker_session).unwrap_or(0),
                        Err(error) => status.error = Some(format!("Não consegui guardar um trecho de áudio: {error}")),
                    }
                }
                emit_status(&worker_app, &worker_shared).await;
                continue;
            };
            if let Some(mut status) = own_status(&worker_shared, &worker_session).await {
                status.transcribing += 1;
            }
            emit_status(&worker_app, &worker_shared).await;
            let language = language.clone();
            let pcm = segment.pcm;
            let audio_ms = audio::duration_ms(&pcm);
            let outcome = tokio::task::spawn_blocking(move || transcriber.transcribe(&pcm, &language)).await;
            let text = match outcome {
                Ok(Ok(text)) => {
                    let mut hearing = listen(&worker_hearing);
                    if text.is_empty() {
                        hearing.no_words(audio_ms);
                    } else {
                        hearing.words(segment.source, segment.started_at + audio_ms);
                    }
                    text
                }
                Ok(Err(error)) => {
                    worker_lost.store(true, Ordering::Relaxed);
                    if let Some(mut status) = own_status(&worker_shared, &worker_session).await {
                        status.error = Some(format!("Transcrição falhou: {error}. O áudio inteiro fica guardado neste computador."));
                    }
                    String::new()
                }
                Err(_) => {
                    worker_lost.store(true, Ordering::Relaxed);
                    String::new()
                }
            };
            if let Some(mut status) = own_status(&worker_shared, &worker_session).await {
                status.transcribing = status.transcribing.saturating_sub(1);
            }
            if !text.is_empty() {
                let n = counter.fetch_add(1, Ordering::Relaxed) + 1;
                let line = Line { key: format!("{}-{}-{:05}", &worker_session[..SESSION_KEY_CHARS], segment.source.key(), n), speaker: segment.source.speaker().to_string(), text, seen_at: segment.started_at };
                if worker_shared.queue.insert(&worker_session, &line).is_err() {
                    worker_lost.store(true, Ordering::Relaxed);
                } else {
                    worker_app.emit(CoreEvent::Line(LineEvent { key: line.key.clone(), speaker: line.speaker.clone(), text: line.text.clone(), seen_at: line.seen_at, source: segment.source }));
                }
            }
            emit_status(&worker_app, &worker_shared).await;
        }
        worker_done.notify_one();
    });

    let flush_app = app.clone();
    let flush_shared = shared.clone();
    let flush_session = session.clone();
    let flush_stop = stop.clone();
    let flush_silence = stopped_by_silence.clone();
    let flush_done = done.clone();
    let flush_title = title.clone();
    let separation = settings.clone();
    let mut call_rx = Some(call_rx);
    let mut replace_call = false;
    let flush_owner = owner.clone();
    let flush_lost = lost.clone();
    let flush_ended = ended.clone();
    let live = !server && !deferred;
    tokio::spawn(async move {
        let mut sealed_recording: Option<SealedRecording> = None;
        let sealed_keys = aveia_e2e::MeetingKeys::generate();
        let mut sequence: u64 = 0;
        let mut started = false;
        let mut meeting_id: Option<String> = None;
        let mut held_call: Option<(std::path::PathBuf, i64)> = None;
        let mut held_mic: Option<(std::path::PathBuf, i64)> = None;
        let mut call_attempts: u32 = 0;
        let mut mic_attempts: u32 = 0;
        let mut backoff_ms: u64 = FLUSH_EVERY_MS;
        let mut transcription_finished = false;
        let mut audio_follows: Option<bool> = None;
        let mut finish_whole = deferred;
        let mut live_audio = HeldAudio::default();
        let mut last_beat = std::time::Instant::now();
        loop {
            let stopping = flush_stop.load(Ordering::Relaxed);
            if stopping && !transcription_finished {
                let _ = tokio::time::timeout(std::time::Duration::from_secs(120), flush_done.notified()).await;
                transcription_finished = true;
                let finished_audio = match call_rx.take() {
                    Some(receiver) => receiver.await.unwrap_or_default(),
                    None => FinishedAudio::default(),
                };
                if live && flush_owner.is_some() && flush_lost.load(Ordering::Relaxed) && (finished_audio.call.is_some() || finished_audio.mic.is_some()) {
                    log::warn!("part of the live transcript of {flush_session} failed, so the whole audio is transcribed at the end");
                    finish_whole = true;
                    let _ = flush_shared.queue.forget_unsent_with_prefix(&flush_session, "");
                }
                if server || finish_whole {
                    held_mic = finished_audio.mic;
                } else {
                    live_audio.mic = finished_audio.mic;
                }
                if let Some((path, call_started_at)) = finished_audio.call {
                    if server || finish_whole {
                        held_call = Some((path, call_started_at));
                    } else {
                        let job_settings = separation.clone();
                        let job_path = path.clone();
                        let scribe = match flush_owner.as_ref() {
                            Some(_) => Some(crate::sealed_recording::SealedScribe::fetch(&client, &job_settings.language).await),
                            None => None,
                        };
                        let job_client = client.clone();
                        let runtime = tokio::runtime::Handle::current();
                        let outcome = tokio::task::spawn_blocking(move || match scribe {
                            Some(scribe) => {
                                let read_call = || std::fs::read(&job_path).map_err(|_| anyhow!("não consegui ler o áudio da chamada"));
                                Ok(scribe?.transcribe(&runtime, &job_client, read_call, true)?.utterances)
                            }
                            None => {
                                let key = crate::settings::elevenlabs_api_key().ok_or_else(|| anyhow!("sem a chave da ElevenLabs"))?;
                                crate::transcribe::separate_speakers(&job_settings.elevenlabs_model, &key, &job_settings.language, &job_path)
                            }
                        })
                        .await;
                        live_audio.call = Some((path, call_started_at));
                        match outcome {
                            Ok(Ok(utterances)) if !utterances.is_empty() => {
                                let prefix = &flush_session[..SESSION_KEY_CHARS];
                                let mut lines = utterance_lines(prefix, "dia", &|index| format!("{ANONYMOUS_SPEAKER} {index}"), call_started_at, &utterances);
                                if let (Some(_), Some(meeting)) = (flush_owner.as_ref(), meeting_id.as_deref()) {
                                    lines = crate::meet_names::name_call_voices(&client, meeting, &separation.name, lines).await;
                                }
                                let _ = flush_shared.queue.forget_unsent_with_prefix(&flush_session, &format!("{prefix}-sys-"));
                                for line in &lines {
                                    let _ = flush_shared.queue.insert(&flush_session, line);
                                }
                                replace_call = true;
                            }
                            Ok(Ok(_)) => {}
                            Ok(Err(error)) => {
                                if let Some(mut status) = own_status(&flush_shared, &flush_session).await {
                                    status.warning = Some(format!("Não consegui separar quem fala: {error}. As falas da chamada ficaram juntas."));
                                }
                            }
                            Err(_) => {}
                        }
                    }
                }
            }
            if finish_whole && stopping && transcription_finished && started {
                if let (Some(owner), Some(meeting), Some(recording)) = (flush_owner.as_deref(), meeting_id.clone(), sealed_recording.as_mut()) {
                    sequence += 1;
                    match client.stop_with_audio_following(&flush_session, "", sequence).await {
                        Ok(_) | Err(SendError::Rejected(_)) => {}
                        Err(SendError::Unauthorized) => {
                            refuse_token(&flush_app, &flush_shared, &flush_session).await;
                            break;
                        }
                        Err(SendError::Offline(_)) => {
                            backoff_ms = (backoff_ms * 2).min(60_000);
                            tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
                            continue;
                        }
                    }
                    let claimed = crate::sealed_capture::claim(&meeting);
                    let mut held = HeldAudio { call: held_call.take(), mic: held_mic.take(), reason: None };
                    let (pins_path, mut pins) = crate::sealed_capture::load_pins();
                    let outcome = finish_sealed_capture(&client, &flush_shared.queue, owner, &mut pins, &separation, recording, &flush_session, &meeting, &flush_title, &mut held).await;
                    crate::sealed_capture::save_pins(pins_path.as_deref(), &pins);
                    if outcome.is_ok() {
                        crate::held_capture::forget(&meeting);
                    }
                    if let Err(failure) = &outcome {
                        if held.keep_for_retry(&meeting, &flush_session, recording.started_at(), &flush_title, failure) {
                            log::warn!("the held audio of {meeting} stays on this computer and will be transcribed again");
                        } else {
                            log::warn!("the held audio of {meeting} stays in the recordings folder without a retry");
                            held.leave_files();
                        }
                    }
                    held.drop_files(Some(&meeting));
                    crate::held_capture::mark_recording(&meeting, false);
                    if claimed {
                        crate::sealed_capture::release(&meeting);
                    }
                    match outcome {
                        Ok(finished) => crate::sealed_recording::hand_off(finished),
                        Err(SendError::Unauthorized) => refuse_token(&flush_app, &flush_shared, &flush_session).await,
                        Err(failure) => log::warn!("the sealed recording did not finish its capture: {failure}"),
                    }
                    break;
                }
            }
            if deferred && started && !stopping && last_beat.elapsed().as_secs() >= RECORDING_BEAT_SECS {
                last_beat = std::time::Instant::now();
                sequence += 1;
                if let Err(SendError::Unauthorized) = client.send_continuing(&flush_session, "", "", &[], sequence, false, &MeetingOrigin::default()).await {
                    refuse_token(&flush_app, &flush_shared, &flush_session).await;
                    break;
                }
            }
            if server && stopping && transcription_finished && started && audio_follows.is_none() {
                sequence += 1;
                match client.stop_with_audio_following(&flush_session, &flush_title, sequence).await {
                    Ok(answer) => {
                        backoff_ms = FLUSH_EVERY_MS;
                        audio_follows = Some(answer.audio_follows);
                    }
                    Err(SendError::Unauthorized) => {
                        refuse_token(&flush_app, &flush_shared, &flush_session).await;
                        break;
                    }
                    Err(SendError::Rejected(_)) => audio_follows = Some(false),
                    Err(SendError::Offline(_)) => {
                        backoff_ms = (backoff_ms * 2).min(60_000);
                        tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
                        continue;
                    }
                }
                if audio_follows == Some(false) {
                    held_call = None;
                    held_mic = None;
                }
            }
            if let (true, Some(meeting)) = (server && started, meeting_id.as_deref()) {
                let announced = audio_follows.is_some();
                let round = upload::upload_round(&client, &flush_shared.queue, &flush_session, meeting, &|| server && !announced && flush_stop.load(Ordering::Relaxed)).await;
                let more = round.more;
                note_words(&hearing, &round.outcomes);
                if own_status(&flush_shared, &flush_session).await.is_some() {
                    apply_outcomes(&flush_app, &flush_shared, &flush_session, round.outcomes).await;
                }
                match round.failure {
                    Some(SendError::Unauthorized) => {
                        refuse_token(&flush_app, &flush_shared, &flush_session).await;
                        break;
                    }
                    Some(failure) => {
                        log::warn!("audio upload failed, kept for retry: {failure}");
                        if let Some(mut status) = own_status(&flush_shared, &flush_session).await {
                            status.offline = true;
                        }
                        emit_status(&flush_app, &flush_shared).await;
                        backoff_ms = (backoff_ms * 2).min(60_000);
                        tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
                        continue;
                    }
                    None => {
                        if let Some(mut status) = own_status(&flush_shared, &flush_session).await {
                            status.offline = false;
                        }
                        emit_status(&flush_app, &flush_shared).await;
                        if more {
                            continue;
                        }
                    }
                }
                let chunks_pending = flush_shared.queue.fresh_chunks(&flush_session).unwrap_or(0);
                if held_call.is_some() && upload::call_step(transcription_finished, chunks_pending) == upload::CallStep::Send {
                    if let Some((path, call_started_at)) = held_call.clone() {
                        let outcome = upload::separate_speakers(&client, meeting, &path, call_started_at).await;
                        call_attempts += 1;
                        if upload::keeps_call_audio(&outcome, call_attempts) {
                            if let Some(mut status) = own_status(&flush_shared, &flush_session).await {
                                status.warning = Some(format!("Não consegui separar quem fala agora ({}). O som da chamada fica guardado e vou tentar de novo.", outcome.err().map(|error| error.to_string()).unwrap_or_default()));
                            }
                            emit_status(&flush_app, &flush_shared).await;
                            backoff_ms = (backoff_ms * 2).clamp(CALL_AUDIO_RETRY_MS, 60_000);
                            tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
                            continue;
                        }
                        held_call = None;
                        match outcome {
                            Ok(_) if call_attempts > 1 => {
                                if let Some(mut status) = own_status(&flush_shared, &flush_session).await {
                                    status.warning = None;
                                }
                            }
                            Ok(_) => {}
                            Err(SendError::Unauthorized) => {
                                refuse_token(&flush_app, &flush_shared, &flush_session).await;
                                break;
                            }
                            Err(error) => {
                                if let Some(mut status) = own_status(&flush_shared, &flush_session).await {
                                    status.warning = Some(format!("Não consegui separar quem fala ({error}). As falas da chamada ficaram juntas."));
                                }
                            }
                        }
                    }
                }
                if held_call.is_none() && held_mic.is_some() && upload::call_step(transcription_finished, chunks_pending) == upload::CallStep::Send {
                    if let Some((path, mic_started_at)) = held_mic.clone() {
                        let outcome = upload::transcribe_whole_mic(&client, meeting, &path, mic_started_at).await;
                        mic_attempts += 1;
                        if upload::keeps_call_audio(&outcome, mic_attempts) {
                            backoff_ms = (backoff_ms * 2).clamp(CALL_AUDIO_RETRY_MS, 60_000);
                            tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
                            continue;
                        }
                        held_mic = None;
                        match outcome {
                            Ok(_) => {}
                            Err(SendError::Unauthorized) => {
                                refuse_token(&flush_app, &flush_shared, &flush_session).await;
                                break;
                            }
                            Err(error) => log::warn!("a voz inteira do microfone não subiu, ficam as falas dos trechos: {error}"),
                        }
                    }
                }
            }
            if let (true, true, Some(meeting)) = (flush_owner.is_none(), started, meeting_id.as_deref()) {
                if let Err(failure) = upload::upload_screenshots(&client, &flush_shared.queue, &flush_session, meeting).await {
                    log::warn!("a print não subiu agora: {failure}");
                }
            }
            let screenshots_waiting = flush_owner.is_none() && started && meeting_id.is_some() && flush_shared.queue.pending_screenshots(&flush_session).unwrap_or(0) > 0;
            let audio_waiting = screenshots_waiting || (server && (held_call.is_some() || held_mic.is_some() || flush_shared.queue.fresh_chunks(&flush_session).unwrap_or(0) > 0));
            if let Some(follows) = audio_follows {
                if !audio_waiting {
                    if let (true, Some(meeting)) = (follows, meeting_id.as_deref()) {
                        let reason = if flush_silence.load(Ordering::Relaxed) { StopReason::Silence } else { StopReason::Asked };
                        match client.audio_done(meeting, reason).await {
                            Ok(_) | Err(SendError::Rejected(_)) => {}
                            Err(SendError::Unauthorized) => break,
                            Err(SendError::Offline(_)) => {
                                backoff_ms = (backoff_ms * 2).min(60_000);
                                tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
                                continue;
                            }
                        }
                    }
                    upload::finish_audio_session(&flush_shared.queue, &flush_session);
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
                continue;
            }
            let lines = flush_shared.queue.unsent(&flush_session, BATCH).unwrap_or_default();
            let command = if !started { "start" } else if stopping && transcription_finished && lines.is_empty() && !audio_waiting { "stop" } else { "" };
            if !lines.is_empty() || !command.is_empty() {
                sequence += 1;
                let outcome = match flush_owner.as_deref() {
                    Some(owner) => sealed_round(&client, &flush_shared.queue, owner, &sealed_keys, &mut sealed_recording, &flush_session, command, &flush_title, &lines, sequence, replace_call && !lines.is_empty(), &origin, started_at).await,
                    None => client.send_continuing(&flush_session, command, &flush_title, &lines, sequence, replace_call && !lines.is_empty(), &origin).await,
                };
                match outcome {
                    Ok(answer) => {
                        backoff_ms = FLUSH_EVERY_MS;
                        if !lines.is_empty() {
                            replace_call = false;
                        }
                        if !lines.is_empty() {
                            let _ = flush_shared.queue.mark_sent(&lines);
                        }
                        if command == "start" {
                            started = true;
                            if let Some(id) = answer.meeting_id.clone() {
                                if server {
                                    let _ = flush_shared.queue.set_meeting_id(&flush_session, &id);
                                }
                                if flush_owner.is_some() && (kept_call.is_some() || kept_mic.is_some()) {
                                    let base = sealed_recording.as_ref().map(SealedRecording::started_at).unwrap_or(started_at);
                                    crate::held_capture::mark_recording(&id, true);
                                    if let Err(error) = crate::held_capture::keep(&crate::held_capture::HeldCapture::while_recording(&id, &flush_session, base, &flush_title, kept_call.clone(), kept_mic.clone())) {
                                        log::warn!("the audio of {id} has no recovery record while recording: {error:#}");
                                    }
                                }
                                meeting_id = Some(id);
                            }
                        }
                        if let Some(mut status) = own_status(&flush_shared, &flush_session).await {
                            status.sent += lines.len();
                            status.pending = flush_shared.queue.pending(&flush_session).unwrap_or(0);
                            status.meeting_url = answer.url.clone().or(status.meeting_url.clone());
                            status.meeting_id = answer.meeting_id.clone().or_else(|| answer.url.as_deref().and_then(crate::library::meeting_id_from_url)).or(status.meeting_id.clone());
                            if let Some(server_started) = answer.started_at {
                                status.started_at = Some(server_started);
                            }
                            if started && !answer.recording && command != "stop" {
                                status.warning = Some("O servidor encerrou esta gravação. Pare e comece outra.".to_string());
                            }
                            status.error = None;
                            status.offline = false;
                        }
                        if command == "stop" {
                            if server {
                                upload::finish_audio_session(&flush_shared.queue, &flush_session);
                            }
                            if live {
                                finish_live_audio(&flush_session, meeting_id.as_deref(), flush_lost.load(Ordering::Relaxed), &mut live_audio);
                                if live_audio.call.is_some() || live_audio.mic.is_some() {
                                    if let Some(mut status) = own_status(&flush_shared, &flush_session).await {
                                        status.warning = Some("Parte da fala não foi transcrita. O áudio inteiro ficou guardado na pasta de gravações do ZumZum.".to_string());
                                    }
                                }
                                live_audio.leave_files();
                            }
                            break;
                        }
                    }
                    Err(SendError::Unauthorized) => {
                        refuse_token(&flush_app, &flush_shared, &flush_session).await;
                        break;
                    }
                    Err(SendError::Rejected(detail)) if command == "start" && refused_for_version(&detail) => {
                        refuse_start(&flush_app, &flush_shared, &flush_session, UPDATE_NOTICE.to_string()).await;
                        break;
                    }
                    Err(SendError::Rejected(detail)) if command == "start" && origin.continue_meeting_id.is_some() => {
                        refuse_start(&flush_app, &flush_shared, &flush_session, refusal_message(&detail)).await;
                        break;
                    }
                    Err(SendError::Rejected(detail)) if flush_owner.is_some() && command == "start" => {
                        refuse_start(&flush_app, &flush_shared, &flush_session, format!("A gravação cifrada não começou: {detail}")).await;
                        break;
                    }
                    Err(SendError::Rejected(detail)) if flush_owner.is_none() && command == "start" && refused_open_start(&detail) => {
                        if let Some(mut status) = own_status(&flush_shared, &flush_session).await {
                            status.error = Some(SEALED_ONLY_NOTICE.to_string());
                        }
                        if stopping && transcription_finished {
                            break;
                        }
                    }
                    Err(SendError::Rejected(detail)) => {
                        let _ = flush_shared.queue.mark_sent(&lines);
                        if live && !lines.is_empty() {
                            flush_lost.store(true, Ordering::Relaxed);
                        }
                        if let Some(mut status) = own_status(&flush_shared, &flush_session).await {
                            status.error = Some(format!("O servidor recusou um lote: {detail}"));
                        }
                    }
                    Err(SendError::Offline(detail)) => {
                        log::warn!("lines upload failed, kept for retry: {detail}");
                        if let Some(mut status) = own_status(&flush_shared, &flush_session).await {
                            status.offline = true;
                            status.pending = flush_shared.queue.pending(&flush_session).unwrap_or(0);
                        }
                        backoff_ms = (backoff_ms * 2).min(60_000);
                    }
                }
                emit_status(&flush_app, &flush_shared).await;
                if !lines.is_empty() && lines.len() >= BATCH {
                    continue;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
        }
        end(&flush_stop, &flush_ended);
        finished(&flush_app, &flush_shared, &flush_session).await;
    });

    Ok(Recording { stop, stopped_by_silence, paused, microphone, ended })
}

fn listen(hearing: &std::sync::Mutex<Hearing>) -> std::sync::MutexGuard<'_, Hearing> {
    hearing.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn note_words(hearing: &std::sync::Mutex<Hearing>, outcomes: &[Outcome]) {
    let mut hearing = listen(hearing);
    for outcome in outcomes {
        match outcome {
            Outcome::Transcribed { source, at, heard, .. } if !heard.is_empty() => hearing.words(*source, *at),
            Outcome::Transcribed { wordless_ms, .. } if *wordless_ms > 0 => hearing.no_words(*wordless_ms),
            _ => {}
        }
    }
}

const LABEL_PATIENCE: std::time::Duration = std::time::Duration::from_secs(2);

async fn show_hearing(app: &Events, shared: &Shared, session: &str, problem: Option<Problem>, microphone: &audio::microphone::MicHandle) {
    match problem {
        Some(problem) => log::warn!("recording {session} has a hearing problem: {problem:?}"),
        None => log::info!("recording {session} hears again"),
    }
    let warning = match problem {
        Some(problem) => {
            let microphone = microphone.clone();
            let label = tokio::time::timeout(LABEL_PATIENCE, tokio::task::spawn_blocking(move || microphone.label())).await;
            Some(Warning { problem, microphone: label.ok().and_then(Result::ok).flatten() })
        }
        None => None,
    };
    let Some(mut status) = own_status(shared, session).await else { return };
    status.hearing = warning;
    drop(status);
    emit_status(app, shared).await;
}

fn microphone_notices(app: Events, shared: Arc<Shared>) -> audio::microphone::Notify {
    let runtime = tokio::runtime::Handle::current();
    Box::new(move |notice| {
        let text = audio::microphone::notice_text(&notice);
        let app = app.clone();
        let shared = shared.clone();
        runtime.spawn(async move {
            let mut status = shared.status.lock().await;
            if status.microphone_notice == text {
                return;
            }
            status.microphone_notice = text;
            drop(status);
            emit_status(&app, &shared).await;
        });
    })
}

pub fn switch_microphone(recording: &Recording, wanted: Option<audio::microphone::Microphone>) {
    recording.microphone.switch(wanted);
}

pub async fn stop(recording: &Recording, reason: StopReason) {
    recording.stopped_by_silence.store(reason == StopReason::Silence, Ordering::Relaxed);
    recording.stop.store(true, Ordering::Relaxed);
}

pub fn set_paused(recording: &Recording, paused: bool) -> bool {
    recording.paused.swap(paused, Ordering::Relaxed) != paused
}

pub enum OrphanSealing {
    Open,
    Hold,
    Seal { owner: Box<Owner>, language: String },
}

fn refusal_message(detail: &str) -> String {
    let message = detail.find('{').and_then(|start| serde_json::from_str::<serde_json::Value>(&detail[start..]).ok()).and_then(|body| body.get("message").and_then(serde_json::Value::as_str).map(str::to_string));
    message.filter(|text| !text.trim().is_empty()).unwrap_or_else(|| format!("A gravação não continuou: {detail}"))
}

fn refused_open_start(detail: &str) -> bool {
    detail.contains(SEALED_ONLY_REFUSAL)
}

fn refused_for_version(detail: &str) -> bool {
    detail.contains(UPDATE_REFUSAL)
}

async fn transcribe_chunk(scribe: &crate::sealed_recording::SealedScribe, client: &AveiaClient, chunk: &crate::queue::AudioChunk) -> Result<String> {
    let job_scribe = scribe.clone();
    let job_client = client.clone();
    let path = chunk.path.clone();
    let runtime = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        let read_kept = || std::fs::read(&path).map_err(|_| anyhow!("não consegui ler o trecho guardado"));
        Ok(crate::transcribe::clean(&job_scribe.transcribe(&runtime, &job_client, read_kept, false)?.text))
    })
    .await?
}

async fn transcribe_kept_chunks(client: &AveiaClient, language: &str, session: &str, chunks: &[crate::queue::AudioChunk]) -> Result<Vec<Line>> {
    let scribe = crate::sealed_recording::SealedScribe::fetch(client, language).await?;
    let prefix = session.get(..SESSION_KEY_CHARS).unwrap_or(session);
    let mut counted: HashMap<&'static str, usize> = HashMap::new();
    let mut lines = Vec::new();
    for chunk in chunks {
        let source = chunk.kind.source();
        let text = match transcribe_chunk(&scribe, client, chunk).await {
            Ok(text) => text,
            Err(_) if !chunk.path.exists() => continue,
            Err(error) => return Err(error),
        };
        if text.is_empty() {
            continue;
        }
        let n = counted.entry(source.key()).or_default();
        *n += 1;
        lines.push(Line { key: format!("{prefix}-{}-{:05}", source.key(), n), speaker: source.speaker().to_string(), text, seen_at: chunk.at });
    }
    Ok(lines)
}

async fn open_sealed_for_kept_audio(shared: &Shared, client: &AveiaClient, owner: &Owner, session: &str, base: i64) -> std::result::Result<SealedRecording, SendError> {
    let keys = aveia_e2e::MeetingKeys::generate();
    let wraps = crate::sealed_recording::owner_wraps(&keys, owner).map_err(|error| SendError::Rejected(error.to_string()))?;
    let answer = client.start_sealed_kept(session, RECOVERY_SEQUENCE, &crate::sealed_recording::start_body(&wraps), base).await?;
    let id = answer.meeting_id.ok_or_else(|| SendError::Offline("o servidor não devolveu a reunião".to_string()))?;
    if !answer.sealed {
        return Err(SendError::Rejected("o ZumZum não confirmou que a reunião é cifrada, então nada foi enviado.".to_string()));
    }
    crate::sealed::remember(&id);
    let _ = shared.queue.set_meeting_id(session, &id);
    Ok(SealedRecording::with_keys(&id, base, keys))
}

async fn sealed_meeting_to_resume(client: &AveiaClient, owner: &Owner, known: Option<&str>) -> std::result::Result<Option<SealedRecording>, SendError> {
    let Some(id) = known else { return Ok(None) };
    SealedRecording::existing(client, owner, id).await.map_err(send_error_of)
}

async fn seal_kept_audio(shared: &Shared, client: &AveiaClient, owner: &Owner, language: &str, session: &str, title: &str, known: Option<&str>) -> std::result::Result<(), SendError> {
    let chunks = shared.queue.session_chunks(session).map_err(|error| SendError::Offline(error.to_string()))?;
    let Some(base) = chunks.iter().map(|chunk| chunk.at).min() else {
        upload::finish_audio_session(&shared.queue, session);
        return Ok(());
    };
    let resumed = sealed_meeting_to_resume(client, owner, known).await?;
    let lines = transcribe_kept_chunks(client, language, session, &chunks).await.map_err(send_error_of)?;
    seal_kept_lines(shared, client, owner, session, title, resumed, &chunks, base, &lines).await
}

#[allow(clippy::too_many_arguments)]
async fn seal_kept_lines(shared: &Shared, client: &AveiaClient, owner: &Owner, session: &str, title: &str, resumed: Option<SealedRecording>, chunks: &[crate::queue::AudioChunk], base: i64, lines: &[Line]) -> std::result::Result<(), SendError> {
    let mut recording = match resumed {
        Some(recording) => recording.counted_from(base),
        None => open_sealed_for_kept_audio(shared, client, owner, session, base).await?,
    };
    let mut changed = recording.clear_lines();
    changed.extend(recording.add(lines));
    recording.send(client, &changed).await.map_err(send_error_of)?;
    match client.send_kept(session, "stop", "", RECOVERY_SEQUENCE + 1, recorded_span(chunks).map(|(_, end)| end)).await {
        Ok(_) | Err(SendError::Rejected(_)) => {}
        Err(failure) => return Err(failure),
    }
    let prints = crate::sealed_recording::take_prints(&shared.queue, session, base);
    crate::sealed_recording::hand_off(recording.finished(title, prints));
    for chunk in chunks {
        let _ = shared.queue.forget_chunk(chunk);
    }
    upload::finish_audio_session(&shared.queue, session);
    Ok(())
}

pub fn recorded_span(chunks: &[crate::queue::AudioChunk]) -> Option<(i64, i64)> {
    let start = chunks.iter().map(|chunk| chunk.at).min()?;
    let end = chunks.iter().map(|chunk| chunk.at + chunk.ms.max(0)).max()?;
    Some((start, end))
}

async fn resend_audio_session(shared: &Shared, client: &AveiaClient, sealing: &OrphanSealing, session: &str) -> std::result::Result<(), SendError> {
    let Some((title, known)) = shared.queue.audio_session(session).unwrap_or(None) else { return Ok(()) };
    let now = crate::api::now_millis();
    let first_sealed_try = matches!(sealing, OrphanSealing::Seal { .. }) && !shared.queue.tried_sealed(session).unwrap_or(true);
    if !first_sealed_try && shared.queue.kept_chunks(session).unwrap_or(0) > 0 && shared.queue.due_chunks(session, now).unwrap_or(0) == 0 {
        return Ok(());
    }
    match sealing {
        OrphanSealing::Open => {}
        OrphanSealing::Hold => {
            log::info!("the audio of {session} stays on this computer until it can go out sealed");
            return Ok(());
        }
        OrphanSealing::Seal { owner, language } => {
            return match seal_kept_audio(shared, client, owner, language, session, &title, known.as_deref()).await {
                Err(SendError::Rejected(reason)) => {
                    log::warn!("the server refused the sealed note for the audio of {session}, so it stays on this computer for another try: {reason}");
                    let _ = shared.queue.try_sealed_later(session, now);
                    Ok(())
                }
                other => other,
            };
        }
    }
    let span = recorded_span(&shared.queue.session_chunks(session).unwrap_or_default());
    let meeting_id = match known {
        Some(id) => id,
        None => {
            let answer = match client.send_kept(session, "start", &title, 1_000_000, span.map(|(start, _)| start)).await {
                Err(SendError::Rejected(reason)) => {
                    log::warn!("the server refused to open a note for the audio of {session}, so it stays on this computer for another try: {reason}");
                    let _ = shared.queue.try_session_later(session, now);
                    return Ok(());
                }
                other => other?,
            };
            let Some(id) = answer.meeting_id else { return Ok(()) };
            let _ = shared.queue.set_meeting_id(session, &id);
            id
        }
    };
    upload::upload_all(client, &shared.queue, session, &meeting_id).await?;
    upload::upload_screenshots(client, &shared.queue, session, &meeting_id).await?;
    match client.send_kept(session, "stop", &title, 1_000_001, span.map(|(_, end)| end)).await {
        Ok(_) | Err(SendError::Rejected(_)) => {}
        Err(failure) => return Err(failure),
    }
    match client.audio_done(&meeting_id, StopReason::Asked).await {
        Ok(_) | Err(SendError::Rejected(_)) => {}
        Err(failure) => return Err(failure),
    }
    upload::finish_audio_session(&shared.queue, session);
    Ok(())
}

pub async fn resend_orphans(app: Events, shared: Arc<Shared>, client: AveiaClient, sealing: OrphanSealing) {
    let waiting_before = still_waiting(&shared);
    let finished = resend_queued(&shared, &client, &sealing).await;
    if still_waiting(&shared) < waiting_before {
        app.emit(CoreEvent::MeetingsChanged);
    }
    if finished {
        emit_status(&app, &shared).await;
    }
}

fn still_waiting(shared: &Shared) -> usize {
    shared.queue.audio_sessions().unwrap_or_default().len() + shared.queue.sessions_with_unsent().unwrap_or_default().len()
}

async fn resend_queued(shared: &Shared, client: &AveiaClient, sealing: &OrphanSealing) -> bool {
    let busy: HashSet<String> = {
        let status = shared.status.lock().await;
        let finishing = shared.finishing.lock().await;
        finishing.iter().cloned().chain(status.session.clone().filter(|_| status.recording)).collect()
    };
    for session in shared.queue.audio_sessions().unwrap_or_default() {
        if busy.contains(&session) {
            continue;
        }
        if resend_audio_session(shared, client, sealing, &session).await.is_err() {
            return false;
        }
    }
    let sessions = shared.queue.sessions_with_unsent().unwrap_or_default();
    for session in sessions.into_iter().filter(|session| !busy.contains(session)) {
        let mut sequence: u64 = 1_000_000;
        loop {
            let lines = shared.queue.unsent(&session, BATCH).unwrap_or_default();
            let command = if lines.is_empty() { "stop" } else { "" };
            sequence += 1;
            match client.send(&session, command, "", &lines, sequence, false).await {
                Ok(answer) => {
                    let _ = shared.queue.mark_sent(&lines);
                    if command == "stop" || !answer.recording {
                        if !answer.recording && command != "stop" {
                            let left = shared.queue.unsent(&session, usize::MAX >> 1).unwrap_or_default();
                            let _ = shared.queue.mark_sent(&left);
                        }
                        break;
                    }
                }
                Err(SendError::Rejected(_)) => {
                    let _ = shared.queue.mark_sent(&lines);
                    if lines.is_empty() {
                        break;
                    }
                }
                Err(SendError::Unauthorized) | Err(SendError::Offline(_)) => return false,
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::upload::stub::serve;

    #[test]
    fn a_recording_that_ended_on_its_own_frees_the_microphone_and_the_next_recording() {
        let recording = Recording { stop: Arc::default(), stopped_by_silence: Arc::default(), paused: Arc::default(), microphone: audio::microphone::MicHandle::unplugged(), ended: Arc::default() };
        assert!(occupies(Some(&recording)));
        end(&recording.stop, &recording.ended);
        assert!(recording.stop.load(Ordering::Relaxed));
        assert!(recording.has_ended());
        assert!(!occupies(Some(&recording)));
        assert!(!occupies(None));
    }

    fn meetings_changed(heard: &mut tokio::sync::broadcast::Receiver<CoreEvent>) -> bool {
        std::iter::from_fn(|| heard.try_recv().ok()).any(|event| matches!(event, CoreEvent::MeetingsChanged))
    }

    fn shared_at(folder: &std::path::Path) -> Arc<Shared> {
        Arc::new(Shared { queue: Arc::new(Queue::open_at(&folder.join("queue.sqlite")).unwrap()), transcriber: Mutex::new(None), status: Mutex::new(StatusEvent::default()), finishing: Mutex::new(HashSet::new()) })
    }

    fn store(shared: &Shared, folder: &std::path::Path, session: &str, at: i64) {
        let segment = Segment { source: Source::Mic, pcm: vec![0.2; 16_000], started_at: at };
        let path = audio::store_segment(folder, &segment).unwrap();
        shared.queue.push_chunk(session, ChunkKind::Mic, at, 1_000, &path).unwrap();
    }

    #[tokio::test]
    async fn an_audio_recording_left_on_disk_opens_uploads_and_closes_the_meeting() {
        let server = serve(|seen| {
            if seen.path.ends_with("/captions") {
                let body = String::from_utf8_lossy(&seen.body).to_string();
                let recording = !body.contains(r#""command":"stop""#);
                (200, format!(r#"{{"recording":{recording},"meetingId":"m9","startedAt":1,"now":2,"url":null}}"#))
            } else {
                (200, r#"{"status":"transcribed","duplicate":false}"#.to_string())
            }
        });
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        shared.queue.open_audio_session("orfa1234abcd", "Daily").unwrap();
        let at = now_millis() - 120_000;
        store(&shared, &folder.path().join("audio"), "orfa1234abcd", at);
        store(&shared, &folder.path().join("audio"), "orfa1234abcd", at + 4_000);
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        let events = Events::new();
        let mut heard = events.subscribe();
        resend_orphans(events, shared.clone(), client, OrphanSealing::Open).await;
        assert!(meetings_changed(&mut heard));
        let seen = server.seen.lock().unwrap().clone();
        let paths: Vec<&str> = seen.iter().map(|request| request.path.split('?').next().unwrap()).collect();
        assert_eq!(paths, vec!["/api/app/captions", "/api/app/meetings/m9/chunk", "/api/app/meetings/m9/chunk", "/api/app/captions", "/api/app/meetings/m9/audio-done"]);
        assert!(String::from_utf8_lossy(&seen[0].body).contains(&format!(r#""recordedAt":{at}"#)));
        assert!(String::from_utf8_lossy(&seen[3].body).contains(&format!(r#""recordedAt":{}"#, at + 5_000)));
        assert!(String::from_utf8_lossy(&seen[0].body).contains(r#""command":"start""#));
        assert!(String::from_utf8_lossy(&seen[0].body).contains(r#""session":"orfa1234abcd""#));
        assert!(String::from_utf8_lossy(&seen[3].body).contains(r#""command":"stop""#));
        assert!(seen[1].path.contains(&format!("at={at}")));
        assert!(shared.queue.audio_sessions().unwrap().is_empty());
    }

    #[tokio::test]
    async fn stopping_frees_the_screen_at_once_and_counts_the_audio_still_going_up() {
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        *shared.status.lock().await = StatusEvent { recording: true, session: Some("viva1234abcd".into()), title: "Daily".into(), started_at: Some(1), ..StatusEvent::default() };
        release(&shared).await;
        let status = shared.status.lock().await.clone();
        assert!(!status.recording && !status.stopping);
        assert_eq!(status.session, None);
        assert_eq!(status.finishing, 1);
        assert!(own_status(&shared, "viva1234abcd").await.is_none());
        finished(&Events::new(), &shared, "viva1234abcd").await;
        assert_eq!(shared.status.lock().await.finishing, 0);
    }

    #[tokio::test]
    async fn the_app_is_at_rest_only_without_a_recording_and_without_audio_waiting() {
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        assert!(shared.at_rest());
        for busy in [StatusEvent { recording: true, ..StatusEvent::default() }, StatusEvent { stopping: true, ..StatusEvent::default() }, StatusEvent { finishing: 1, ..StatusEvent::default() }] {
            *shared.status.lock().await = busy;
            assert!(!shared.at_rest());
        }
        *shared.status.lock().await = StatusEvent::default();
        shared.queue.open_audio_session("espera123abc", "Daily").unwrap();
        assert!(shared.at_rest());
        store(&shared, &folder.path().join("audio"), "espera123abc", now_millis() - 30_000);
        assert!(!shared.at_rest());
    }

    #[tokio::test]
    async fn the_audio_of_a_stopped_recording_is_not_sent_twice_by_the_orphan_sweep() {
        let server = serve(|_| (200, r#"{"recording":false,"meetingId":"m5","startedAt":1,"now":2,"url":null}"#.to_string()));
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        shared.queue.open_audio_session("envia1234abc", "Daily").unwrap();
        shared.queue.set_meeting_id("envia1234abc", "m5").unwrap();
        store(&shared, &folder.path().join("audio"), "envia1234abc", now_millis() - 30_000);
        shared.finishing.lock().await.insert("envia1234abc".to_string());
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        resend_orphans(Events::new(), shared.clone(), client, OrphanSealing::Open).await;
        assert!(server.seen.lock().unwrap().is_empty());
        assert_eq!(shared.queue.pending_chunks("envia1234abc").unwrap(), 1);
    }

    #[tokio::test]
    async fn an_orphan_waits_on_disk_while_the_server_is_down() {
        let server = serve(|seen| if seen.path.ends_with("/captions") { (502, "{}".to_string()) } else { (200, r#"{"status":"pending","duplicate":false}"#.to_string()) });
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        shared.queue.open_audio_session("orfa5678abcd", "Daily").unwrap();
        shared.queue.set_meeting_id("orfa5678abcd", "m7").unwrap();
        store(&shared, &folder.path().join("audio"), "orfa5678abcd", now_millis() - 60_000);
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        resend_orphans(Events::new(), shared.clone(), client, OrphanSealing::Open).await;
        assert_eq!(shared.queue.audio_sessions().unwrap(), vec!["orfa5678abcd".to_string()]);
        assert_eq!(shared.queue.pending_chunks("orfa5678abcd").unwrap(), 0);
    }

    fn audio_files(folder: &std::path::Path) -> usize {
        folder.join("audio").read_dir().map(|entries| entries.count()).unwrap_or(0)
    }

    #[tokio::test]
    async fn an_orphan_the_server_refuses_to_open_keeps_its_audio_and_waits_before_the_next_try() {
        let server = serve(|_| (400, r#"{"error":"Esta gravação terminou há mais de um dia."}"#.to_string()));
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        shared.queue.open_audio_session("recusa1234ab", "Daily").unwrap();
        store(&shared, &folder.path().join("audio"), "recusa1234ab", now_millis() - 2 * 24 * 60 * 60 * 1000);
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        resend_orphans(Events::new(), shared.clone(), client.clone(), OrphanSealing::Open).await;
        assert_eq!(shared.queue.audio_sessions().unwrap(), vec!["recusa1234ab".to_string()]);
        assert_eq!(shared.queue.kept_chunks("recusa1234ab").unwrap(), 1);
        assert_eq!(audio_files(folder.path()), 1);
        let asked = server.seen.lock().unwrap().len();
        resend_orphans(Events::new(), shared.clone(), client, OrphanSealing::Open).await;
        assert_eq!(server.seen.lock().unwrap().len(), asked);
    }

    #[tokio::test]
    async fn an_orphan_with_a_refused_chunk_keeps_that_chunk_after_the_meeting_closes() {
        let server = serve(|seen| {
            if seen.path.ends_with("/captions") {
                (200, r#"{"recording":false,"meetingId":"m3","startedAt":1,"now":2,"url":null}"#.to_string())
            } else if seen.path.contains("/chunk") {
                (422, r#"{"error":"trecho inválido"}"#.to_string())
            } else {
                (200, "{}".to_string())
            }
        });
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        shared.queue.open_audio_session("trecho1234ab", "Daily").unwrap();
        shared.queue.set_meeting_id("trecho1234ab", "m3").unwrap();
        store(&shared, &folder.path().join("audio"), "trecho1234ab", now_millis() - 60_000);
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        resend_orphans(Events::new(), shared.clone(), client, OrphanSealing::Open).await;
        assert_eq!(shared.queue.audio_sessions().unwrap(), vec!["trecho1234ab".to_string()]);
        assert_eq!(shared.queue.pending_chunks("trecho1234ab").unwrap(), 1);
        assert_eq!(audio_files(folder.path()), 1);
    }

    #[tokio::test]
    async fn an_orphan_keeps_its_audio_until_the_server_takes_the_audio_done() {
        let server = serve(|seen| {
            if seen.path.ends_with("/audio-done") {
                (503, "{}".to_string())
            } else if seen.path.ends_with("/captions") {
                (200, r#"{"recording":false,"meetingId":"m4","startedAt":1,"now":2,"url":null}"#.to_string())
            } else {
                (200, r#"{"status":"transcribed","duplicate":false}"#.to_string())
            }
        });
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        shared.queue.open_audio_session("fim1234abcde", "Daily").unwrap();
        shared.queue.set_meeting_id("fim1234abcde", "m4").unwrap();
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        resend_orphans(Events::new(), shared.clone(), client, OrphanSealing::Open).await;
        assert_eq!(shared.queue.audio_sessions().unwrap(), vec!["fim1234abcde".to_string()]);
    }

    #[tokio::test]
    async fn the_audio_done_says_that_silence_stopped_the_recording() {
        let server = serve(|_| (200, r#"{"summarizing":true}"#.to_string()));
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        client.audio_done("m5", StopReason::Silence).await.unwrap();
        client.audio_done("m5", StopReason::Asked).await.unwrap();
        let seen = server.seen.lock().unwrap().clone();
        assert_eq!(seen[0].path, "/api/app/meetings/m5/audio-done");
        assert_eq!(seen[0].body, br#"{"reason":"inactivity"}"#);
        assert_eq!(seen[1].body, br#"{"reason":"stopped"}"#);
    }

    #[tokio::test]
    async fn the_0_2_0_text_lines_still_go_up_after_the_update() {
        let server = serve(|_| (200, r#"{"recording":true,"startedAt":1,"url":null}"#.to_string()));
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        shared.queue.insert("antiga", &Line { key: "antiga00-mic-00001".into(), speaker: "Você".into(), text: "fala de antes".into(), seen_at: 1 }).unwrap();
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        resend_orphans(Events::new(), shared.clone(), client, OrphanSealing::Open).await;
        let seen = server.seen.lock().unwrap().clone();
        assert!(String::from_utf8_lossy(&seen[0].body).contains("fala de antes"));
        assert!(String::from_utf8_lossy(&seen.last().unwrap().body).contains(r#""command":"stop""#));
        assert_eq!(shared.queue.pending("antiga").unwrap(), 0);
    }

    #[tokio::test]
    async fn a_sealed_start_seals_the_call_title_for_the_notes_written_later() {
        let folder = tempfile::tempdir().unwrap();
        let server = serve(|seen| match (seen.method.as_str(), seen.path.as_str()) {
            ("POST", "/api/app/captions") => (200, r#"{"recording":true,"startedAt":1,"url":null,"meetingId":"m1abc","sealed":true}"#.to_string()),
            ("PUT", "/api/app/e2e/meetings/m1abc") => (200, r#"{"fields":["title"],"wraps":0}"#.to_string()),
            _ => (404, "{}".to_string()),
        });
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
        let owner = Owner { email: "owner@example.com".into(), version: 1, identity: aveia_e2e::Identity::generate() };
        let keys = aveia_e2e::MeetingKeys::generate();
        let mut recording = None;
        sealed_round(&client, &queue, &owner, &keys, &mut recording, "abcd1234efgh5678", "start", "Daily do time", &[], 1, false, &MeetingOrigin::default(), 1).await.unwrap();
        let seen = server.seen.lock().unwrap().clone();
        assert_eq!(seen.iter().map(|call| (call.method.as_str(), call.path.as_str())).collect::<Vec<_>>(), vec![("POST", "/api/app/captions"), ("PUT", "/api/app/e2e/meetings/m1abc")]);
        assert!(!String::from_utf8_lossy(&seen[0].body).contains("Daily"));
        assert!(!String::from_utf8_lossy(&seen[1].body).contains("Daily"));
        assert_eq!(recording.unwrap().finished("", Vec::new()).title, "Daily do time");
    }

    #[tokio::test]
    async fn a_sealed_start_from_the_agenda_names_the_calendar_event_in_the_clear() {
        let folder = tempfile::tempdir().unwrap();
        let server = serve(|seen| match (seen.method.as_str(), seen.path.as_str()) {
            ("POST", "/api/app/captions") => (200, r#"{"recording":true,"startedAt":1,"url":null,"meetingId":"m1abc","sealed":true}"#.to_string()),
            ("PUT", "/api/app/e2e/meetings/m1abc") => (200, r#"{"fields":["title"],"wraps":0}"#.to_string()),
            _ => (404, "{}".to_string()),
        });
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
        let owner = Owner { email: "owner@example.com".into(), version: 1, identity: aveia_e2e::Identity::generate() };
        let keys = aveia_e2e::MeetingKeys::generate();
        let mut recording = None;
        let origin = MeetingOrigin { continue_meeting_id: None, calendar_event_id: Some("evt_42abc".into()) };
        sealed_round(&client, &queue, &owner, &keys, &mut recording, "abcd1234efgh5678", "start", "Daily do time", &[], 1, false, &origin, 1).await.unwrap();
        let seen = server.seen.lock().unwrap().clone();
        let start: serde_json::Value = serde_json::from_slice(&seen[0].body).unwrap();
        assert_eq!(start["calendarEventId"], "evt_42abc");
        assert!(start["e2e"]["wraps"].as_array().is_some_and(|wraps| !wraps.is_empty()));
        assert!(!String::from_utf8_lossy(&seen[0].body).contains("Daily"));
    }

    #[tokio::test]
    async fn a_title_that_failed_to_reach_the_server_goes_again_in_the_next_round() {
        let folder = tempfile::tempdir().unwrap();
        let tries = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = tries.clone();
        let server = serve(move |seen| match (seen.method.as_str(), seen.path.as_str()) {
            ("POST", "/api/app/captions") => (200, r#"{"recording":true,"startedAt":1,"url":null,"meetingId":"m1abc","sealed":true}"#.to_string()),
            ("PUT", "/api/app/e2e/meetings/m1abc") if counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 => (503, "{}".to_string()),
            ("PUT", "/api/app/e2e/meetings/m1abc") => (200, r#"{"fields":["title"],"wraps":0}"#.to_string()),
            _ => (404, "{}".to_string()),
        });
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
        let owner = Owner { email: "owner@example.com".into(), version: 1, identity: aveia_e2e::Identity::generate() };
        let keys = aveia_e2e::MeetingKeys::generate();
        let mut recording = None;
        sealed_round(&client, &queue, &owner, &keys, &mut recording, "abcd1234efgh5678", "start", "Daily do time", &[], 1, false, &MeetingOrigin::default(), 1).await.unwrap();
        sealed_round(&client, &queue, &owner, &keys, &mut recording, "abcd1234efgh5678", "", "Daily do time", &[], 2, false, &MeetingOrigin::default(), 1).await.unwrap();
        sealed_round(&client, &queue, &owner, &keys, &mut recording, "abcd1234efgh5678", "", "Daily do time", &[], 3, false, &MeetingOrigin::default(), 1).await.unwrap();
        assert_eq!(tries.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    #[test]
    fn kept_audio_keeps_the_hour_it_was_recorded_and_how_long_it_lasted() {
        let chunk = |at: i64, ms: i64| crate::queue::AudioChunk { id: at, session: "s".into(), kind: ChunkKind::Mic, at, ms, path: std::path::PathBuf::new() };
        assert_eq!(recorded_span(&[]), None);
        assert_eq!(recorded_span(&[chunk(5_000, 1_000), chunk(1_000, 2_000), chunk(9_000, 3_000)]), Some((1_000, 12_000)));
    }

    #[test]
    fn a_refused_open_start_is_told_apart_from_other_refusals() {
        assert!(refused_open_start(r#"http 409 {"error":"e2e-required","message":"A sua conta só grava com criptografia."}"#));
        assert!(!refused_open_start(r#"http 426 {"error":"update-required","message":"Atualize o ZumZum para gravar uma reunião nova."}"#));
        assert!(!refused_open_start(r#"http 409 {"error":"recording-open","message":"e2e-required é outra coisa"}"#));
    }

    #[test]
    fn a_refused_continuation_shows_the_reason_the_server_gave() {
        assert_eq!(refusal_message(r#"http 409 {"error":"continue-other-day","message":"Só dá para continuar uma reunião do mesmo dia. Comece uma gravação nova."}"#), "Só dá para continuar uma reunião do mesmo dia. Comece uma gravação nova.");
        assert_eq!(refusal_message("http 409 sem corpo"), "A gravação não continuou: http 409 sem corpo");
    }

    #[tokio::test]
    async fn a_continued_sealed_recording_puts_new_lines_on_the_meeting_clock() {
        let folder = tempfile::tempdir().unwrap();
        let owner = Owner { email: "owner@example.com".into(), version: 1, identity: aveia_e2e::Identity::generate() };
        let keys = aveia_e2e::MeetingKeys::generate();
        let wraps: Vec<serde_json::Value> = crate::sealed_recording::owner_wraps(&keys, &owner).unwrap().into_iter().map(|wrap| serde_json::json!({ "kind": wrap.kind, "wrap": wrap.wrap })).collect();
        let first = SealedRecording::with_keys("m1abc", 1_000_000, keys.clone());
        let notes = first.seal_field("ownerNotes", "levar o contrato").unwrap();
        let title = first.seal_field("title", "Conversa com a escola").unwrap();
        let meeting = serde_json::json!({ "meeting": { "fields": { "title": title, "ownerNotes": notes }, "wraps": wraps, "blocks": [] } }).to_string();
        let server = serve(move |seen| match (seen.method.as_str(), seen.path.as_str()) {
            ("POST", "/api/app/captions") => (200, r#"{"recording":true,"startedAt":4000000,"meetingStartedAt":1000000,"url":null,"meetingId":"m1abc","sealed":true}"#.to_string()),
            ("GET", path) if path.starts_with("/api/app/e2e/meetings/m1abc") => (200, meeting.clone()),
            _ => (404, "{}".to_string()),
        });
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
        let mut recording = None;
        let origin = MeetingOrigin { continue_meeting_id: Some("m1abc".into()), calendar_event_id: None };
        sealed_round(&client, &queue, &owner, &keys, &mut recording, "abcd1234efgh5678", "start", "Conversa com a escola", &[], 1, false, &origin, 9_000_000).await.unwrap();
        let mut opened = recording.unwrap();
        assert_eq!(opened.started_at(), 1_000_000);
        opened.add(&[Line { key: "abcd1234-mic-00001".into(), speaker: "Você".into(), text: "voltamos".into(), seen_at: 5_000_000 }]);
        let finished = opened.finished("", Vec::new());
        assert_eq!(finished.lines.last().map(|line| line.start_ms), Some(4_000_000));
        assert_eq!(finished.title, "Conversa com a escola");
        assert_eq!(finished.prior_notes, "levar o contrato");
        let seen = server.seen.lock().unwrap().clone();
        assert!(!String::from_utf8_lossy(&seen[0].body).contains("e2e"));
    }

    #[test]
    fn an_old_version_refused_by_the_server_ends_the_recording_instead_of_retrying_forever() {
        assert!(refused_for_version(r#"http 426 {"error":"update-required","message":"Atualize o ZumZum para gravar uma reunião nova."}"#));
        assert!(!refused_for_version(r#"http 409 {"error":"e2e-required","message":"A sua conta só grava com criptografia."}"#));
        assert!(!refused_for_version(r#"http 400 {"error":"bad-batch","message":"update-required é outra coisa"}"#));
    }

    #[tokio::test]
    async fn kept_audio_of_a_sealed_account_waits_on_disk_while_this_computer_has_no_key() {
        let server = serve(|_| (200, r#"{"recording":false,"meetingId":"m9","startedAt":1,"now":2,"url":null}"#.to_string()));
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        shared.queue.open_audio_session("guarda1234ab", "Daily").unwrap();
        store(&shared, &folder.path().join("audio"), "guarda1234ab", now_millis() - 120_000);
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        let events = Events::new();
        let mut heard = events.subscribe();
        resend_orphans(events.clone(), shared.clone(), client.clone(), OrphanSealing::Hold).await;
        resend_orphans(events, shared.clone(), client, OrphanSealing::Hold).await;
        assert!(!meetings_changed(&mut heard));
        assert!(server.seen.lock().unwrap().is_empty());
        assert_eq!(shared.queue.audio_sessions().unwrap(), vec!["guarda1234ab".to_string()]);
        assert_eq!(shared.queue.session_chunks("guarda1234ab").unwrap().len(), 1);
        assert_eq!(audio_files(folder.path()), 1);
    }

    #[tokio::test]
    async fn kept_audio_held_for_the_key_goes_out_on_the_first_pass_after_the_key_is_ready() {
        let server = serve(|seen| match seen.path.split('?').next().unwrap() {
            "/api/app/e2e/transcription/recipe" => (503, "{}".to_string()),
            _ => (404, "{}".to_string()),
        });
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        shared.queue.open_audio_session("chave1234abc", "Daily").unwrap();
        store(&shared, &folder.path().join("audio"), "chave1234abc", now_millis() - 120_000);
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        for _ in 0..5 {
            resend_orphans(Events::new(), shared.clone(), client.clone(), OrphanSealing::Hold).await;
        }
        assert!(server.seen.lock().unwrap().is_empty());
        assert_eq!(shared.queue.due_chunks("chave1234abc", now_millis()).unwrap(), 1);
        let owner = Owner { email: "lia@exemplo.com".into(), version: 1, identity: aveia_e2e::Identity::generate() };
        resend_orphans(Events::new(), shared.clone(), client, OrphanSealing::Seal { owner: Box::new(owner), language: "pt".into() }).await;
        assert!(server.seen.lock().unwrap().iter().any(|seen| seen.path.starts_with("/api/app/e2e/transcription/recipe")));
        assert_eq!(shared.queue.session_chunks("chave1234abc").unwrap().len(), 1);
    }

    #[tokio::test]
    async fn kept_audio_refused_before_the_key_goes_out_on_the_first_sealed_pass() {
        let tries = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = tries.clone();
        let server = serve(move |seen| match seen.path.split('?').next().unwrap() {
            "/api/app/e2e/transcription/recipe" => {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                (409, r#"{"error":"transcriber-choice","message":"Escolha a ElevenLabs"}"#.to_string())
            }
            _ => (409, r#"{"error":"e2e-required","message":"A sua conta só grava com criptografia."}"#.to_string()),
        });
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        shared.queue.open_audio_session("antiga1234ab", "Daily").unwrap();
        store(&shared, &folder.path().join("audio"), "antiga1234ab", now_millis() - 120_000);
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        for _ in 0..5 {
            shared.queue.try_session_later("antiga1234ab", now_millis()).unwrap();
        }
        assert_eq!(shared.queue.due_chunks("antiga1234ab", now_millis()).unwrap(), 0);
        let owner = || OrphanSealing::Seal { owner: Box::new(Owner { email: "lia@exemplo.com".into(), version: 1, identity: aveia_e2e::Identity::generate() }), language: "pt".into() };
        resend_orphans(Events::new(), shared.clone(), client.clone(), owner()).await;
        assert_eq!(tries.load(std::sync::atomic::Ordering::SeqCst), 1);
        resend_orphans(Events::new(), shared.clone(), client, owner()).await;
        assert_eq!(tries.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(shared.queue.session_chunks("antiga1234ab").unwrap().len(), 1);
    }

    #[tokio::test]
    async fn kept_audio_of_a_sealed_account_goes_out_sealed_and_never_as_plain_audio() {
        let server = serve(|seen| {
            if seen.path.ends_with("/captions") {
                (200, r#"{"recording":true,"meetingId":"m9abc","startedAt":1,"now":2,"url":null,"sealed":true}"#.to_string())
            } else {
                (200, "{}".to_string())
            }
        });
        let folder = tempfile::tempdir().unwrap();
        let shared = shared_at(folder.path());
        let session = "cifra1234abc";
        shared.queue.open_audio_session(session, "Daily").unwrap();
        let at = now_millis() - 120_000;
        store(&shared, &folder.path().join("audio"), session, at);
        store(&shared, &folder.path().join("audio"), session, at + 70_000);
        let chunks = shared.queue.session_chunks(session).unwrap();
        assert_eq!(chunks.len(), 2);
        let owner = Owner { email: "lia@exemplo.com".into(), version: 1, identity: aveia_e2e::Identity::generate() };
        let lines = vec![
            Line { key: "cifra123-mic-00001".into(), speaker: "Você".into(), text: "fechamos o piloto".into(), seen_at: at },
            Line { key: "cifra123-mic-00002".into(), speaker: "Você".into(), text: "amanhã eu mando".into(), seen_at: at + 70_000 },
        ];
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        seal_kept_lines(&shared, &client, &owner, session, "Daily", None, &chunks, at, &lines).await.unwrap();
        let seen = server.seen.lock().unwrap().clone();
        let calls: Vec<String> = seen.iter().map(|request| format!("{} {}", request.method, request.path)).collect();
        assert_eq!(
            calls,
            vec!["POST /api/app/captions", "PUT /api/app/e2e/meetings/m9abc", "PUT /api/app/e2e/meetings/m9abc/blocks/0", "PUT /api/app/e2e/meetings/m9abc/blocks/1", "POST /api/app/captions"]
        );
        let start = String::from_utf8_lossy(&seen[0].body).to_string();
        assert!(start.contains(r#""command":"start""#) && start.contains(r#""e2e":{"#) && start.contains(r#""kind":"owner""#));
        assert!(start.contains(&format!(r#""recordedAt":{at}"#)));
        assert!(String::from_utf8_lossy(&seen[4].body).contains(r#""command":"stop""#));
        assert!(String::from_utf8_lossy(&seen[4].body).contains(&format!(r#""recordedAt":{}"#, at + 71_000)));
        assert!(seen.iter().all(|request| !String::from_utf8_lossy(&request.body).contains("piloto")));
        assert!(crate::sealed::is_sealed("m9abc"));
        assert!(shared.queue.audio_sessions().unwrap().is_empty());
        assert_eq!(audio_files(folder.path()), 0);
    }

    #[tokio::test]
    async fn kept_audio_never_resumes_a_meeting_that_is_open() {
        let server = serve(|seen| if seen.path.ends_with("/m7open") { (404, r#"{"error":"not-found"}"#.to_string()) } else { (500, "{}".to_string()) });
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        let owner = Owner { email: "lia@exemplo.com".into(), version: 1, identity: aveia_e2e::Identity::generate() };
        assert!(sealed_meeting_to_resume(&client, &owner, Some("m7open")).await.unwrap().is_none());
        assert!(sealed_meeting_to_resume(&client, &owner, None).await.unwrap().is_none());
        let calls: Vec<String> = server.seen.lock().unwrap().iter().map(|request| format!("{} {}", request.method, request.path)).collect();
        assert_eq!(calls, vec!["GET /api/app/e2e/meetings/m7open"]);
    }

    mod sealed_capture_flow {
        use super::*;
        use crate::sealed_capture::{seal_delivery, Payload, PayloadLine, Sibling};
        use aveia_e2e::Identity;

        const LIA: &str = "lia.moreira@exemplo.com";
        const CAIO: &str = "caio.tavares@exemplo.com";
        const SESSION: &str = "abcd1234efgh5678";

        fn person_json(identity: &Identity, email: &str) -> serde_json::Value {
            serde_json::json!({ "email": email, "version": 1, "publicIdentity": crate::keys::encode(&identity.public().to_bytes()), "accountSignature": crate::keys::encode(&identity.certify_account(email)), "endorsement": null })
        }

        fn payload() -> Payload {
            Payload {
                version: 1,
                speakers: std::collections::BTreeMap::from([(0, "Lia Moreira".to_string()), (1, "Pessoa 1".to_string())]),
                lines: vec![PayloadLine { speaker: 0, text: "fechamos o piloto".to_string(), at: 1_002_000 }, PayloadLine { speaker: 1, text: "amanhã eu mando".to_string(), at: 1_070_000 }],
                covers: None,
            }
        }

        fn delivery_json(signer: &Identity, caio: &Identity) -> serde_json::Value {
            let out = seal_delivery(signer, "m-lia", &Sibling { meeting_id: "m-caio".into(), email: CAIO.into(), key_version: 1, windows: Vec::new() }, &caio.public(), &payload()).unwrap();
            serde_json::json!({ "fromMeetingId": "m-lia", "fromEmail": LIA, "keyVersion": 1, "wrap": out.wrap, "sealed": out.sealed, "signature": out.signature })
        }

        fn server_for(delivery: serde_json::Value, lia: &Identity) -> crate::upload::stub::Stub {
            let people = serde_json::json!({ "people": [person_json(lia, LIA)] }).to_string();
            let step = serde_json::json!({ "step": "import", "delivery": delivery }).to_string();
            serve(move |seen| match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
                ("POST", "/api/app/e2e/meetings/m-caio/capture") if String::from_utf8_lossy(&seen.body).contains("done") => (200, r#"{"step":"done"}"#.to_string()),
                ("POST", "/api/app/e2e/meetings/m-caio/capture") => (200, step.clone()),
                ("GET", "/api/app/keys/people") => (200, people.clone()),
                ("GET", "/api/app/e2e/transcription/recipe") => (409, r#"{"error":"transcriber-choice","message":"Escolha a ElevenLabs"}"#.to_string()),
                ("PUT", path) if path.starts_with("/api/app/e2e/meetings/m-caio") => (200, "{}".to_string()),
                _ => (404, "{}".to_string()),
            })
        }

        fn held_call(folder: &std::path::Path) -> HeldAudio {
            let path = folder.join("call.wav");
            std::fs::write(&path, [0u8; 64]).unwrap();
            HeldAudio { call: Some((path, 1_000_000)), ..HeldAudio::default() }
        }

        fn paths(server: &crate::upload::stub::Stub) -> Vec<(String, String)> {
            server.seen.lock().unwrap().iter().map(|seen| (seen.method.clone(), seen.path.clone())).collect()
        }

        #[tokio::test]
        async fn a_sibling_imports_the_delivered_transcript_without_calling_the_transcriber() {
            let folder = tempfile::tempdir().unwrap();
            let lia = Identity::generate();
            let caio = Identity::generate();
            let server = server_for(delivery_json(&lia, &caio), &lia);
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let owner = Owner { email: CAIO.into(), version: 1, identity: caio };
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let mut recording = SealedRecording::new("m-caio", 1_010_000);
            let mut held = held_call(folder.path());
            let call_file = held.call.clone().unwrap().0;
            std::fs::write(&call_file, audio::wav_bytes(&[0.0; 16_000]).unwrap()).unwrap();
            let mut pins = Pins::default();
            let finished = finish_sealed_capture(&client, &queue, &owner, &mut pins, &Settings::default(), &mut recording, SESSION, "m-caio", "", &mut held).await.unwrap();
            assert_eq!(finished.lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(), vec!["fechamos o piloto", "amanhã eu mando"]);
            assert_eq!(finished.speakers.get(&0).map(String::as_str), Some("Lia Moreira"));
            assert_eq!(finished.lines[1].start_ms, 60_000);
            let seen = paths(&server);
            assert!(!seen.iter().any(|(_, path)| path.contains("transcription/recipe")));
            assert!(seen.iter().any(|(method, path)| method == "PUT" && path == "/api/app/e2e/meetings/m-caio/blocks/1"));
            let steps: Vec<serde_json::Value> = server.seen.lock().unwrap().iter().filter(|seen| seen.method == "POST" && seen.path.ends_with("/capture")).map(|seen| serde_json::from_slice(&seen.body).unwrap()).collect();
            assert_eq!(steps.len(), 3);
            assert_eq!(steps.iter().filter(|step| step["delivering"] == true).count(), 1);
            assert!(!call_file.exists());
            assert!(pins.get(LIA).is_some());
        }

        #[tokio::test]
        async fn an_own_audio_that_does_not_open_is_tried_before_the_shared_transcript_is_kept() {
            let folder = tempfile::tempdir().unwrap();
            let lia = Identity::generate();
            let caio = Identity::generate();
            let server = server_for(delivery_json(&lia, &caio), &lia);
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let owner = Owner { email: CAIO.into(), version: 1, identity: caio };
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let mut recording = SealedRecording::new("m-caio", 1_010_000);
            let mut held = held_call(folder.path());
            let finished = finish_sealed_capture(&client, &queue, &owner, &mut Pins::default(), &Settings::default(), &mut recording, SESSION, "m-caio", "", &mut held).await.unwrap();
            assert!(paths(&server).iter().any(|(_, path)| path.contains("transcription/recipe")));
            assert_eq!(finished.lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(), vec!["fechamos o piloto", "amanhã eu mando"]);
        }

        #[test]
        fn only_a_failure_that_may_pass_keeps_the_audio_for_another_try() {
            let refused = |status: u16| anyhow::Error::from(crate::transcribe::ProviderRefused { status, detail: String::new() });
            assert!(may_work_later(&refused(503)) && may_work_later(&refused(429)) && may_work_later(&refused(401)));
            assert!(!may_work_later(&refused(400)));
            assert!(!may_work_later(&anyhow!("não consegui ler o áudio guardado")));
        }

        #[tokio::test]
        async fn a_delivery_that_does_not_verify_falls_back_to_the_own_audio_and_keeps_it_when_that_fails() {
            let folder = tempfile::tempdir().unwrap();
            let lia = Identity::generate();
            let caio = Identity::generate();
            let impostor = Identity::generate();
            let server = server_for(delivery_json(&impostor, &caio), &lia);
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let owner = Owner { email: CAIO.into(), version: 1, identity: caio };
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let mut recording = SealedRecording::new("m-caio", 1_010_000);
            let mut held = held_call(folder.path());
            let call_file = held.call.clone().unwrap().0;
            let failed = finish_sealed_capture(&client, &queue, &owner, &mut Pins::default(), &Settings::default(), &mut recording, SESSION, "m-caio", "", &mut held).await;
            assert!(matches!(failed, Err(SendError::Offline(_))));
            assert_eq!(held.reason, Some(crate::held_capture::HeldReason::Said("Escolha a ElevenLabs".into())));
            let seen = paths(&server);
            assert_eq!(seen.iter().filter(|(_, path)| path.contains("transcription/recipe")).count(), 1);
            assert!(seen.iter().any(|(method, path)| method == "POST" && path.ends_with("/capture")));
            assert!(!server.seen.lock().unwrap().iter().any(|seen| String::from_utf8_lossy(&seen.body).contains("done")));
            assert!(!seen.iter().any(|(method, _)| method == "PUT"));
            assert!(call_file.exists());
            assert_eq!(held.call.as_ref().map(|(path, _)| path.clone()), Some(call_file));
        }

        #[tokio::test]
        async fn a_recording_the_call_already_has_drops_its_audio_and_gets_no_notes() {
            let folder = tempfile::tempdir().unwrap();
            let server = serve(|seen| match (seen.method.as_str(), seen.path.as_str()) {
                ("POST", "/api/app/e2e/meetings/m-caio/capture") if String::from_utf8_lossy(&seen.body).contains("done") => (200, r#"{"step":"done"}"#.to_string()),
                ("POST", "/api/app/e2e/meetings/m-caio/capture") => (200, r#"{"step":"merged","meetingId":"m-lia"}"#.to_string()),
                ("PUT", path) if path.starts_with("/api/app/e2e/meetings/m-caio") => (200, "{}".to_string()),
                _ => (404, "{}".to_string()),
            });
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let owner = Owner { email: CAIO.into(), version: 1, identity: Identity::generate() };
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let mut recording = SealedRecording::new("m-caio", 1_010_000);
            let mut held = held_call(folder.path());
            let call_file = held.call.clone().unwrap().0;
            let finished = finish_sealed_capture(&client, &queue, &owner, &mut Pins::default(), &Settings::default(), &mut recording, SESSION, "m-caio", "", &mut held).await.unwrap();
            assert_eq!(finished.merged_into.as_deref(), Some("m-lia"));
            assert!(finished.lines.is_empty());
            assert!(!call_file.exists());
            let seen = server.seen.lock().unwrap().clone();
            assert!(String::from_utf8_lossy(&seen[0].body).contains(r#""oneMeeting":true"#));
            assert!(!seen.iter().any(|one| one.path.contains("transcription/recipe")));
            assert!(seen.iter().any(|one| String::from_utf8_lossy(&one.body).contains("done")));
        }

        #[tokio::test]
        async fn the_chosen_recording_joins_the_part_only_the_other_recording_heard() {
            let folder = tempfile::tempdir().unwrap();
            let lia = Identity::generate();
            let caio = Identity::generate();
            let part = Payload { version: 1, speakers: std::collections::BTreeMap::from([(0, "Caio Tavares".to_string()), (1, "Pessoa 1".to_string())]), lines: vec![PayloadLine { speaker: 1, text: "só o Caio ouviu".to_string(), at: 1_130_000 }], covers: None };
            let merge = crate::sealed_capture::seal_merge(&caio, "m-caio", &Sibling { meeting_id: "m-lia".into(), email: LIA.into(), key_version: 1, windows: Vec::new() }, &lia.public(), &part).unwrap();
            let step = serde_json::json!({ "step": "transcribe", "siblings": [], "oneMeeting": { "awaiting": 0, "audience": [], "merges": [{ "fromMeetingId": "m-caio", "fromEmail": CAIO, "keyVersion": 1, "wrap": merge.wrap, "sealed": merge.sealed, "signature": merge.signature }] } }).to_string();
            let people = serde_json::json!({ "people": [person_json(&caio, CAIO)] }).to_string();
            let server = serve(move |seen| match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
                ("POST", "/api/app/e2e/meetings/m-lia/capture") if String::from_utf8_lossy(&seen.body).contains("done") => (200, r#"{"step":"done"}"#.to_string()),
                ("POST", "/api/app/e2e/meetings/m-lia/capture") => (200, step.clone()),
                ("POST", "/api/app/e2e/meetings/m-lia/capture/merges") => (200, r#"{"imported":1}"#.to_string()),
                ("GET", "/api/app/keys/people") => (200, people.clone()),
                ("PUT", path) if path.starts_with("/api/app/e2e/meetings/m-lia") => (200, "{}".to_string()),
                _ => (404, "{}".to_string()),
            });
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let owner = Owner { email: LIA.into(), version: 1, identity: lia };
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let mut recording = SealedRecording::new("m-lia", 1_000_000);
            recording.add(&[Line { key: "abcd1234-dia-00001".into(), speaker: "Pessoa 1".into(), text: "a Lia ouviu".into(), seen_at: 1_010_000 }]);
            let mut held = HeldAudio::default();
            let finished = finish_sealed_capture(&client, &queue, &owner, &mut Pins::default(), &Settings::default(), &mut recording, SESSION, "m-lia", "", &mut held).await.unwrap();
            assert_eq!(finished.merged_into, None);
            let spoken: Vec<(String, String)> = finished.lines.iter().map(|line| (finished.speakers.get(&line.speaker).cloned().unwrap_or_default(), line.text.clone())).collect();
            assert_eq!(spoken, vec![("Pessoa 1".to_string(), "a Lia ouviu".to_string()), ("Pessoa 2".to_string(), "só o Caio ouviu".to_string())]);
            let seen = server.seen.lock().unwrap().clone();
            let imported = seen.iter().find(|one| one.path.ends_with("/capture/merges")).expect("the merge is marked as imported");
            assert_eq!(String::from_utf8_lossy(&imported.body), r#"{"imported":["m-caio"],"refused":[]}"#);
        }

        #[test]
        fn held_audio_is_kept_as_it_was_for_the_next_try() {
            let folder = tempfile::tempdir().unwrap();
            let held = held_call(folder.path());
            let capture = crate::held_capture::HeldCapture { meeting_id: "m-caio".into(), session: SESSION.into(), started_at: 1_010_000, title: "Conversa".into(), call: Some(crate::held_capture::HeldFile { path: held.call.clone().unwrap().0, started_at: 1_000_000 }), mic: None, attempts: 1, next_at: 0, stopped: true, reason: None };
            let again = HeldAudio::of(&capture);
            assert_eq!(again.call, held.call);
            assert_eq!(again.mic, None);
        }

        #[tokio::test]
        async fn a_recording_cut_off_by_a_crash_keeps_its_audio_while_the_server_is_away() {
            let folder = tempfile::tempdir().unwrap();
            let server = serve(|_| (503, "{}".to_string()));
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let mic = folder.path().join("sessao-mic.wav");
            std::fs::write(&mic, crate::audio::wav_bytes(&[0.1; 1_600]).unwrap()).unwrap();
            let mut capture = crate::held_capture::HeldCapture::while_recording("m-caio", SESSION, 1_000_000, "Conversa", None, Some(mic.clone()));
            let owner = Owner { email: CAIO.into(), version: 1, identity: Identity::generate() };
            let failed = retry_held_capture(&client, &queue, &owner, &Settings::default(), &mut capture).await;
            assert!(failed.is_err());
            assert_eq!(capture.reason, Some(crate::held_capture::HeldReason::Service));
            assert!(!capture.stopped);
            assert!(mic.exists());
            let seen = paths(&server);
            assert_eq!(seen.iter().map(|(method, path)| (method.as_str(), path.as_str())).collect::<Vec<_>>(), vec![("POST", "/api/app/captions")]);
        }

        #[tokio::test]
        async fn the_whole_transcript_replaces_the_partial_live_lines_of_this_recording_only() {
            let folder = tempfile::tempdir().unwrap();
            let lia = Identity::generate();
            let caio = Identity::generate();
            let server = server_for(delivery_json(&lia, &caio), &lia);
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let owner = Owner { email: CAIO.into(), version: 1, identity: caio };
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let mut recording = SealedRecording::new("m-caio", 1_000_000);
            recording.add(&[
                Line { key: format!("{}-sys-00001", &SESSION[..SESSION_KEY_CHARS]), speaker: "Chamada".into(), text: "metade da fala".into(), seen_at: 1_001_000 },
                Line { key: "anterior-mic-00001".into(), speaker: "Você".into(), text: "da parte anterior".into(), seen_at: 1_000_500 },
            ]);
            let mut held = held_call(folder.path());
            let finished = finish_sealed_capture(&client, &queue, &owner, &mut Pins::default(), &Settings::default(), &mut recording, SESSION, "m-caio", "", &mut held).await.unwrap();
            let texts: Vec<&str> = finished.lines.iter().map(|line| line.text.as_str()).collect();
            assert!(texts.contains(&"fechamos o piloto"));
            assert!(texts.contains(&"da parte anterior"));
            assert!(!texts.contains(&"metade da fala"));
        }

        #[test]
        fn live_audio_stays_when_part_of_the_live_transcript_failed() {
            let folder = tempfile::tempdir().unwrap();
            let mut held = held_call(folder.path());
            let call_file = held.call.clone().unwrap().0;
            finish_live_audio(SESSION, Some("m-viva-falhou"), true, &mut held);
            assert!(call_file.exists());
            let mut whole = held_call(folder.path());
            finish_live_audio(SESSION, Some("m-viva-inteira"), false, &mut whole);
            assert!(!call_file.exists());
        }

        #[tokio::test]
        async fn a_recovered_recording_is_stopped_once_even_when_its_transcription_fails() {
            let folder = tempfile::tempdir().unwrap();
            let server = serve(|seen| if seen.path.ends_with("/captions") { (200, r#"{"recording":false,"meetingId":"m-caio","startedAt":1,"now":2,"url":null,"audioFollows":true,"sealed":true}"#.to_string()) } else { (503, "{}".to_string()) });
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let mic = folder.path().join("sessao-mic.wav");
            std::fs::write(&mic, crate::audio::wav_bytes(&[0.1; 1_600]).unwrap()).unwrap();
            let mut capture = crate::held_capture::HeldCapture::while_recording("m-caio", SESSION, 1_000_000, "Conversa", None, Some(mic.clone()));
            let owner = Owner { email: CAIO.into(), version: 1, identity: Identity::generate() };
            let failed = retry_held_capture(&client, &queue, &owner, &Settings::default(), &mut capture).await;
            assert!(failed.is_err());
            assert!(capture.stopped);
            assert!(mic.exists());
        }

        #[test]
        fn audio_left_without_a_retry_record_is_not_deleted() {
            let folder = tempfile::tempdir().unwrap();
            let mut held = held_call(folder.path());
            let call_file = held.call.clone().unwrap().0;
            held.leave_files();
            held.drop_files(None);
            assert!(call_file.exists());
        }

        const MINUTE: i64 = 60_000;
        const DONE: &str = r#""done":true"#;
        const CALL_START: i64 = 1_000_000;
        const BIA: &str = "bia.prado@exemplo.com";
        const DAVI: &str = "davi.lins@exemplo.com";
        const EVA: &str = "eva.rocha@exemplo.com";
        const OUTSIDER: &str = "rui.costa@outro.com";

        struct Heard {
            lines: Vec<Line>,
            calls: Arc<std::sync::atomic::AtomicUsize>,
            chosen: std::path::PathBuf,
            missed: Option<Vec<crate::sealed_capture::Window>>,
            parts: Vec<Vec<Line>>,
        }

        impl Heard {
            fn new(folder: &std::path::Path, calls: &Arc<std::sync::atomic::AtomicUsize>, lines: Vec<Line>) -> Self {
                Heard { lines, calls: calls.clone(), chosen: folder.join("chosen-people.json"), missed: Some(Vec::new()), parts: Vec::new() }
            }
        }

        impl CaptureHost for Heard {
            async fn own_audio_lines(&self, _client: &AveiaClient, _settings: &Settings, _session: &str, _held: &HeldAudio) -> Result<Vec<Line>> {
                self.calls.fetch_add(1, Ordering::SeqCst);
                Ok(self.lines.clone())
            }

            async fn heard_call(&self, held: &HeldAudio) -> bool {
                held.call.is_some()
            }

            async fn missed_windows(&self, _held: &HeldAudio, _lines: &[Line], _covers: Option<&crate::sealed_capture::Window>) -> Result<Option<Vec<crate::sealed_capture::Window>>> {
                Ok(self.missed.clone())
            }

            async fn missed_lines(&self, _client: &AveiaClient, _settings: &Settings, _session: &str, _held: &HeldAudio, windows: &[crate::sealed_capture::Window]) -> Result<Vec<Vec<Line>>> {
                assert_eq!(Some(windows.to_vec()), self.missed);
                Ok(self.parts.clone())
            }

            fn chosen_people_path(&self) -> Result<std::path::PathBuf> {
                Ok(self.chosen.clone())
            }
        }

        fn said(session: &str, number: usize, minute: i64, speaker: &str, text: &str) -> Line {
            Line { key: format!("{}-dia-{number:05}", &session[..SESSION_KEY_CHARS]), speaker: speaker.into(), text: text.into(), seen_at: CALL_START + minute * MINUTE }
        }

        fn named(name: &str) -> Settings {
            Settings { name: name.into(), ..Settings::default() }
        }

        fn held_in(folder: &std::path::Path, name: &str) -> HeldAudio {
            let inner = folder.join(name);
            std::fs::create_dir_all(&inner).unwrap();
            held_call(&inner)
        }

        fn spoken(finished: &crate::sealed_recording::Finished) -> Vec<(String, String)> {
            finished.lines.iter().map(|line| (finished.speakers.get(&line.speaker).cloned().unwrap_or_default(), line.text.clone())).collect()
        }

        fn merge_json(from_meeting: &str, from_email: &str, out: &crate::sealed_capture::DeliveryOut) -> serde_json::Value {
            serde_json::json!({ "fromMeetingId": from_meeting, "fromEmail": from_email, "keyVersion": out.key_version, "wrap": out.wrap, "sealed": out.sealed, "signature": out.signature })
        }

        fn chosen_step(merges: Vec<serde_json::Value>, awaiting: u32, audience: &[&str]) -> String {
            serde_json::json!({ "step": "transcribe", "siblings": [], "oneMeeting": { "awaiting": awaiting, "merges": merges, "audience": audience } }).to_string()
        }

        fn body_of(seen: &crate::upload::stub::Seen) -> String {
            String::from_utf8_lossy(&seen.body).to_string()
        }

        #[tokio::test]
        async fn a_recorder_who_left_early_hands_the_start_to_the_one_who_joined_later_and_nothing_is_lost() {
            let folder = tempfile::tempdir().unwrap();
            let lia = Identity::generate();
            let caio = Identity::generate();
            let people = serde_json::json!({ "people": [person_json(&lia, LIA), person_json(&caio, CAIO)] }).to_string();
            let handed: Arc<std::sync::Mutex<Option<serde_json::Value>>> = Arc::new(std::sync::Mutex::new(None));
            let kept = handed.clone();
            let merge_step = serde_json::json!({ "step": "merge", "into": { "meetingId": "m-lia", "email": LIA, "keyVersion": 1 }, "windows": [{ "from": CALL_START, "to": CALL_START + 20 * MINUTE }] }).to_string();
            let server = serve(move |seen| {
                let body = body_of(seen);
                match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
                    ("POST", path) if path.ends_with("/capture") && body.contains(DONE) => (200, r#"{"step":"done"}"#.to_string()),
                    ("POST", "/api/app/e2e/meetings/m-caio/capture") => (200, merge_step.clone()),
                    ("PUT", "/api/app/e2e/meetings/m-caio/capture/merge") => {
                        *kept.lock().unwrap() = serde_json::from_str(&body).ok();
                        (200, r#"{"meetingId":"m-lia"}"#.to_string())
                    }
                    ("POST", "/api/app/e2e/meetings/m-lia/capture") => {
                        let merges: Vec<serde_json::Value> = kept
                            .lock()
                            .unwrap()
                            .iter()
                            .map(|out| serde_json::json!({ "fromMeetingId": "m-caio", "fromEmail": CAIO, "keyVersion": out["keyVersion"], "wrap": out["wrap"], "sealed": out["sealed"], "signature": out["signature"] }))
                            .collect();
                        let awaiting = u32::from(merges.is_empty());
                        (200, chosen_step(merges, awaiting, &[]))
                    }
                    ("POST", "/api/app/e2e/meetings/m-lia/capture/merges") => (200, r#"{"imported":1}"#.to_string()),
                    ("GET", "/api/app/keys/people") => (200, people.clone()),
                    ("PUT", path) if path.starts_with("/api/app/e2e/meetings/m-") => (200, "{}".to_string()),
                    _ => (404, "{}".to_string()),
                }
            });
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let caio_session = "caio5678ijkl9012";
            let caio_heard = Heard::new(folder.path(), &calls, vec![
                said(caio_session, 1, 1, "Pessoa 1", "abrimos a pauta"),
                said(caio_session, 2, 10, "Você", "o orçamento fecha em março"),
                said(caio_session, 3, 19, "Pessoa 1", "a Lia entrou agora"),
                said(caio_session, 4, 25, "Pessoa 2", "isso a Lia também ouviu"),
            ]);
            let lia_heard = Heard::new(folder.path(), &calls, vec![
                said(SESSION, 1, 25, "Pessoa 1", "isso a Lia também ouviu"),
                said(SESSION, 2, 40, "Você", "seguimos com o plano"),
                said(SESSION, 3, 59, "Pessoa 1", "encerramos"),
            ]);
            let caio_owner = Owner { email: CAIO.into(), version: 1, identity: caio };
            let lia_owner = Owner { email: LIA.into(), version: 1, identity: lia };
            let mut caio_recording = SealedRecording::new("m-caio", CALL_START);
            let mut lia_recording = SealedRecording::new("m-lia", CALL_START + 20 * MINUTE);
            let mut caio_held = held_in(folder.path(), "caio");
            let caio_file = caio_held.call.clone().unwrap().0;
            let mut lia_held = HeldAudio::default();
            let (mut caio_pins, mut lia_pins) = (Pins::default(), Pins::default());
            let (caio_settings, lia_settings) = (named("Caio Tavares"), named("Lia Moreira"));
            let (lia_finished, caio_finished) = tokio::join!(
                finish_sealed_capture_on(&lia_heard, &client, &queue, &lia_owner, &mut lia_pins, &lia_settings, &mut lia_recording, SESSION, "m-lia", "", &mut lia_held),
                finish_sealed_capture_on(&caio_heard, &client, &queue, &caio_owner, &mut caio_pins, &caio_settings, &mut caio_recording, caio_session, "m-caio", "", &mut caio_held),
            );
            let caio_finished = caio_finished.unwrap();
            assert_eq!(caio_finished.merged_into.as_deref(), Some("m-lia"));
            assert!(!caio_file.exists());
            let lia_finished = lia_finished.unwrap();
            assert_eq!(lia_finished.merged_into, None);
            assert_eq!(
                spoken(&lia_finished),
                vec![
                    ("Pessoa 2".to_string(), "abrimos a pauta".to_string()),
                    ("Caio Tavares".to_string(), "o orçamento fecha em março".to_string()),
                    ("Pessoa 2".to_string(), "a Lia entrou agora".to_string()),
                    ("Pessoa 1".to_string(), "isso a Lia também ouviu".to_string()),
                    ("Você".to_string(), "seguimos com o plano".to_string()),
                    ("Pessoa 1".to_string(), "encerramos".to_string()),
                ]
            );
            let seen = server.seen.lock().unwrap().clone();
            let imported = seen.iter().find(|one| one.path == "/api/app/e2e/meetings/m-lia/capture/merges").expect("the part is marked as joined");
            assert_eq!(body_of(imported), r#"{"imported":["m-caio"],"refused":[]}"#);
            assert_eq!(seen.iter().filter(|one| one.path.ends_with("/capture") && body_of(one).contains(DONE)).count(), 2);
        }

        #[tokio::test]
        async fn five_people_recording_the_whole_call_get_one_transcription_and_one_note_shared_with_the_call() {
            let folder = tempfile::tempdir().unwrap();
            let lia = Identity::generate();
            let others: Vec<(&str, &str, Identity)> = vec![("m-caio", CAIO, Identity::generate()), ("m-bia", BIA, Identity::generate()), ("m-davi", DAVI, Identity::generate()), ("m-eva", EVA, Identity::generate())];
            let people = serde_json::json!({ "people": others.iter().map(|(_, email, identity)| person_json(identity, email)).collect::<Vec<_>>() }).to_string();
            let lia_owner = Owner { email: LIA.into(), version: 1, identity: lia };
            let mut lia_recording = SealedRecording::new("m-lia", CALL_START);
            let own_wraps: Vec<serde_json::Value> = lia_recording.owner_wraps(&lia_owner).unwrap().iter().map(|wrap| serde_json::json!({ "kind": wrap.kind, "keyVersion": wrap.key_version, "wrap": wrap.wrap })).collect();
            let recipients: Vec<serde_json::Value> = others.iter().map(|(_, email, _)| serde_json::json!({ "email": email, "keyVersion": 1, "kinds": ["summary", "transcript"] })).collect();
            let pending = serde_json::json!({ "items": [{ "meetingId": "m-lia", "shareTranscript": true, "ownWraps": own_wraps, "recipients": recipients }] }).to_string();
            let lia_step = chosen_step(Vec::new(), 0, &[LIA, CAIO, BIA, DAVI, EVA, OUTSIDER]);
            let server = serve(move |seen| {
                let body = body_of(seen);
                match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
                    ("POST", path) if path.ends_with("/capture") && body.contains(DONE) => (200, r#"{"step":"done"}"#.to_string()),
                    ("POST", "/api/app/e2e/meetings/m-lia/capture") => (200, lia_step.clone()),
                    ("POST", path) if path.ends_with("/capture") => (200, r#"{"step":"merged","meetingId":"m-lia"}"#.to_string()),
                    ("GET", "/api/app/e2e/pending-wraps") => (200, pending.clone()),
                    ("GET", "/api/app/keys/people") => (200, people.clone()),
                    ("PUT", path) if path.starts_with("/api/app/e2e/meetings/m-") => (200, "{}".to_string()),
                    _ => (404, "{}".to_string()),
                }
            });
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let lia_heard = Heard::new(folder.path(), &calls, vec![said(SESSION, 1, 1, "Pessoa 1", "começamos"), said(SESSION, 2, 50, "Você", "fechado")]);
            let mut lia_held = held_in(folder.path(), "lia");
            let mut pins = Pins::default();
            let lia_finished = finish_sealed_capture_on(&lia_heard, &client, &queue, &lia_owner, &mut pins, &named("Lia Moreira"), &mut lia_recording, SESSION, "m-lia", "", &mut lia_held).await.unwrap();
            assert_eq!(lia_finished.merged_into, None);
            assert_eq!(lia_finished.lines.len(), 2);
            for (meeting, email, identity) in others {
                let heard = Heard::new(folder.path(), &calls, vec![said(SESSION, 1, 1, "Pessoa 1", "começamos")]);
                let owner = Owner { email: email.into(), version: 1, identity };
                let mut recording = SealedRecording::new(meeting, CALL_START);
                let mut held = held_in(folder.path(), meeting);
                let file = held.call.clone().unwrap().0;
                let finished = finish_sealed_capture_on(&heard, &client, &queue, &owner, &mut Pins::default(), &Settings::default(), &mut recording, SESSION, meeting, "", &mut held).await.unwrap();
                assert_eq!(finished.merged_into.as_deref(), Some("m-lia"));
                assert!(finished.lines.is_empty());
                assert!(!file.exists());
            }
            assert_eq!(calls.load(Ordering::SeqCst), 1);
            let seen = server.seen.lock().unwrap().clone();
            assert!(!seen.iter().any(|one| one.path.ends_with("/capture/merge") || one.path.ends_with("/capture/merges")));
            let saved: Vec<serde_json::Value> = seen.iter().filter(|one| one.method == "PUT" && one.path == "/api/app/e2e/meetings/m-lia").flat_map(|one| serde_json::from_slice::<serde_json::Value>(&one.body).unwrap()["wraps"].as_array().cloned().unwrap_or_default()).collect();
            let mut opened: Vec<(String, String)> = saved.iter().map(|wrap| (wrap["email"].as_str().unwrap().to_string(), wrap["kind"].as_str().unwrap().to_string())).collect();
            opened.sort();
            let mut expected: Vec<(String, String)> = [BIA, CAIO, DAVI, EVA].iter().flat_map(|email| [(email.to_string(), "summary".to_string()), (email.to_string(), "transcript".to_string())]).collect();
            expected.sort();
            assert_eq!(opened, expected);
            let chosen = crate::sharing::ChosenPeople::load_from(&folder.path().join("chosen-people.json")).unwrap();
            assert!([CAIO, BIA, DAVI, EVA].iter().all(|email| chosen.has("m-lia", email)));
            assert!(!chosen.has("m-lia", OUTSIDER));
            assert!(!chosen.has("m-lia", LIA));
        }

        async fn chosen_with_one_merge(lia: Identity, merge: serde_json::Value, people: String) -> (crate::sealed_recording::Finished, Vec<crate::upload::stub::Seen>) {
            let folder = tempfile::tempdir().unwrap();
            let step = chosen_step(vec![merge], 0, &[]);
            let server = serve(move |seen| {
                let body = body_of(seen);
                match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
                    ("POST", "/api/app/e2e/meetings/m-lia/capture") if body.contains(DONE) => (200, r#"{"step":"done"}"#.to_string()),
                    ("POST", "/api/app/e2e/meetings/m-lia/capture") => (200, step.clone()),
                    ("POST", "/api/app/e2e/meetings/m-lia/capture/merges") => (200, r#"{"imported":1}"#.to_string()),
                    ("GET", "/api/app/keys/people") => (200, people.clone()),
                    ("PUT", path) if path.starts_with("/api/app/e2e/meetings/m-lia") => (200, "{}".to_string()),
                    _ => (404, "{}".to_string()),
                }
            });
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let heard = Heard::new(folder.path(), &calls, vec![said(SESSION, 1, 2, "Pessoa 1", "a Lia ouviu")]);
            let owner = Owner { email: LIA.into(), version: 1, identity: lia };
            let mut recording = SealedRecording::new("m-lia", CALL_START);
            let finished = finish_sealed_capture_on(&heard, &client, &queue, &owner, &mut Pins::default(), &named("Lia Moreira"), &mut recording, SESSION, "m-lia", "", &mut HeldAudio::default()).await.unwrap();
            let seen = server.seen.lock().unwrap().clone();
            (finished, seen)
        }

        fn part_only_caio_heard() -> Payload {
            Payload { version: 1, speakers: std::collections::BTreeMap::from([(0, "Caio Tavares".to_string())]), lines: vec![PayloadLine { speaker: 0, text: "só o Caio ouviu".to_string(), at: CALL_START + 70 * MINUTE }], covers: None }
        }

        fn to_lia() -> Sibling {
            Sibling { meeting_id: "m-lia".into(), email: LIA.into(), key_version: 1, windows: Vec::new() }
        }

        #[tokio::test]
        async fn a_part_signed_by_someone_else_is_refused_and_does_not_join() {
            let caio = Identity::generate();
            let impostor = Identity::generate();
            let lia = Identity::generate();
            let forged = crate::sealed_capture::seal_merge(&impostor, "m-caio", &to_lia(), &lia.public(), &part_only_caio_heard()).unwrap();
            let people = serde_json::json!({ "people": [person_json(&caio, CAIO)] }).to_string();
            let (finished, seen) = chosen_with_one_merge(lia, merge_json("m-caio", CAIO, &forged), people).await;
            assert_eq!(finished.merged_into, None);
            assert_eq!(spoken(&finished), vec![("Pessoa 1".to_string(), "a Lia ouviu".to_string())]);
            let settled = seen.iter().find(|one| one.path.ends_with("/capture/merges")).expect("the refused part goes back to its own meeting");
            assert_eq!(body_of(settled), r#"{"imported":[],"refused":["m-caio"]}"#);
        }

        #[tokio::test]
        async fn a_part_from_another_domain_is_refused_and_does_not_join() {
            let outsider = Identity::generate();
            let lia = Identity::generate();
            let sealed = crate::sealed_capture::seal_merge(&outsider, "m-rui", &to_lia(), &lia.public(), &part_only_caio_heard()).unwrap();
            let people = serde_json::json!({ "people": [person_json(&outsider, OUTSIDER)] }).to_string();
            let (finished, seen) = chosen_with_one_merge(lia, merge_json("m-rui", OUTSIDER, &sealed), people).await;
            assert_eq!(spoken(&finished), vec![("Pessoa 1".to_string(), "a Lia ouviu".to_string())]);
            assert!(!seen.iter().any(|one| one.path.starts_with("/api/app/keys/people")));
            let settled = seen.iter().find(|one| one.path.ends_with("/capture/merges")).expect("the refused part goes back to its own meeting");
            assert_eq!(body_of(settled), r#"{"imported":[],"refused":["m-rui"]}"#);
        }

        #[tokio::test]
        async fn the_call_voices_leave_with_the_names_the_meet_showed() {
            let folder = tempfile::tempdir().unwrap();
            let turns = serde_json::json!({ "turns": [{ "speaker": "Bia Prado", "from": CALL_START + 2 * MINUTE, "to": CALL_START + 2 * MINUTE + 5_000 }] }).to_string();
            let server = serve(move |seen| match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
                ("POST", "/api/app/e2e/meetings/m-lia/capture") if body_of(seen).contains(DONE) => (200, r#"{"step":"done"}"#.to_string()),
                ("POST", "/api/app/e2e/meetings/m-lia/capture") => (200, r#"{"step":"transcribe","siblings":[]}"#.to_string()),
                ("GET", "/api/app/e2e/meetings/m-lia/speaker-turns") => (200, turns.clone()),
                ("PUT", path) if path.starts_with("/api/app/e2e/meetings/m-lia") => (200, "{}".to_string()),
                _ => (404, "{}".to_string()),
            });
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let heard = Heard::new(folder.path(), &calls, vec![said(SESSION, 1, 2, "Pessoa 1", "abrimos a pauta com os números da semana"), said(SESSION, 2, 3, "Você", "pode seguir")]);
            let owner = Owner { email: LIA.into(), version: 1, identity: Identity::generate() };
            let mut recording = SealedRecording::new("m-lia", CALL_START);
            let finished = finish_sealed_capture_on(&heard, &client, &queue, &owner, &mut Pins::default(), &named("Lia Moreira"), &mut recording, SESSION, "m-lia", "", &mut HeldAudio::default()).await.unwrap();
            assert_eq!(spoken(&finished), vec![("Bia Prado".to_string(), "abrimos a pauta com os números da semana".to_string()), ("Você".to_string(), "pode seguir".to_string())]);
            let seen = server.seen.lock().unwrap().clone();
            let asked = seen.iter().find(|one| one.path.contains("/speaker-turns")).expect("the app asks for the turns of the meeting");
            assert_eq!(asked.path, format!("/api/app/e2e/meetings/m-lia/speaker-turns?from={}&to={}", CALL_START + 2 * MINUTE, CALL_START + 3 * MINUTE));
        }

        #[tokio::test]
        async fn a_sibling_never_hands_its_part_to_another_domain_and_keeps_its_own_notes() {
            let folder = tempfile::tempdir().unwrap();
            let step = serde_json::json!({ "step": "merge", "into": { "meetingId": "m-rui", "email": OUTSIDER, "keyVersion": 1 }, "windows": [{ "from": CALL_START, "to": CALL_START + 30 * MINUTE }] }).to_string();
            let server = serve(move |seen| match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
                ("POST", "/api/app/e2e/meetings/m-caio/capture") if body_of(seen).contains(DONE) => (200, r#"{"step":"done"}"#.to_string()),
                ("POST", "/api/app/e2e/meetings/m-caio/capture") => (200, step.clone()),
                ("PUT", path) if path.starts_with("/api/app/e2e/meetings/m-caio") => (200, "{}".to_string()),
                _ => (404, "{}".to_string()),
            });
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let heard = Heard::new(folder.path(), &calls, vec![said(SESSION, 1, 5, "Você", "isto fica comigo")]);
            let owner = Owner { email: CAIO.into(), version: 1, identity: Identity::generate() };
            let mut recording = SealedRecording::new("m-caio", CALL_START);
            let mut held = held_in(folder.path(), "caio");
            let finished = finish_sealed_capture_on(&heard, &client, &queue, &owner, &mut Pins::default(), &named("Caio Tavares"), &mut recording, SESSION, "m-caio", "", &mut held).await.unwrap();
            assert_eq!(finished.merged_into, None);
            assert_eq!(finished.lines.len(), 1);
            let seen = server.seen.lock().unwrap().clone();
            assert!(!seen.iter().any(|one| one.path.ends_with("/capture/merge") || one.path.starts_with("/api/app/keys/people")));
        }

        #[tokio::test]
        async fn a_sibling_that_cannot_reach_the_server_keeps_its_audio_for_another_try() {
            let folder = tempfile::tempdir().unwrap();
            let lia = Identity::generate();
            let people = serde_json::json!({ "people": [person_json(&lia, LIA)] }).to_string();
            let step = serde_json::json!({ "step": "merge", "into": { "meetingId": "m-lia", "email": LIA, "keyVersion": 1 }, "windows": [{ "from": CALL_START, "to": CALL_START + 30 * MINUTE }] }).to_string();
            let server = serve(move |seen| match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
                ("POST", "/api/app/e2e/meetings/m-caio/capture") => (200, step.clone()),
                ("PUT", "/api/app/e2e/meetings/m-caio/capture/merge") => (503, "{}".to_string()),
                ("GET", "/api/app/keys/people") => (200, people.clone()),
                ("PUT", path) if path.starts_with("/api/app/e2e/meetings/m-caio") => (200, "{}".to_string()),
                _ => (404, "{}".to_string()),
            });
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let heard = Heard::new(folder.path(), &calls, vec![said(SESSION, 1, 5, "Você", "só eu ouvi")]);
            let owner = Owner { email: CAIO.into(), version: 1, identity: Identity::generate() };
            let mut recording = SealedRecording::new("m-caio", CALL_START);
            let mut held = held_in(folder.path(), "caio");
            let file = held.call.clone().unwrap().0;
            let failed = finish_sealed_capture_on(&heard, &client, &queue, &owner, &mut Pins::default(), &named("Caio Tavares"), &mut recording, SESSION, "m-caio", "", &mut held).await;
            assert!(matches!(failed, Err(SendError::Offline(_))));
            assert!(file.exists());
            assert!(!server.seen.lock().unwrap().iter().any(|one| body_of(one).contains(DONE)));
        }

        #[tokio::test]
        async fn with_an_old_app_in_the_call_the_chosen_app_delivers_the_whole_transcript_as_before() {
            let folder = tempfile::tempdir().unwrap();
            let caio = Identity::generate();
            let people = serde_json::json!({ "people": [person_json(&caio, CAIO)] }).to_string();
            let step = serde_json::json!({ "step": "transcribe", "siblings": [{ "meetingId": "m-caio", "email": CAIO, "keyVersion": 1 }] }).to_string();
            let server = serve(move |seen| match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
                ("POST", "/api/app/e2e/meetings/m-lia/capture") if body_of(seen).contains(DONE) => (200, r#"{"step":"done"}"#.to_string()),
                ("POST", "/api/app/e2e/meetings/m-lia/capture") => (200, step.clone()),
                ("GET", "/api/app/keys/people") => (200, people.clone()),
                ("PUT", path) if path.starts_with("/api/app/e2e/meetings/m-lia") => (200, "{}".to_string()),
                _ => (404, "{}".to_string()),
            });
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let heard = Heard::new(folder.path(), &calls, vec![said(SESSION, 1, 3, "Pessoa 1", "todos ouviram")]);
            let owner = Owner { email: LIA.into(), version: 1, identity: Identity::generate() };
            let mut recording = SealedRecording::new("m-lia", CALL_START);
            let mut held = held_in(folder.path(), "lia");
            let finished = finish_sealed_capture_on(&heard, &client, &queue, &owner, &mut Pins::default(), &named("Lia Moreira"), &mut recording, SESSION, "m-lia", "", &mut held).await.unwrap();
            assert_eq!(finished.merged_into, None);
            assert_eq!(calls.load(Ordering::SeqCst), 1);
            let seen = server.seen.lock().unwrap().clone();
            assert!(body_of(&seen[0]).contains(r#""oneMeeting":true"#));
            let delivered = seen.iter().find(|one| one.method == "PUT" && one.path == "/api/app/e2e/meetings/m-lia/capture/deliveries").expect("the old sibling gets the whole transcript");
            assert!(body_of(delivered).contains(r#""meetingId":"m-caio""#));
            assert!(!seen.iter().any(|one| one.path.ends_with("/capture/merges") || one.path.starts_with("/api/app/e2e/pending-wraps")));
            assert!(!folder.path().join("chosen-people.json").exists());
        }

        async fn finish_with_shared_text(missed: Option<Vec<crate::sealed_capture::Window>>) -> (crate::sealed_recording::Finished, usize, Vec<crate::upload::stub::Seen>, Identity, Identity) {
            let folder = tempfile::tempdir().unwrap();
            let (lia, caio, bia) = (Identity::generate(), Identity::generate(), Identity::generate());
            let text = Payload {
                version: 1,
                speakers: std::collections::BTreeMap::from([(0, "Lia Moreira".to_string()), (1, "caio tavares".to_string()), (2, "Pessoa 1".to_string())]),
                lines: vec![
                    PayloadLine { speaker: 0, text: "abrimos a pauta".to_string(), at: CALL_START + MINUTE },
                    PayloadLine { speaker: 1, text: "eu começo".to_string(), at: CALL_START + 3 * MINUTE },
                    PayloadLine { speaker: 2, text: "pode ser".to_string(), at: CALL_START + 4 * MINUTE },
                ],
                covers: None,
            };
            let sent = seal_delivery(&lia, "m-lia", &Sibling { meeting_id: "m-caio".into(), email: CAIO.into(), key_version: 1, windows: Vec::new() }, &caio.public(), &text).unwrap();
            let import = serde_json::json!({ "step": "import", "delivery": { "fromMeetingId": "m-lia", "fromEmail": LIA, "keyVersion": 1, "wrap": sent.wrap, "sealed": sent.sealed, "signature": sent.signature } }).to_string();
            let takers = serde_json::json!({ "step": "transcribe", "siblings": [{ "meetingId": "m-bia", "email": "bia.prado@exemplo.com", "keyVersion": 1, "windows": [{ "from": CALL_START + 2 * MINUTE, "to": CALL_START + 60 * MINUTE }] }] }).to_string();
            let people = serde_json::json!({ "people": [person_json(&lia, LIA), person_json(&bia, "bia.prado@exemplo.com")] }).to_string();
            let server = serve(move |seen| match (seen.method.as_str(), seen.path.split('?').next().unwrap()) {
                ("POST", "/api/app/e2e/meetings/m-caio/capture") if body_of(seen).contains(DONE) => (200, r#"{"step":"done"}"#.to_string()),
                ("POST", "/api/app/e2e/meetings/m-caio/capture") if body_of(seen).contains(r#""delivering":true"#) => (200, takers.clone()),
                ("POST", "/api/app/e2e/meetings/m-caio/capture") => (200, import.clone()),
                ("GET", "/api/app/keys/people") => (200, people.clone()),
                ("PUT", path) if path.starts_with("/api/app/e2e/meetings/m-caio") => (200, "{}".to_string()),
                _ => (404, "{}".to_string()),
            });
            let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
            let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
            let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let mut heard = Heard::new(folder.path(), &calls, vec![said(SESSION, 1, 1, "Pessoa 1", "tudo do meu computador")]);
            heard.missed = missed;
            heard.parts = vec![vec![said(SESSION, 2, 30, "Pessoa 1", "depois que a Lia saiu"), said(SESSION, 3, 31, "Você", "seguimos nós dois")], vec![said(SESSION, 4, 40, "Pessoa 1", "cheguei agora")]];
            let owner = Owner { email: CAIO.into(), version: 1, identity: caio };
            let mut recording = SealedRecording::new("m-caio", CALL_START);
            let mut held = held_in(folder.path(), "caio");
            let finished = finish_sealed_capture_on(&heard, &client, &queue, &owner, &mut Pins::default(), &named("Caio Tavares"), &mut recording, SESSION, "m-caio", "", &mut held).await.unwrap();
            assert!(held.call.is_none());
            let seen = server.seen.lock().unwrap().clone();
            (finished, calls.load(Ordering::SeqCst), seen, bia, lia)
        }

        #[tokio::test]
        async fn the_shared_text_is_completed_with_only_the_missed_parts_and_goes_on_to_who_still_records() {
            let missed = vec![crate::sealed_capture::Window { from: CALL_START + 29 * MINUTE, to: CALL_START + 45 * MINUTE }];
            let (finished, whole_transcriptions, seen, bia, _) = finish_with_shared_text(Some(missed)).await;
            assert_eq!(whole_transcriptions, 0);
            let expected: Vec<(String, String)> = [
                ("Lia Moreira", "abrimos a pauta"),
                ("Você", "eu começo"),
                ("Pessoa 1", "pode ser"),
                ("Pessoa 2", "depois que a Lia saiu"),
                ("Você", "seguimos nós dois"),
                ("Pessoa 3", "cheguei agora"),
            ]
            .iter()
            .map(|(speaker, text)| (speaker.to_string(), text.to_string()))
            .collect();
            assert_eq!(spoken(&finished), expected);
            let put = seen.iter().find(|one| one.method == "PUT" && one.path.ends_with("/m-caio/capture/deliveries")).expect("the one still recording receives the text");
            let out: serde_json::Value = serde_json::from_slice(&put.body).unwrap();
            assert_eq!(out["meetingId"], "m-bia");
            let wrap = crate::keys::decode(out["wrap"].as_str().unwrap()).unwrap();
            let key = bia.unwrap_key(&wrap).unwrap();
            let opened = aveia_e2e::ContentCipher::new(&key).open_text(aveia_e2e::Context::new("m-bia", "capture"), out["sealed"].as_str().unwrap()).unwrap();
            let text: Payload = serde_json::from_str(&opened).unwrap();
            assert_eq!(text.lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(), vec!["eu começo", "pode ser", "depois que a Lia saiu", "seguimos nós dois", "cheguei agora"]);
            assert!(text.speakers.values().any(|name| name == "Caio Tavares"));
        }

        #[tokio::test]
        async fn a_shared_text_that_covers_too_little_gives_way_to_the_whole_own_audio() {
            let (finished, whole_transcriptions, _, _, _) = finish_with_shared_text(None).await;
            assert_eq!(whole_transcriptions, 1);
            assert_eq!(spoken(&finished), vec![("Pessoa 1".to_string(), "tudo do meu computador".to_string())]);
        }
    }
}
