use crate::api::AveiaClient;
use crate::sealed_recording::{BlockLine, Finished};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const ROUND_WAITS_SECS: [u64; 4] = [20, 180, 900, 3600];

#[derive(Debug, Default, Deserialize)]
struct Pending {
    #[serde(default)]
    meetings: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct Answer {
    status: String,
}

pub fn plain_transcript(speakers: &BTreeMap<u32, String>, lines: &[BlockLine]) -> String {
    lines
        .iter()
        .filter(|line| !line.text.trim().is_empty())
        .map(|line| {
            let speaker = speakers.get(&line.speaker).cloned().unwrap_or_else(|| format!("Pessoa {}", line.speaker + 1));
            let seconds = line.start_ms.max(0) / 1000;
            format!("{speaker} ({:02}:{:02})\n{}", seconds / 60, seconds % 60, line.text.trim())
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

pub fn finished_transcript(finished: &Finished) -> String {
    plain_transcript(&finished.speakers, &finished.lines)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AppLine {
    pub speaker: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(rename = "startMs")]
    pub start_ms: i64,
    pub text: String,
}

pub fn app_lines(speakers: &BTreeMap<u32, String>, lines: &[BlockLine], own_name: &str, own_email: &str) -> Vec<AppLine> {
    let own_name = own_name.trim();
    let own_email = own_email.trim();
    lines
        .iter()
        .filter(|line| !line.text.trim().is_empty())
        .map(|line| {
            let heard = speakers.get(&line.speaker).cloned().unwrap_or_else(|| format!("Pessoa {}", line.speaker + 1));
            let is_owner = heard == crate::sealed_capture::MIC_SPEAKER || (!own_name.is_empty() && heard == own_name);
            let speaker = if is_owner && !own_name.is_empty() { own_name.to_string() } else { heard };
            let email = (is_owner && !own_email.is_empty()).then(|| own_email.to_string());
            AppLine { speaker, email, start_ms: line.start_ms.max(0), text: line.text.trim().to_string() }
        })
        .collect()
}

pub fn finished_lines(finished: &Finished, own_name: &str, own_email: &str) -> Vec<AppLine> {
    app_lines(&finished.speakers, &finished.lines, own_name, own_email)
}

pub fn is_listed(pending: &[String], meeting_id: &str) -> bool {
    pending.iter().any(|id| id.eq_ignore_ascii_case(meeting_id))
}

impl AveiaClient {
    pub async fn colmeia_pending(&self) -> Result<Vec<String>> {
        let pending: Pending = self.read("/api/app/e2e/colmeia/pending", &[]).await?;
        Ok(pending.meetings.into_iter().filter(|id| crate::library::valid_id(id)).collect())
    }

    pub async fn send_to_colmeia(&self, meeting_id: &str, transcript: &str, lines: &[AppLine]) -> Result<String> {
        if !crate::library::valid_id(meeting_id) {
            bail!("invalid meeting id");
        }
        let body = if lines.is_empty() { serde_json::json!({ "transcript": transcript }) } else { serde_json::json!({ "transcript": transcript, "lines": lines }) };
        let response = self.write(reqwest::Method::POST, &format!("/api/app/e2e/meetings/{meeting_id}/colmeia"), Some(&body)).await?;
        let answer: Answer = response.json().await.context("resposta inesperada do servidor")?;
        Ok(answer.status)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::sync::{Arc, Mutex};

    fn line(speaker: u32, text: &str, start_ms: i64) -> BlockLine {
        BlockLine { speaker, text: text.to_string(), start_ms, end_ms: start_ms + 1000 }
    }

    #[test]
    fn the_transcript_names_each_speaker_with_the_time_into_the_meeting() {
        let speakers = BTreeMap::from([(0, "Lia".to_string())]);
        let lines = vec![line(0, " oi ", 1_000), line(1, "tudo bem", 65_000), line(0, "  ", 70_000)];
        assert_eq!(plain_transcript(&speakers, &lines), "Lia (00:01)\noi\n\nPessoa 2 (01:05)\ntudo bem");
        assert_eq!(plain_transcript(&speakers, &[]), "");
    }

    #[test]
    fn each_line_names_its_speaker_and_only_the_owner_carries_an_email() {
        let speakers = BTreeMap::from([(0, "Você".to_string()), (1, "Caio".to_string())]);
        let lines = vec![line(0, " oi ", 1_000), line(1, "tudo bem", 65_000), line(2, "  ", 70_000)];
        assert_eq!(
            app_lines(&speakers, &lines, "Lia Moreira", "lia@exemplo.com"),
            vec![
                AppLine { speaker: "Lia Moreira".into(), email: Some("lia@exemplo.com".into()), start_ms: 1_000, text: "oi".into() },
                AppLine { speaker: "Caio".into(), email: None, start_ms: 65_000, text: "tudo bem".into() },
            ]
        );
        let unnamed = app_lines(&speakers, &lines[..1], "", "");
        assert_eq!(unnamed[0], AppLine { speaker: "Você".into(), email: None, start_ms: 1_000, text: "oi".into() });
        let json = serde_json::to_string(&app_lines(&speakers, &lines, "Lia Moreira", "lia@exemplo.com")).unwrap();
        assert_eq!(json, r#"[{"speaker":"Lia Moreira","email":"lia@exemplo.com","startMs":1000,"text":"oi"},{"speaker":"Caio","startMs":65000,"text":"tudo bem"}]"#);
    }

    #[tokio::test]
    async fn the_lines_go_with_the_transcript_when_there_are_any() {
        let (base, seen) = server(vec![(200, r#"{"status":"sending"}"#.to_string())]);
        let client = AveiaClient::new(&base, "aveia_app_token").unwrap();
        let lines = vec![AppLine { speaker: "Lia".into(), email: Some("lia@exemplo.com".into()), start_ms: 1_000, text: "oi".into() }];
        assert_eq!(client.send_to_colmeia("abc123", "Lia (00:01)\noi", &lines).await.unwrap(), "sending");
        let requests = seen.lock().unwrap().clone();
        assert!(requests[0].ends_with(r#"{"lines":[{"email":"lia@exemplo.com","speaker":"Lia","startMs":1000,"text":"oi"}],"transcript":"Lia (00:01)\noi"}"#));
    }

    #[test]
    fn a_listed_meeting_is_found_in_any_case() {
        let pending = vec!["AbC123".to_string()];
        assert!(is_listed(&pending, "abc123"));
        assert!(!is_listed(&pending, "abc124"));
    }

    fn server(answers: Vec<(u16, String)>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for (status, body) in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = Vec::new();
                let mut buffer = [0u8; 65536];
                loop {
                    let read = stream.read(&mut buffer).unwrap();
                    request.extend_from_slice(&buffer[..read]);
                    let text = String::from_utf8_lossy(&request).to_string();
                    if let Some(split) = text.find("\r\n\r\n") {
                        let length = text[..split].lines().find_map(|line| line.to_lowercase().strip_prefix("content-length:").map(|value| value.trim().parse::<usize>().unwrap())).unwrap_or(0);
                        if request.len() >= split + 4 + length {
                            break;
                        }
                    }
                }
                log.lock().unwrap().push(String::from_utf8_lossy(&request).to_string());
                let reply = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                stream.write_all(reply.as_bytes()).unwrap();
            }
        });
        (base, seen)
    }

    #[tokio::test]
    async fn the_app_asks_what_waits_and_sends_the_transcript_with_its_own_token() {
        let (base, seen) = server(vec![(200, r#"{"meetings":["abc123","../x"]}"#.to_string()), (200, r#"{"status":"sending"}"#.to_string())]);
        let client = AveiaClient::new(&base, "aveia_app_token").unwrap();
        assert_eq!(client.colmeia_pending().await.unwrap(), vec!["abc123".to_string()]);
        assert_eq!(client.send_to_colmeia("abc123", "Lia (00:01)\noi", &[]).await.unwrap(), "sending");
        let requests = seen.lock().unwrap().clone();
        assert!(requests[0].starts_with("GET /api/app/e2e/colmeia/pending HTTP/1.1"));
        assert!(requests[1].starts_with("POST /api/app/e2e/meetings/abc123/colmeia HTTP/1.1"));
        assert!(requests[1].to_lowercase().contains("authorization: bearer aveia_app_token"));
        assert!(requests[1].ends_with(r#"{"transcript":"Lia (00:01)\noi"}"#));
    }

    #[tokio::test]
    async fn a_failed_send_is_an_error_to_try_again() {
        let (base, _) = server(vec![(409, r#"{"error":{"code":"colmeia-busy"}}"#.to_string())]);
        let client = AveiaClient::new(&base, "aveia_app_token").unwrap();
        assert!(client.send_to_colmeia("abc123", "texto", &[]).await.is_err());
        assert!(client.send_to_colmeia("../x", "texto", &[]).await.is_err());
    }
}
