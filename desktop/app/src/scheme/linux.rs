use anyhow::{Context, Result};
use aveia_core::build_identity::APP_ID;

fn handler() -> String {
    format!("{APP_ID}.handler.desktop")
}

pub fn desktop_entry(executable: &str) -> String {
    let quoted = executable.replace('\\', "\\\\").replace('"', "\\\"");
    format!("[Desktop Entry]\nType=Application\nName=ZumZum\nExec=\"{quoted}\" %u\nIcon=aveia-desktop\nTerminal=false\nNoDisplay=true\nMimeType=x-scheme-handler/aveia;\n")
}

pub fn register() -> Result<()> {
    let executable = std::env::var("APPIMAGE").map(std::path::PathBuf::from).or_else(|_| std::env::current_exe())?;
    let folder = dirs::data_dir().context("sem pasta de dados")?.join("applications");
    std::fs::create_dir_all(&folder)?;
    let handler = handler();
    let path = folder.join(&handler);
    let entry = desktop_entry(&executable.to_string_lossy());
    if std::fs::read_to_string(&path).ok().as_deref() == Some(entry.as_str()) {
        return Ok(());
    }
    std::fs::write(&path, entry)?;
    let _ = std::process::Command::new("update-desktop-database").arg(&folder).status();
    let _ = std::process::Command::new("xdg-mime").args(["default", handler.as_str(), "x-scheme-handler/aveia"]).status();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_entry_quotes_the_path_and_handles_the_scheme() {
        let entry = desktop_entry("/home/p/Apps/Aveia \"novo\".AppImage");
        assert!(entry.contains("Exec=\"/home/p/Apps/Aveia \\\"novo\\\".AppImage\" %u"));
        assert!(entry.contains("MimeType=x-scheme-handler/aveia;"));
    }
}
