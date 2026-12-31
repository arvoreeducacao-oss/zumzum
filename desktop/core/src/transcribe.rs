use anyhow::{anyhow, Context, Result};

pub trait Transcriber: Send + Sync {
    fn transcribe(&self, pcm: &[f32], language: &str) -> Result<String>;
}

const ELEVENLABS_URL: &str = "https://api.elevenlabs.io/v1/speech-to-text";
const ELEVENLABS_SEGMENT_TIMEOUT_SECS: u64 = 90;
const ELEVENLABS_FILE_TIMEOUT_SECS: u64 = 20 * 60;
const UTTERANCE_GAP_SECS: f64 = 1.5;
const UTTERANCE_SOFT_CHARS: usize = 500;

pub struct ElevenLabsTranscriber {
    model: String,
    api_key: String,
    http: reqwest::blocking::Client,
}

impl ElevenLabsTranscriber {
    pub fn new(model: &str, api_key: &str) -> Result<Self> {
        let http = reqwest::blocking::Client::builder().timeout(std::time::Duration::from_secs(ELEVENLABS_SEGMENT_TIMEOUT_SECS)).build()?;
        Ok(Self { model: model.to_string(), api_key: api_key.to_string(), http })
    }
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct ScribeWord {
    pub text: String,
    #[serde(rename = "type", default)]
    pub kind: String,
    #[serde(default)]
    pub start: Option<f64>,
    #[serde(default)]
    pub end: Option<f64>,
    #[serde(default)]
    pub speaker_id: Option<String>,
}

#[derive(Debug, serde::Deserialize)]
struct ScribeAnswer {
    #[serde(default)]
    text: String,
    #[serde(default)]
    words: Vec<ScribeWord>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ScribeOutput {
    pub text: String,
    pub utterances: Vec<Utterance>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Utterance {
    pub speaker: usize,
    pub text: String,
    pub start_ms: i64,
}

pub enum ScribeAuth<'a> {
    Key(&'a str),
    AppKey { api_key: &'a str, keyterms: &'a [String] },
}

#[derive(Debug)]
pub struct ProviderRefused {
    pub status: u16,
    pub detail: String,
}

impl std::fmt::Display for ProviderRefused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "a ElevenLabs respondeu {}: {}", self.status, self.detail)
    }
}

impl std::error::Error for ProviderRefused {}

pub fn key_refused(error: &anyhow::Error) -> bool {
    error.downcast_ref::<ProviderRefused>().is_some_and(|refused| refused.status == 401)
}

pub fn zero_retention_endpoint(base: &str) -> Result<String> {
    let mut endpoint = url::Url::parse(base).context("endereço de transcrição inválido")?;
    let local = matches!(endpoint.host_str(), Some("localhost" | "127.0.0.1"));
    if endpoint.scheme() != "https" && !(endpoint.scheme() == "http" && local) {
        return Err(anyhow!("a transcrição precisa de https"));
    }
    let kept: Vec<(String, String)> = endpoint.query_pairs().filter(|(name, _)| name != "enable_logging" && name != "token").map(|(name, value)| (name.into_owned(), value.into_owned())).collect();
    endpoint.query_pairs_mut().clear().extend_pairs(kept).append_pair("enable_logging", "false");
    Ok(endpoint.into())
}

fn provider_endpoint() -> String {
    crate::settings::profile_override("AVEIA_ELEVENLABS_URL").unwrap_or_else(|| ELEVENLABS_URL.to_string())
}

fn scribe_request(http: &reqwest::blocking::Client, auth: ScribeAuth<'_>, model: &str, language: &str, wav: Vec<u8>, diarize: bool) -> Result<ScribeAnswer> {
    scribe_upload(http, auth, model, language, Upload { bytes: wav, file_name: "trecho.wav", mime: "audio/wav" }, diarize)
}

pub struct Upload<'a> {
    pub bytes: Vec<u8>,
    pub file_name: &'a str,
    pub mime: &'a str,
}

fn scribe_upload(http: &reqwest::blocking::Client, auth: ScribeAuth<'_>, model: &str, language: &str, upload: Upload<'_>, diarize: bool) -> Result<ScribeAnswer> {
    let file = reqwest::blocking::multipart::Part::bytes(upload.bytes).file_name(upload.file_name.to_string()).mime_str(upload.mime)?;
    let mut form = reqwest::blocking::multipart::Form::new()
        .text("model_id", model.to_string())
        .text("language_code", language.to_string())
        .text("tag_audio_events", "false")
        .part("file", file);
    if diarize {
        form = form.text("diarize", "true").text("timestamps_granularity", "word");
    }
    let request = match auth {
        ScribeAuth::Key(api_key) => http.post(provider_endpoint()).header("xi-api-key", api_key),
        ScribeAuth::AppKey { api_key, keyterms } => {
            for keyterm in keyterms {
                form = form.text("keyterms", keyterm.clone());
            }
            http.post(zero_retention_endpoint(&provider_endpoint())?).header("xi-api-key", api_key)
        }
    };
    let response = request.multipart(form).send().context("não consegui falar com a ElevenLabs")?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().unwrap_or_default();
        return Err(ProviderRefused { status: status.as_u16(), detail: detail.chars().take(200).collect() }.into());
    }
    response.json::<ScribeAnswer>().context("resposta inesperada da ElevenLabs")
}

impl Transcriber for ElevenLabsTranscriber {
    fn transcribe(&self, pcm: &[f32], language: &str) -> Result<String> {
        let answer = scribe_request(&self.http, ScribeAuth::Key(&self.api_key), &self.model, language, crate::audio::wav_bytes(pcm)?, false)?;
        Ok(clean(&answer.text))
    }
}

pub fn group_words(words: &[ScribeWord]) -> Vec<Utterance> {
    let mut speakers: Vec<String> = Vec::new();
    let mut utterances: Vec<Utterance> = Vec::new();
    let mut open: Option<(usize, String, f64, f64)> = None;
    for word in words {
        if word.kind == "audio_event" {
            continue;
        }
        if word.kind == "spacing" {
            if let Some(current) = open.as_mut() {
                current.1.push_str(&word.text);
            }
            continue;
        }
        let id = word.speaker_id.clone().unwrap_or_default();
        let speaker = match speakers.iter().position(|known| *known == id) {
            Some(index) => index + 1,
            None => {
                speakers.push(id);
                speakers.len()
            }
        };
        let start = word.start.unwrap_or(0.0);
        let end = word.end.unwrap_or(start);
        let closes = match open.as_ref() {
            Some(current) => {
                let sentence_ended = current.1.trim_end().ends_with(['.', '?', '!']);
                current.0 != speaker || start - current.3 > UTTERANCE_GAP_SECS || (current.1.len() > UTTERANCE_SOFT_CHARS && sentence_ended)
            }
            None => false,
        };
        if closes {
            if let Some(done) = open.take() {
                utterances.push(Utterance { speaker: done.0, text: done.1, start_ms: (done.2 * 1000.0) as i64 });
            }
        }
        match open.as_mut() {
            Some(current) => {
                current.1.push_str(&word.text);
                current.3 = end;
            }
            None => open = Some((speaker, word.text.clone(), start, end)),
        }
    }
    if let Some(done) = open.take() {
        utterances.push(Utterance { speaker: done.0, text: done.1, start_ms: (done.2 * 1000.0) as i64 });
    }
    utterances
        .into_iter()
        .map(|utterance| Utterance { text: clean(&utterance.text), ..utterance })
        .filter(|utterance| !utterance.text.is_empty())
        .collect()
}

pub fn transcribe_with(auth: ScribeAuth<'_>, model: &str, language: &str, wav: Vec<u8>, diarize: bool) -> Result<ScribeOutput> {
    let timeout = if diarize { ELEVENLABS_FILE_TIMEOUT_SECS } else { ELEVENLABS_SEGMENT_TIMEOUT_SECS };
    let http = reqwest::blocking::Client::builder().timeout(std::time::Duration::from_secs(timeout)).build()?;
    let answer = scribe_request(&http, auth, model, language, wav, diarize)?;
    Ok(ScribeOutput { text: clean(&answer.text), utterances: if diarize { group_words(&answer.words) } else { Vec::new() } })
}

pub fn transcribe_upload_with(auth: ScribeAuth<'_>, model: &str, language: &str, upload: Upload<'_>) -> Result<Vec<Utterance>> {
    let http = reqwest::blocking::Client::builder().timeout(std::time::Duration::from_secs(ELEVENLABS_FILE_TIMEOUT_SECS)).build()?;
    let answer = scribe_upload(&http, auth, model, language, upload, true)?;
    Ok(group_words(&answer.words))
}

pub fn separate_speakers(model: &str, api_key: &str, language: &str, wav_path: &std::path::Path) -> Result<Vec<Utterance>> {
    let http = reqwest::blocking::Client::builder().timeout(std::time::Duration::from_secs(ELEVENLABS_FILE_TIMEOUT_SECS)).build()?;
    let wav = std::fs::read(wav_path).context("não consegui ler o áudio da chamada")?;
    let answer = scribe_request(&http, ScribeAuth::Key(api_key), model, language, wav, true)?;
    Ok(group_words(&answer.words))
}

const NOISE_TOKENS: &[&str] = &["[sem fala]", "[música]", "[music]", "[silêncio]", "[silence]", "(música)", "(music)", "[blank_audio]", "[ inaudível ]", "[inaudível]", "[inaudible]"];

pub fn clean(raw: &str) -> String {
    let mut text = raw.to_string();
    for token in NOISE_TOKENS {
        text = text.replace(token, " ");
    }
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if !collapsed.chars().any(|c| c.is_alphanumeric()) {
        return String::new();
    }
    collapsed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_app_key_call_always_asks_for_zero_retention() {
        assert_eq!(zero_retention_endpoint(ELEVENLABS_URL).unwrap(), "https://api.elevenlabs.io/v1/speech-to-text?enable_logging=false");
        assert_eq!(zero_retention_endpoint("https://api.elevenlabs.io/v1/speech-to-text?enable_logging=true&x=1").unwrap(), "https://api.elevenlabs.io/v1/speech-to-text?x=1&enable_logging=false");
        assert_eq!(zero_retention_endpoint("http://127.0.0.1:4010/v1/speech-to-text").unwrap(), "http://127.0.0.1:4010/v1/speech-to-text?enable_logging=false");
        assert!(zero_retention_endpoint("http://api.elevenlabs.io/v1/speech-to-text").is_err());
    }

    #[test]
    fn only_an_unauthorized_answer_asks_for_a_new_key() {
        let refused = |status: u16| anyhow::Error::from(ProviderRefused { status, detail: String::new() });
        assert!(key_refused(&refused(401)));
        assert!(!key_refused(&refused(429)));
        assert!(!key_refused(&anyhow!("não consegui falar com a ElevenLabs")));
    }

    #[test]
    fn noise_markers_are_removed() {
        assert_eq!(clean(" [música]  Bom dia,   pessoal. [sem fala]"), "Bom dia, pessoal.");
        assert_eq!(clean("[BLANK_AUDIO]"), "[BLANK_AUDIO]");
        assert_eq!(clean("..."), "");
    }

    fn word(text: &str, start: f64, end: f64, speaker: &str) -> ScribeWord {
        ScribeWord { text: text.to_string(), kind: "word".to_string(), start: Some(start), end: Some(end), speaker_id: Some(speaker.to_string()) }
    }

    fn space() -> ScribeWord {
        ScribeWord { text: " ".to_string(), kind: "spacing".to_string(), start: None, end: None, speaker_id: None }
    }

    #[test]
    fn words_become_one_line_per_turn_of_each_speaker() {
        let words = vec![
            word("Fulano,", 0.2, 0.6, "speaker_3"),
            space(),
            word("concorda?", 0.7, 1.2, "speaker_3"),
            space(),
            word("Concordo.", 1.6, 2.1, "speaker_0"),
            ScribeWord { text: "(risos)".to_string(), kind: "audio_event".to_string(), start: Some(2.2), end: Some(2.6), speaker_id: Some("speaker_0".to_string()) },
            space(),
            word("Ótimo.", 3.0, 3.4, "speaker_3"),
        ];
        let lines = group_words(&words);
        assert_eq!(
            lines,
            vec![
                Utterance { speaker: 1, text: "Fulano, concorda?".to_string(), start_ms: 200 },
                Utterance { speaker: 2, text: "Concordo.".to_string(), start_ms: 1600 },
                Utterance { speaker: 1, text: "Ótimo.".to_string(), start_ms: 3000 },
            ]
        );
    }

    #[test]
    fn a_long_pause_starts_a_new_line_for_the_same_speaker() {
        let words = vec![word("Primeiro.", 0.0, 0.5, "speaker_0"), space(), word("Depois.", 4.0, 4.5, "speaker_0")];
        let lines = group_words(&words);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[1], Utterance { speaker: 1, text: "Depois.".to_string(), start_ms: 4000 });
    }
}
