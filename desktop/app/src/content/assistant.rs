use super::{after, client, copy_text, current, shared, spawn, with_pages, Pages};
use crate::{AssistantRow, AssistantSettings as AssistantState, ConnectorAsk, MainWindow};
use aveia_core::connectors::ConnectorRequest;
use aveia_core::library::{AssistantToken, AssistantTokens};
use aveia_core::local_mcp::{claude_code_command, desktop_config, LocalClient, LocalClients};
use chrono::{DateTime, Local, TimeZone, Utc};
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};
use std::cell::RefCell;
use std::fmt::Display;
use std::time::Duration;

const TOKEN_PLACEHOLDER: &str = "<seu token>";
const DEFAULT_NAME: &str = "Assistente";
const MAX_LABEL_CHARS: usize = 120;
const COPY_RESET: Duration = Duration::from_millis(2000);
const LOCAL_TOKEN_PLACEHOLDER: &str = "<chave do programa>";
const NO_IDENTITY: &str = "Este computador ainda não tem a chave da sua conta.";

#[derive(Default)]
pub struct AssistantPage {
    data: RefCell<Option<AssistantTokens>>,
    fresh_token: RefCell<Option<String>>,
    generation: RefCell<u64>,
    copy_generation: RefCell<u64>,
    requests: RefCell<Vec<ConnectorRequest>>,
    local: RefCell<Vec<LocalClient>>,
    fresh_local: RefCell<Option<String>>,
}

fn formatted<Tz: TimeZone>(iso: &str, zone: &Tz, pattern: &str) -> Option<String>
where
    Tz::Offset: Display,
{
    DateTime::parse_from_rfc3339(iso).ok().map(|moment| moment.with_timezone(zone).format(pattern).to_string())
}

pub fn row_detail<Tz: TimeZone>(token: &AssistantToken, zone: &Tz) -> String
where
    Tz::Offset: Display,
{
    let created = formatted(&token.created_at, zone, "%d/%m/%Y").unwrap_or_default();
    let used = token.last_used_at.as_deref().and_then(|iso| formatted(iso, zone, "%d/%m/%Y, %H:%M")).unwrap_or_else(|| "nunca usado".to_string());
    if token.end_to_end {
        format!("Aprovado no app, lê as cifradas com o app aberto, desde {created} · último uso: {used}")
    } else if token.oauth_client.is_some() {
        format!("Pelo login, desde {created} · último uso: {used}")
    } else {
        format!("Com token, criado em {created} · último uso: {used}")
    }
}

pub fn status_label(count: usize) -> String {
    match count {
        0 => "Nenhum conectado".to_string(),
        1 => "1 conectado".to_string(),
        count => format!("{count} conectados"),
    }
}

pub fn local_detail<Tz: TimeZone>(client: &LocalClient, zone: &Tz) -> String
where
    Tz::Offset: Display,
{
    let created = formatted(&client.created_at, zone, "%d/%m/%Y").unwrap_or_default();
    format!("Neste computador, desde {created}")
}

pub fn request_title(request: &ConnectorRequest) -> String {
    request.ask_title()
}

pub fn token_command(endpoint: &str, token: &str) -> String {
    format!("claude mcp add --transport http aveia {endpoint} --header \"Authorization: Bearer {token}\"")
}

pub fn config_snippet(endpoint: &str, token: &str) -> String {
    let url = serde_json::Value::from(endpoint);
    let authorization = serde_json::Value::from(format!("Bearer {token}"));
    format!("{{\n  \"mcpServers\": {{\n    \"aveia\": {{\n      \"type\": \"http\",\n      \"url\": {url},\n      \"headers\": {{\n        \"Authorization\": {authorization}\n      }}\n    }}\n  }}\n}}")
}

pub fn clipped_label(label: &str) -> String {
    label.chars().take(MAX_LABEL_CHARS).collect()
}

fn row_of(token: &AssistantToken) -> AssistantRow {
    AssistantRow {
        id: shared(&token.id),
        name: shared(if token.label.is_empty() { DEFAULT_NAME } else { &token.label }),
        detail: shared(row_detail(token, &Local)),
        by_login: token.oauth_client.is_some(),
        end_to_end: token.end_to_end,
    }
}

fn local_row_of(client: &LocalClient) -> AssistantRow {
    AssistantRow { id: shared(&client.id), name: shared(&client.name), detail: shared(local_detail(client, &Local)), by_login: false, end_to_end: true }
}

fn ask_of(request: &ConnectorRequest) -> ConnectorAsk {
    ConnectorAsk {
        id: shared(&request.id),
        title: shared(request_title(request)),
        host: shared(&request.host),
        code: shared(request.match_code().unwrap_or_default()),
    }
}

fn executable_text() -> String {
    crate::local_assistant::executable().map(|path| path.to_string_lossy().to_string()).unwrap_or_else(|| "aveia-desktop".to_string())
}

fn render_local(pages: &Pages, state: &AssistantState) {
    let rows: Vec<AssistantRow> = pages.assistant.local.borrow().iter().map(local_row_of).collect();
    state.set_status_label(shared(status_label(state.get_rows().row_count() + rows.len())));
    state.set_has_local_rows(!rows.is_empty());
    state.set_local_rows(ModelRc::new(VecModel::from(rows)));
    let fresh = pages.assistant.fresh_local.borrow().clone();
    let token = fresh.as_deref().unwrap_or(LOCAL_TOKEN_PLACEHOLDER);
    let executable = executable_text();
    let profile = aveia_core::settings::profile();
    state.set_local_command(shared(claude_code_command(&executable, token, profile.as_deref())));
    state.set_local_config(shared(desktop_config(&executable, token, profile.as_deref())));
    state.set_local_fresh(fresh.is_some());
    let asks: Vec<ConnectorAsk> = pages.assistant.requests.borrow().iter().map(ask_of).collect();
    state.set_has_requests(!asks.is_empty());
    state.set_requests(ModelRc::new(VecModel::from(asks)));
}

fn load_local(pages: &Pages) {
    match LocalClients::load() {
        Ok(clients) => {
            pages.assistant.local.replace(clients.list().to_vec());
        }
        Err(error) => log::warn!("local programs: {error}"),
    }
}

pub fn show_requests(requests: Vec<ConnectorRequest>) {
    with_pages(move |pages, window| {
        if *pages.assistant.requests.borrow() == requests {
            return;
        }
        pages.assistant.requests.replace(requests);
        render_local(pages, &window.global::<AssistantState>());
    });
}

fn render(state: &AssistantState, data: &AssistantTokens, fresh: Option<&str>) {
    let rows: Vec<AssistantRow> = data.tokens.iter().map(row_of).collect();
    state.set_status_label(shared(status_label(rows.len() + state.get_local_rows().row_count())));
    state.set_has_rows(!rows.is_empty());
    state.set_rows(ModelRc::new(VecModel::from(rows)));
    state.set_endpoint(shared(&data.endpoint));
    let token = fresh.unwrap_or(TOKEN_PLACEHOLDER);
    state.set_token_command(shared(token_command(&data.endpoint, token)));
    state.set_config(shared(config_snippet(&data.endpoint, token)));
    state.set_fresh_token(shared(fresh.unwrap_or_default()));
    state.set_loaded(true);
}

fn render_page(pages: &Pages, state: &AssistantState) {
    if let Some(data) = pages.assistant.data.borrow().as_ref() {
        render(state, data, pages.assistant.fresh_token.borrow().as_deref());
    }
    render_local(pages, state);
}

pub fn load(pages: &Pages, window: &MainWindow) {
    let state = window.global::<AssistantState>();
    let generation = {
        let mut generation = pages.assistant.generation.borrow_mut();
        *generation += 1;
        *generation
    };
    state.set_loading(true);
    load_local(pages);
    render_local(pages, &state);
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.assistant_tokens().await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if *pages.assistant.generation.borrow() != generation {
                return;
            }
            let state = window.global::<AssistantState>();
            state.set_loading(false);
            match outcome {
                Ok(data) => {
                    state.set_load_error(SharedString::new());
                    pages.assistant.data.replace(Some(data));
                    render_page(pages, &state);
                }
                Err(error) if pages.assistant.data.borrow().is_none() => state.set_load_error(shared(error)),
                Err(error) => log::warn!("assistant tokens: {error}"),
            }
        });
    });
}

pub fn settings_closed(pages: &Pages, window: &MainWindow) {
    pages.assistant.fresh_token.replace(None);
    pages.assistant.fresh_local.replace(None);
    let state = window.global::<AssistantState>();
    state.set_more_open(false);
    state.set_label(SharedString::new());
    state.set_local_label(SharedString::new());
    state.set_error(SharedString::new());
    render_page(pages, &state);
}

fn copy(key: &str) {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<AssistantState>();
    let text = match key {
        "endpoint" => state.get_endpoint(),
        "local-command" => state.get_local_command(),
        "local-config" => state.get_local_config(),
        "token" => state.get_fresh_token(),
        "token-command" => state.get_token_command(),
        "config" => state.get_config(),
        _ => return,
    };
    if text.is_empty() {
        return;
    }
    state.set_copy_failed(!copy_text(&text));
    state.set_copied(shared(key));
    let generation = {
        let mut generation = pages.assistant.copy_generation.borrow_mut();
        *generation += 1;
        *generation
    };
    after(COPY_RESET, move || {
        if let Some((pages, window)) = current() {
            if *pages.assistant.copy_generation.borrow() == generation {
                window.global::<AssistantState>().set_copied(SharedString::new());
            }
        }
    });
}

fn create() {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<AssistantState>();
    if state.get_creating() || pages.assistant.data.borrow().is_none() {
        return;
    }
    let label = clipped_label(&state.get_label());
    state.set_creating(true);
    state.set_error(SharedString::new());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.create_assistant_token(&label).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<AssistantState>();
            state.set_creating(false);
            match outcome {
                Ok(created) => {
                    if let Some(data) = pages.assistant.data.borrow_mut().as_mut() {
                        data.tokens.insert(0, created.entry);
                    }
                    pages.assistant.fresh_token.replace(Some(created.token));
                    state.set_label(SharedString::new());
                    state.set_more_open(true);
                    render_page(pages, &state);
                }
                Err(error) => state.set_error(shared(error)),
            }
        });
    });
}

fn remove(id: String) {
    let Some((_, window)) = current() else { return };
    window.global::<AssistantState>().set_error(SharedString::new());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.revoke_assistant_token(&id).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<AssistantState>();
            match outcome {
                Ok(()) => {
                    if let Some(data) = pages.assistant.data.borrow_mut().as_mut() {
                        data.tokens.retain(|token| token.id != id);
                    }
                    render_page(pages, &state);
                }
                Err(error) => state.set_error(shared(error)),
            }
        });
    });
}

fn create_local() {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<AssistantState>();
    let label = clipped_label(&state.get_local_label());
    let outcome = LocalClients::load().and_then(|mut clients| {
        let (_, token) = clients.create(&label, DateTime::<Utc>::from(std::time::SystemTime::now()));
        clients.save()?;
        Ok((clients.list().to_vec(), token.to_string()))
    });
    match outcome {
        Ok((list, token)) => {
            pages.assistant.local.replace(list);
            pages.assistant.fresh_local.replace(Some(token));
            state.set_local_label(SharedString::new());
            state.set_local_error(SharedString::new());
        }
        Err(error) => state.set_local_error(shared(error.to_string())),
    }
    render_local(&pages, &state);
}

fn remove_local(id: &str) {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<AssistantState>();
    let outcome = LocalClients::load().and_then(|mut clients| {
        clients.revoke(id);
        clients.save()?;
        Ok(clients.list().to_vec())
    });
    match outcome {
        Ok(list) => {
            pages.assistant.local.replace(list);
            pages.assistant.fresh_local.replace(None);
            state.set_local_error(SharedString::new());
        }
        Err(error) => state.set_local_error(shared(error.to_string())),
    }
    render_local(&pages, &state);
}

async fn approve_request(request: ConnectorRequest) -> Result<(), String> {
    let client = client().await?;
    let identity = aveia_core::keys::current_identity().map_err(|error| error.to_string())?.ok_or_else(|| NO_IDENTITY.to_string())?;
    aveia_core::connectors::approve(&client, &identity, &request).await.map_err(|error| error.to_string())?;
    Ok(())
}

fn answer_request(id: String, allow: bool) {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<AssistantState>();
    if !state.get_answering().is_empty() {
        return;
    }
    let Some(request) = pages.assistant.requests.borrow().iter().find(|request| request.id == id).cloned() else { return };
    state.set_answering(shared(&id));
    state.set_request_error(SharedString::new());
    spawn(async move {
        let outcome = if allow {
            approve_request(request).await
        } else {
            match client().await {
                Ok(client) => client.deny_connector(&id).await.map_err(|error| error.to_string()),
                Err(error) => Err(error),
            }
        };
        with_pages(move |pages, window| {
            let state = window.global::<AssistantState>();
            state.set_answering(SharedString::new());
            match outcome {
                Ok(()) => {
                    pages.assistant.requests.borrow_mut().retain(|request| request.id != id);
                    render_local(pages, &state);
                    load(pages, window);
                }
                Err(error) => state.set_request_error(shared(error)),
            }
        });
    });
}

fn retry() {
    if let Some((pages, window)) = current() {
        load(&pages, &window);
    }
}

pub fn wire(window: &MainWindow) {
    let state = window.global::<AssistantState>();
    state.on_copy(|key| copy(&key));
    state.on_create(create);
    state.on_remove(|id| remove(id.to_string()));
    state.on_retry(retry);
    state.on_create_local(create_local);
    state.on_remove_local(|id| remove_local(&id));
    state.on_approve(|id| answer_request(id.to_string(), true));
    state.on_deny(|id| answer_request(id.to_string(), false));
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    fn token(oauth: Option<&str>, last_used: Option<&str>) -> AssistantToken {
        AssistantToken {
            id: "d1".to_string(),
            label: "Codex no notebook".to_string(),
            created_at: "2026-11-20T13:05:00.000Z".to_string(),
            last_used_at: last_used.map(str::to_string),
            oauth_client: oauth.map(str::to_string),
            end_to_end: false,
        }
    }

    #[test]
    fn each_connected_assistant_says_how_it_entered_and_when_it_was_last_used() {
        let sao_paulo = FixedOffset::west_opt(3 * 3600).unwrap();
        assert_eq!(row_detail(&token(Some("claude"), Some("2026-11-30T21:42:00.000Z")), &sao_paulo), "Pelo login, desde 20/11/2026 · último uso: 30/11/2026, 18:42");
        assert_eq!(row_detail(&token(None, None), &sao_paulo), "Com token, criado em 20/11/2026 · último uso: nunca usado");
        let polen = AssistantToken { end_to_end: true, ..token(Some("polen"), None) };
        assert_eq!(row_detail(&polen, &sao_paulo), "Aprovado no app, lê as cifradas com o app aberto, desde 20/11/2026 · último uso: nunca usado");
    }

    #[test]
    fn the_request_card_names_the_assistant_and_shows_the_browser_code() {
        let request = ConnectorRequest { id: "r1".to_string(), client_name: " Pólen ".to_string(), host: "polen.northwind.example".to_string(), browser_key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".to_string(), created_at: String::new(), expires_at: String::new() };
        assert_eq!(request_title(&request), "O Pólen quer ler o seu ZumZum");
        assert_eq!(request.match_code().as_deref(), Some("198 958"));
    }

    #[test]
    fn the_chip_counts_the_connected_assistants() {
        assert_eq!(status_label(0), "Nenhum conectado");
        assert_eq!(status_label(1), "1 conectado");
        assert_eq!(status_label(2), "2 conectados");
    }

    #[test]
    fn the_snippets_carry_the_address_and_the_token_like_the_site() {
        let endpoint = "https://aveia.exemplo.com/api/mcp";
        assert_eq!(token_command(endpoint, "<seu token>"), "claude mcp add --transport http aveia https://aveia.exemplo.com/api/mcp --header \"Authorization: Bearer <seu token>\"");
        let config: serde_json::Value = serde_json::from_str(&config_snippet(endpoint, "abc\"def")).unwrap();
        assert_eq!(config["mcpServers"]["aveia"]["url"], endpoint);
        assert_eq!(config["mcpServers"]["aveia"]["headers"]["Authorization"], "Bearer abc\"def");
        assert!(config_snippet(endpoint, "abc").starts_with("{\n  \"mcpServers\": {\n    \"aveia\": {\n      \"type\": \"http\","));
    }

    #[test]
    fn the_token_name_stops_at_the_site_limit() {
        assert_eq!(clipped_label(&"é".repeat(130)).chars().count(), 120);
        assert_eq!(clipped_label("Cursor"), "Cursor");
    }
}
