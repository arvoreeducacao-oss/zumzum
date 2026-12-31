pub mod api;
pub mod app_keys;
pub mod audio;
pub mod build_identity;
pub mod connectors;
pub mod deeplink;
pub mod detect;
pub mod device_link;
pub mod dictation;
pub mod colmeia;
pub mod colmeia_audio;
pub mod events;
pub mod hearing;
pub mod held_capture;
pub mod keys;
pub mod library;
pub mod linked_devices;
pub mod local_index;
pub mod local_mcp;
pub mod local_search;
pub mod meet_names;
mod missed;
pub mod notes;
pub mod notes_retry;
pub mod old_meetings;
pub mod queue;
pub mod screenshot;
pub mod sealed;
pub mod sealed_capture;
pub mod sealed_recording;
pub mod web_parts;
#[cfg(target_os = "macos")]
mod screenshot_mac;
pub mod session;
pub mod settings;
pub mod sharing;
pub mod teams;
pub mod transcribe;
pub mod update_gate;
pub mod upload;

pub use api::AveiaClient;
pub use events::{Account, CoreEvent, Events, LevelEvent, LineEvent, MeetingSignal, StatusEvent, Transcription};
pub use settings::Settings;

use anyhow::{anyhow, Result};
use session::{Recording, Shared};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex;

const SENT_LINES_KEPT_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const ME_REFRESH_TIMEOUT_SECS: u64 = 8;
const DEFAULT_TITLE: &str = "Reunião no computador";

pub struct Aveia {
    settings: Mutex<Settings>,
    level_probe: std::sync::Mutex<Option<audio::microphone::LevelProbe>>,
    recording: Mutex<Option<Recording>>,
    shared: Arc<Shared>,
    events: Events,
    server_transcribes: AtomicBool,
    dictating: AtomicBool,
    client_cache: std::sync::Mutex<Option<(String, String, AveiaClient)>>,
    sealed_notes: std::sync::Mutex<std::collections::HashMap<String, String>>,
    summarizing: std::sync::Mutex<std::collections::HashSet<String>>,
    sealed_steps: std::sync::Mutex<std::collections::HashMap<String, &'static str>>,
    updates: update_gate::UpdateGate,
}

impl Aveia {
    pub fn open() -> Result<Arc<Self>> {
        audio::warm_up();
        let settings = settings::load();
        let server_transcribes = AtomicBool::new(settings.server_transcription);
        let queue = Arc::new(queue::Queue::open()?);
        let _ = queue.forget_sent_before(api::now_millis() - SENT_LINES_KEPT_MS);
        let core = Arc::new(Self {
            settings: Mutex::new(settings),
            level_probe: std::sync::Mutex::new(None),
            recording: Mutex::new(None),
            shared: Arc::new(Shared { queue, transcriber: Mutex::new(None), status: Mutex::new(StatusEvent::default()), finishing: Mutex::new(std::collections::HashSet::new()) }),
            events: Events::new(),
            server_transcribes,
            dictating: AtomicBool::new(false),
            client_cache: std::sync::Mutex::new(None),
            sealed_notes: std::sync::Mutex::new(std::collections::HashMap::new()),
            summarizing: std::sync::Mutex::new(std::collections::HashSet::new()),
            sealed_steps: std::sync::Mutex::new(std::collections::HashMap::new()),
            updates: update_gate::UpdateGate::default(),
        });
        let weak = Arc::downgrade(&core);
        sealed_recording::on_finished(move |finished| {
            if let Some(merged_into) = finished.merged_into.as_deref() {
                log::info!("one meeting per call: {} joined {merged_into}, so it gets no notes of its own", finished.meeting_id);
                let _ = notes_retry::remember(&finished.meeting_id.to_lowercase());
                return;
            }
            let (Some(core), Ok(runtime)) = (weak.upgrade(), tokio::runtime::Handle::try_current()) else { return };
            let forwarding = core.clone();
            let forwarded = finished.clone();
            runtime.spawn(async move { forwarding.forward_sealed_to_colmeia(forwarded).await });
            runtime.spawn(async move { core.summarize_sealed(finished).await });
        });
        Ok(core)
    }

    pub fn keep_sealed_notes(&self, meeting_id: &str, text: &str) {
        let mut kept = self.sealed_notes.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        kept.insert(meeting_id.to_lowercase(), text.to_string());
    }

    async fn summarize_sealed(&self, finished: sealed_recording::Finished) {
        let meeting = finished.meeting_id.to_lowercase();
        let my_notes = self.sealed_notes.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&meeting).unwrap_or_default();
        let Some(client) = self.client().await else {
            log::warn!("o resumo da reunião cifrada ficou sem conta conectada");
            self.set_sealed_step(&meeting, None);
            return;
        };
        if !self.summarizing.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(meeting.clone()) {
            return;
        }
        let _ = notes_retry::remember(&meeting);
        self.set_sealed_step(&meeting, Some(notes::WRITE_NOTE_STEP));
        let owner = self.owner_participant().await;
        if let Err(failure) = notes::write_finished(&client, finished, &my_notes, owner).await {
            log::warn!("o resumo da reunião cifrada não saiu: {failure:#}");
        }
        self.set_sealed_step(&meeting, None);
        self.summarizing.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&meeting);
        self.events.emit(CoreEvent::MeetingsChanged);
    }

    async fn forward_sealed_to_colmeia(&self, finished: sealed_recording::Finished) {
        for (round, wait) in colmeia::ROUND_WAITS_SECS.iter().enumerate() {
            tokio::time::sleep(std::time::Duration::from_secs(*wait)).await;
            let Some(client) = self.client().await else { return };
            if round == 0 {
                self.send_kept_colmeia_audio().await;
            }
            match self.colmeia_round(&client, Some(&finished)).await {
                Ok(listed) if round > 0 && !colmeia::is_listed(&listed, &finished.meeting_id) => return,
                Ok(_) => {}
                Err(failure) => log::warn!("could not list the meetings still waiting for Colmeia: {failure:#}"),
            }
        }
    }

    async fn colmeia_round(&self, client: &AveiaClient, finished: Option<&sealed_recording::Finished>) -> Result<Vec<String>> {
        let listed = client.colmeia_pending().await?;
        let settings = self.settings.lock().await.clone();
        let mut owner = None;
        for id in &listed {
            let opened;
            let done = match finished.filter(|done| done.meeting_id.eq_ignore_ascii_case(id)) {
                Some(done) => done,
                None => {
                    if owner.is_none() {
                        owner = client.end_to_end_owner(&settings).await?;
                    }
                    let Some(found) = owner.as_ref() else { break };
                    match sealed_recording::SealedRecording::existing(client, found, id).await {
                        Ok(Some(recording)) => {
                            opened = recording.finished("", Vec::new());
                            &opened
                        }
                        Ok(None) => continue,
                        Err(failure) => {
                            log::warn!("could not open meeting {id} for Colmeia: {failure:#}");
                            continue;
                        }
                    }
                }
            };
            let transcript = colmeia::finished_transcript(done);
            if transcript.is_empty() {
                continue;
            }
            let lines = colmeia::finished_lines(done, &settings.name, &settings.email);
            if let Err(failure) = client.send_to_colmeia(id, &transcript, &lines).await {
                log::warn!("the transcript of meeting {id} did not reach Colmeia: {failure:#}");
            }
        }
        Ok(listed)
    }

    pub async fn send_kept_colmeia_audio(&self) {
        let Some(client) = self.client().await else { return };
        match client.colmeia_audio_key().await {
            Ok(key) => colmeia_audio::set_vault_key(key),
            Err(failure) => log::info!("the vault key was not checked now: {failure:#}"),
        }
        let Ok(dir) = colmeia_audio::folder() else { return };
        let sent = colmeia_audio::send_kept_in(&client, &dir, api::now_millis()).await;
        if sent > 0 {
            log::info!("sent {sent} sealed audio parts for the vault");
        }
    }

    pub async fn send_pending_to_colmeia(&self) {
        if !self.settings.lock().await.end_to_end {
            return;
        }
        let Some(client) = self.client().await else { return };
        if let Err(failure) = self.colmeia_round(&client, None).await {
            log::warn!("could not list the meetings still waiting for Colmeia: {failure:#}");
        }
    }

    fn set_sealed_step(&self, meeting_id: &str, step: Option<&'static str>) {
        let mut steps = self.sealed_steps.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match step {
            Some(step) => steps.insert(meeting_id.to_lowercase(), step),
            None => steps.remove(&meeting_id.to_lowercase()),
        };
    }

    pub fn sealed_progress(&self, meeting_id: &str) -> Option<Vec<library::ProgressStep>> {
        if held_capture::is_held(meeting_id) && !sealed_capture::is_claimed(meeting_id) {
            return Some(notes::sealed_progress(notes::TRANSCRIBE_RETRY_STEP));
        }
        let step = *self.sealed_steps.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(&meeting_id.to_lowercase())?;
        let shared = step == notes::TRANSCRIBE_STEP && sealed_capture::waits_for_call(meeting_id);
        Some(notes::sealed_progress(if shared { notes::TRANSCRIBE_SHARED_STEP } else { step }))
    }

    pub fn held_reason(&self, meeting_id: &str) -> Option<(Option<held_capture::HeldReason>, i64)> {
        held_capture::find(meeting_id).map(|capture| (capture.reason, capture.next_at))
    }

    async fn owner_participant(&self) -> Option<notes::Participant> {
        let settings = self.settings.lock().await;
        (!settings.email.is_empty()).then(|| notes::Participant { name: settings.name.clone(), email: Some(settings.email.clone()) })
    }

    pub async fn summarize_unfinished_sealed(&self) {
        if self.is_recording().await {
            return;
        }
        let settings = self.settings.lock().await.clone();
        let Some(client) = self.client().await else { return };
        let owner = match client.end_to_end_owner(&settings).await {
            Ok(Some(owner)) => owner,
            _ => return,
        };
        let page = match client.meetings(notes_retry::SCAN_LIMIT, None).await {
            Ok(page) => page,
            Err(failure) => {
                log::warn!("não consegui ver as reuniões cifradas sem resumo: {failure:#}");
                return;
            }
        };
        let tried = notes_retry::tried();
        for meeting in page.meetings.iter().filter(|meeting| notes_retry::wanted(meeting, &tried)) {
            let id = meeting.id.to_lowercase();
            if self.is_recording().await || !self.summarizing.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(id.clone()) {
                continue;
            }
            let _ = notes_retry::remember(&id);
            self.set_sealed_step(&id, Some(notes::WRITE_NOTE_STEP));
            let outcome = match sealed_recording::SealedRecording::without_summary(&client, &owner, &meeting.id).await {
                Ok(Some(recording)) => {
                    let finished = recording.finished("", Vec::new());
                    if finished.lines.is_empty() {
                        Ok(())
                    } else {
                        notes::write_finished(&client, finished, "", self.owner_participant().await).await.map(|_| ())
                    }
                }
                Ok(None) => Ok(()),
                Err(failure) => Err(failure),
            };
            if let Err(failure) = outcome {
                log::warn!("o resumo da reunião cifrada {id} não saiu de novo: {failure:#}");
            }
            self.set_sealed_step(&id, None);
            self.summarizing.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&id);
            self.events.emit(CoreEvent::MeetingsChanged);
        }
    }

    pub fn events(&self) -> &Events {
        &self.events
    }

    pub fn subscribe(&self) -> tokio::sync::broadcast::Receiver<CoreEvent> {
        self.events.subscribe()
    }

    pub fn emit(&self, event: CoreEvent) {
        self.events.emit(event);
    }

    pub async fn settings(&self) -> Settings {
        self.settings.lock().await.clone()
    }

    pub async fn save_settings(&self, settings: Settings) -> Result<Settings> {
        let mut current = self.settings.lock().await;
        let merged = Settings {
            server_url: current.server_url.clone(),
            app_url: current.app_url.clone(),
            email: current.email.clone(),
            name: current.name.clone(),
            organization: current.organization.clone(),
            server_transcription: current.server_transcription,
            speaker_separation: current.speaker_separation,
            live_transcript: current.live_transcript,
            end_to_end: current.end_to_end,
            microphone: current.microphone.clone(),
            dictation_bar_dock: current.dictation_bar_dock,
            ..settings
        };
        settings::save(&merged)?;
        *current = merged.clone();
        Ok(merged)
    }

    pub fn microphones(&self) -> audio::microphone::Microphones {
        audio::microphone::list()
    }

    pub async fn dock_dictation_bar(&self, dock: settings::BarDock) -> Result<Settings> {
        let mut current = self.settings.lock().await;
        let next = Settings { dictation_bar_dock: dock, ..current.clone() };
        settings::save(&next)?;
        *current = next.clone();
        Ok(next)
    }

    pub async fn choose_microphone(&self, wanted: Option<audio::microphone::Microphone>) -> Result<Settings> {
        let mut current = self.settings.lock().await;
        let mut next = current.clone();
        next.microphone = wanted.clone();
        settings::save(&next)?;
        *current = next.clone();
        drop(current);
        if let Some(recording) = self.recording.lock().await.as_ref() {
            session::switch_microphone(recording, wanted.clone());
        }
        if let Ok(probe) = self.level_probe.lock() {
            if let Some(probe) = probe.as_ref() {
                probe.switch(wanted);
            }
        }
        Ok(next)
    }

    pub async fn start_microphone_test(&self) -> Result<()> {
        if self.is_recording().await || self.level_probe.lock().map(|probe| probe.is_some()).unwrap_or(true) {
            return Ok(());
        }
        let wanted = self.settings.lock().await.microphone.clone();
        let events = self.events.clone();
        let probe = tokio::task::spawn_blocking(move || audio::microphone::LevelProbe::start(wanted, move |level| events.emit(CoreEvent::MicrophoneLevel(level)))).await??;
        if let Ok(mut slot) = self.level_probe.lock() {
            if slot.is_none() {
                *slot = Some(probe);
            }
        }
        Ok(())
    }

    pub fn stop_microphone_test(&self) {
        let probe = self.level_probe.lock().ok().and_then(|mut slot| slot.take());
        if probe.is_some() {
            self.events.emit(CoreEvent::MicrophoneLevel(0.0));
        }
    }

    pub async fn account(&self) -> Account {
        account_of(&*self.settings.lock().await)
    }

    pub async fn client(&self) -> Option<AveiaClient> {
        let settings = self.settings.lock().await;
        let token = settings::device_token()?;
        if settings.server_url.is_empty() {
            return None;
        }
        let mut cache = self.client_cache.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((server, cached_token, client)) = cache.as_ref() {
            if *server == settings.server_url && *cached_token == token {
                return Some(client.clone());
            }
        }
        let client = AveiaClient::new(&settings.server_url, &token).ok()?;
        *cache = Some((settings.server_url.clone(), token, client.clone()));
        Some(client)
    }

    pub async fn connect(&self, server: &str, token: &str) -> Result<Account> {
        let origin = settings::normalize_server_url(server).ok_or_else(|| anyhow!("Endereço do servidor inválido. Use https://… (ou http://localhost em desenvolvimento)."))?;
        let token = token.trim();
        if token.len() < 16 || token.len() > 4096 || token.chars().any(char::is_whitespace) {
            return Err(anyhow!("Token inválido."));
        }
        let client = AveiaClient::new(&origin, token)?;
        let me = client.me().await?;
        settings::set_device_token(token)?;
        let mut current = self.settings.lock().await;
        if !current.email.eq_ignore_ascii_case(&me.email) || current.server_url != origin {
            local_search::forget();
            settings::forget_app_keys();
        }
        current.server_url = origin;
        current.email = me.email;
        current.name = me.name;
        current.organization = me.organization;
        current.app_url = me.app_url.as_deref().and_then(settings::normalize_server_url).unwrap_or_default();
        current.server_transcription = me.server_transcribes;
        current.speaker_separation = me.speaker_separation;
        current.live_transcript = me.live_transcript;
        current.end_to_end = me.end_to_end;
        self.server_transcribes.store(me.server_transcribes, Ordering::Relaxed);
        settings::save(&current)?;
        let account = account_of(&current);
        drop(current);
        self.events.emit(CoreEvent::Account(account.clone()));
        Ok(account)
    }

    pub async fn disconnect(&self) -> Result<Account> {
        settings::set_device_token("")?;
        local_search::forget();
        settings::forget_app_keys();
        let mut current = self.settings.lock().await;
        current.email.clear();
        current.name.clear();
        current.app_url.clear();
        current.server_transcription = false;
        current.speaker_separation = false;
        current.live_transcript = true;
        current.end_to_end = false;
        self.server_transcribes.store(false, Ordering::Relaxed);
        settings::save(&current)?;
        let account = account_of(&current);
        drop(current);
        self.events.emit(CoreEvent::Account(account.clone()));
        Ok(account)
    }

    async fn forget_unlinked(&self) {
        log::warn!("this computer was unlinked from the account; forgetting the meeting key");
        if let Err(error) = settings::forget_e2e_identity() {
            log::warn!("could not remove the meeting key from the keychain: {error}");
        }
        if let Err(error) = self.disconnect().await {
            log::warn!("could not disconnect the unlinked computer: {error}");
        }
    }

    pub fn set_dictating(&self, dictating: bool) {
        self.dictating.store(dictating, Ordering::Relaxed);
    }

    pub fn is_dictating(&self) -> bool {
        self.dictating.load(Ordering::Relaxed)
    }

    pub fn transcription(&self) -> Transcription {
        Transcription::choose(self.server_transcribes.load(Ordering::Relaxed), self.has_elevenlabs_key())
    }

    pub fn can_transcribe(&self) -> bool {
        self.transcription() != Transcription::Unavailable
    }

    pub async fn refresh_account(&self) -> Option<Account> {
        let client = self.client().await?;
        let me = match tokio::time::timeout(std::time::Duration::from_secs(ME_REFRESH_TIMEOUT_SECS), client.me()).await.ok()? {
            Ok(me) => me,
            Err(error) if linked_devices::unlinked(&error) => {
                self.forget_unlinked().await;
                return None;
            }
            Err(_) => return None,
        };
        let mut current = self.settings.lock().await;
        let changed = current.server_transcription != me.server_transcribes || current.speaker_separation != me.speaker_separation || current.live_transcript != me.live_transcript || current.end_to_end != me.end_to_end || current.organization != me.organization;
        current.server_transcription = me.server_transcribes;
        current.speaker_separation = me.speaker_separation;
        current.live_transcript = me.live_transcript;
        current.end_to_end = me.end_to_end;
        current.organization = me.organization;
        self.server_transcribes.store(me.server_transcribes, Ordering::Relaxed);
        if changed {
            let _ = settings::save(&current);
        }
        let account = account_of(&current);
        drop(current);
        if changed {
            self.events.emit(CoreEvent::Account(account.clone()));
        }
        Some(account)
    }

    pub async fn build_browser_recordings(&self) -> Result<usize> {
        self.refresh_account().await;
        let settings = self.settings.lock().await.clone();
        if !settings.end_to_end {
            return Ok(0);
        }
        let Some(client) = self.client().await else { return Ok(0) };
        let Some(owner) = client.end_to_end_owner(&settings).await? else { return Ok(0) };
        web_parts::build_pending(&client, &owner, &settings.language).await
    }

    pub async fn status(&self) -> StatusEvent {
        self.shared.status.lock().await.clone()
    }

    pub async fn is_recording(&self) -> bool {
        session::occupies(self.recording.lock().await.as_ref())
    }

    pub async fn start_recording(&self, title: &str, calendar_event_id: Option<&str>) -> Result<StatusEvent> {
        self.begin_recording(title, api::MeetingOrigin { continue_meeting_id: None, calendar_event_id: calendar_event_id.map(str::to_string) }).await
    }

    pub async fn continue_recording(&self, meeting_id: &str, title: &str) -> Result<StatusEvent> {
        self.begin_recording(title, api::MeetingOrigin { continue_meeting_id: Some(meeting_id.to_string()), calendar_event_id: None }).await
    }

    pub fn at_rest(&self) -> bool {
        let writing = !self.summarizing.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_empty();
        !writing && self.shared.at_rest() && self.audio_waiting() == 0
    }

    pub fn hold_recordings(&self) -> Option<update_gate::UpdateHold> {
        let hold = self.updates.hold()?;
        let free = self.recording.try_lock().is_ok_and(|recording| !session::occupies(recording.as_ref()));
        free.then_some(hold)
    }

    async fn begin_recording(&self, title: &str, origin: api::MeetingOrigin) -> Result<StatusEvent> {
        let _starting = self.updates.start_recording().ok_or_else(|| anyhow!("O ZumZum está atualizando e abre de novo em instantes. Comece a gravação em seguida."))?;
        if self.is_recording().await {
            return Err(anyhow!("Já tem uma gravação em andamento."));
        }
        self.refresh_account().await;
        let mut recording = self.recording.lock().await;
        if session::occupies(recording.as_ref()) {
            return Err(anyhow!("Já tem uma gravação em andamento."));
        }
        self.stop_microphone_test();
        let settings = self.settings.lock().await.clone();
        let transcription = self.transcription();
        let token = settings::device_token().ok_or_else(|| anyhow!("Conecte sua conta antes de gravar."))?;
        if settings.server_url.is_empty() {
            return Err(anyhow!("Conecte sua conta antes de gravar."));
        }
        let client = AveiaClient::new(&settings.server_url, &token)?;
        let title = clean_title(title);
        let started = session::start(self.events.clone(), self.shared.clone(), settings, client, title, transcription, origin).await?;
        *recording = Some(started);
        Ok(self.status().await)
    }

    pub async fn pause_recording(&self) -> Result<StatusEvent> {
        self.set_paused(true).await
    }

    pub async fn resume_recording(&self) -> Result<StatusEvent> {
        self.set_paused(false).await
    }

    async fn set_paused(&self, paused: bool) -> Result<StatusEvent> {
        let recording = self.recording.lock().await;
        let current = recording.as_ref().filter(|current| !current.has_ended()).ok_or_else(|| anyhow!("Não há gravação em andamento."))?;
        if session::set_paused(current, paused) {
            let now = api::now_millis();
            let mut status = self.shared.status.lock().await;
            status.paused = paused;
            if paused {
                status.paused_at = Some(now);
            } else if let Some(at) = status.paused_at.take() {
                status.paused_total_ms += now - at;
            }
            drop(status);
            session::emit_status(&self.events, &self.shared).await;
        }
        Ok(self.status().await)
    }

    pub async fn take_screenshot(&self) -> Result<std::path::PathBuf> {
        if !session::occupies(self.recording.lock().await.as_ref()) {
            return Err(anyhow!("Não há gravação em andamento."));
        }
        let status = self.shared.status.lock().await;
        let session = status.session.clone().filter(|_| status.recording && !status.stopping).ok_or_else(|| anyhow!("Não há gravação em andamento."))?;
        drop(status);
        let at = api::now_millis();
        let path = screenshot::folder(&session)?.join(screenshot::file_name(at));
        let context = screenshot::capture(&path).await?;
        self.shared.queue.push_screenshot(&session, at, &path, &context)?;
        Ok(path)
    }

    pub async fn stop_recording(&self) -> Result<StatusEvent> {
        self.stop_recording_because(api::StopReason::Asked).await
    }

    pub async fn stop_recording_because(&self, reason: api::StopReason) -> Result<StatusEvent> {
        let mut recording = self.recording.lock().await;
        if let Some(current) = recording.take().filter(|current| !current.has_ended()) {
            let status = self.status().await;
            if let (true, Some(meeting)) = (status.sealed, status.meeting_id.as_deref()) {
                self.set_sealed_step(meeting, Some(notes::TRANSCRIBE_STEP));
            }
            session::stop(&current, reason).await;
            session::release(&self.shared).await;
            session::emit_status(&self.events, &self.shared).await;
        }
        Ok(self.status().await)
    }

    pub async fn resend_pending(&self) {
        if self.is_recording().await {
            return;
        }
        self.refresh_account().await;
        if let Some(client) = self.client().await {
            let sealing = self.orphan_sealing(&client).await;
            session::resend_orphans(self.events.clone(), self.shared.clone(), client, sealing).await;
        }
        self.summarize_unfinished_sealed().await;
        self.send_pending_to_colmeia().await;
        self.send_kept_colmeia_audio().await;
        self.import_pending_captures().await;
        self.retry_held_captures(|_| true).await;
    }

    pub async fn retry_held_captures(&self, wanted: impl Fn(&held_capture::HeldCapture) -> bool) {
        let held: Vec<_> = held_capture::all().into_iter().filter(|capture| wanted(capture)).collect();
        if held.is_empty() {
            return;
        }
        let settings = self.settings.lock().await.clone();
        let Some(client) = self.client().await else { return };
        let Ok(Some(owner)) = client.end_to_end_owner(&settings).await else { return };
        for mut capture in held {
            let meeting = capture.meeting_id.clone();
            if !capture.has_audio() {
                log::warn!("the held audio of {meeting} is gone, nothing is left to transcribe");
                held_capture::forget(&meeting);
                continue;
            }
            if held_capture::is_recording(&meeting) || !sealed_capture::claim(&meeting) {
                continue;
            }
            self.set_sealed_step(&meeting, Some(notes::TRANSCRIBE_STEP));
            let outcome = session::retry_held_capture(&client, &self.shared.queue, &owner, &settings, &mut capture).await;
            match outcome {
                Ok(finished) => {
                    held_capture::forget(&meeting);
                    sealed_capture::release(&meeting);
                    log::info!("the held audio of {meeting} was transcribed on a new try");
                    sealed_recording::hand_off(finished);
                }
                Err(failure) => {
                    capture.failed_again(held_capture::now());
                    if let Err(error) = held_capture::keep(&capture) {
                        log::warn!("the next try for {meeting} was not saved: {error:#}");
                    }
                    self.set_sealed_step(&meeting, None);
                    sealed_capture::release(&meeting);
                    log::warn!("the held audio of {meeting} stays for another try: {failure}");
                }
            }
        }
    }

    pub fn audio_waiting(&self) -> usize {
        let held = held_capture::all().into_iter().filter(|capture| !held_capture::is_recording(&capture.meeting_id)).count();
        held + self.shared.audio_queued()
    }

    pub async fn retry_kept_audio(&self) {
        if self.is_recording().await {
            return;
        }
        if let Some(client) = self.client().await {
            let sealing = self.orphan_sealing(&client).await;
            session::resend_orphans(self.events.clone(), self.shared.clone(), client, sealing).await;
        }
        self.send_kept_colmeia_audio().await;
    }

    async fn orphan_sealing(&self, client: &AveiaClient) -> session::OrphanSealing {
        let settings = self.settings.lock().await.clone();
        match client.end_to_end_owner(&settings).await {
            Ok(Some(owner)) => session::OrphanSealing::Seal { owner: Box::new(owner), language: settings.language },
            Ok(None) => session::OrphanSealing::Open,
            Err(failure) => {
                log::info!("kept audio waits for the meeting key: {failure:#}");
                session::OrphanSealing::Hold
            }
        }
    }

    pub async fn retry_due_held_captures(&self) {
        let now = held_capture::now();
        self.retry_held_captures(|capture| capture.due(now)).await;
    }

    pub async fn retry_held_capture_now(&self, meeting_id: &str) {
        self.retry_held_captures(|capture| capture.meeting_id.eq_ignore_ascii_case(meeting_id)).await;
    }

    pub async fn import_pending_captures(&self) {
        let settings = self.settings.lock().await.clone();
        let Some(client) = self.client().await else { return };
        let Ok(Some(owner)) = client.end_to_end_owner(&settings).await else { return };
        match session::import_pending_captures(&client, &owner, &settings.name).await {
            Ok(0) => {}
            Ok(count) => log::info!("imported {count} transcripts of calls recorded by someone else"),
            Err(error) if sealed_capture::not_on_server(&error) => {}
            Err(error) => log::info!("delivered transcripts were not checked now: {error:#}"),
        }
    }

    pub fn has_elevenlabs_key(&self) -> bool {
        settings::elevenlabs_api_key().is_some()
    }

    pub async fn set_elevenlabs_key(&self, key: &str) -> Result<bool> {
        settings::set_elevenlabs_api_key(key.trim())?;
        *self.shared.transcriber.lock().await = None;
        let account = self.account().await;
        self.events.emit(CoreEvent::Account(account));
        Ok(settings::elevenlabs_api_key().is_some())
    }

    pub async fn open_deep_link(&self, raw: &str) -> Result<deeplink::DeepLink> {
        let link = deeplink::parse(raw).ok_or_else(|| anyhow!("link do ZumZum não reconhecido"))?;
        match &link {
            deeplink::DeepLink::Connect { server, token } => {
                if let Err(error) = self.connect(server, token).await {
                    self.events.emit(CoreEvent::ConnectError(error.to_string()));
                    return Err(error);
                }
            }
            deeplink::DeepLink::Record { title } => {
                self.start_recording(title.as_deref().unwrap_or(""), None).await?;
            }
            deeplink::DeepLink::Stop => {
                self.stop_recording().await?;
            }
            deeplink::DeepLink::Pause => {
                self.pause_recording().await?;
            }
            deeplink::DeepLink::Resume => {
                self.resume_recording().await?;
            }
            deeplink::DeepLink::Open { .. } | deeplink::DeepLink::Meeting { .. } => {}
        }
        Ok(link)
    }
}

fn account_of(settings: &Settings) -> Account {
    let token = settings::device_token();
    Account {
        connected: token.is_some() && !settings.server_url.is_empty(),
        server_url: settings.server_url.clone(),
        app_url: settings.app_url.clone(),
        email: settings.email.clone(),
        name: settings.name.clone(),
        organization: settings.organization.clone(),
        transcription: Transcription::choose(settings.server_transcription, settings::elevenlabs_api_key().is_some()),
        speaker_separation: settings.speaker_separation,
        live_transcript: settings.live_transcript,
        end_to_end: settings.end_to_end,
    }
}

pub fn clean_title(title: &str) -> String {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        DEFAULT_TITLE.to_string()
    } else {
        trimmed.chars().take(200).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blank_title_becomes_the_default_and_long_titles_are_cut() {
        assert_eq!(clean_title("   "), DEFAULT_TITLE);
        assert_eq!(clean_title(" Daily "), "Daily");
        assert_eq!(clean_title(&"a".repeat(300)).chars().count(), 200);
    }
}
