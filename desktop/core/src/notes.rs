use crate::api::AveiaClient;
use anyhow::{anyhow, bail, Result};
use crate::sealed_recording::Finished;
use aveia_e2e::{ContentCipher, Context as SealContext, KeyKind, SymmetricKey};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Duration;
use zeroize::Zeroizing;

const RECIPE_PATH: &str = "/api/app/e2e/notes/recipe";
pub use crate::app_keys::GATEWAY_BASE_URL;
const MODEL_PREFIX: &str = "anthropic/";
const ANTHROPIC_VERSION: &str = "2023-06-01";
const OUTPUT_TOOL: &str = "json";
const OUTPUT_TOOL_DESCRIPTION: &str = "Respond with a JSON object.";
const MODEL_TIMEOUT_SECS: u64 = 300;
const MODEL_ATTEMPTS: u32 = 3;
const RETRY_BASE_MILLIS: u64 = if cfg!(test) { 10 } else { 2_000 };
const MAX_ITEMS_PER_SECTION: usize = 40;
const MAX_ITEM_CHARS: usize = 700;
const MAX_SUMMARY_CHARS: usize = 500;
const MAX_TASKS: usize = 30;
const MAX_TASK_OWNER_CHARS: usize = 120;
const THERMOMETER_REASON_CHARS: usize = 300;
const THERMOMETER_SIGNALS: usize = 12;
const THERMOMETER_SIGNAL_CHARS: usize = 400;
const THERMOMETER_LEVELS: [&str; 3] = ["calm", "attention", "risk"];
const THERMOMETER_SIGNAL_KINDS: [&str; 3] = ["complaint", "risk", "good"];
const UNKNOWN_SPEAKER: &str = "Pessoa não identificada";
const OMITTED_MIDDLE: &str = "\n[trecho do meio omitido por tamanho]\n";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TemplateSection {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub instruction: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesTemplate {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub context: String,
    #[serde(default)]
    pub sections: Vec<TemplateSection>,
    #[serde(default)]
    pub title_keywords: Vec<String>,
    #[serde(default)]
    pub thermometer: bool,
    #[serde(default)]
    pub personal: bool,
    #[serde(default)]
    pub team: bool,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub builtin: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct GlossaryEntry {
    #[serde(default)]
    pub term: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeLimits {
    pub transcript_chars: usize,
    pub title_chars: usize,
    pub suggested_title_chars: usize,
    pub prints: usize,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeSchemas {
    pub notes: Value,
    pub notes_with_thermometer: Value,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recipe {
    pub model: String,
    pub max_output_tokens: u32,
    pub system: String,
    #[serde(default)]
    pub thermometer_rules: Vec<String>,
    pub schemas: RecipeSchemas,
    pub limits: RecipeLimits,
    #[serde(default)]
    pub generic_titles: Vec<String>,
    #[serde(default)]
    pub templates: Vec<NotesTemplate>,
    #[serde(default)]
    pub glossary: Vec<GlossaryEntry>,
}

pub struct ModelKey {
    api_key: Zeroizing<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PromptLine {
    pub speaker: String,
    pub text: String,
    pub offset_ms: i64,
    pub chat: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PrintShot {
    pub label: String,
    pub offset_ms: i64,
    pub app: Option<String>,
    pub window: Option<String>,
    pub mime: String,
    pub data: Vec<u8>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Participant {
    pub name: String,
    pub email: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct NotesInput {
    pub meeting_id: String,
    pub title: String,
    pub my_notes: String,
    pub owner_name: Option<String>,
    pub transcript: Vec<PromptLine>,
    pub prints: Vec<PrintShot>,
    pub participants: Vec<Participant>,
    pub template_id: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct GeneratedItem {
    pub text: String,
    pub mine: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct GeneratedSection {
    pub title: String,
    pub items: Vec<GeneratedItem>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ThermometerSignal {
    pub kind: String,
    pub text: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Thermometer {
    pub level: String,
    pub reason: String,
    pub signals: Vec<ThermometerSignal>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedNotes {
    pub summary: String,
    pub sections: Vec<GeneratedSection>,
    pub template_name: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thermometer: Option<Thermometer>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct GeneratedTask {
    pub id: String,
    pub text: String,
    pub owner: String,
    pub kind: String,
    pub mine: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Summary {
    pub notes: GeneratedNotes,
    pub tasks: Vec<GeneratedTask>,
    pub title: String,
    pub renamed: bool,
    pub template_id: String,
}

#[derive(Debug, PartialEq)]
enum ModelFailure {
    KeyRefused,
    Retry(String),
    Fatal(String),
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn utf16_prefix(text: &str, units: usize) -> String {
    let encoded: Vec<u16> = text.encode_utf16().take(units).collect();
    String::from_utf16_lossy(&encoded)
}

fn utf16_suffix(text: &str, units: usize) -> String {
    let encoded: Vec<u16> = text.encode_utf16().collect();
    let start = encoded.len().saturating_sub(units);
    String::from_utf16_lossy(&encoded[start..])
}

fn collapse_spaces(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn strip_bullet(text: &str) -> &str {
    let Some(first) = text.chars().next().filter(|first| matches!(first, '-' | '*' | '•')) else { return text };
    let rest = &text[first.len_utf8()..];
    let trimmed = rest.trim_start();
    if trimmed.len() == rest.len() {
        text
    } else {
        trimmed
    }
}

fn clean_text(value: Option<&Value>, max_chars: usize) -> String {
    match value.and_then(Value::as_str) {
        Some(text) => utf16_prefix(strip_bullet(&collapse_spaces(text)), max_chars),
        None => String::new(),
    }
}

fn truthy(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Bool(true))) || matches!(value, Some(Value::String(text)) if text == "true")
}

fn base_letter(letter: char) -> Option<char> {
    Some(match letter {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => 'a',
        'ç' | 'ć' | 'č' => 'c',
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ė' | 'ę' | 'ě' => 'e',
        'ì' | 'í' | 'î' | 'ï' | 'ī' | 'į' => 'i',
        'ñ' | 'ń' | 'ň' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ō' | 'ő' => 'o',
        'ù' | 'ú' | 'û' | 'ü' | 'ū' | 'ů' | 'ű' | 'ų' => 'u',
        'ý' | 'ÿ' => 'y',
        'ś' | 'š' => 's',
        'ž' | 'ź' | 'ż' => 'z',
        _ => return None,
    })
}

pub fn fold_text(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .filter(|letter| !('\u{0300}'..='\u{036f}').contains(letter))
        .map(|letter| base_letter(letter).unwrap_or(letter))
        .collect()
}

fn normalize_title(title: &str) -> String {
    let mut normalized = String::new();
    let mut gap = false;
    for letter in fold_text(title).chars() {
        if letter.is_ascii_lowercase() || letter.is_ascii_digit() {
            if gap && !normalized.is_empty() {
                normalized.push(' ');
            }
            gap = false;
            normalized.push(letter);
        } else {
            gap = true;
        }
    }
    normalized
}

pub fn pick_template<'a>(templates: &'a [NotesTemplate], explicit: Option<&str>, title: &str) -> Option<&'a NotesTemplate> {
    if let Some(found) = explicit.and_then(|id| templates.iter().find(|template| template.id == id)) {
        return Some(found);
    }
    let folded = fold_text(title);
    let rank = |template: &NotesTemplate| if template.personal { 0 } else if template.team { 1 } else { 2 };
    let mut by_keyword: Vec<&NotesTemplate> = templates
        .iter()
        .filter(|template| template.title_keywords.iter().any(|keyword| !keyword.is_empty() && folded.contains(&fold_text(keyword))))
        .collect();
    by_keyword.sort_by_key(|template| rank(template));
    by_keyword
        .first()
        .copied()
        .or_else(|| templates.iter().find(|template| template.is_default))
        .or_else(|| templates.iter().find(|template| template.builtin))
}

pub fn minute_offset(offset_ms: i64) -> String {
    let elapsed = ((offset_ms as f64) / 1000.0).round().max(0.0) as i64;
    format!("{:02}:{:02}", elapsed / 60, elapsed % 60)
}

fn speaker_label(line: &PromptLine) -> String {
    let speaker = if line.speaker.is_empty() { UNKNOWN_SPEAKER } else { line.speaker.as_str() };
    if line.chat {
        format!("{speaker} no chat")
    } else {
        speaker.to_string()
    }
}

pub fn format_transcript(lines: &[PromptLine], max_chars: usize) -> String {
    let full = lines.iter().map(|line| format!("[{}] {}: {}", minute_offset(line.offset_ms), speaker_label(line), line.text)).collect::<Vec<_>>().join("\n");
    if utf16_len(&full) <= max_chars {
        return full;
    }
    let half = max_chars / 2;
    format!("{}{OMITTED_MIDDLE}{}", utf16_prefix(&full, half), utf16_suffix(&full, half))
}

fn or_default<'a>(text: &'a str, fallback: &'a str) -> &'a str {
    if text.is_empty() {
        fallback
    } else {
        text
    }
}

pub fn build_prompt(input: &NotesInput, template: &NotesTemplate, recipe: &Recipe) -> String {
    let sections = template
        .sections
        .iter()
        .enumerate()
        .map(|(index, section)| format!("{}. {}: {}", index + 1, section.title, or_default(&section.instruction, "sem instrução extra")))
        .collect::<Vec<_>>()
        .join("\n");
    let transcript = format_transcript(&input.transcript, recipe.limits.transcript_chars);
    let mut lines: Vec<String> = vec![
        format!("Título da reunião: {}", or_default(&input.title, "Sem título")),
        format!("Modelo de nota: {}", template.name),
        format!("Quem gravou: {}", or_default(input.owner_name.as_deref().unwrap_or("").trim(), "a pessoa dona da nota")),
        String::new(),
        "Contexto dado por quem criou o modelo:".to_string(),
        or_default(template.context.trim(), "(sem contexto)").to_string(),
        String::new(),
        "Seções que a nota precisa ter, nesta ordem:".to_string(),
        sections,
        String::new(),
    ];
    if template.thermometer {
        lines.push("<termometro_da_conversa>".to_string());
        lines.extend(recipe.thermometer_rules.iter().cloned());
        lines.push("</termometro_da_conversa>".to_string());
        lines.push(String::new());
    }
    if !recipe.glossary.is_empty() {
        lines.push("<glossario_do_time>".to_string());
        lines.extend(recipe.glossary.iter().map(|entry| if entry.note.is_empty() { format!("- {}", entry.term) } else { format!("- {}: {}", entry.term, entry.note) }));
        lines.push("</glossario_do_time>".to_string());
        lines.push(String::new());
    }
    if !input.prints.is_empty() {
        lines.push("<prints_da_tela>".to_string());
        lines.extend(input.prints.iter().map(|print| {
            let app = print.app.as_deref().filter(|app| !app.is_empty()).map(|app| format!(", no app {app}")).unwrap_or_default();
            let window = print.window.as_deref().filter(|window| !window.is_empty()).map(|window| format!(", janela \"{window}\"")).unwrap_or_default();
            format!("- {}: tirada em [{}]{app}{window}, imagem anexada", print.label, minute_offset(print.offset_ms))
        }));
        lines.push("</prints_da_tela>".to_string());
        lines.push(String::new());
    }
    lines.extend([
        "<anotacoes_da_pessoa>".to_string(),
        or_default(input.my_notes.trim(), "(a pessoa não anotou nada)").to_string(),
        "</anotacoes_da_pessoa>".to_string(),
        String::new(),
        "<transcricao>".to_string(),
        or_default(&transcript, "(sem transcrição)").to_string(),
        "</transcricao>".to_string(),
        String::new(),
        if template.thermometer {
            "Escreva o campo title, depois o summary com uma frase que resume a reunião, depois as seções, as tarefas e por fim o termômetro."
        } else {
            "Escreva o campo title, depois o summary com uma frase que resume a reunião, depois as seções e por fim as tarefas."
        }
        .to_string(),
    ]);
    lines.join("\n")
}

fn fnv1a(units: &[u16], seed: u32) -> String {
    let mut hash = seed;
    for unit in units {
        hash ^= u32::from(*unit);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    format!("{hash:08x}")
}

pub fn task_id_of(text: &str) -> String {
    let key: Vec<u16> = collapse_spaces(&text.to_lowercase()).encode_utf16().collect();
    format!("{}{}", fnv1a(&key, 0x811c_9dc5), fnv1a(&key, 0x9747_b28c))
}

pub fn parse_tasks(raw: Option<&Value>) -> Vec<GeneratedTask> {
    let Some(entries) = raw.and_then(Value::as_array) else { return Vec::new() };
    let mut tasks = Vec::new();
    let mut seen = HashSet::new();
    for entry in entries {
        let Some(record) = entry.as_object() else { continue };
        let text = clean_text(record.get("text"), MAX_ITEM_CHARS);
        if text.is_empty() || !seen.insert(text.to_lowercase()) {
            continue;
        }
        let owner = record.get("owner").and_then(Value::as_str).map(|owner| utf16_prefix(&collapse_spaces(owner), MAX_TASK_OWNER_CHARS)).unwrap_or_default();
        let kind = if truthy(record.get("explicit")) { "explicit" } else { "inferred" };
        tasks.push(GeneratedTask { id: task_id_of(&text), text, owner, kind: kind.to_string(), mine: truthy(record.get("mine")) });
        if tasks.len() >= MAX_TASKS {
            break;
        }
    }
    tasks
}

pub fn parse_thermometer(raw: Option<&Value>) -> Option<Thermometer> {
    let record = raw?.as_object()?;
    let level = record.get("level").and_then(Value::as_str).filter(|level| THERMOMETER_LEVELS.contains(level))?;
    let mut signals = Vec::new();
    let mut seen = HashSet::new();
    for entry in record.get("signals").and_then(Value::as_array).into_iter().flatten() {
        let Some(signal) = entry.as_object() else { continue };
        let Some(kind) = signal.get("kind").and_then(Value::as_str).filter(|kind| THERMOMETER_SIGNAL_KINDS.contains(kind)) else { continue };
        let text = clean_text(signal.get("text"), THERMOMETER_SIGNAL_CHARS);
        if text.is_empty() || !seen.insert(format!("{kind}:{}", text.to_lowercase())) {
            continue;
        }
        signals.push(ThermometerSignal { kind: kind.to_string(), text });
        if signals.len() >= THERMOMETER_SIGNALS {
            break;
        }
    }
    Some(Thermometer { level: level.to_string(), reason: clean_text(record.get("reason"), THERMOMETER_REASON_CHARS), signals })
}

fn unwrap_json_text(raw: &str) -> Result<Value> {
    let trimmed = raw.trim();
    let candidate = trimmed
        .strip_prefix("```")
        .and_then(|rest| rest.strip_suffix("```"))
        .map(|inner| {
            let inner = inner.trim_start();
            let without_tag = if inner.len() >= 4 && inner[..4].eq_ignore_ascii_case("json") { &inner[4..] } else { inner };
            without_tag.trim()
        })
        .unwrap_or(trimmed);
    let start = candidate.find('{').ok_or_else(|| anyhow!("A resposta do modelo não trouxe um objeto JSON."))?;
    let end = candidate.rfind('}').filter(|end| *end > start).ok_or_else(|| anyhow!("A resposta do modelo não trouxe um objeto JSON."))?;
    serde_json::from_str(&candidate[start..=end]).map_err(|_| anyhow!("A resposta do modelo não é um JSON válido."))
}

fn as_object(raw: &Value) -> Result<Map<String, Value>> {
    let value = match raw {
        Value::String(text) => unwrap_json_text(text)?,
        other => other.clone(),
    };
    match value {
        Value::Object(record) => Ok(record),
        _ => bail!("A resposta do modelo não é um objeto."),
    }
}

pub fn parse_generated_notes(raw: &Value, template: &NotesTemplate, model: &str) -> Result<(GeneratedNotes, Vec<GeneratedTask>)> {
    let record = as_object(raw)?;
    let mut items_by_title: HashMap<String, Vec<GeneratedItem>> = HashMap::new();
    for raw_section in record.get("sections").and_then(Value::as_array).into_iter().flatten() {
        let Some(section) = raw_section.as_object() else { continue };
        let Some(title) = section.get("title").and_then(Value::as_str) else { continue };
        let mut items = Vec::new();
        for raw_item in section.get("items").and_then(Value::as_array).into_iter().flatten() {
            if raw_item.is_string() {
                let text = clean_text(Some(raw_item), MAX_ITEM_CHARS);
                if !text.is_empty() {
                    items.push(GeneratedItem { text, mine: false });
                }
                continue;
            }
            let Some(item) = raw_item.as_object() else { continue };
            let text = clean_text(item.get("text"), MAX_ITEM_CHARS);
            if text.is_empty() {
                continue;
            }
            let mine = match item.get("fromMyNotes") {
                Some(Value::Null) | None => truthy(item.get("mine")),
                found => truthy(found),
            };
            items.push(GeneratedItem { text, mine });
            if items.len() >= MAX_ITEMS_PER_SECTION {
                break;
            }
        }
        let merged = items_by_title.entry(normalize_title(title)).or_default();
        merged.extend(items);
        merged.truncate(MAX_ITEMS_PER_SECTION);
    }
    let sections: Vec<GeneratedSection> = template
        .sections
        .iter()
        .map(|section| GeneratedSection { title: section.title.clone(), items: items_by_title.get(&normalize_title(&section.title)).cloned().unwrap_or_default() })
        .collect();
    let summary = record.get("summary").and_then(Value::as_str).map(|text| utf16_prefix(&collapse_spaces(text), MAX_SUMMARY_CHARS)).unwrap_or_default();
    let tasks = parse_tasks(record.get("tasks"));
    if summary.is_empty() && sections.iter().all(|section| section.items.is_empty()) && tasks.is_empty() {
        bail!("A resposta do modelo veio vazia.");
    }
    let thermometer = if template.thermometer { parse_thermometer(record.get("thermometer")) } else { None };
    Ok((GeneratedNotes { summary, sections, template_name: template.name.clone(), model: model.to_string(), thermometer }, tasks))
}

fn trim_quotes(text: &str) -> &str {
    const QUOTES: &[char] = &['"', '\'', '“', '”', '‘', '’', '«', '»'];
    text.trim_start_matches(QUOTES).trim_end_matches(QUOTES)
}

pub fn suggested_title(raw: &Value, recipe: &Recipe) -> Option<String> {
    let record = as_object(raw).ok()?;
    let title = record.get("title")?.as_str()?;
    let cleaned = trim_quotes(collapse_spaces(title).as_str()).trim_end_matches(['.', ';', ':', ',']).trim().to_string();
    if cleaned.is_empty() || utf16_len(&cleaned) > recipe.limits.suggested_title_chars || is_generic_title(&cleaned, recipe) {
        return None;
    }
    Some(cleaned)
}

pub fn is_generic_title(title: &str, recipe: &Recipe) -> bool {
    let wanted = collapse_spaces(title).to_lowercase();
    recipe.generic_titles.iter().any(|generic| generic.to_lowercase() == wanted)
}

fn model_body(recipe: &Recipe, model: &str, prompt: &str, prints: &[PrintShot], thermometer: bool) -> Value {
    let mut content = vec![json!({ "type": "text", "text": prompt })];
    for print in prints {
        content.push(json!({ "type": "text", "text": format!("Print {}:", print.label) }));
        content.push(json!({ "type": "image", "source": { "type": "base64", "media_type": print.mime, "data": STANDARD.encode(&print.data) } }));
    }
    let schema = if thermometer { &recipe.schemas.notes_with_thermometer } else { &recipe.schemas.notes };
    json!({
        "model": model,
        "max_tokens": recipe.max_output_tokens,
        "system": recipe.system,
        "messages": [{ "role": "user", "content": content }],
        "tools": [{ "name": OUTPUT_TOOL, "description": OUTPUT_TOOL_DESCRIPTION, "input_schema": schema }],
        "tool_choice": { "type": "tool", "name": OUTPUT_TOOL },
    })
}

fn model_output(answer: &Value) -> Option<Value> {
    let blocks = answer.get("content")?.as_array()?;
    blocks
        .iter()
        .find(|block| block.get("type").and_then(Value::as_str) == Some("tool_use"))
        .and_then(|block| block.get("input").cloned())
        .or_else(|| blocks.iter().find(|block| block.get("type").and_then(Value::as_str) == Some("text")).and_then(|block| block.get("text").cloned()))
}

async fn call_model(http: &reqwest::Client, base_url: &str, key: &ModelKey, body: &Value) -> std::result::Result<Value, ModelFailure> {
    let response = http
        .post(format!("{base_url}/messages"))
        .bearer_auth(key.api_key.as_str())
        .header("anthropic-version", ANTHROPIC_VERSION)
        .json(body)
        .send()
        .await
        .map_err(|error| ModelFailure::Retry(format!("não consegui falar com o modelo: {error}")))?;
    let status = response.status().as_u16();
    match status {
        200..=299 => {
            let answer: Value = response.json().await.map_err(|_| ModelFailure::Retry("o modelo respondeu algo que não entendi".to_string()))?;
            model_output(&answer).ok_or_else(|| ModelFailure::Fatal("o modelo respondeu sem as notas".to_string()))
        }
        401 => Err(ModelFailure::KeyRefused),
        402 => Err(ModelFailure::Fatal("o limite de gasto do mês do resumo no app acabou".to_string())),
        408 | 409 | 429 | 500..=599 => Err(ModelFailure::Retry(format!("o modelo respondeu {status}"))),
        _ => Err(ModelFailure::Fatal(format!("o modelo recusou o pedido ({status})"))),
    }
}

async fn generate<F, Fut>(http: &reqwest::Client, base_url: &str, mut key: ModelKey, body: Value, mut renew: F) -> Result<Value>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<ModelKey>>,
{
    let mut renewed = false;
    let mut attempt = 0;
    loop {
        attempt += 1;
        match call_model(http, base_url, &key, &body).await {
            Ok(output) => return Ok(output),
            Err(ModelFailure::KeyRefused) if !renewed => {
                renewed = true;
                key = renew().await?;
            }
            Err(ModelFailure::KeyRefused) => bail!("O gateway não aceitou a chave do resumo."),
            Err(ModelFailure::Retry(reason)) if attempt < MODEL_ATTEMPTS => {
                log::warn!("notes model attempt {attempt} failed: {reason}");
                tokio::time::sleep(Duration::from_millis(RETRY_BASE_MILLIS * u64::from(attempt))).await;
            }
            Err(ModelFailure::Retry(reason) | ModelFailure::Fatal(reason)) => bail!("Não consegui escrever o resumo: {reason}."),
        }
    }
}

pub fn model_http() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .timeout(Duration::from_secs(MODEL_TIMEOUT_SECS))
        .user_agent(format!("aveia-desktop/{}", env!("CARGO_PKG_VERSION")))
        .build()?)
}

fn checked_model(model: &str) -> Result<()> {
    if model.starts_with(MODEL_PREFIX) && model.len() <= 120 && !model.chars().any(char::is_whitespace) {
        Ok(())
    } else {
        bail!("O servidor pediu um modelo que o app não usa.")
    }
}

impl AveiaClient {
    pub async fn notes_recipe(&self) -> Result<Recipe> {
        let recipe: Recipe = self.read(RECIPE_PATH, &[]).await?;
        checked_model(&recipe.model)?;
        Ok(recipe)
    }

    pub async fn notes_key(&self) -> Result<ModelKey> {
        Ok(ModelKey { api_key: self.app_key(crate::app_keys::Provider::Gateway).await? })
    }

    pub async fn renewed_notes_key(&self) -> Result<ModelKey> {
        Ok(ModelKey { api_key: self.renew_app_key(crate::app_keys::Provider::Gateway).await? })
    }

    pub async fn put_sealed_fields(&self, meeting_id: &str, fields: &BTreeMap<&'static str, String>) -> Result<()> {
        if !crate::library::valid_id(meeting_id) {
            bail!("id inválido");
        }
        self.write(reqwest::Method::PUT, &format!("/api/app/e2e/meetings/{meeting_id}"), Some(&json!({ "fields": fields }))).await?;
        Ok(())
    }
}

pub fn choose_title(input: &NotesInput, suggestion: Option<String>, recipe: &Recipe) -> (String, bool) {
    match suggestion {
        Some(found) if is_generic_title(&input.title, recipe) => (utf16_prefix(&found, recipe.limits.title_chars), true),
        _ => (input.title.clone(), false),
    }
}

pub async fn summarize_with(http: &reqwest::Client, base_url: &str, client: &AveiaClient, input: &NotesInput) -> Result<Summary> {
    if input.transcript.is_empty() && input.my_notes.trim().is_empty() {
        bail!("Não há transcrição nem anotações para resumir.");
    }
    let recipe = client.notes_recipe().await?;
    let template = pick_template(&recipe.templates, input.template_id.as_deref(), &input.title).ok_or_else(|| anyhow!("Nenhum modelo de nota disponível."))?;
    let prints: Vec<PrintShot> = input.prints.iter().take(recipe.limits.prints).cloned().collect();
    let shown = NotesInput { prints: prints.clone(), ..input.clone() };
    let prompt = build_prompt(&shown, template, &recipe);
    let key = client.notes_key().await?;
    let model = recipe.model.clone();
    let body = model_body(&recipe, &model, &prompt, &prints, template.thermometer);
    let raw = generate(http, base_url, key, body, || client.renewed_notes_key()).await?;
    let (notes, tasks) = parse_generated_notes(&raw, template, &model)?;
    let (title, renamed) = choose_title(input, suggested_title(&raw, &recipe), &recipe);
    Ok(Summary { notes, tasks, title, renamed, template_id: template.id.clone() })
}

pub async fn answer_with(http: &reqwest::Client, base_url: &str, client: &AveiaClient, system: &str, messages: Vec<Value>, max_tokens: u32) -> Result<String> {
    let recipe = client.notes_recipe().await?;
    let key = client.notes_key().await?;
    let body = json!({ "model": recipe.model, "max_tokens": max_tokens, "system": system, "messages": messages });
    let raw = generate(http, base_url, key, body, || client.renewed_notes_key()).await?;
    raw.as_str().map(str::to_string).filter(|text| !text.trim().is_empty()).ok_or_else(|| anyhow!("O modelo respondeu sem texto."))
}

pub async fn summarize(client: &AveiaClient, input: &NotesInput) -> Result<Summary> {
    summarize_with(&model_http()?, GATEWAY_BASE_URL, client, input).await
}

pub fn seal_summary(summary_key: &SymmetricKey, meeting_id: &str, summary: &Summary, participants: &[Participant]) -> Result<BTreeMap<&'static str, String>> {
    let cipher = ContentCipher::new(summary_key);
    let scope = meeting_id.to_lowercase();
    let mut fields = BTreeMap::new();
    let mut seal = |field: &'static str, text: &str| -> Result<()> {
        fields.insert(field, cipher.seal_text(SealContext::new(&scope, field), text).map_err(|error| anyhow!("não consegui trancar {field}: {error:?}"))?);
        Ok(())
    };
    seal("title", &summary.title)?;
    seal("summary", &serde_json::to_string(&summary.notes)?)?;
    seal("tasks", &serde_json::to_string(&summary.tasks)?)?;
    if !participants.is_empty() {
        seal("participants", &serde_json::to_string(participants)?)?;
    }
    Ok(fields)
}

pub async fn write_sealed_notes(client: &AveiaClient, input: &NotesInput, summary_key: &SymmetricKey) -> Result<Summary> {
    let summary = summarize(client, input).await?;
    let fields = seal_summary(summary_key, &input.meeting_id, &summary, &input.participants)?;
    client.put_sealed_fields(&input.meeting_id, &fields).await?;
    Ok(summary)
}

pub const TRANSCRIBE_STEP: &str = "transcribe";
pub const WRITE_NOTE_STEP: &str = "write-note";
pub const TRANSCRIBE_RETRY_STEP: &str = "transcribe-retry";
pub const TRANSCRIBE_SHARED_STEP: &str = "transcribe-shared";

pub fn sealed_progress(current: &str) -> Vec<crate::library::ProgressStep> {
    let first = [TRANSCRIBE_RETRY_STEP, TRANSCRIBE_SHARED_STEP].into_iter().find(|step| *step == current).unwrap_or(TRANSCRIBE_STEP);
    let steps = [first, WRITE_NOTE_STEP];
    let now = steps.iter().position(|step| *step == current).unwrap_or(steps.len() - 1);
    steps
        .iter()
        .enumerate()
        .map(|(index, step)| crate::library::ProgressStep {
            step: step.to_string(),
            state: (if index < now { "done" } else if index == now { "now" } else { "next" }).to_string(),
        })
        .collect()
}

pub fn finished_input(finished: Finished, my_notes: &str, owner: Option<Participant>) -> NotesInput {
    let transcript = finished
        .lines
        .iter()
        .map(|line| PromptLine {
            speaker: finished.speakers.get(&line.speaker).cloned().unwrap_or_else(|| format!("Pessoa {}", line.speaker + 1)),
            text: line.text.clone(),
            offset_ms: line.start_ms,
            chat: false,
        })
        .collect();
    NotesInput {
        meeting_id: finished.meeting_id,
        title: finished.title,
        my_notes: my_notes.to_string(),
        owner_name: owner.as_ref().map(|person| person.name.clone()).filter(|name| !name.trim().is_empty()),
        transcript,
        prints: finished.prints,
        participants: owner.into_iter().collect(),
        template_id: None,
    }
}

pub fn seal_owner_notes(owner_key: &SymmetricKey, meeting_id: &str, my_notes: &str) -> Result<Option<String>> {
    if my_notes.trim().is_empty() {
        return Ok(None);
    }
    let sealed = ContentCipher::new(owner_key).seal_text(SealContext::new(&meeting_id.to_lowercase(), "ownerNotes"), my_notes).map_err(|error| anyhow!("não consegui trancar ownerNotes: {error:?}"))?;
    Ok(Some(sealed))
}

pub fn notes_after_resume(prior: &str, typed: &str) -> String {
    let (prior, typed) = (prior.trim(), typed.trim());
    if prior.is_empty() || typed.contains(prior) {
        return typed.to_string();
    }
    if typed.is_empty() {
        return prior.to_string();
    }
    format!("{prior}\n\n{typed}")
}

pub async fn write_finished(client: &AveiaClient, finished: Finished, my_notes: &str, owner: Option<Participant>) -> Result<Summary> {
    let keys = finished.keys.clone();
    let prior = finished.prior_notes.trim().to_string();
    let notes = notes_after_resume(&prior, my_notes);
    let input = finished_input(finished, &notes, owner);
    let summary = summarize(client, &input).await?;
    let mut fields = seal_summary(keys.key(KeyKind::Summary), &input.meeting_id, &summary, &input.participants)?;
    if notes != prior {
        if let Some(sealed) = seal_owner_notes(keys.key(KeyKind::Owner), &input.meeting_id, &notes)? {
            fields.insert("ownerNotes", sealed);
        }
    }
    client.put_sealed_fields(&input.meeting_id, &fields).await?;
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::sync::{Arc, Mutex};

    const FIXTURE: &str = include_str!("../../../tests/fixtures/notes-prompt.json");

    fn fixture() -> Value {
        serde_json::from_str(FIXTURE).unwrap()
    }

    fn lines_of(value: &Value) -> Vec<PromptLine> {
        value
            .as_array()
            .unwrap()
            .iter()
            .map(|line| PromptLine {
                speaker: line["speaker"].as_str().unwrap().to_string(),
                text: line["text"].as_str().unwrap().to_string(),
                offset_ms: line["atMs"].as_i64().unwrap(),
                chat: line.get("source").and_then(Value::as_str) == Some("chat"),
            })
            .collect()
    }

    fn template_of(value: &Value) -> NotesTemplate {
        NotesTemplate {
            name: value["name"].as_str().unwrap().to_string(),
            context: value["context"].as_str().unwrap().to_string(),
            sections: serde_json::from_value(value["sections"].clone()).unwrap(),
            thermometer: value["thermometer"].as_bool().unwrap(),
            ..NotesTemplate::default()
        }
    }

    fn recipe(rules: Vec<String>, glossary: Vec<GlossaryEntry>) -> Recipe {
        Recipe {
            model: "anthropic/claude-sonnet-5.5".to_string(),
            max_output_tokens: 16_000,
            system: "system".to_string(),
            thermometer_rules: rules,
            schemas: RecipeSchemas { notes: json!({ "type": "object" }), notes_with_thermometer: json!({ "type": "object", "properties": { "thermometer": {} } }) },
            limits: RecipeLimits { transcript_chars: 480_000, title_chars: 200, suggested_title_chars: 80, prints: 20 },
            generic_titles: vec!["".to_string(), "Reunião".to_string(), "Sem título".to_string(), "Reunião no Meet".to_string()],
            templates: Vec::new(),
            glossary,
        }
    }

    #[test]
    fn the_prompt_matches_the_server_prompt_for_every_fixture_case() {
        let fixture = fixture();
        let rules: Vec<String> = serde_json::from_value(fixture["thermometerRules"].clone()).unwrap();
        for case in fixture["cases"].as_array().unwrap() {
            let given = &case["input"];
            let glossary: Vec<GlossaryEntry> = given.get("glossary").map(|value| serde_json::from_value(value.clone()).unwrap()).unwrap_or_default();
            let prints = given
                .get("prints")
                .and_then(Value::as_array)
                .map(|prints| {
                    prints
                        .iter()
                        .map(|print| PrintShot {
                            label: print["label"].as_str().unwrap().to_string(),
                            offset_ms: print["atMs"].as_i64().unwrap(),
                            app: print.get("app").and_then(Value::as_str).map(str::to_string),
                            window: print.get("window").and_then(Value::as_str).map(str::to_string),
                            ..PrintShot::default()
                        })
                        .collect()
                })
                .unwrap_or_default();
            let input = NotesInput {
                title: given["title"].as_str().unwrap().to_string(),
                my_notes: given["myNotes"].as_str().unwrap().to_string(),
                owner_name: given.get("ownerName").and_then(Value::as_str).map(str::to_string),
                transcript: lines_of(&given["transcript"]),
                prints,
                ..NotesInput::default()
            };
            let prompt = build_prompt(&input, &template_of(&given["template"]), &recipe(rules.clone(), glossary));
            assert_eq!(prompt, case["prompt"].as_str().unwrap(), "case {}", case["name"]);
        }
    }

    #[test]
    fn a_long_transcript_loses_its_middle_like_on_the_server() {
        let truncation = &fixture()["truncation"];
        let text = format_transcript(&lines_of(&truncation["transcript"]), truncation["maxChars"].as_u64().unwrap() as usize);
        assert_eq!(text, truncation["text"].as_str().unwrap());
    }

    #[test]
    fn minutes_round_like_the_server() {
        assert_eq!(minute_offset(4_400), "00:04");
        assert_eq!(minute_offset(65_500), "01:06");
        assert_eq!(minute_offset(-3_000), "00:00");
        assert_eq!(minute_offset(6_000_000), "100:00");
    }

    #[test]
    fn task_ids_match_the_server_so_done_marks_keep_working() {
        assert_eq!(task_id_of("Mandar a proposta até sexta"), "70b3816c278c9587");
        assert_eq!(task_id_of("  Revisar   o CONTRATO 🐝 "), "eaa7d34a8c1960f9");
    }

    fn templates() -> Vec<NotesTemplate> {
        let make = |id: &str, keywords: &[&str], personal: bool, team: bool, is_default: bool, builtin: bool| NotesTemplate {
            id: id.to_string(),
            name: id.to_string(),
            title_keywords: keywords.iter().map(|keyword| keyword.to_string()).collect(),
            personal,
            team,
            is_default,
            builtin,
            ..NotesTemplate::default()
        };
        vec![
            make("geral", &[], false, false, false, true),
            make("time-daily", &["daily"], false, true, false, false),
            make("minha-daily", &["Daily"], true, false, false, false),
            make("reuniao-escola", &["reunião com escola"], false, true, true, false),
        ]
    }

    #[test]
    fn the_template_is_picked_like_on_the_server() {
        let templates = templates();
        assert_eq!(pick_template(&templates, Some("geral"), "Daily do produto").unwrap().id, "geral");
        assert_eq!(pick_template(&templates, Some("sumiu"), "Daily do produto").unwrap().id, "minha-daily");
        assert_eq!(pick_template(&templates, None, "REUNIAO COM ESCOLA Bela Vista").unwrap().id, "reuniao-escola");
        assert_eq!(pick_template(&templates, None, "Conversa solta").unwrap().id, "reuniao-escola");
        assert_eq!(pick_template(&templates[..1], None, "Conversa solta").unwrap().id, "geral");
        assert!(pick_template(&[], None, "Conversa").is_none());
    }

    fn notes_template(thermometer: bool) -> NotesTemplate {
        NotesTemplate {
            id: "t1".to_string(),
            name: "Geral".to_string(),
            sections: vec![
                TemplateSection { title: "Decisões".to_string(), instruction: String::new() },
                TemplateSection { title: "Próximos passos".to_string(), instruction: String::new() },
            ],
            thermometer,
            ..NotesTemplate::default()
        }
    }

    #[test]
    fn the_model_answer_becomes_the_same_notes_as_on_the_server() {
        let raw = json!({
            "title": "  “Escopo do trimestre.” ",
            "summary": "  Fechamos   o escopo. ",
            "sections": [
                { "title": "decisoes", "items": [{ "text": "- **Lia** fecha o escopo", "fromMyNotes": true }, { "text": "  " }, "Prazo curto", { "text": "Sem marca", "mine": "true" }] },
                { "title": "Próximos passos!", "items": [{ "text": "Rui revisa", "fromMyNotes": null, "mine": true }] },
                { "title": "Inventada", "items": [{ "text": "fora do modelo" }] }
            ],
            "tasks": [
                { "text": "Mandar a proposta até sexta", "owner": "  Lia   Moreira ", "explicit": true, "mine": true },
                { "text": "mandar a proposta até sexta", "owner": "Rui", "explicit": false },
                { "text": "Revisar o contrato", "owner": "", "explicit": "false", "mine": false }
            ],
            "thermometer": { "level": "risk" }
        });
        let (notes, tasks) = parse_generated_notes(&raw, &notes_template(false), "anthropic/claude-sonnet-5.5").unwrap();
        assert_eq!(notes.summary, "Fechamos o escopo.");
        assert_eq!(notes.sections[0].items, vec![
            GeneratedItem { text: "**Lia** fecha o escopo".to_string(), mine: true },
            GeneratedItem { text: "Prazo curto".to_string(), mine: false },
            GeneratedItem { text: "Sem marca".to_string(), mine: true },
        ]);
        assert_eq!(notes.sections[1].items, vec![GeneratedItem { text: "Rui revisa".to_string(), mine: true }]);
        assert!(notes.thermometer.is_none());
        assert_eq!(tasks.len(), 2);
        assert_eq!(tasks[0], GeneratedTask { id: "70b3816c278c9587".to_string(), text: "Mandar a proposta até sexta".to_string(), owner: "Lia Moreira".to_string(), kind: "explicit".to_string(), mine: true });
        assert_eq!(tasks[1].kind, "inferred");
        let stored = serde_json::to_value(&notes).unwrap();
        assert_eq!(stored["templateName"], "Geral");
        assert!(stored.get("thermometer").is_none());
        assert_eq!(suggested_title(&raw, &recipe(Vec::new(), Vec::new())).as_deref(), Some("Escopo do trimestre"));
    }

    #[test]
    fn the_thermometer_is_kept_only_when_the_template_asks() {
        let raw = json!({
            "summary": "Cliente irritado.",
            "sections": [],
            "thermometer": { "level": "attention", "reason": " Pediu desconto. ", "signals": [
                { "kind": "complaint", "text": "A escola reclamou do prazo" },
                { "kind": "complaint", "text": "a escola reclamou do prazo" },
                { "kind": "vibe", "text": "ignorado" },
                { "kind": "good", "text": "" }
            ] }
        });
        let (notes, _) = parse_generated_notes(&raw, &notes_template(true), "m").unwrap();
        let thermometer = notes.thermometer.unwrap();
        assert_eq!(thermometer.level, "attention");
        assert_eq!(thermometer.reason, "Pediu desconto.");
        assert_eq!(thermometer.signals, vec![ThermometerSignal { kind: "complaint".to_string(), text: "A escola reclamou do prazo".to_string() }]);
        assert!(parse_thermometer(Some(&json!({ "level": "hot" }))).is_none());
    }

    #[test]
    fn a_text_answer_with_fences_still_parses_and_an_empty_one_fails() {
        let raw = Value::String("```json\n{\"summary\": \"Curta.\", \"sections\": []}\n```".to_string());
        assert_eq!(parse_generated_notes(&raw, &notes_template(false), "m").unwrap().0.summary, "Curta.");
        assert!(parse_generated_notes(&json!({ "summary": " ", "sections": [], "tasks": [] }), &notes_template(false), "m").is_err());
        assert!(parse_generated_notes(&Value::String("sem json".to_string()), &notes_template(false), "m").is_err());
    }

    #[test]
    fn generic_suggestions_are_dropped_and_only_generic_titles_are_replaced() {
        let recipe = recipe(Vec::new(), Vec::new());
        assert_eq!(suggested_title(&json!({ "title": "Reunião" }), &recipe), None);
        assert_eq!(suggested_title(&json!({ "title": "x".repeat(81) }), &recipe), None);
        let untitled = NotesInput { title: "Reunião no Meet".to_string(), ..NotesInput::default() };
        assert_eq!(choose_title(&untitled, Some("Escopo".to_string()), &recipe), ("Escopo".to_string(), true));
        let named = NotesInput { title: "Daily".to_string(), ..NotesInput::default() };
        assert_eq!(choose_title(&named, Some("Escopo".to_string()), &recipe), ("Daily".to_string(), false));
    }

    #[test]
    fn the_request_forces_the_json_tool_and_carries_the_prints() {
        let recipe = recipe(Vec::new(), Vec::new());
        let prints = vec![PrintShot { label: "P1".to_string(), mime: "image/png".to_string(), data: vec![1, 2, 3], ..PrintShot::default() }];
        let body = model_body(&recipe, "anthropic/claude-sonnet-5.5", "prompt", &prints, true);
        assert_eq!(body["tool_choice"], json!({ "type": "tool", "name": "json" }));
        assert_eq!(body["tools"][0]["input_schema"], recipe.schemas.notes_with_thermometer);
        assert_eq!(body["messages"][0]["content"][1], json!({ "type": "text", "text": "Print P1:" }));
        assert_eq!(body["messages"][0]["content"][2]["source"]["data"], "AQID");
        assert_eq!(body["system"], "system");
    }

    #[test]
    fn the_summary_opens_only_with_the_summary_key_of_that_meeting() {
        let key = SymmetricKey::generate();
        let summary = Summary {
            notes: GeneratedNotes { summary: "Curta.".to_string(), template_name: "Geral".to_string(), model: "m".to_string(), ..GeneratedNotes::default() },
            tasks: vec![GeneratedTask { id: "a".to_string(), text: "Fazer".to_string(), owner: String::new(), kind: "inferred".to_string(), mine: false }],
            title: "Escopo".to_string(),
            ..Summary::default()
        };
        let fields = seal_summary(&key, "ABC-1", &summary, &[Participant { name: "Lia".to_string(), email: Some("lia@exemplo.com".to_string()) }]).unwrap();
        assert_eq!(fields.keys().copied().collect::<Vec<_>>(), vec!["participants", "summary", "tasks", "title"]);
        let cipher = ContentCipher::new(&key);
        assert_eq!(cipher.open_text(SealContext::new("abc-1", "title"), &fields["title"]).unwrap(), "Escopo");
        let notes: GeneratedNotes = serde_json::from_str(&cipher.open_text(SealContext::new("abc-1", "summary"), &fields["summary"]).unwrap()).unwrap();
        assert_eq!(notes, summary.notes);
        assert!(cipher.open_text(SealContext::new("abc-1", "tasks"), &fields["summary"]).is_err());
        assert!(fields.values().all(|value| !value.contains("Escopo") && !value.contains("Curta")));
        assert!(!seal_summary(&key, "m", &summary, &[]).unwrap().contains_key("participants"));
    }

    #[test]
    fn a_finished_sealed_recording_becomes_the_prompt_input_with_names_and_offsets() {
        let finished = Finished {
            meeting_id: "ABC-2".to_string(),
            title: "Planejamento".to_string(),
            keys: aveia_e2e::MeetingKeys::generate(),
            started_at: 0,
            speakers: BTreeMap::from([(0, "Hugo".to_string())]),
            lines: vec![
                crate::sealed_recording::BlockLine { speaker: 0, text: "Bom dia".to_string(), start_ms: 1_000, end_ms: 2_000 },
                crate::sealed_recording::BlockLine { speaker: 3, text: "Oi".to_string(), start_ms: 65_000, end_ms: 66_000 },
            ],
            prints: vec![PrintShot { label: "P1".to_string(), offset_ms: 30_000, mime: "image/png".to_string(), data: vec![1, 2, 3], ..PrintShot::default() }],
            merged_into: None,
            prior_notes: String::new(),
        };
        let owner = Participant { name: "Hugo".to_string(), email: Some("hugo@exemplo.com".to_string()) };
        let expected_prints = finished.prints.clone();
        let input = finished_input(finished.clone(), "ver o piloto", Some(owner.clone()));
        assert_eq!(input.meeting_id, "ABC-2");
        assert_eq!(input.title, "Planejamento");
        assert_eq!(input.my_notes, "ver o piloto");
        assert_eq!(input.owner_name.as_deref(), Some("Hugo"));
        assert_eq!(input.participants, vec![owner]);
        assert_eq!(input.transcript[0], PromptLine { speaker: "Hugo".to_string(), text: "Bom dia".to_string(), offset_ms: 1_000, chat: false });
        assert_eq!(input.transcript[1].speaker, "Pessoa 4");
        assert_eq!(input.transcript[1].offset_ms, 65_000);
        assert_eq!(input.prints, expected_prints);
        assert!(finished_input(finished, "", None).participants.is_empty());
    }

    #[test]
    fn a_sealed_recording_shows_the_transcription_and_then_the_note_step() {
        let states = |current: &str| sealed_progress(current).into_iter().map(|step| (step.step, step.state)).collect::<Vec<_>>();
        assert_eq!(states("transcribe"), vec![("transcribe".to_string(), "now".to_string()), ("write-note".to_string(), "next".to_string())]);
        assert_eq!(states("write-note"), vec![("transcribe".to_string(), "done".to_string()), ("write-note".to_string(), "now".to_string())]);
        assert_eq!(states("transcribe-shared"), vec![("transcribe-shared".to_string(), "now".to_string()), ("write-note".to_string(), "next".to_string())]);
        assert_eq!(states("transcribe-retry"), vec![("transcribe-retry".to_string(), "now".to_string()), ("write-note".to_string(), "next".to_string())]);
    }

    #[test]
    fn personal_notes_open_only_with_the_owner_key() {
        let keys = aveia_e2e::MeetingKeys::generate();
        let sealed = seal_owner_notes(keys.key(KeyKind::Owner), "ABC-3", "ver o piloto").unwrap().unwrap();
        assert!(!sealed.contains("piloto"));
        assert_eq!(ContentCipher::new(keys.key(KeyKind::Owner)).open_text(SealContext::new("abc-3", "ownerNotes"), &sealed).unwrap(), "ver o piloto");
        assert!(ContentCipher::new(keys.key(KeyKind::Summary)).open_text(SealContext::new("abc-3", "ownerNotes"), &sealed).is_err());
        assert!(seal_owner_notes(keys.key(KeyKind::Owner), "ABC-3", "  ").unwrap().is_none());
    }

    struct Gateway {
        base: String,
        seen: Arc<Mutex<Vec<(String, String)>>>,
    }

    fn gateway(answers: Vec<(u16, String)>) -> Gateway {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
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
                let text = String::from_utf8_lossy(&request).to_string();
                let authorization = text.lines().find_map(|line| line.strip_prefix("authorization: ").map(str::to_string)).unwrap_or_default();
                log.lock().unwrap().push((text.lines().next().unwrap_or_default().to_string(), authorization));
                let reply = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                stream.write_all(reply.as_bytes()).unwrap();
            }
        });
        Gateway { base, seen }
    }

    fn key(secret: &str) -> ModelKey {
        ModelKey { api_key: Zeroizing::new(secret.to_string()) }
    }

    #[tokio::test]
    async fn the_gateway_answer_comes_from_the_forced_tool() {
        let tool = json!({ "content": [{ "type": "text", "text": "ok" }, { "type": "tool_use", "name": "json", "input": { "summary": "Curta." } }] }).to_string();
        let gateway = gateway(vec![(200, tool)]);
        let output = generate(&model_http().unwrap(), &gateway.base, key("first"), json!({}), || async { Ok(key("second")) }).await.unwrap();
        assert_eq!(output, json!({ "summary": "Curta." }));
        let seen = gateway.seen.lock().unwrap().clone();
        assert_eq!(seen, vec![("POST /v1/messages HTTP/1.1".to_string(), "Bearer first".to_string())]);
    }

    #[tokio::test]
    async fn a_refused_key_is_renewed_once_and_a_busy_gateway_is_retried() {
        let done = json!({ "content": [{ "type": "tool_use", "input": { "summary": "Ok." } }] }).to_string();
        let gateway = gateway(vec![(401, "{}".to_string()), (529, "{}".to_string()), (200, done)]);
        let renewals = Arc::new(Mutex::new(0));
        let counter = renewals.clone();
        let output = generate(&model_http().unwrap(), &gateway.base, key("old"), json!({}), move || {
            *counter.lock().unwrap() += 1;
            async { Ok(key("new")) }
        })
        .await
        .unwrap();
        assert_eq!(output["summary"], "Ok.");
        assert_eq!(*renewals.lock().unwrap(), 1);
        let keys: Vec<String> = gateway.seen.lock().unwrap().iter().map(|(_, authorization)| authorization.clone()).collect();
        assert_eq!(keys, vec!["Bearer old", "Bearer new", "Bearer new"]);
    }

    #[tokio::test]
    async fn a_spent_budget_stops_without_retrying() {
        let gateway = gateway(vec![(402, "{}".to_string())]);
        let error = generate(&model_http().unwrap(), &gateway.base, key("k"), json!({}), || async { Ok(key("other")) }).await.unwrap_err();
        assert!(error.to_string().contains("limite de gasto"));
        assert_eq!(gateway.seen.lock().unwrap().len(), 1);
    }

    #[test]
    fn only_anthropic_models_through_the_gateway_are_used() {
        assert!(checked_model("anthropic/claude-sonnet-5.5").is_ok());
        assert!(checked_model("openai/gpt-6").is_err());
        assert!(checked_model("anthropic/x y").is_err());
    }
}
