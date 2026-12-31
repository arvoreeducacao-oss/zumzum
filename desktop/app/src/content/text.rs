use aveia_core::library::{Generated, LiveLine, Task, Thermometer};
use aveia_core::held_capture::HeldReason;
use chrono::{DateTime, Datelike, Local};

const WEEKDAYS: [&str; 7] = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"];
pub(super) const MONTHS: [&str; 12] = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const THERMOMETER_GROUPS: [(&str, &str); 3] = [("risk", "Pode virar problema"), ("complaint", "Reclamações"), ("good", "Sinais bons")];

fn local(iso: &str) -> Option<DateTime<Local>> {
    DateTime::parse_from_rfc3339(iso).ok().map(|moment| moment.with_timezone(&Local))
}

pub fn day_label(iso: &str, now: DateTime<Local>) -> String {
    let Some(moment) = local(iso) else { return String::new() };
    let body = format!("{} {} de {}", WEEKDAYS[moment.weekday().num_days_from_monday() as usize], moment.day(), MONTHS[moment.month0() as usize]);
    match now.date_naive().signed_duration_since(moment.date_naive()).num_days() {
        0 => format!("Hoje, {body}"),
        1 => format!("Ontem, {body}"),
        _ => {
            let mut chars = body.chars();
            chars.next().map(|first| first.to_uppercase().chain(chars).collect()).unwrap_or_default()
        }
    }
}

pub fn day_month_of(iso: &str) -> String {
    local(iso).map(|moment| format!("{} de {}", moment.day(), MONTHS[moment.month0() as usize])).unwrap_or_default()
}

pub fn day_month_time_of(iso: &str) -> String {
    local(iso).map(|moment| format!("{} de {}, às {}", moment.day(), MONTHS[moment.month0() as usize], moment.format("%H:%M"))).unwrap_or_default()
}

pub fn clock_of(iso: &str) -> String {
    local(iso).map(|moment| moment.format("%H:%M").to_string()).unwrap_or_default()
}

pub fn headers<T>(items: &[T], key: impl Fn(&T) -> String, label: impl Fn(&T) -> String) -> Vec<String> {
    let mut previous: Option<String> = None;
    items
        .iter()
        .map(|item| {
            let current = key(item);
            let header = if previous.as_deref() == Some(current.as_str()) { String::new() } else { label(item) };
            previous = Some(current);
            header
        })
        .collect()
}

pub fn fold(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            other => other,
        })
        .collect::<String>()
        .trim()
        .to_string()
}

pub fn addressed_to(text: &str, first_name: &str) -> bool {
    if first_name.trim().is_empty() {
        return false;
    }
    let Some(rest) = text.trim_start().strip_prefix("**") else { return false };
    let Some(end) = rest.find("**") else { return false };
    fold(&rest[..end]) == fold(first_name)
}

pub fn first_name(name: &str) -> String {
    name.split_whitespace().next().unwrap_or_default().to_string()
}

pub fn plain_inline(text: &str) -> String {
    text.replace(['*', '`'], "")
}

pub fn styled(text: &str) -> slint::StyledText {
    slint::StyledText::from_markdown(text).unwrap_or_else(|_| slint::StyledText::from_plain_text(text))
}

pub const SUMMARY_ARRIVES_ALONE: &str = "A nota aparece aqui sozinha quando ficar pronta.";
pub const TRANSCRIPT_ARRIVES_ALONE: &str = "A transcrição aparece aqui sozinha quando ficar pronta.";

pub fn summary_now(step: &str) -> (&'static str, &'static str) {
    match step {
        "receive-audio" => ("Recebendo o áudio do app", "Deixe o app aberto até terminar"),
        "wait-call" => ("Esperando a chamada acabar", "Outra pessoa da empresa ainda está nesta chamada"),
        "transcribe" => ("Transcrevendo a reunião", "O áudio vira texto, com as vozes separadas"),
        "transcribe-retry" => ("A transcrição ainda não saiu", "O áudio está guardado neste computador. Deixe o app aberto"),
        "transcribe-shared" => ("Transcrevendo a chamada", "Outra pessoa da chamada já está transcrevendo, e o mesmo texto serve para a sua nota"),
        "name-speakers" => ("Identificando quem falou", "Cada voz ganha o nome de quem falou"),
        _ => ("Escrevendo a nota", "Resumo, decisões e tarefas a partir do que foi dito"),
    }
}

pub fn retry_detail(reason: Option<&HeldReason>, next_at: i64, now: DateTime<Local>) -> String {
    let cause = match reason {
        Some(HeldReason::Connection) => "A conexão com a internet falhou.".to_string(),
        Some(HeldReason::Service) => "O serviço de transcrição não respondeu.".to_string(),
        Some(HeldReason::SignedOut) => "Sua conta saiu deste computador. Entre de novo no app.".to_string(),
        Some(HeldReason::Said(message)) if !message.trim().is_empty() => sentence(message),
        _ => "A última tentativa falhou.".to_string(),
    };
    let next = DateTime::from_timestamp(next_at, 0).map(|moment| moment.with_timezone(&Local)).filter(|moment| *moment > now);
    let when = match next {
        Some(moment) => format!("Nova tentativa às {}, com o app aberto.", moment.format("%H:%M")),
        None => "Nova tentativa em instantes, com o app aberto.".to_string(),
    };
    format!("{cause} O áudio está guardado neste computador. {when}")
}

fn sentence(text: &str) -> String {
    let text = text.trim();
    if text.ends_with(['.', '!', '?']) {
        text.to_string()
    } else {
        format!("{text}.")
    }
}

pub fn summary_step_label(step: &str) -> &'static str {
    match step {
        "receive-audio" => "Áudio do app",
        "wait-call" => "Fim da chamada",
        "transcribe" | "transcribe-shared" | "transcribe-retry" => "Transcrição",
        "name-speakers" => "Quem falou",
        _ => "Nota",
    }
}

pub fn thermometer_label(level: &str) -> &'static str {
    match level {
        "calm" => "Tranquila",
        "attention" => "Pede atenção",
        "risk" => "Risco",
        _ => "",
    }
}

pub fn thermometer_groups(thermometer: &Thermometer) -> Vec<(&'static str, Vec<String>)> {
    THERMOMETER_GROUPS
        .iter()
        .map(|(kind, title)| (*title, thermometer.signals.iter().filter(|signal| signal.kind == *kind && !signal.text.is_empty()).map(|signal| signal.text.clone()).collect::<Vec<_>>()))
        .filter(|(_, items)| !items.is_empty())
        .collect()
}

pub fn thermometer_lines(thermometer: &Thermometer) -> Vec<String> {
    let label = thermometer_label(&thermometer.level);
    if label.is_empty() {
        return Vec::new();
    }
    let mut lines = vec![format!("## Termômetro: {label}")];
    if !thermometer.reason.is_empty() {
        lines.push(String::new());
        lines.push(thermometer.reason.clone());
    }
    for (title, items) in thermometer_groups(thermometer) {
        lines.push(String::new());
        lines.push(format!("### {title}"));
        lines.extend(items.into_iter().map(|item| format!("- {item}")));
    }
    lines
}

pub fn notes_plain_text(title: &str, generated: &Generated, tasks: &[Task]) -> String {
    let mut lines: Vec<String> = vec![format!("# {title}"), String::new()];
    if !generated.summary.is_empty() {
        lines.push(generated.summary.clone());
        lines.push(String::new());
    }
    if let Some(thermometer) = &generated.thermometer {
        let block = thermometer_lines(thermometer);
        if !block.is_empty() {
            lines.extend(block);
            lines.push(String::new());
        }
    }
    for section in generated.sections.iter().filter(|section| !section.items.is_empty()) {
        lines.push(format!("## {}", section.title));
        lines.extend(section.items.iter().map(|item| format!("- {}", super::note::without_print_refs(&item.text))));
        lines.push(String::new());
    }
    if !tasks.is_empty() {
        lines.push("## Tarefas".to_string());
        for task in tasks {
            let owner = task.owner.as_deref().filter(|owner| !owner.is_empty()).map(|owner| format!(" ({owner})")).unwrap_or_default();
            let kind = if task.kind == "inferred" { " · inferida" } else { "" };
            lines.push(format!("- [ ] {}{owner}{kind}", task.text));
        }
    }
    lines.join("\n").trim().to_string()
}

pub fn speaker_label(line: &LiveLine) -> String {
    let speaker = if line.speaker.is_empty() { "Pessoa não identificada" } else { &line.speaker };
    if line.source.as_deref() == Some("chat") { format!("{speaker} no chat") } else { speaker.to_string() }
}

pub fn transcript_plain_text(title: &str, lines: &[LiveLine]) -> String {
    let mut blocks = vec![format!("# {}", if title.is_empty() { "Sem título" } else { title })];
    blocks.extend(lines.iter().map(|line| format!("{} ({})\n{}", speaker_label(line), clock_of(&line.at), line.text)));
    blocks.join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn days_read_like_the_site() {
        let now = Local.with_ymd_and_hms(2026, 10, 22, 18, 0, 0).unwrap();
        let at = |d: u32| Local.with_ymd_and_hms(2026, 10, d, 9, 0, 0).unwrap().to_rfc3339();
        assert_eq!(day_label(&at(22), now), "Hoje, quinta 22 de outubro");
        assert_eq!(day_label(&at(21), now), "Ontem, quarta 21 de outubro");
        assert_eq!(day_label(&at(19), now), "Segunda 19 de outubro");
        assert_eq!(day_label("lixo", now), "");
    }

    #[test]
    fn a_pending_transcription_says_why_and_when_it_tries_again() {
        let now = Local.with_ymd_and_hms(2026, 12, 22, 11, 0, 0).unwrap();
        let later = Local.with_ymd_and_hms(2026, 12, 22, 11, 32, 0).unwrap().timestamp();
        assert_eq!(retry_detail(Some(&HeldReason::Connection), later, now), "A conexão com a internet falhou. O áudio está guardado neste computador. Nova tentativa às 11:32, com o app aberto.");
        assert!(retry_detail(Some(&HeldReason::Said("Escolha a ElevenLabs".into())), later, now).starts_with("Escolha a ElevenLabs. O áudio"));
        assert!(retry_detail(Some(&HeldReason::Said(" ".into())), later, now).starts_with("A última tentativa falhou."));
        assert!(retry_detail(None, 0, now).ends_with("Nova tentativa em instantes, com o app aberto."));
    }

    #[test]
    fn day_headers_appear_once_per_day() {
        let found = headers(&["a", "a", "b", "a"], |item| item.to_string(), |item| item.to_uppercase());
        assert_eq!(found, vec!["A", "", "B", "A"]);
    }

    #[test]
    fn an_item_that_starts_with_the_viewer_name_is_for_the_viewer() {
        assert!(addressed_to("**Lúcia** manda o contrato", "lucia"));
        assert!(!addressed_to("**Rui** manda o contrato", "Lúcia"));
        assert!(!addressed_to("Lúcia manda", "Lúcia"));
        assert!(!addressed_to("**Lúcia** manda", ""));
    }

    #[test]
    fn notes_become_plain_text_like_the_site() {
        let generated: Generated = serde_json::from_str(r#"{"summary":"Curto.","sections":[{"title":"Decisões","items":[{"text":"seguir","mine":true}]},{"title":"Vazia","items":[]}]}"#).unwrap();
        let tasks: Vec<Task> = serde_json::from_str(r#"[{"id":"k","text":"Mandar","owner":"Lia","kind":"inferred"}]"#).unwrap();
        assert_eq!(notes_plain_text("Daily", &generated, &tasks), "# Daily\n\nCurto.\n\n## Decisões\n- seguir\n\n## Tarefas\n- [ ] Mandar (Lia) · inferida");
    }

    #[test]
    fn the_thermometer_goes_into_the_plain_text_like_the_site() {
        let generated: Generated = serde_json::from_str(r#"{"summary":"Curto.","sections":[{"title":"Combinados","items":[{"text":"Lia confere","mine":false}]}],"thermometer":{"level":"risk","reason":"Pedro pode sair.","signals":[{"kind":"good","text":"Pedro elogiou."},{"kind":"risk","text":"Pedro disse que sai."},{"kind":"outro","text":"Some."}]}}"#).unwrap();
        assert_eq!(
            notes_plain_text("Parceria", &generated, &[]),
            "# Parceria\n\nCurto.\n\n## Termômetro: Risco\n\nPedro pode sair.\n\n### Pode virar problema\n- Pedro disse que sai.\n\n### Sinais bons\n- Pedro elogiou.\n\n## Combinados\n- Lia confere"
        );
        let unknown: Generated = serde_json::from_str(r#"{"summary":"Curto.","thermometer":{"level":"quente"}}"#).unwrap();
        assert_eq!(notes_plain_text("Parceria", &unknown, &[]), "# Parceria\n\nCurto.");
        let old: Generated = serde_json::from_str(r#"{"summary":"Curto."}"#).unwrap();
        assert!(old.thermometer.is_none());
    }

    #[test]
    fn chat_messages_carry_the_author_and_the_chat_mark() {
        let lines: Vec<LiveLine> = serde_json::from_str(r#"[{"key":"a","at":"2026-03-02T13:00:05Z","source":"tab","speaker":"Lia","text":"Bom dia"},{"key":"chat-1","at":"2026-03-02T13:00:09Z","source":"chat","speaker":"Caio","text":"Mandei o link"}]"#).unwrap();
        assert_eq!(speaker_label(&lines[0]), "Lia");
        assert_eq!(speaker_label(&lines[1]), "Caio no chat");
        assert!(transcript_plain_text("Daily", &lines).contains("Caio no chat ("));
    }
}
