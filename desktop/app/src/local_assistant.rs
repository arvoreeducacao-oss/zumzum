use crate::single::assistant_socket_name;
use aveia_core::local_mcp::{answer, error_reply, LocalClients, TOKEN_ENV};
use aveia_core::Aveia;
use interprocess::local_socket::tokio::Stream as AsyncStream;
use interprocess::local_socket::traits::tokio::{Listener as _, Stream as _};
use interprocess::local_socket::traits::Stream as _;
use interprocess::local_socket::{ListenerOptions, Stream};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt};

pub const SUBCOMMAND: &str = "mcp";
const HELLO_BYTES: u64 = 4096;
const MESSAGE_BYTES: u64 = 1024 * 1024;
const LAUNCH_WAIT: Duration = Duration::from_secs(20);
const RETRY_EVERY: Duration = Duration::from_millis(250);
const NOT_CONNECTED: &str = "Este programa não está conectado ao ZumZum. Conecte de novo no app, em Configurações, Assistente de IA.";
const NO_ACCOUNT: &str = "Entre na sua conta no app do ZumZum.";
const TOO_LONG: &str = "A mensagem passou do tamanho que o ZumZum aceita.";

pub fn wants_bridge(args: &[String]) -> bool {
    args.get(1).is_some_and(|arg| arg == SUBCOMMAND)
}

fn connect() -> Option<Stream> {
    assistant_socket_name().ok().and_then(|name| Stream::connect(name).ok())
}

pub fn executable() -> Option<std::path::PathBuf> {
    std::env::var("APPIMAGE").map(std::path::PathBuf::from).or_else(|_| std::env::current_exe()).ok()
}

fn connect_or_launch() -> Option<Stream> {
    if let Some(stream) = connect() {
        return Some(stream);
    }
    let executable = executable()?;
    let mut command = std::process::Command::new(executable);
    command.arg(crate::autostart::HIDDEN_FLAG).env_remove(TOKEN_ENV).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    if let Err(error) = command.spawn() {
        eprintln!("Não consegui abrir o app do ZumZum: {error}");
        return None;
    }
    let started = Instant::now();
    while started.elapsed() < LAUNCH_WAIT {
        std::thread::sleep(RETRY_EVERY);
        if let Some(stream) = connect() {
            return Some(stream);
        }
    }
    None
}

pub fn run_bridge() -> i32 {
    let token = std::env::var(TOKEN_ENV).unwrap_or_default();
    if token.trim().is_empty() {
        eprintln!("Falta a variável {TOKEN_ENV}. Copie o comando no app do ZumZum, em Configurações, Assistente de IA.");
        return 2;
    }
    let Some(stream) = connect_or_launch() else {
        eprintln!("O app do ZumZum não abriu neste computador.");
        return 3;
    };
    let (receive, mut send) = stream.split();
    if send.write_all(format!("{}\n", json!({ "token": token.trim() })).as_bytes()).is_err() {
        return 3;
    }
    std::thread::spawn(move || {
        let mut stdout = std::io::stdout();
        for line in BufReader::new(receive).lines() {
            let Ok(line) = line else { break };
            if writeln!(stdout, "{line}").and_then(|()| stdout.flush()).is_err() {
                break;
            }
        }
        std::process::exit(0);
    });
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        if send.write_all(format!("{}\n", line.trim()).as_bytes()).is_err() {
            return 3;
        }
    }
    0
}

fn token_of(hello: &str) -> Option<String> {
    serde_json::from_str::<Value>(hello).ok()?.get("token")?.as_str().map(str::to_string)
}

fn still_connected(token: &str) -> bool {
    LocalClients::load().is_ok_and(|clients| clients.find(token).is_some())
}

async fn read_limited<R: tokio::io::AsyncBufRead + Unpin>(reader: &mut R, limit: u64) -> Option<Result<String, ()>> {
    let mut line = String::new();
    match reader.take(limit).read_line(&mut line).await {
        Ok(0) => None,
        Ok(_) if !line.ends_with('\n') && line.len() as u64 >= limit => Some(Err(())),
        Ok(_) => Some(Ok(line)),
        Err(_) => None,
    }
}

async fn serve_one(core: Arc<Aveia>, stream: AsyncStream) {
    let (receive, mut send) = stream.split();
    let mut reader = tokio::io::BufReader::new(receive);
    let Some(Ok(hello)) = read_limited(&mut reader, HELLO_BYTES).await else { return };
    let Some(token) = token_of(hello.trim()).filter(|token| still_connected(token)) else {
        let _ = send.write_all(format!("{}\n", error_reply(Value::Null, -32001, NOT_CONNECTED)).as_bytes()).await;
        return;
    };
    while let Some(read) = read_limited(&mut reader, MESSAGE_BYTES).await {
        let reply = match read {
            Err(()) => Some(error_reply(Value::Null, -32600, TOO_LONG)),
            Ok(line) if line.trim().is_empty() => continue,
            Ok(_) if !still_connected(&token) => {
                let _ = send.write_all(format!("{}\n", error_reply(Value::Null, -32001, NOT_CONNECTED)).as_bytes()).await;
                return;
            }
            Ok(line) => match core.client().await {
                Some(client) => answer(&client, line.trim()).await,
                None => serde_json::from_str::<Value>(line.trim()).ok().and_then(|message| message.get("id").cloned()).map(|id| error_reply(id, -32603, NO_ACCOUNT)),
            },
        };
        if let Some(reply) = reply {
            if send.write_all(format!("{reply}\n").as_bytes()).await.is_err() {
                return;
            }
        }
    }
}

pub fn serve(runtime: &tokio::runtime::Handle, core: Arc<Aveia>) {
    runtime.spawn(async move {
        let listener = match assistant_socket_name().and_then(|name| ListenerOptions::new().name(name).try_overwrite(true).create_tokio()) {
            Ok(listener) => listener,
            Err(error) => {
                log::warn!("the local assistant socket did not open: {error}");
                return;
            }
        };
        loop {
            match listener.accept().await {
                Ok(stream) => {
                    tokio::spawn(serve_one(core.clone(), stream));
                }
                Err(error) => {
                    log::warn!("a local assistant connection failed: {error}");
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_mcp_word_starts_the_bridge() {
        assert!(wants_bridge(&["aveia-desktop".to_string(), "mcp".to_string()]));
        assert!(!wants_bridge(&["aveia-desktop".to_string()]));
        assert!(!wants_bridge(&["aveia-desktop".to_string(), "aveia://gravar".to_string()]));
    }

    #[test]
    fn the_hello_carries_the_token() {
        assert_eq!(token_of(r#"{"token":"zumzum_local_abc"}"#).as_deref(), Some("zumzum_local_abc"));
        assert!(token_of("zumzum_local_abc").is_none());
    }

    #[tokio::test]
    async fn a_line_longer_than_the_limit_is_refused() {
        let mut reader = tokio::io::BufReader::new(&b"abcdefgh\nok\n"[..]);
        assert!(matches!(read_limited(&mut reader, 4).await, Some(Err(()))));
        let mut fine = tokio::io::BufReader::new(&b"ok\n"[..]);
        assert_eq!(read_limited(&mut fine, 4).await, Some(Ok("ok\n".to_string())));
        let mut empty = tokio::io::BufReader::new(&b""[..]);
        assert!(read_limited(&mut empty, 4).await.is_none());
    }
}
