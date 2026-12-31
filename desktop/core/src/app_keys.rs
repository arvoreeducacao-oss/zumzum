use crate::api::AveiaClient;
use crate::library::ApiError;
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

const KEYS_PATH: &str = "/api/app/e2e/keys";
const RECIPE_PATH: &str = "/api/app/e2e/transcription/recipe";
pub const GATEWAY_BASE_URL: &str = "https://ai-gateway.vercel.sh/v1";
const ZERO_RETENTION: &str = "zero";
const MAX_KEY_CHARS: usize = 512;
const MAX_MODEL_CHARS: usize = 80;
const DEFAULT_LANGUAGE: &str = "pt";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Provider {
    ElevenLabs,
    Gateway,
}

#[derive(Serialize)]
struct KeysRequest {
    retention: &'static str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeysAnswer {
    retention: String,
    transcription: TranscriptionKey,
    notes: NotesKey,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranscriptionKey {
    provider: String,
    api_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NotesKey {
    provider: String,
    base_url: String,
    api_key: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionRecipe {
    pub model: String,
    #[serde(default)]
    pub keyterms: Vec<String>,
    retention: String,
}

fn usable_key(value: &str) -> bool {
    !value.is_empty() && value.len() <= MAX_KEY_CHARS && !value.chars().any(|c| c.is_whitespace() || c.is_control())
}

fn usable_model(value: &str) -> bool {
    !value.is_empty() && value.len() <= MAX_MODEL_CHARS && value.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn checked_keys(answer: KeysAnswer) -> Result<(Zeroizing<String>, Zeroizing<String>)> {
    if answer.retention != ZERO_RETENTION || answer.transcription.provider != "elevenlabs" || answer.notes.provider != "ai-gateway" {
        bail!("O servidor mandou chaves que o app não usa.");
    }
    if answer.notes.base_url.trim_end_matches('/') != GATEWAY_BASE_URL {
        bail!("O servidor mandou um endereço de modelo que o app não usa.");
    }
    if !usable_key(&answer.transcription.api_key) || !usable_key(&answer.notes.api_key) {
        bail!("O servidor mandou uma chave vazia ou inválida.");
    }
    Ok((Zeroizing::new(answer.transcription.api_key), Zeroizing::new(answer.notes.api_key)))
}

fn checked_recipe(recipe: TranscriptionRecipe) -> Result<TranscriptionRecipe> {
    if recipe.retention != ZERO_RETENTION || !usable_model(&recipe.model) {
        bail!("O servidor pediu uma transcrição que o app não faz.");
    }
    Ok(recipe)
}

pub fn sealed_language(language: &str) -> String {
    let clean = language.trim();
    if clean.len() == 2 && clean.chars().all(|c| c.is_ascii_lowercase()) {
        clean.to_string()
    } else {
        DEFAULT_LANGUAGE.to_string()
    }
}

impl AveiaClient {
    async fn fetch_app_keys(&self) -> Result<()> {
        let response = self.write(reqwest::Method::POST, KEYS_PATH, Some(&KeysRequest { retention: ZERO_RETENTION })).await.map_err(|error| match error.downcast_ref::<ApiError>() {
            Some(found) if found.code == "app-keys-unavailable" => anyhow!("A transcrição e o resumo no app ainda não estão ligados neste servidor."),
            _ => error,
        })?;
        let answer: KeysAnswer = response.json().await.context("resposta inesperada do servidor")?;
        let (transcription, notes) = checked_keys(answer)?;
        crate::settings::set_app_key(Provider::ElevenLabs, &transcription)?;
        crate::settings::set_app_key(Provider::Gateway, &notes)?;
        Ok(())
    }

    pub async fn app_key(&self, provider: Provider) -> Result<Zeroizing<String>> {
        match crate::settings::app_key(provider) {
            Some(stored) => Ok(stored),
            None => self.renew_app_key(provider).await,
        }
    }

    pub async fn renew_app_key(&self, provider: Provider) -> Result<Zeroizing<String>> {
        self.fetch_app_keys().await?;
        crate::settings::app_key(provider).ok_or_else(|| anyhow!("Não consegui guardar a chave do app no chaveiro deste computador."))
    }

    pub async fn transcription_recipe(&self) -> Result<TranscriptionRecipe> {
        checked_recipe(self.read::<TranscriptionRecipe>(RECIPE_PATH, &[]).await?)
    }
}

pub fn with_elevenlabs_key<T>(runtime: &tokio::runtime::Handle, client: &AveiaClient, mut call: impl FnMut(&str) -> Result<T>) -> Result<T> {
    let key = runtime.block_on(client.app_key(Provider::ElevenLabs))?;
    match call(key.as_str()) {
        Err(error) if crate::transcribe::key_refused(&error) => {
            let fresh = runtime.block_on(client.renew_app_key(Provider::ElevenLabs))?;
            call(fresh.as_str())
        }
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(retention: &str, transcription: &str, notes: &str, base_url: &str) -> KeysAnswer {
        serde_json::from_value(serde_json::json!({
            "retention": retention,
            "transcription": { "provider": "elevenlabs", "apiKey": transcription },
            "notes": { "provider": "ai-gateway", "baseUrl": base_url, "apiKey": notes },
        }))
        .unwrap()
    }

    #[test]
    fn keys_are_kept_only_with_zero_retention_and_the_known_gateway() {
        let (transcription, notes) = checked_keys(answer("zero", "fake-transcription-key", "fake-notes-key", "https://ai-gateway.vercel.sh/v1/")).unwrap();
        assert_eq!(transcription.as_str(), "fake-transcription-key");
        assert_eq!(notes.as_str(), "fake-notes-key");
        assert!(checked_keys(answer("default", "fake-transcription-key", "fake-notes-key", GATEWAY_BASE_URL)).is_err());
        assert!(checked_keys(answer("zero", "fake-transcription-key", "fake-notes-key", "https://outro.exemplo.com/v1")).is_err());
        assert!(checked_keys(answer("zero", "", "fake-notes-key", GATEWAY_BASE_URL)).is_err());
        assert!(checked_keys(answer("zero", "fake key", "fake-notes-key", GATEWAY_BASE_URL)).is_err());
    }

    #[test]
    fn the_recipe_must_keep_zero_retention_and_a_plain_model() {
        let recipe = |retention: &str, model: &str| -> TranscriptionRecipe { serde_json::from_value(serde_json::json!({ "retention": retention, "model": model, "keyterms": ["NorthPad"] })).unwrap() };
        assert_eq!(checked_recipe(recipe("zero", "scribe_v3")).unwrap().keyterms, vec!["NorthPad".to_string()]);
        assert!(checked_recipe(recipe("default", "scribe_v3")).is_err());
        assert!(checked_recipe(recipe("zero", "scribe v3&x=1")).is_err());
    }

    #[test]
    fn the_language_falls_back_to_portuguese() {
        assert_eq!(sealed_language("en"), "en");
        assert_eq!(sealed_language(" pt "), "pt");
        assert_eq!(sealed_language("Português"), "pt");
        assert_eq!(sealed_language(""), "pt");
    }
}
