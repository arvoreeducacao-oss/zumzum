use crate::api::{dictation_error, Dictation, DictationError};
use crate::dictation::Mode;
use anyhow::{anyhow, Result};
use futures_util::{SinkExt, StreamExt};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(8);
const CHUNK_SAMPLES: usize = 1_600;

enum Feed {
    Audio(Vec<f32>),
    Start { mode: Mode, app: String },
    Finish(Finish),
}

pub struct Finish {
    pub mode: Mode,
    pub app: Option<String>,
    pub ms: i64,
    pub selection: Option<String>,
}

#[derive(Debug)]
pub enum LiveOutcome {
    Done(Dictation),
    Refused(DictationError),
    Fallback(String),
}

pub struct Live {
    feed: mpsc::UnboundedSender<Feed>,
    done: oneshot::Receiver<LiveOutcome>,
    alive: Arc<AtomicBool>,
}

#[derive(Clone)]
pub struct LiveFeed(mpsc::UnboundedSender<Feed>);

impl LiveFeed {
    pub fn push(&self, samples: &[f32]) {
        let _ = self.0.send(Feed::Audio(samples.to_vec()));
    }
}

pub fn live_url(base: &str, language: &str) -> String {
    let socket = if let Some(rest) = base.strip_prefix("https://") { format!("wss://{rest}") } else if let Some(rest) = base.strip_prefix("http://") { format!("ws://{rest}") } else { base.to_string() };
    format!("{}/api/app/dictation/live?language={language}", socket.trim_end_matches('/'))
}

pub fn pcm_bytes(samples: &[f32]) -> Vec<u8> {
    samples.iter().flat_map(|sample| ((sample.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes()).collect()
}

pub fn read_answer(text: &str) -> Option<LiveOutcome> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    match value.get("type").and_then(|kind| kind.as_str())? {
        "done" => Some(serde_json::from_value::<Dictation>(value).map(LiveOutcome::Done).unwrap_or_else(|error| LiveOutcome::Fallback(error.to_string()))),
        "fallback" => Some(LiveOutcome::Fallback(value.get("reason").and_then(|reason| reason.as_str()).unwrap_or("fallback").to_string())),
        "error" => {
            let status = value.get("status").and_then(|status| status.as_u64()).unwrap_or(500) as u16;
            let code = value.get("error").and_then(|code| code.as_str()).unwrap_or_default();
            Some(LiveOutcome::Refused(dictation_error(status, code)))
        }
        _ => None,
    }
}

impl Live {
    pub fn open(base: &str, token: &str, language: &str) -> Self {
        let (feed, receiver) = mpsc::unbounded_channel();
        let (sender, done) = oneshot::channel();
        let alive = Arc::new(AtomicBool::new(true));
        let running = alive.clone();
        let url = live_url(base, language);
        let authorization = format!("Bearer {token}");
        tokio::spawn(async move {
            let outcome = run(url, authorization, receiver).await.unwrap_or_else(|error| LiveOutcome::Fallback(error.to_string()));
            running.store(false, Ordering::Relaxed);
            let _ = sender.send(outcome);
        });
        Self { feed, done, alive }
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Relaxed) && !self.feed.is_closed()
    }

    pub fn feed(&self) -> LiveFeed {
        LiveFeed(self.feed.clone())
    }

    pub fn start(&self, mode: Mode, app: Option<String>) {
        let _ = self.feed.send(Feed::Start { mode, app: app.unwrap_or_default() });
    }

    pub async fn finish(self, finish: Finish) -> LiveOutcome {
        let _ = self.feed.send(Feed::Finish(finish));
        match tokio::time::timeout(CONNECT_TIMEOUT + ANSWER_TIMEOUT, self.done).await {
            Ok(Ok(outcome)) => outcome,
            Ok(Err(_)) => LiveOutcome::Fallback("a conexão do ditado parou sem resposta".to_string()),
            Err(_) => LiveOutcome::Fallback("a conexão do ditado demorou demais".to_string()),
        }
    }
}

async fn run(url: String, authorization: String, mut feed: mpsc::UnboundedReceiver<Feed>) -> Result<LiveOutcome> {
    let mut request = url.as_str().into_client_request()?;
    request.headers_mut().insert("authorization", HeaderValue::from_str(&authorization)?);
    let (socket, _) = tokio::time::timeout(CONNECT_TIMEOUT, tokio_tungstenite::connect_async(request)).await.map_err(|_| anyhow!("a conexão do ditado não abriu"))??;
    let (mut sink, mut stream) = socket.split();
    let mut pending: Vec<f32> = Vec::with_capacity(CHUNK_SAMPLES * 2);
    let mut deadline = None;
    loop {
        tokio::select! {
            item = feed.recv(), if deadline.is_none() => match item {
                Some(Feed::Audio(samples)) => {
                    pending.extend_from_slice(&samples);
                    while pending.len() >= CHUNK_SAMPLES {
                        let piece: Vec<f32> = pending.drain(..CHUNK_SAMPLES).collect();
                        sink.send(Message::binary(pcm_bytes(&piece))).await?;
                    }
                }
                Some(Feed::Start { mode, app }) => {
                    sink.send(Message::text(serde_json::json!({ "type": "start", "mode": mode.key(), "app": app }).to_string())).await?;
                }
                Some(Feed::Finish(finish)) => {
                    if !pending.is_empty() {
                        sink.send(Message::binary(pcm_bytes(&pending))).await?;
                        pending.clear();
                    }
                    let message = serde_json::json!({ "type": "finish", "mode": finish.mode.key(), "app": finish.app.unwrap_or_default(), "ms": finish.ms.max(0), "selection": finish.selection.unwrap_or_default() });
                    sink.send(Message::text(message.to_string())).await?;
                    deadline = Some(tokio::time::Instant::now() + ANSWER_TIMEOUT);
                }
                None => {
                    let _ = sink.send(Message::text(r#"{"type":"cancel"}"#)).await;
                    let _ = sink.close().await;
                    return Ok(LiveOutcome::Fallback("ditado cancelado".to_string()));
                }
            },
            message = stream.next() => {
                let Some(message) = message else { return Ok(LiveOutcome::Fallback("o servidor fechou a conexão do ditado".to_string())) };
                match message? {
                    Message::Text(text) => {
                        if let Some(outcome) = read_answer(&text) {
                            let _ = sink.close().await;
                            return Ok(outcome);
                        }
                    }
                    Message::Close(_) => return Ok(LiveOutcome::Fallback("o servidor fechou a conexão do ditado".to_string())),
                    _ => {}
                }
            }
            _ = async { tokio::time::sleep_until(deadline.unwrap_or_else(tokio::time::Instant::now)).await }, if deadline.is_some() => {
                return Ok(LiveOutcome::Fallback("o servidor não respondeu o ditado a tempo".to_string()));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_live_address_follows_the_server_scheme() {
        assert_eq!(live_url("https://zumzum.northwind.example", "pt"), "wss://zumzum.northwind.example/api/app/dictation/live?language=pt");
        assert_eq!(live_url("http://localhost:3210/", "en"), "ws://localhost:3210/api/app/dictation/live?language=en");
    }

    #[test]
    fn audio_goes_as_16_bit_little_endian() {
        assert_eq!(pcm_bytes(&[0.0, 1.0, -1.0, 2.0]), vec![0, 0, 0xFF, 0x7F, 0x01, 0x80, 0xFF, 0x7F]);
    }

    #[test]
    fn the_server_answer_becomes_text_a_refusal_or_the_full_audio_path() {
        match read_answer(r#"{"type":"done","id":"d1","text":"Pode marcar amanhã.","raw":"pode marcar amanhã","mode":"dictate","words":3,"timing":{"totalMs":420}}"#) {
            Some(LiveOutcome::Done(answer)) => assert_eq!(answer.text, "Pode marcar amanhã."),
            other => panic!("esperava o texto, veio {other:?}"),
        }
        assert!(matches!(read_answer(r#"{"type":"error","error":"no-speech","status":422}"#), Some(LiveOutcome::Refused(DictationError::NoSpeech))));
        assert!(matches!(read_answer(r#"{"type":"error","error":"x","status":401}"#), Some(LiveOutcome::Refused(DictationError::Unauthorized))));
        assert!(matches!(read_answer(r#"{"type":"fallback","reason":"no-realtime"}"#), Some(LiveOutcome::Fallback(reason)) if reason == "no-realtime"));
        assert!(read_answer(r#"{"type":"partial","text":"pode"}"#).is_none());
    }
}
