use super::text::MONTHS;
use super::{client, current, shared, spawn, with_pages, Pages};
use crate::{AiKeySettings as AiKeyState, MainWindow};
use aveia_core::library::AiKeyStatus;
use chrono::{DateTime, Datelike, Local, TimeZone, Timelike};
use slint::{ComponentHandle, SharedString};
use std::cell::RefCell;
use std::fmt::Display;

#[derive(Default)]
pub struct AiKeyPage {
    data: RefCell<Option<AiKeyStatus>>,
    generation: RefCell<u64>,
}

fn local_parts<Tz: TimeZone>(iso: &str, zone: &Tz) -> Option<(u32, &'static str, u32, u32)>
where
    Tz::Offset: Display,
{
    let moment = DateTime::parse_from_rfc3339(iso).ok()?.with_timezone(zone);
    Some((moment.day(), MONTHS[moment.month0() as usize], moment.hour(), moment.minute()))
}

pub fn day_month<Tz: TimeZone>(iso: &str, zone: &Tz) -> String
where
    Tz::Offset: Display,
{
    local_parts(iso, zone).map(|(day, month, _, _)| format!("{day} de {month}")).unwrap_or_else(|| "—".to_string())
}

pub fn day_month_time<Tz: TimeZone>(iso: &str, zone: &Tz) -> String
where
    Tz::Offset: Display,
{
    local_parts(iso, zone).map(|(day, month, hour, minute)| format!("{day} de {month}, às {hour:02}:{minute:02}")).unwrap_or_default()
}

pub fn status_chip(status: &AiKeyStatus) -> (&'static str, &'static str) {
    if !status.available {
        return ("Indisponível", "");
    }
    match status.state.as_str() {
        "ok" => ("Usando a sua chave", "g"),
        "failed" => ("Sua chave falhou", "w"),
        _ => ("Falta configurar", "w"),
    }
}

pub fn needs_attention(status: &AiKeyStatus) -> bool {
    status.available && status.state != "ok"
}

pub fn detail<Tz: TimeZone>(status: &AiKeyStatus, zone: &Tz) -> String
where
    Tz::Offset: Display,
{
    let suffix = status.suffix.as_deref().unwrap_or_default();
    let saved = status.saved_at.as_deref().map(|iso| day_month(iso, zone)).unwrap_or_else(|| "—".to_string());
    let used = match status.last_used_at.as_deref() {
        Some(iso) => format!(" A última nota usou essa chave em {}.", day_month_time(iso, zone)),
        None => " Ela vai ser usada na próxima nota.".to_string(),
    };
    format!("Chave terminada em {suffix}, salva em {saved}.{used}")
}

pub fn failed_title<Tz: TimeZone>(status: &AiKeyStatus, zone: &Tz) -> String
where
    Tz::Offset: Display,
{
    match status.failed_at.as_deref() {
        Some(iso) => format!("Sua chave parou de funcionar em {}", day_month_time(iso, zone)),
        None => "Sua chave parou de funcionar".to_string(),
    }
}

pub fn failed_text(status: &AiKeyStatus) -> String {
    let lost = "Nenhuma nota se perdeu.";
    let since = match status.failed_notes {
        0 => lost.to_string(),
        1 => format!("Desde então, 1 nota saiu sem a sua chave. {lost}"),
        count => format!("Desde então, {count} notas saíram sem a sua chave. {lost}"),
    };
    match status.failure.as_ref() {
        Some(failure) => format!("{} {since}", failure.text),
        None => since,
    }
}

pub fn fix_hint(status: &AiKeyStatus) -> String {
    let saved = format!("A chave salva termina em {}.", status.suffix.as_deref().unwrap_or_default());
    match status.failure.as_ref().map(|failure| failure.code.as_str()) {
        Some("invalid") | Some("workspace") => format!("{saved} Crie uma chave nova no console e cole aqui."),
        Some("credits") => format!("{saved} Com créditos na conta da Anthropic, ela volta a funcionar sozinha na próxima nota."),
        _ => format!("{saved} O ZumZum tenta de novo com ela na próxima nota."),
    }
}

fn render(state: &AiKeyState, status: &AiKeyStatus) {
    let (label, tone) = status_chip(status);
    state.set_available(status.available);
    state.set_state(shared(&status.state));
    state.set_status_label(shared(label));
    state.set_status_tone(shared(tone));
    state.set_needs_attention(needs_attention(status));
    state.set_detail(shared(detail(status, &Local)));
    state.set_failed_title(shared(failed_title(status, &Local)));
    state.set_failed_text(shared(failed_text(status)));
    state.set_fix_hint(shared(fix_hint(status)));
    state.set_show_notice(status.show_notice);
    state.set_loaded(true);
}

fn applied(pages: &Pages, state: &AiKeyState, status: AiKeyStatus) {
    render(state, &status);
    pages.ai_key.data.replace(Some(status));
    state.set_replacing(false);
    state.set_key_input(SharedString::new());
    state.set_error(SharedString::new());
}

pub fn load(pages: &Pages, window: &MainWindow) {
    let state = window.global::<AiKeyState>();
    let generation = {
        let mut generation = pages.ai_key.generation.borrow_mut();
        *generation += 1;
        *generation
    };
    state.set_loading(true);
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.ai_key().await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if *pages.ai_key.generation.borrow() != generation {
                return;
            }
            let state = window.global::<AiKeyState>();
            state.set_loading(false);
            match outcome {
                Ok(status) => {
                    state.set_load_error(SharedString::new());
                    render(&state, &status);
                    pages.ai_key.data.replace(Some(status));
                }
                Err(error) if pages.ai_key.data.borrow().is_none() => state.set_load_error(shared(error)),
                Err(error) => log::warn!("ai key: {error}"),
            }
        });
    });
}

pub fn settings_closed(_pages: &Pages, window: &MainWindow) {
    let state = window.global::<AiKeyState>();
    state.set_replacing(false);
    state.set_key_input(SharedString::new());
    state.set_error(SharedString::new());
}

fn save() {
    let Some((_, window)) = current() else { return };
    let state = window.global::<AiKeyState>();
    let key = state.get_key_input().trim().to_string();
    if state.get_saving() || key.is_empty() {
        return;
    }
    state.set_saving(true);
    state.set_error(SharedString::new());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.save_ai_key(&key).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<AiKeyState>();
            state.set_saving(false);
            match outcome {
                Ok(status) => applied(pages, &state, status),
                Err(error) => state.set_error(shared(error)),
            }
        });
    });
}

fn remove() {
    let Some((_, window)) = current() else { return };
    let state = window.global::<AiKeyState>();
    if state.get_removing() {
        return;
    }
    state.set_removing(true);
    state.set_error(SharedString::new());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.remove_ai_key().await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<AiKeyState>();
            state.set_removing(false);
            match outcome {
                Ok(status) => applied(pages, &state, status),
                Err(error) => state.set_error(shared(error)),
            }
        });
    });
}

fn dismiss_notice() {
    let Some((_, window)) = current() else { return };
    window.global::<AiKeyState>().set_show_notice(false);
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.dismiss_ai_key_notice().await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        if let Err(error) = outcome {
            log::warn!("ai key notice: {error}");
        }
    });
}

fn open_console() {
    let Some((pages, _)) = current() else { return };
    let url = pages.ai_key.data.borrow().as_ref().map(|status| status.console_url.clone()).filter(|url| !url.is_empty());
    if let Some(url) = url {
        (pages.host.open_url)(&url);
    }
}

fn retry() {
    if let Some((pages, window)) = current() {
        load(&pages, &window);
    }
}

pub fn wire(window: &MainWindow) {
    let state = window.global::<AiKeyState>();
    state.on_save(save);
    state.on_remove(remove);
    state.on_open_console(open_console);
    state.on_dismiss_notice(dismiss_notice);
    state.on_retry(retry);
}

#[cfg(test)]
mod tests {
    use super::*;
    use aveia_core::library::AiKeyFailure;
    use chrono::FixedOffset;

    fn failed() -> AiKeyStatus {
        AiKeyStatus {
            available: true,
            state: "failed".to_string(),
            suffix: Some("a9F2".to_string()),
            saved_at: Some("2026-11-28T17:32:00.000Z".to_string()),
            last_used_at: Some("2026-11-30T21:42:00.000Z".to_string()),
            failed_at: Some("2026-12-01T22:10:00.000Z".to_string()),
            failure: Some(AiKeyFailure { code: "credits".to_string(), text: "A Anthropic respondeu que os créditos da sua conta acabaram.".to_string() }),
            failed_notes: 3,
            show_notice: true,
            console_url: "https://console.anthropic.com/settings/keys".to_string(),
        }
    }

    fn sao_paulo() -> FixedOffset {
        FixedOffset::west_opt(3 * 3600).unwrap()
    }

    #[test]
    fn the_key_in_use_says_when_it_was_saved_and_last_used_like_the_site() {
        let status = failed();
        assert_eq!(detail(&status, &sao_paulo()), "Chave terminada em a9F2, salva em 28 de novembro. A última nota usou essa chave em 30 de novembro, às 18:42.");
        let fresh = AiKeyStatus { last_used_at: None, ..failed() };
        assert_eq!(detail(&fresh, &sao_paulo()), "Chave terminada em a9F2, salva em 28 de novembro. Ela vai ser usada na próxima nota.");
    }

    #[test]
    fn a_failed_key_says_when_and_how_many_notes_went_out_without_it() {
        let status = failed();
        assert_eq!(failed_title(&status, &sao_paulo()), "Sua chave parou de funcionar em 1 de dezembro, às 19:10");
        assert_eq!(failed_text(&status), "A Anthropic respondeu que os créditos da sua conta acabaram. Desde então, 3 notas saíram sem a sua chave. Nenhuma nota se perdeu.");
        assert!(failed_text(&AiKeyStatus { failed_notes: 1, ..failed() }).contains("Desde então, 1 nota saiu sem a sua chave."));
        assert_eq!(failed_text(&AiKeyStatus { failed_notes: 0, ..failed() }), "A Anthropic respondeu que os créditos da sua conta acabaram. Nenhuma nota se perdeu.");
    }

    #[test]
    fn the_fix_hint_matches_the_failure() {
        assert_eq!(fix_hint(&failed()), "A chave salva termina em a9F2. Com créditos na conta da Anthropic, ela volta a funcionar sozinha na próxima nota.");
        let invalid = AiKeyStatus { failure: Some(AiKeyFailure { code: "invalid".to_string(), text: String::new() }), ..failed() };
        assert_eq!(fix_hint(&invalid), "A chave salva termina em a9F2. Crie uma chave nova no console e cole aqui.");
        let limited = AiKeyStatus { failure: Some(AiKeyFailure { code: "rate-limit".to_string(), text: String::new() }), ..failed() };
        assert_eq!(fix_hint(&limited), "A chave salva termina em a9F2. O ZumZum tenta de novo com ela na próxima nota.");
        let outside_workspace = AiKeyStatus { failure: Some(AiKeyFailure { code: "workspace".to_string(), text: String::new() }), ..failed() };
        assert_eq!(fix_hint(&outside_workspace), "A chave salva termina em a9F2. Crie uma chave nova no console e cole aqui.");
    }

    #[test]
    fn the_chip_and_the_dot_follow_the_site() {
        assert_eq!(status_chip(&AiKeyStatus { available: false, ..failed() }), ("Indisponível", ""));
        assert_eq!(status_chip(&failed()), ("Sua chave falhou", "w"));
        assert_eq!(status_chip(&AiKeyStatus { state: "ok".to_string(), ..failed() }), ("Usando a sua chave", "g"));
        assert_eq!(status_chip(&AiKeyStatus { state: "missing".to_string(), ..failed() }), ("Falta configurar", "w"));
        assert!(needs_attention(&failed()));
        assert!(!needs_attention(&AiKeyStatus { state: "ok".to_string(), ..failed() }));
        assert!(!needs_attention(&AiKeyStatus { available: false, ..failed() }));
    }

    #[test]
    fn the_status_reads_the_site_json() {
        let status: AiKeyStatus = serde_json::from_str(r#"{"available":true,"state":"ok","suffix":"a9F2","savedAt":"2026-11-28T17:32:00.000Z","lastUsedAt":null,"failedAt":null,"failure":null,"failedNotes":0,"showNotice":false,"consoleUrl":"https://console.anthropic.com/settings/keys"}"#).unwrap();
        assert_eq!(status.state, "ok");
        assert_eq!(status.suffix.as_deref(), Some("a9F2"));
        assert_eq!(status.console_url, "https://console.anthropic.com/settings/keys");
    }
}
