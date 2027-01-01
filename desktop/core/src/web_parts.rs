use crate::api::{AveiaClient, Line};
use crate::app_keys::with_elevenlabs_key;
use crate::sealed_recording::{Owner, SealedRecording, SealedScribe};
use crate::transcribe::{Upload, Utterance};
use anyhow::{anyhow, Context as _, Result};
use aveia_e2e::{ContentCipher, Context, Identity};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Deserializer};
use std::collections::{BTreeMap, BTreeSet};

const WRAP_BYTES: usize = 80;
const HEADER_LENGTH_BYTES: usize = 4;
const MAX_PAGES: usize = 500;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pending {
    meeting_ids: Vec<String>,
    #[serde(default)]
    items: Vec<PendingItem>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingItem {
    meeting_id: String,
    started_at: Option<String>,
}

pub struct PendingMeeting {
    pub meeting_id: String,
    pub started_at: Option<i64>,
}

fn whole_ms<'de, D: Deserializer<'de>>(deserializer: D) -> std::result::Result<i64, D::Error> {
    Ok(f64::deserialize(deserializer)?.round() as i64)
}

fn epoch_ms(text: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(text).ok().map(|moment| moment.timestamp_millis())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SealedPart {
    kind: String,
    source: String,
    seq: u32,
    sealed: String,
}

#[derive(Deserialize)]
struct PartsPage {
    parts: Vec<SealedPart>,
    next: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AudioHeader {
    take: u32,
    part: u32,
    #[serde(deserialize_with = "whole_ms")]
    started_at: i64,
    mime: String,
    #[serde(default)]
    title: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranscriptLine {
    speaker: u32,
    text: String,
    #[serde(deserialize_with = "whole_ms")]
    start_ms: i64,
}

#[derive(Deserialize)]
struct TranscriptPart {
    take: u32,
    lines: Vec<TranscriptLine>,
}

#[derive(Default)]
struct Take {
    started_at: Option<i64>,
    mime: String,
    audio: BTreeMap<u32, Vec<u8>>,
    transcript: BTreeMap<u32, Vec<TranscriptLine>>,
}

#[derive(Default)]
pub struct WebRecording {
    takes: BTreeMap<(String, u32), Take>,
    title: String,
}

pub struct Heard {
    pub speaker: u32,
    pub text: String,
    pub start_ms: i64,
}

impl AveiaClient {
    pub async fn pending_web_meetings(&self) -> Result<Vec<PendingMeeting>> {
        let pending = self.read::<Pending>("/api/app/e2e/web-parts/pending", &[]).await?;
        Ok(pending_of(pending))
    }

    async fn web_parts_page(&self, meeting_id: &str, after: Option<&str>) -> Result<PartsPage> {
        let query: Vec<(&str, String)> = after.map(|cursor| vec![("after", cursor.to_string())]).unwrap_or_default();
        self.read::<PartsPage>(&format!("/api/app/e2e/meetings/{meeting_id}/web-parts"), &query).await
    }

    pub async fn has_web_parts(&self, meeting_id: &str) -> Result<bool> {
        if !crate::library::valid_id(meeting_id) {
            return Err(anyhow!("id de reunião inválido"));
        }
        Ok(!self.web_parts_page(meeting_id, None).await?.parts.is_empty())
    }

    pub async fn delete_web_parts(&self, meeting_id: &str) -> Result<()> {
        if !crate::library::valid_id(meeting_id) {
            return Err(anyhow!("id de reunião inválido"));
        }
        self.write::<()>(reqwest::Method::DELETE, &format!("/api/app/e2e/meetings/{meeting_id}/web-parts"), None).await?;
        Ok(())
    }

    pub async fn web_recording(&self, identity: &Identity, meeting_id: &str) -> Result<WebRecording> {
        if !crate::library::valid_id(meeting_id) {
            return Err(anyhow!("id de reunião inválido"));
        }
        let mut recording = WebRecording::default();
        let mut after: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let page = self.web_parts_page(meeting_id, after.as_deref()).await?;
            for part in &page.parts {
                let sealed = URL_SAFE_NO_PAD.decode(&part.sealed).context("parte em formato inesperado")?;
                let plain = open_part(identity, meeting_id, &part.kind, &part.source, part.seq, &sealed)?;
                recording.add(&part.kind, &part.source, &plain)?;
            }
            match page.next {
                Some(next) => after = Some(next),
                None => return Ok(recording),
            }
        }
        Err(anyhow!("a gravação do navegador tem partes demais"))
    }
}

fn pending_of(pending: Pending) -> Vec<PendingMeeting> {
    if pending.items.is_empty() {
        return pending.meeting_ids.into_iter().map(|meeting_id| PendingMeeting { meeting_id, started_at: None }).collect();
    }
    pending.items.into_iter().map(|item| PendingMeeting { started_at: item.started_at.as_deref().and_then(epoch_ms), meeting_id: item.meeting_id }).collect()
}

pub fn part_field(kind: &str, source: &str, seq: u32) -> String {
    format!("web/{kind}/{source}/{seq}")
}

pub fn open_part(identity: &Identity, meeting_id: &str, kind: &str, source: &str, seq: u32, sealed: &[u8]) -> Result<Vec<u8>> {
    if sealed.len() <= WRAP_BYTES {
        return Err(anyhow!("parte do navegador curta demais"));
    }
    let key = identity.unwrap_key(&sealed[..WRAP_BYTES]).map_err(|_| anyhow!("a chave deste computador não abre a gravação do navegador"))?;
    ContentCipher::new(&key)
        .open_bytes(Context::new(&meeting_id.to_lowercase(), &part_field(kind, source, seq)), &sealed[WRAP_BYTES..])
        .map_err(|_| anyhow!("não consegui abrir uma parte da gravação do navegador"))
}

impl WebRecording {
    pub fn add(&mut self, kind: &str, source: &str, plain: &[u8]) -> Result<()> {
        match kind {
            "audio" => {
                if plain.len() < HEADER_LENGTH_BYTES {
                    return Err(anyhow!("parte de áudio sem cabeçalho"));
                }
                let length = u32::from_be_bytes([plain[0], plain[1], plain[2], plain[3]]) as usize;
                let end = HEADER_LENGTH_BYTES.checked_add(length).filter(|end| *end <= plain.len()).ok_or_else(|| anyhow!("parte de áudio com cabeçalho quebrado"))?;
                let header: AudioHeader = serde_json::from_slice(&plain[HEADER_LENGTH_BYTES..end]).context("parte de áudio com cabeçalho quebrado")?;
                let take = self.takes.entry((source.to_string(), header.take)).or_default();
                take.started_at = Some(take.started_at.map_or(header.started_at, |known| known.min(header.started_at)));
                take.mime = header.mime;
                take.audio.insert(header.part, plain[end..].to_vec());
                if self.title.is_empty() {
                    self.title = header.title.as_deref().map(str::trim).unwrap_or_default().to_string();
                }
            }
            "transcript" => {
                let part: TranscriptPart = serde_json::from_slice(plain).context("parte de texto em formato inesperado")?;
                let take = self.takes.entry((source.to_string(), part.take)).or_default();
                let next = take.transcript.keys().next_back().map_or(0, |last| last + 1);
                take.transcript.insert(next, part.lines);
            }
            _ => return Err(anyhow!("tipo de parte desconhecido")),
        }
        Ok(())
    }

    pub fn is_empty(&self) -> bool {
        self.takes.is_empty()
    }

    pub fn title(&self) -> &str {
        &self.title
    }

    pub fn started_at(&self) -> Option<i64> {
        self.takes.values().filter_map(|take| take.started_at).min()
    }

    pub fn missing_transcripts(&self) -> Vec<(String, u32)> {
        self.takes.iter().filter(|(_, take)| take.transcript.is_empty() && !take.audio.is_empty()).map(|(key, _)| key.clone()).collect()
    }

    pub fn audio_of(&self, source: &str, take: u32) -> Option<(Vec<u8>, String)> {
        let found = self.takes.get(&(source.to_string(), take))?;
        Some((found.audio.values().flatten().copied().collect(), found.mime.clone()))
    }

    pub fn set_transcript(&mut self, source: &str, take: u32, heard: Vec<Utterance>) {
        let lines = heard.into_iter().map(|line| TranscriptLine { speaker: line.speaker as u32, text: line.text, start_ms: line.start_ms }).collect();
        self.takes.entry((source.to_string(), take)).or_default().transcript.insert(0, lines);
    }

    pub fn lines(&self) -> Vec<Line> {
        let base = self.started_at().unwrap_or(0);
        let mut speakers: BTreeMap<(String, u32, u32), usize> = BTreeMap::new();
        let mut lines = Vec::new();
        for ((source, take_number), take) in &self.takes {
            let take_start = take.started_at.unwrap_or(base);
            for (chunk, heard) in &take.transcript {
                for (position, line) in heard.iter().enumerate() {
                    let text = line.text.trim();
                    if text.is_empty() {
                        continue;
                    }
                    let next = speakers.len() + 1;
                    let person = *speakers.entry((source.clone(), *take_number, line.speaker)).or_insert(next);
                    lines.push(Line { key: format!("web:{source}:{take_number}:{chunk}:{position}"), speaker: format!("Pessoa {person}"), text: text.to_string(), seen_at: take_start + line.start_ms.max(0) });
                }
            }
        }
        lines.sort_by(|left, right| left.seen_at.cmp(&right.seen_at).then_with(|| left.key.cmp(&right.key)));
        lines
    }
}

const MAX_TAKE_AUDIO_BYTES: usize = 1024 * 1024 * 1024;

pub fn upload_kind(mime: &str, size: usize) -> Result<(&'static str, &'static str)> {
    if size == 0 || size > MAX_TAKE_AUDIO_BYTES {
        return Err(anyhow!("o áudio do navegador tem um tamanho que não dá para transcrever"));
    }
    match mime.split(';').next().unwrap_or_default().trim().to_ascii_lowercase().as_str() {
        "" | "audio/webm" | "video/webm" => Ok(("audio/webm", "audio.webm")),
        "audio/ogg" => Ok(("audio/ogg", "audio.ogg")),
        "audio/mp4" | "video/mp4" => Ok(("audio/mp4", "audio.m4a")),
        "audio/mpeg" => Ok(("audio/mpeg", "audio.mp3")),
        "audio/wav" => Ok(("audio/wav", "audio.wav")),
        "audio/aac" => Ok(("audio/aac", "audio.aac")),
        "audio/flac" => Ok(("audio/flac", "audio.flac")),
        _ => Err(anyhow!("o navegador gravou um tipo de áudio que o app não transcreve")),
    }
}

fn transcribe_take(scribe: &SealedScribe, api_key: &str, audio: Vec<u8>, mime: &str) -> Result<Vec<Utterance>> {
    let (clean_mime, file_name) = upload_kind(mime, audio.len())?;
    crate::transcribe::transcribe_upload_with(scribe.auth(api_key), scribe.model(), scribe.language(), Upload { bytes: audio, file_name, mime: clean_mime })
}

fn keep_silence(minutes: &mut BTreeSet<u32>) {
    if minutes.is_empty() {
        minutes.insert(0);
    }
}

pub async fn build_meeting(client: &AveiaClient, owner: &Owner, meeting_id: &str, meeting_started_at: Option<i64>, language: &str) -> Result<bool> {
    let mut recording = client.web_recording(&owner.identity, meeting_id).await?;
    if recording.is_empty() {
        return Ok(false);
    }
    let mut scribe: Option<SealedScribe> = None;
    for (source, take) in recording.missing_transcripts() {
        let Some((audio, mime)) = recording.audio_of(&source, take) else { continue };
        if scribe.is_none() {
            scribe = Some(SealedScribe::fetch(client, language).await?);
        }
        let job_scribe = scribe.clone().context("sem a receita da transcrição")?;
        let job_client = client.clone();
        let runtime = tokio::runtime::Handle::current();
        let heard = tokio::task::spawn_blocking(move || with_elevenlabs_key(&runtime, &job_client, |api_key| transcribe_take(&job_scribe, api_key, audio.clone(), &mime))).await.context("a transcrição parou")??;
        recording.set_transcript(&source, take, heard);
    }
    let lines = recording.lines();
    let started_at = meeting_started_at.or_else(|| recording.started_at()).unwrap_or_else(|| lines.first().map_or(0, |line| line.seen_at));
    let mut sealed = SealedRecording::open_or_seal(client, owner, meeting_id, started_at).await?;
    let mut minutes = sealed.clear_lines();
    minutes.extend(sealed.add(&lines));
    keep_silence(&mut minutes);
    sealed.send(client, &minutes).await?;
    if let Err(error) = sealed.keep_title(client, recording.title()).await {
        log::warn!("the title of the browser recording {meeting_id} stays on this computer for now: {error:#}");
    }
    crate::sealed_recording::hand_off(sealed.finished(recording.title(), Vec::new()));
    client.delete_web_parts(meeting_id).await?;
    Ok(true)
}

pub async fn build_pending(client: &AveiaClient, owner: &Owner, language: &str) -> Result<usize> {
    let mut built = 0;
    for pending in client.pending_web_meetings().await? {
        match build_meeting(client, owner, &pending.meeting_id, pending.started_at, language).await {
            Ok(true) => built += 1,
            Ok(false) => {}
            Err(error) => log::warn!("could not build a browser recording: {error:#}"),
        }
    }
    Ok(built)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn audio_plain(take: u32, part: u32, started_at: i64, audio: &[u8]) -> Vec<u8> {
        let header = serde_json::json!({ "v": 1, "take": take, "part": part, "startedAt": started_at, "offsetMs": 0, "mime": "audio/webm;codecs=opus" }).to_string();
        let mut plain = (header.len() as u32).to_be_bytes().to_vec();
        plain.extend_from_slice(header.as_bytes());
        plain.extend_from_slice(audio);
        plain
    }

    #[test]
    fn audio_parts_join_in_order_and_mark_the_take_without_text() {
        let mut recording = WebRecording::default();
        recording.add("audio", "mic", &audio_plain(0, 1, 1_000, b"world")).unwrap();
        recording.add("audio", "mic", &audio_plain(0, 0, 1_000, b"hello ")).unwrap();
        assert_eq!(recording.missing_transcripts(), vec![("mic".to_string(), 0)]);
        let (audio, mime) = recording.audio_of("mic", 0).unwrap();
        assert_eq!(audio, b"hello world");
        assert_eq!(mime, "audio/webm;codecs=opus");
        assert_eq!(recording.started_at(), Some(1_000));
    }

    #[test]
    fn the_call_title_comes_from_the_first_audio_header_that_has_one() {
        let titled = |part: u32, title: &str| {
            let header = serde_json::json!({ "v": 1, "take": 0, "part": part, "startedAt": 1_000, "offsetMs": 0, "mime": "audio/webm", "title": title }).to_string();
            let mut plain = (header.len() as u32).to_be_bytes().to_vec();
            plain.extend_from_slice(header.as_bytes());
            plain
        };
        let mut recording = WebRecording::default();
        recording.add("audio", "tab", &audio_plain(0, 1, 1_000, b"x")).unwrap();
        assert_eq!(recording.title(), "");
        recording.add("audio", "tab", &titled(0, " Daily do time ")).unwrap();
        recording.add("audio", "mic", &titled(0, "Outro")).unwrap();
        assert_eq!(recording.title(), "Daily do time");
    }

    #[test]
    fn browser_text_becomes_lines_on_the_meeting_clock_with_separate_people_per_take() {
        let mut recording = WebRecording::default();
        recording.add("audio", "mic", &audio_plain(0, 0, 10_000, b"a")).unwrap();
        recording.add("audio", "tab", &audio_plain(0, 0, 12_000, b"b")).unwrap();
        recording.add("transcript", "mic", br#"{"v":1,"take":0,"lines":[{"speaker":1,"text":"Oi","startMs":0,"endMs":500},{"speaker":2,"text":"  ","startMs":600,"endMs":700}]}"#).unwrap();
        recording.add("transcript", "tab", br#"{"v":1,"take":0,"lines":[{"speaker":1,"text":"Tudo bem?","startMs":500,"endMs":900}]}"#).unwrap();
        assert!(recording.missing_transcripts().is_empty());
        let lines = recording.lines();
        assert_eq!(lines.len(), 2);
        assert_eq!((lines[0].speaker.as_str(), lines[0].text.as_str(), lines[0].seen_at), ("Pessoa 1", "Oi", 10_000));
        assert_eq!((lines[1].speaker.as_str(), lines[1].text.as_str(), lines[1].seen_at), ("Pessoa 2", "Tudo bem?", 12_500));
    }

    #[test]
    fn the_iphone_recorder_sends_the_start_with_decimals() {
        let header = r#"{"v":1,"take":0,"part":0,"startedAt":1798664460654.394,"offsetMs":0,"mime":"audio/mp4"}"#;
        let mut plain = (header.len() as u32).to_be_bytes().to_vec();
        plain.extend_from_slice(header.as_bytes());
        plain.extend_from_slice(b"a");
        let mut recording = WebRecording::default();
        recording.add("audio", "mic", &plain).unwrap();
        recording.add("transcript", "mic", br#"{"v":1,"take":0,"lines":[{"speaker":1,"text":"Oi","startMs":99.6,"endMs":500.2}]}"#).unwrap();
        assert_eq!(recording.started_at(), Some(1_798_664_460_654));
        assert_eq!(recording.lines()[0].seen_at, 1_798_664_460_754);
    }

    #[test]
    fn a_recording_without_speech_still_leaves_a_minute_behind() {
        let mut silent = BTreeSet::new();
        keep_silence(&mut silent);
        assert_eq!(silent, BTreeSet::from([0]));
        let mut heard = BTreeSet::from([2]);
        keep_silence(&mut heard);
        assert_eq!(heard, BTreeSet::from([2]));
    }

    #[test]
    fn a_transcribed_take_fills_the_missing_text() {
        let mut recording = WebRecording::default();
        recording.add("audio", "mic", &audio_plain(2, 0, 5_000, b"a")).unwrap();
        recording.set_transcript("mic", 2, vec![Utterance { speaker: 1, text: "Começou".into(), start_ms: 1_000 }]);
        assert!(recording.missing_transcripts().is_empty());
        assert_eq!(recording.lines()[0].seen_at, 6_000);
    }

    #[test]
    fn only_browser_audio_types_of_a_sane_size_go_to_transcription() {
        assert_eq!(upload_kind("audio/webm;codecs=opus", 10).unwrap(), ("audio/webm", "audio.webm"));
        assert_eq!(upload_kind("Audio/MP4", 10).unwrap(), ("audio/mp4", "audio.m4a"));
        assert_eq!(upload_kind("audio/ogg", 10).unwrap(), ("audio/ogg", "audio.ogg"));
        assert_eq!(upload_kind("audio/mpeg", 10).unwrap(), ("audio/mpeg", "audio.mp3"));
        assert_eq!(upload_kind("audio/wav", 10).unwrap(), ("audio/wav", "audio.wav"));
        assert_eq!(upload_kind("audio/aac", 10).unwrap(), ("audio/aac", "audio.aac"));
        assert_eq!(upload_kind("audio/flac", 10).unwrap(), ("audio/flac", "audio.flac"));
        assert!(upload_kind("text/html", 10).is_err());
        assert!(upload_kind("audio/webm", 0).is_err());
        assert!(upload_kind("audio/webm", MAX_TAKE_AUDIO_BYTES + 1).is_err());
    }

    #[test]
    fn the_pending_list_carries_the_meeting_start_and_still_reads_the_old_answer() {
        let current: Pending = serde_json::from_str(r#"{"meetingIds":["m1"],"items":[{"meetingId":"m1","state":"ready","startedAt":"2026-12-16T05:00:00.000Z","endedAt":null}]}"#).unwrap();
        let listed = pending_of(current);
        assert_eq!(listed[0].meeting_id, "m1");
        assert_eq!(listed[0].started_at, Some(1_797_397_200_000));
        let old: Pending = serde_json::from_str(r#"{"meetingIds":["m2"]}"#).unwrap();
        let listed = pending_of(old);
        assert_eq!((listed[0].meeting_id.as_str(), listed[0].started_at), ("m2", None));
    }

    #[test]
    fn a_broken_audio_header_is_an_error() {
        let mut recording = WebRecording::default();
        assert!(recording.add("audio", "mic", &[0, 0, 0, 200, b'{']).is_err());
        assert!(recording.add("video", "mic", b"{}").is_err());
    }

    #[test]
    fn a_part_sealed_for_the_owner_opens_only_in_its_slot() {
        let identity = Identity::generate();
        let part_key = aveia_e2e::SymmetricKey::generate();
        let wrap = aveia_e2e::wrap::wrap_key_for(&identity.public().encryption, &part_key).unwrap();
        let body = ContentCipher::new(&part_key).seal_bytes(Context::new("m1", "web/transcript/mic/0"), b"{}").unwrap();
        let mut sealed = wrap;
        sealed.extend_from_slice(&body);
        assert_eq!(open_part(&identity, "M1", "transcript", "mic", 0, &sealed).unwrap(), b"{}");
        assert!(open_part(&identity, "m1", "transcript", "mic", 1, &sealed).is_err());
        assert!(open_part(&Identity::generate(), "m1", "transcript", "mic", 0, &sealed).is_err());
    }
}
