#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DeepLink {
    Connect { server: String, token: String },
    Record { title: Option<String> },
    Stop,
    Pause,
    Resume,
    Open { tab: Option<String> },
    Meeting { id: String, link: Option<LinkKey> },
}

#[derive(Clone, PartialEq, Eq)]
pub struct LinkKey(String);

impl LinkKey {
    pub fn fragment(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for LinkKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("LinkKey(..)")
    }
}

pub const SCHEME: &str = "aveia";

const TITLE_SHOWN: usize = 80;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Prompt {
    pub title: String,
    pub body: String,
    pub accept: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Gate {
    Go,
    Ask(Prompt),
    Refuse(Prompt),
}

pub fn gate(link: &DeepLink) -> Gate {
    match link {
        DeepLink::Connect { server, .. } => match crate::settings::normalize_server_url(server) {
            Some(origin) => Gate::Ask(Prompt {
                title: "Conectar o ZumZum a este servidor?".to_string(),
                body: format!(
                    "Um link pediu para conectar o ZumZum a {}. As gravações e transcrições passam a ir para esse servidor, e a conta conectada agora sai. Só aceite se foi você que clicou em Conectar no site do ZumZum.",
                    origin.strip_prefix("https://").unwrap_or(&origin)
                ),
                accept: "Conectar".to_string(),
            }),
            None => Gate::Refuse(Prompt {
                title: "Link recusado".to_string(),
                body: "Um link pediu para conectar o ZumZum a um endereço que não é https. O ZumZum não conectou.".to_string(),
                accept: String::new(),
            }),
        },
        DeepLink::Record { title } => Gate::Ask(Prompt {
            title: "Começar a gravar?".to_string(),
            body: match title {
                Some(title) => format!("Um link pediu para começar a gravar \"{}\". O ZumZum vai gravar o microfone e o som do computador.", title.chars().take(TITLE_SHOWN).collect::<String>()),
                None => "Um link pediu para começar a gravar. O ZumZum vai gravar o microfone e o som do computador.".to_string(),
            },
            accept: "Gravar".to_string(),
        }),
        DeepLink::Stop | DeepLink::Pause | DeepLink::Resume | DeepLink::Open { .. } | DeepLink::Meeting { .. } => Gate::Go,
    }
}

pub fn parse(raw: &str) -> Option<DeepLink> {
    let url = url::Url::parse(raw.trim()).ok()?;
    if url.scheme() != SCHEME {
        return None;
    }
    let action = url.host_str().unwrap_or("").to_string();
    let query = |wanted: &str| url.query_pairs().find(|(name, _)| name == wanted).map(|(_, value)| value.to_string());
    match action.as_str() {
        "connect" => Some(DeepLink::Connect { server: query("server").unwrap_or_default(), token: query("token").unwrap_or_default() }),
        "record" | "start" => Some(DeepLink::Record { title: query("title").filter(|title| !title.trim().is_empty()) }),
        "stop" => Some(DeepLink::Stop),
        "pause" | "pausar" => Some(DeepLink::Pause),
        "resume" | "retomar" => Some(DeepLink::Resume),
        "" | "open" => Some(DeepLink::Open { tab: query("aba").filter(|tab| matches!(tab.as_str(), "hoje" | "reunioes" | "ajustes")) }),
        "reuniao" | "meeting" => {
            let id = query("id").unwrap_or_default();
            if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                return None;
            }
            let link = url.fragment().filter(|fragment| aveia_e2e::link::secret_from_fragment(fragment).is_ok()).map(|fragment| LinkKey(fragment.to_string()));
            Some(DeepLink::Meeting { id, link })
        }
        _ => None,
    }
}

pub fn find_in_args<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    args.into_iter().find(|arg| arg.starts_with(&format!("{SCHEME}://")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_connect_link_of_the_site_still_works() {
        assert_eq!(
            parse("aveia://connect?server=https%3A%2F%2Faveia.exemplo.com&token=abc123"),
            Some(DeepLink::Connect { server: "https://aveia.exemplo.com".to_string(), token: "abc123".to_string() })
        );
    }

    #[test]
    fn record_stop_and_open_links() {
        assert_eq!(parse("aveia://record?title=Daily"), Some(DeepLink::Record { title: Some("Daily".to_string()) }));
        assert_eq!(parse("aveia://record"), Some(DeepLink::Record { title: None }));
        assert_eq!(parse("aveia://stop"), Some(DeepLink::Stop));
        assert_eq!(parse("aveia://pausar"), Some(DeepLink::Pause));
        assert_eq!(parse("aveia://retomar"), Some(DeepLink::Resume));
        assert_eq!(parse("aveia://"), Some(DeepLink::Open { tab: None }));
        assert_eq!(parse("aveia://open?aba=ajustes"), Some(DeepLink::Open { tab: Some("ajustes".to_string()) }));
        assert_eq!(parse("aveia://open?aba=qualquer"), Some(DeepLink::Open { tab: None }));
        assert_eq!(parse("aveia://reuniao?id=abc-123"), Some(DeepLink::Meeting { id: "abc-123".to_string(), link: None }));
        assert_eq!(parse("aveia://reuniao?id=../x"), None);
        assert_eq!(parse("aveia://apagar-tudo"), None);
        assert_eq!(parse("https://connect?token=x"), None);
    }

    #[test]
    fn a_connect_link_asks_first_and_names_the_server() {
        let link = parse("aveia://connect?server=https%3A%2F%2Faveia.exemplo.com%2Fconectar-app&token=abc123").unwrap();
        match gate(&link) {
            Gate::Ask(prompt) => {
                assert!(prompt.body.contains("aveia.exemplo.com"));
                assert!(!prompt.body.contains("https://"));
                assert_eq!(prompt.accept, "Conectar");
            }
            other => panic!("expected a question, got {other:?}"),
        }
    }

    #[test]
    fn a_connect_link_to_a_plain_http_server_is_refused_without_asking() {
        let link = parse("aveia://connect?server=http%3A%2F%2Fatacante.exemplo.com&token=abc123").unwrap();
        assert!(matches!(gate(&link), Gate::Refuse(prompt) if prompt.accept.is_empty()));
        assert!(matches!(gate(&parse("aveia://connect?token=abc123").unwrap()), Gate::Refuse(_)));
    }

    #[test]
    fn a_local_server_still_asks_in_development() {
        let link = parse("aveia://connect?server=http%3A%2F%2Flocalhost%3A3210&token=abc123").unwrap();
        assert!(matches!(gate(&link), Gate::Ask(prompt) if prompt.body.contains("http://localhost:3210")));
    }

    #[test]
    fn a_record_link_asks_before_recording_and_trims_a_long_title() {
        let link = parse("aveia://record?title=Daily").unwrap();
        assert!(matches!(gate(&link), Gate::Ask(prompt) if prompt.body.contains("\"Daily\"") && prompt.accept == "Gravar"));
        assert!(matches!(gate(&parse("aveia://start").unwrap()), Gate::Ask(_)));
        let long = format!("aveia://record?title={}", "a".repeat(500));
        assert!(matches!(gate(&parse(&long).unwrap()), Gate::Ask(prompt) if !prompt.body.contains(&"a".repeat(81))));
    }

    #[test]
    fn links_that_only_stop_pause_or_open_go_straight() {
        for raw in ["aveia://stop", "aveia://pausar", "aveia://retomar", "aveia://", "aveia://open?aba=ajustes", "aveia://reuniao?id=abc-123"] {
            assert_eq!(gate(&parse(raw).unwrap()), Gate::Go, "{raw}");
        }
    }

    #[test]
    fn a_meeting_link_keeps_the_secret_after_the_hash_and_never_prints_it() {
        let fragment = aveia_e2e::link::link_fragment(&aveia_e2e::SymmetricKey::generate());
        let link = parse(&format!("aveia://reuniao?id=abc-123#{fragment}")).unwrap();
        match &link {
            DeepLink::Meeting { id, link: Some(key) } => {
                assert_eq!(id, "abc-123");
                assert_eq!(key.fragment(), fragment);
            }
            other => panic!("expected a meeting with a link, got {other:?}"),
        }
        assert!(!format!("{link:?}").contains(&fragment[2..]));
        assert_eq!(gate(&link), Gate::Go);
        assert_eq!(parse("aveia://reuniao?id=abc-123#k=curto"), Some(DeepLink::Meeting { id: "abc-123".to_string(), link: None }));
    }

    #[test]
    fn the_link_is_found_among_the_process_arguments() {
        let args = vec!["/usr/bin/aveia".to_string(), "--flag".to_string(), "aveia://stop".to_string()];
        assert_eq!(find_in_args(args), Some("aveia://stop".to_string()));
    }
}
