use crate::api::{now_millis, AveiaClient, SendError, CALL_AUDIO_MAX_BYTES, SCREENSHOT_MAX_BYTES};
use crate::audio::{ChunkKind, Source};
use crate::queue::{AudioChunk, Queue};

pub const UPLOAD_BATCH: usize = 8;
pub const SCREENSHOT_BATCH: usize = 4;

#[derive(Clone, Debug, PartialEq)]
pub struct Heard {
    pub key: String,
    pub speaker: String,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Outcome {
    Transcribed { source: Source, at: i64, heard: Vec<Heard>, wordless_ms: i64 },
    Superseded { at: i64 },
    Dropped { kind: ChunkKind, reason: String },
    Kept { kind: ChunkKind, reason: String },
}

#[derive(Debug, Default)]
pub struct Round {
    pub outcomes: Vec<Outcome>,
    pub failure: Option<SendError>,
    pub more: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CallStep {
    Wait,
    Send,
}

pub const CALL_AUDIO_ATTEMPTS: u32 = 3;

pub fn call_step(segments_done: bool, chunks_pending: usize) -> CallStep {
    if segments_done && chunks_pending == 0 {
        CallStep::Send
    } else {
        CallStep::Wait
    }
}

pub fn keeps_call_audio(outcome: &Result<usize, SendError>, attempts: u32) -> bool {
    matches!(outcome, Err(SendError::Offline(_))) && attempts < CALL_AUDIO_ATTEMPTS
}

pub fn audio_folder(session: &str) -> anyhow::Result<std::path::PathBuf> {
    Ok(crate::settings::data_dir()?.join("audio").join(session))
}

pub fn finish_audio_session(queue: &Queue, session: &str) -> bool {
    match queue.kept_chunks(session) {
        Ok(0) => {
            let _ = queue.close_audio_session(session);
            remove_audio_folder(session);
            true
        }
        Ok(kept) => {
            log::warn!("{kept} audio chunks of {session} were not transcribed yet, so the audio stays on this computer for another try");
            false
        }
        Err(error) => {
            log::warn!("the audio of {session} stays on this computer because its queue did not answer: {error:#}");
            false
        }
    }
}

fn remove_audio_folder(session: &str) {
    if let Ok(folder) = audio_folder(session) {
        let _ = std::fs::remove_dir_all(folder);
    }
    for kind in [ChunkKind::Tab, ChunkKind::Mic] {
        if let Ok(path) = crate::audio::whole_audio_path(session, kind) {
            let _ = std::fs::remove_file(path);
        }
    }
}

async fn compressed(wav: &std::path::Path, what: &str) -> Result<crate::audio::CallFile, SendError> {
    let path = wav.to_path_buf();
    let file = tokio::task::spawn_blocking(move || crate::audio::call_audio_file(&path, CALL_AUDIO_MAX_BYTES))
        .await
        .map_err(|error| SendError::Rejected(error.to_string()))?
        .map_err(|error| SendError::Rejected(format!("não consegui comprimir {what}: {error}")))?;
    if file.bytes.len() as u64 > CALL_AUDIO_MAX_BYTES {
        return Err(SendError::Rejected(format!("{what} passou de {} MB", CALL_AUDIO_MAX_BYTES / 1024 / 1024)));
    }
    Ok(file)
}

pub async fn separate_speakers(client: &AveiaClient, meeting_id: &str, wav: &std::path::Path, started_at: i64) -> Result<usize, SendError> {
    let file = compressed(wav, "o som da chamada").await?;
    Ok(client.send_call_audio(meeting_id, started_at, file.bytes, file.mime).await?.replaced)
}

pub async fn transcribe_whole_mic(client: &AveiaClient, meeting_id: &str, wav: &std::path::Path, started_at: i64) -> Result<usize, SendError> {
    let file = compressed(wav, "a voz do microfone").await?;
    Ok(client.send_mic_audio(meeting_id, started_at, file.bytes, file.mime).await?.replaced)
}

async fn send(client: &AveiaClient, meeting_id: &str, chunk: &AudioChunk, wav: Vec<u8>) -> Result<Outcome, SendError> {
    let answer = client.send_chunk(meeting_id, chunk.kind.key(), chunk.at, chunk.ms, wav).await?;
    if answer.superseded {
        return Ok(Outcome::Superseded { at: chunk.at });
    }
    let source = chunk.kind.source();
    let mut heard: Vec<Heard> = answer
        .lines
        .into_iter()
        .map(|line| Heard { key: line.key, speaker: if line.speaker.is_empty() { source.speaker().to_string() } else { line.speaker }, text: crate::transcribe::clean(&line.text) })
        .filter(|line| !line.text.is_empty())
        .collect();
    if heard.is_empty() && !answer.duplicate {
        if let Some(text) = answer.text.map(|text| crate::transcribe::clean(&text)).filter(|text| !text.is_empty()) {
            heard.push(Heard { key: format!("audio:{}:{}", chunk.kind.key(), chunk.at), speaker: source.speaker().to_string(), text });
        }
    }
    let wordless = heard.is_empty() && !answer.duplicate && answer.status == "transcribed";
    Ok(Outcome::Transcribed { source, at: chunk.at, heard, wordless_ms: if wordless { chunk.ms } else { 0 } })
}

pub async fn upload_round(client: &AveiaClient, queue: &Queue, session: &str, meeting_id: &str, interrupted: &(dyn Fn() -> bool + Sync)) -> Round {
    let mut round = Round::default();
    let chunks = queue.next_chunks(session, UPLOAD_BATCH).unwrap_or_default();
    round.more = chunks.len() == UPLOAD_BATCH;
    for chunk in chunks {
        if interrupted() {
            round.more = true;
            return round;
        }
        let wav = match tokio::fs::read(&chunk.path).await {
            Ok(wav) => wav,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let _ = queue.forget_missing_chunk(&chunk);
                round.outcomes.push(Outcome::Dropped { kind: chunk.kind, reason: "o arquivo sumiu do disco".to_string() });
                continue;
            }
            Err(error) => {
                let _ = queue.try_chunk_later(&chunk, now_millis());
                round.outcomes.push(Outcome::Kept { kind: chunk.kind, reason: format!("não consegui ler o trecho: {error}") });
                continue;
            }
        };
        match send(client, meeting_id, &chunk, wav).await {
            Ok(outcome) => {
                let _ = queue.forget_chunk(&chunk);
                round.outcomes.push(outcome);
            }
            Err(SendError::Rejected(reason)) => {
                let _ = queue.try_chunk_later(&chunk, now_millis());
                round.outcomes.push(Outcome::Kept { kind: chunk.kind, reason });
            }
            Err(failure) => {
                round.failure = Some(failure);
                round.more = false;
                return round;
            }
        }
    }
    round
}

pub async fn upload_screenshots(client: &AveiaClient, queue: &Queue, session: &str, meeting_id: &str) -> Result<usize, SendError> {
    let mut sent = 0;
    loop {
        let waiting = queue.next_screenshots(session, SCREENSHOT_BATCH).unwrap_or_default();
        let full = waiting.len() == SCREENSHOT_BATCH;
        for screenshot in waiting {
            let image = match tokio::fs::read(&screenshot.path).await {
                Ok(image) if !image.is_empty() && image.len() <= SCREENSHOT_MAX_BYTES => image,
                _ => {
                    let _ = queue.forget_screenshot(&screenshot);
                    continue;
                }
            };
            let mime = crate::screenshot::mime_of(&screenshot.path);
            match client.send_screenshot(meeting_id, screenshot.at, image, mime, &screenshot.context).await {
                Ok(_) => {
                    let _ = queue.forget_screenshot(&screenshot);
                    sent += 1;
                }
                Err(SendError::Rejected(reason)) => {
                    log::warn!("a print das {} foi recusada: {reason}", screenshot.at);
                    let _ = queue.forget_screenshot(&screenshot);
                }
                Err(failure) => return Err(failure),
            }
        }
        if !full {
            return Ok(sent);
        }
    }
}

pub async fn upload_all(client: &AveiaClient, queue: &Queue, session: &str, meeting_id: &str) -> Result<Vec<Outcome>, SendError> {
    let mut outcomes = Vec::new();
    loop {
        let round = upload_round(client, queue, session, meeting_id, &|| false).await;
        outcomes.extend(round.outcomes);
        if let Some(failure) = round.failure {
            return Err(failure);
        }
        if !round.more {
            return Ok(outcomes);
        }
    }
}

#[cfg(test)]
pub(crate) mod stub {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Debug)]
    pub struct Seen {
        pub method: String,
        pub path: String,
        pub content_type: String,
        pub authorization: String,
        pub body: Vec<u8>,
    }

    type Answer = Box<dyn Fn(&Seen) -> (u16, String) + Send>;

    pub struct Stub {
        pub base: String,
        pub seen: Arc<Mutex<Vec<Seen>>>,
    }

    pub fn serve(answer: impl Fn(&Seen) -> (u16, String) + Send + 'static) -> Stub {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let recorded = seen.clone();
        let answer: Answer = Box::new(answer);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut first = String::new();
                if reader.read_line(&mut first).is_err() || first.is_empty() {
                    continue;
                }
                let method = first.split_whitespace().next().unwrap_or_default().to_string();
                let path = first.split_whitespace().nth(1).unwrap_or_default().to_string();
                let mut length = 0usize;
                let mut content_type = String::new();
                let mut authorization = String::new();
                loop {
                    let mut header = String::new();
                    reader.read_line(&mut header).unwrap();
                    let header = header.trim_end().to_string();
                    if header.is_empty() {
                        break;
                    }
                    let (name, value) = header.split_once(':').unwrap_or((&header, ""));
                    match name.to_ascii_lowercase().as_str() {
                        "content-length" => length = value.trim().parse().unwrap_or(0),
                        "content-type" => content_type = value.trim().to_string(),
                        "authorization" => authorization = value.trim().to_string(),
                        _ => {}
                    }
                }
                let mut body = vec![0u8; length];
                reader.read_exact(&mut body).unwrap();
                let request = Seen { method, path, content_type, authorization, body };
                let (status, text) = answer(&request);
                recorded.lock().unwrap().push(request);
                let reply = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{text}", text.len());
                let _ = stream.write_all(reply.as_bytes());
            }
        });
        Stub { base, seen }
    }
}

#[cfg(test)]
mod tests {
    use super::stub::serve;
    use super::*;
    use crate::audio::Segment;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    const TOKEN: &str = "token-de-teste-com-tamanho";

    fn tone(samples: usize) -> Vec<f32> {
        (0..samples).map(|index| 0.3 * ((index as f32) * 0.3).sin()).collect()
    }

    fn queue_with(folder: &std::path::Path, segments: &[(Source, i64)]) -> Queue {
        let queue = Queue::open_at(&folder.join("queue.sqlite")).unwrap();
        queue.open_audio_session("s1", "Daily").unwrap();
        for (source, at) in segments {
            let segment = Segment { source: *source, pcm: tone(16_000), started_at: *at };
            let path = crate::audio::store_segment(&folder.join("audio"), &segment).unwrap();
            queue.push_chunk("s1", ChunkKind::of(*source), *at, crate::audio::duration_ms(&segment.pcm), &path).unwrap();
        }
        queue
    }

    fn recent(offset: i64) -> i64 {
        now_millis() - 60_000 + offset
    }

    #[tokio::test]
    async fn segments_go_as_wav_in_order_and_leave_the_disk() {
        let server = serve(|seen| (200, if seen.path.contains("source=mic") { r#"{"status":"transcribed","duplicate":false,"text":" Bom dia [música] "}"#.into() } else { r#"{"status":"pending","duplicate":false,"text":null}"#.into() }));
        let folder = tempfile::tempdir().unwrap();
        let (first, second) = (recent(0), recent(5_000));
        let queue = queue_with(folder.path(), &[(Source::Mic, first), (Source::System, second)]);
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let outcomes = upload_all(&client, &queue, "s1", "m1").await.unwrap();
        assert_eq!(
            outcomes,
            vec![
                Outcome::Transcribed { source: Source::Mic, at: first, heard: vec![Heard { key: format!("audio:mic:{first}"), speaker: "Você".to_string(), text: "Bom dia".to_string() }], wordless_ms: 0 },
                Outcome::Transcribed { source: Source::System, at: second, heard: vec![], wordless_ms: 0 }
            ]
        );
        let seen = server.seen.lock().unwrap().clone();
        assert_eq!(seen[0].path, format!("/api/app/meetings/m1/chunk?source=mic&at={first}&ms=1000"));
        assert_eq!(seen[1].path, format!("/api/app/meetings/m1/chunk?source=tab&at={second}&ms=1000"));
        assert_eq!(seen[0].content_type, "audio/wav");
        assert_eq!(seen[0].authorization, format!("Bearer {TOKEN}"));
        assert_eq!(&seen[0].body[..4], b"RIFF");
        assert_eq!(queue.pending_chunks("s1").unwrap(), 0);
        assert_eq!(std::fs::read_dir(folder.path().join("audio")).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn a_stop_in_the_middle_of_a_round_leaves_the_next_chunks_for_after_the_stop_is_told() {
        let server = serve(|_| (200, r#"{"status":"transcribed","duplicate":false}"#.into()));
        let folder = tempfile::tempdir().unwrap();
        let queue = queue_with(folder.path(), &[(Source::Mic, recent(0)), (Source::Mic, recent(3_000)), (Source::Mic, recent(6_000))]);
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let asked = AtomicUsize::new(0);
        let round = upload_round(&client, &queue, "s1", "m1", &|| asked.fetch_add(1, Ordering::SeqCst) >= 1).await;
        assert_eq!(round.outcomes.len(), 1);
        assert!(round.more);
        assert!(round.failure.is_none());
        assert_eq!(queue.pending_chunks("s1").unwrap(), 2);
    }

    #[tokio::test]
    async fn a_server_failure_keeps_the_chunk_and_the_next_round_retries_in_order() {
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        let server = serve(move |_| if counter.fetch_add(1, Ordering::SeqCst) == 0 { (503, "{}".into()) } else { (200, r#"{"status":"transcribed","duplicate":false}"#.into()) });
        let folder = tempfile::tempdir().unwrap();
        let queue = queue_with(folder.path(), &[(Source::Mic, recent(0)), (Source::Mic, recent(3_000))]);
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let round = upload_round(&client, &queue, "s1", "m1", &|| false).await;
        assert!(matches!(round.failure, Some(SendError::Offline(_))));
        assert!(round.outcomes.is_empty());
        assert_eq!(queue.pending_chunks("s1").unwrap(), 2);
        let outcomes = upload_all(&client, &queue, "s1", "m1").await.unwrap();
        assert_eq!(outcomes.len(), 2);
        let seen = server.seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 3);
        assert_eq!(seen[0].path, seen[1].path);
        assert_eq!(queue.pending_chunks("s1").unwrap(), 0);
    }

    #[tokio::test]
    async fn without_network_nothing_is_lost() {
        let folder = tempfile::tempdir().unwrap();
        let queue = queue_with(folder.path(), &[(Source::Mic, recent(0))]);
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", closed.local_addr().unwrap());
        drop(closed);
        let client = AveiaClient::new(&base, TOKEN).unwrap();
        assert!(matches!(upload_all(&client, &queue, "s1", "m1").await, Err(SendError::Offline(_))));
        assert_eq!(queue.pending_chunks("s1").unwrap(), 1);
        assert!(queue.next_chunks("s1", 1).unwrap()[0].path.exists());
    }

    #[tokio::test]
    async fn a_rejected_chunk_stays_on_disk_for_a_later_try_and_the_rest_goes_on() {
        let server = serve(|seen| if seen.path.contains("source=mic") { (400, r#"{"error":"Esta gravação terminou há mais de um dia."}"#.into()) } else { (200, r#"{"status":"transcribed","duplicate":false}"#.into()) });
        let folder = tempfile::tempdir().unwrap();
        let queue = queue_with(folder.path(), &[(Source::Mic, recent(0)), (Source::System, recent(1_000))]);
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let outcomes = upload_all(&client, &queue, "s1", "m1").await.unwrap();
        assert!(matches!(&outcomes[0], Outcome::Kept { kind: ChunkKind::Mic, reason } if reason.contains("http 400")));
        assert!(matches!(outcomes[1], Outcome::Transcribed { source: Source::System, .. }));
        assert_eq!(queue.pending_chunks("s1").unwrap(), 1);
        assert_eq!(queue.kept_chunks("s1").unwrap(), 1);
        assert!(folder.path().join("audio").read_dir().unwrap().count() == 1);
        assert!(!finish_audio_session(&queue, "s1"));
        assert_eq!(queue.pending_chunks("s1").unwrap(), 1);
    }

    #[tokio::test]
    async fn a_refusal_that_did_not_come_from_the_aveia_keeps_the_chunk_until_the_network_is_back() {
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        let server = serve(move |_| if counter.fetch_add(1, Ordering::SeqCst) < 2 { (403, "<html><body>Access denied</body></html>".into()) } else { (200, r#"{"status":"transcribed","duplicate":false}"#.into()) });
        let folder = tempfile::tempdir().unwrap();
        let queue = queue_with(folder.path(), &[(Source::Mic, recent(0)), (Source::System, recent(1_000))]);
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        for _ in 0..2 {
            let round = upload_round(&client, &queue, "s1", "m1", &|| false).await;
            assert!(matches!(round.failure, Some(SendError::Offline(ref detail)) if detail == "http 403"));
            assert!(round.outcomes.is_empty());
            assert_eq!(queue.pending_chunks("s1").unwrap(), 2);
            assert!(queue.next_chunks("s1", 1).unwrap()[0].path.exists());
        }
        let outcomes = upload_all(&client, &queue, "s1", "m1").await.unwrap();
        assert!(outcomes.iter().all(|outcome| matches!(outcome, Outcome::Transcribed { .. })));
        assert_eq!(outcomes.len(), 2);
        assert_eq!(queue.pending_chunks("s1").unwrap(), 0);
    }

    #[tokio::test]
    async fn an_ok_that_is_not_the_answer_of_the_aveia_keeps_the_chunk() {
        let server = serve(|_| (200, r#"{"success":true}"#.into()));
        let folder = tempfile::tempdir().unwrap();
        let queue = queue_with(folder.path(), &[(Source::Mic, recent(0))]);
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        assert!(matches!(upload_all(&client, &queue, "s1", "m1").await, Err(SendError::Offline(_))));
        assert_eq!(queue.pending_chunks("s1").unwrap(), 1);
        assert!(queue.next_chunks("s1", 1).unwrap()[0].path.exists());
    }

    #[tokio::test]
    async fn an_unauthorized_token_stops_the_upload() {
        let server = serve(|_| (401, r#"{"error":"unauthenticated","message":"Token de dispositivo ausente, inválido ou revogado."}"#.into()));
        let folder = tempfile::tempdir().unwrap();
        let queue = queue_with(folder.path(), &[(Source::Mic, recent(0))]);
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        assert!(matches!(upload_all(&client, &queue, "s1", "m1").await, Err(SendError::Unauthorized)));
        assert_eq!(queue.pending_chunks("s1").unwrap(), 1);
    }

    #[tokio::test]
    async fn a_chunk_older_than_a_day_still_goes_to_the_server() {
        let server = serve(|_| (200, r#"{"status":"transcribed","duplicate":false}"#.into()));
        let folder = tempfile::tempdir().unwrap();
        let old = now_millis() - 3 * 24 * 60 * 60 * 1000;
        let queue = queue_with(folder.path(), &[(Source::System, old), (Source::System, recent(0))]);
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let outcomes = upload_all(&client, &queue, "s1", "m1").await.unwrap();
        assert!(matches!(outcomes[0], Outcome::Transcribed { .. }));
        assert!(matches!(outcomes[1], Outcome::Transcribed { .. }));
        assert_eq!(server.seen.lock().unwrap().len(), 2);
        assert!(finish_audio_session(&queue, "s1"));
    }

    #[tokio::test]
    async fn the_call_audio_goes_as_flac_with_its_start() {
        let server = serve(|_| (200, r#"{"replaced":3}"#.into()));
        let folder = tempfile::tempdir().unwrap();
        let call = folder.path().join("call.wav");
        std::fs::write(&call, crate::audio::wav_bytes(&tone(32_000)).unwrap()).unwrap();
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let at = recent(0);
        assert_eq!(separate_speakers(&client, "m1", &call, at).await.unwrap(), 3);
        let seen = server.seen.lock().unwrap().clone();
        assert_eq!(seen[0].path, format!("/api/app/meetings/m1/call-audio?at={at}"));
        assert_eq!(seen[0].content_type, "audio/flac");
        assert_eq!(&seen[0].body[..4], b"fLaC");
    }

    #[tokio::test]
    async fn the_whole_microphone_goes_as_flac_to_its_own_route() {
        let server = serve(|_| (200, r#"{"replaced":2}"#.into()));
        let folder = tempfile::tempdir().unwrap();
        let mic = folder.path().join("sessao-mic.wav");
        std::fs::write(&mic, crate::audio::wav_bytes(&tone(32_000)).unwrap()).unwrap();
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let at = recent(0);
        assert_eq!(transcribe_whole_mic(&client, "m1", &mic, at).await.unwrap(), 2);
        let seen = server.seen.lock().unwrap().clone();
        assert_eq!(seen[0].path, format!("/api/app/meetings/m1/mic-audio?at={at}"));
        assert_eq!(seen[0].content_type, "audio/flac");
        assert_eq!(&seen[0].body[..4], b"fLaC");
    }

    #[test]
    fn the_call_audio_waits_for_the_segments_and_an_empty_queue() {
        assert_eq!(call_step(false, 0), CallStep::Wait);
        assert_eq!(call_step(true, 2), CallStep::Wait);
        assert_eq!(call_step(true, 0), CallStep::Send);
        assert_eq!(call_step(false, 2), CallStep::Wait);
    }

    #[test]
    fn the_call_audio_stays_on_disk_only_while_a_retry_can_still_work() {
        assert!(keeps_call_audio(&Err(SendError::Offline("http 503".into())), 1));
        assert!(keeps_call_audio(&Err(SendError::Offline("timeout".into())), CALL_AUDIO_ATTEMPTS - 1));
        assert!(!keeps_call_audio(&Err(SendError::Offline("http 503".into())), CALL_AUDIO_ATTEMPTS));
        assert!(!keeps_call_audio(&Ok(3), 1));
        assert!(!keeps_call_audio(&Err(SendError::Rejected("http 413".into())), 1));
        assert!(!keeps_call_audio(&Err(SendError::Unauthorized), 1));
    }

    #[tokio::test]
    async fn a_failed_call_audio_upload_leaves_the_recording_on_disk() {
        let server = serve(|_| (503, "{}".into()));
        let folder = tempfile::tempdir().unwrap();
        let call = folder.path().join("call.wav");
        std::fs::write(&call, crate::audio::wav_bytes(&tone(32_000)).unwrap()).unwrap();
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let outcome = separate_speakers(&client, "m1", &call, recent(0)).await;
        assert!(matches!(outcome, Err(SendError::Offline(_))));
        assert!(call.exists());
    }

    #[tokio::test]
    async fn a_call_chunk_after_the_speakers_were_separated_leaves_quietly() {
        let server = serve(|seen| if seen.path.contains("source=tab") { (409, r#"{"error":"speakers-separated"}"#.into()) } else { (200, r#"{"status":"transcribed","duplicate":false,"text":"oi"}"#.into()) });
        let folder = tempfile::tempdir().unwrap();
        let (tab, mic) = (recent(0), recent(1_000));
        let queue = queue_with(folder.path(), &[(Source::System, tab), (Source::Mic, mic)]);
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let outcomes = upload_all(&client, &queue, "s1", "m1").await.unwrap();
        assert_eq!(outcomes[0], Outcome::Superseded { at: tab });
        assert_eq!(outcomes[1], Outcome::Transcribed { source: Source::Mic, at: mic, heard: vec![Heard { key: format!("audio:mic:{mic}"), speaker: "Você".to_string(), text: "oi".to_string() }], wordless_ms: 0 });
        assert_eq!(queue.pending_chunks("s1").unwrap(), 0);
        assert_eq!(server.seen.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn the_lines_the_server_wrote_carry_its_speaker_even_on_a_resend() {
        let server = serve(|_| (200, r#"{"status":"transcribed","duplicate":true,"text":null,"lines":[{"key":"audio:tab:1","at":"2026-10-22T12:00:00.000Z","source":"tab","speaker":"Chamada","text":"Bom dia","updatedAt":"2026-10-22T12:00:01.000Z"}]}"#.into()));
        let folder = tempfile::tempdir().unwrap();
        let at = recent(0);
        let queue = queue_with(folder.path(), &[(Source::System, at)]);
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let outcomes = upload_all(&client, &queue, "s1", "m1").await.unwrap();
        assert_eq!(outcomes, vec![Outcome::Transcribed { source: Source::System, at, heard: vec![Heard { key: "audio:tab:1".to_string(), speaker: "Chamada".to_string(), text: "Bom dia".to_string() }], wordless_ms: 0 }]);
    }

    #[tokio::test]
    async fn a_chunk_whose_file_vanished_does_not_block_the_queue() {
        let server = serve(|_| (200, r#"{"status":"transcribed","duplicate":false}"#.into()));
        let folder = tempfile::tempdir().unwrap();
        let queue = queue_with(folder.path(), &[(Source::Mic, recent(0)), (Source::Mic, recent(2_000))]);
        std::fs::remove_file(&queue.next_chunks("s1", 1).unwrap()[0].path).unwrap();
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let outcomes = upload_all(&client, &queue, "s1", "m1").await.unwrap();
        assert!(matches!(outcomes[0], Outcome::Dropped { .. }));
        assert!(matches!(outcomes[1], Outcome::Transcribed { .. }));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_chunk_that_cannot_be_read_now_is_kept_and_not_sent() {
        use std::os::unix::fs::PermissionsExt;
        let server = serve(|_| (200, r#"{"status":"transcribed","duplicate":false}"#.into()));
        let folder = tempfile::tempdir().unwrap();
        let queue = queue_with(folder.path(), &[(Source::Mic, recent(0))]);
        let path = queue.next_chunks("s1", 1).unwrap()[0].path.clone();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read(&path).is_ok() {
            return;
        }
        let client = AveiaClient::new(&server.base, TOKEN).unwrap();
        let outcomes = upload_all(&client, &queue, "s1", "m1").await.unwrap();
        assert!(matches!(outcomes[0], Outcome::Kept { kind: ChunkKind::Mic, .. }));
        assert!(server.seen.lock().unwrap().is_empty());
        assert!(path.exists());
        assert_eq!(queue.kept_chunks("s1").unwrap(), 1);
    }
}
