use aveia_core::build_identity::APP_ID;
use interprocess::local_socket::{prelude::*, GenericFilePath, GenericNamespaced, ListenerOptions, Stream};
use std::io::{BufRead, BufReader, Write};

pub const AFTER_UPDATE_FLAG: &str = "--depois-da-atualizacao";
const PREVIOUS_EXIT_WAIT_MS: u64 = 10_000;

pub enum Instance {
    First,
    Forwarded,
}

fn user_tag() -> String {
    let raw = std::env::var("USER").or_else(|_| std::env::var("USERNAME")).unwrap_or_else(|_| "pessoa".to_string());
    let user: String = raw.chars().filter(|c| c.is_ascii_alphanumeric()).take(32).collect();
    match aveia_core::settings::profile() {
        Some(profile) => format!("{user}.{profile}"),
        None => user,
    }
}

fn socket_name() -> std::io::Result<interprocess::local_socket::Name<'static>> {
    if GenericNamespaced::is_supported() {
        format!("{APP_ID}.{}.sock", user_tag()).to_ns_name::<GenericNamespaced>()
    } else {
        let path = std::env::temp_dir().join(format!("{APP_ID}.{}.sock", user_tag()));
        path.to_fs_name::<GenericFilePath>().map(|name| name.into_owned())
    }
}

pub fn assistant_socket_name() -> std::io::Result<interprocess::local_socket::Name<'static>> {
    if GenericNamespaced::is_supported() {
        format!("{APP_ID}.{}.mcp.sock", user_tag()).to_ns_name::<GenericNamespaced>()
    } else {
        let path = std::env::temp_dir().join(format!("{APP_ID}.{}.mcp.sock", user_tag()));
        path.to_fs_name::<GenericFilePath>().map(|name| name.into_owned())
    }
}

fn forward(message: &str) -> bool {
    let Ok(name) = socket_name() else { return false };
    let Ok(mut stream) = Stream::connect(name) else { return false };
    stream.write_all(format!("{}\n", message.replace('\n', " ")).as_bytes()).is_ok()
}

#[cfg(target_os = "linux")]
fn launched_by_previous_version() -> bool {
    let parent = std::os::unix::process::parent_id();
    std::fs::read_link(format!("/proc/{parent}/exe")).is_ok_and(|executable| executable.file_name().is_some_and(|name| name.to_string_lossy().starts_with("aveia-desktop")))
}

#[cfg(not(target_os = "linux"))]
fn launched_by_previous_version() -> bool {
    false
}

fn previous_still_open() -> bool {
    socket_name().is_ok_and(|name| Stream::connect(name).is_ok())
}

pub fn wait_for_previous_after_update(args: &[String]) {
    if !args.iter().any(|arg| arg == AFTER_UPDATE_FLAG) && !launched_by_previous_version() {
        return;
    }
    let started = std::time::Instant::now();
    while previous_still_open() && started.elapsed() < std::time::Duration::from_millis(PREVIOUS_EXIT_WAIT_MS) {
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

pub fn claim(message: &str, on_message: impl Fn(String) + Send + 'static) -> Instance {
    if forward(message) {
        return Instance::Forwarded;
    }
    let listener = socket_name().and_then(|name| ListenerOptions::new().name(name).try_overwrite(true).create_sync());
    match listener {
        Ok(listener) => {
            let _ = std::thread::Builder::new().name("aveia-instancia".into()).spawn(move || {
                for connection in listener.incoming().flatten() {
                    let mut line = String::new();
                    if BufReader::new(connection).read_line(&mut line).is_ok() {
                        let text = line.trim().to_string();
                        if !text.is_empty() && text.len() <= 8192 {
                            on_message(text);
                        }
                    }
                }
            });
        }
        Err(error) => log::warn!("instância única indisponível: {error}"),
    }
    Instance::First
}
