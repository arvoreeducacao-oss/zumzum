use std::path::{Path, PathBuf};

const PACKAGED_ENTRY: &str = include_str!("../packaging/aveia.desktop");
pub const APP_ID: &str = "aveia-desktop";
const ICON_NAME: &str = "aveia-desktop.png";
const ENTRY_FILES: [&str; 3] = ["Aveia.desktop", "aveia-desktop.desktop", "aveia-desktop-handler.desktop"];
const ICONS: [(&str, &[u8]); 4] = [
    ("32x32", include_bytes!("../packaging/icons/32x32.png")),
    ("128x128", include_bytes!("../packaging/icons/128x128.png")),
    ("256x256@2", include_bytes!("../packaging/icons/128x128@2x.png")),
    ("512x512", include_bytes!("../packaging/icons/icon.png")),
];

fn packaged_value(key: &str) -> Option<&'static str> {
    let prefix = format!("{key}=");
    PACKAGED_ENTRY.lines().find_map(|line| line.strip_prefix(prefix.as_str()))
}

pub fn renamed_entry(text: &str, name: &str, comment: &str) -> String {
    let mut out: String = text
        .lines()
        .map(|line| {
            if line.starts_with("Name=") {
                format!("Name={name}")
            } else if line.starts_with("Comment=") {
                format!("Comment={comment}")
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    if text.ends_with('\n') {
        out.push('\n');
    }
    out
}

fn write_if_changed(path: &Path, bytes: &[u8]) -> bool {
    match std::fs::read(path) {
        Ok(current) if current == bytes => false,
        Ok(_) => std::fs::write(path, bytes).is_ok(),
        Err(_) => false,
    }
}

pub fn refresh_in(data_dir: &Path) -> bool {
    let hicolor = data_dir.join("icons").join("hicolor");
    let mut icons_changed = false;
    for (size, bytes) in ICONS {
        icons_changed |= write_if_changed(&hicolor.join(size).join("apps").join(ICON_NAME), bytes);
    }
    let (Some(name), Some(comment)) = (packaged_value("Name"), packaged_value("Comment")) else { return icons_changed };
    let applications = data_dir.join("applications");
    for file in ENTRY_FILES {
        let path = applications.join(file);
        if let Ok(text) = std::fs::read_to_string(&path) {
            write_if_changed(&path, renamed_entry(&text, name, comment).as_bytes());
        }
    }
    icons_changed
}

pub fn refresh() {
    if aveia_core::settings::profile().is_some() {
        return;
    }
    let Some(data_dir) = dirs::data_dir() else { return };
    let _ = std::thread::Builder::new().name("aveia-launcher".into()).spawn(move || {
        if refresh_in(&data_dir) {
            let hicolor: PathBuf = data_dir.join("icons").join("hicolor");
            if let Err(error) = std::process::Command::new("gtk-update-icon-cache").arg("-f").arg("-t").arg(&hicolor).status() {
                log::warn!("icon cache not refreshed: {error}");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("aveia-launcher-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn windows_carry_the_id_the_packaged_entry_declares() {
        assert_eq!(packaged_value("StartupWMClass"), Some(APP_ID));
    }

    #[test]
    fn the_packaged_entry_has_the_product_name() {
        assert_eq!(packaged_value("Name"), Some("ZumZum"));
        assert!(packaged_value("Comment").is_some_and(|comment| !comment.contains("ElevenLabs")));
    }

    #[test]
    fn renaming_keeps_exec_and_icon() {
        let old = "[Desktop Entry]\nType=Application\nName=Aveia\nComment=old\nExec=\"/home/p/Aveia.AppImage\" %u\nIcon=aveia-desktop\n";
        let new = renamed_entry(old, "ZumZum", "new");
        assert_eq!(new, "[Desktop Entry]\nType=Application\nName=ZumZum\nComment=new\nExec=\"/home/p/Aveia.AppImage\" %u\nIcon=aveia-desktop\n");
    }

    #[test]
    fn rewrites_only_the_copies_that_exist() {
        let data = scratch("exist");
        let small = data.join("icons/hicolor/32x32/apps");
        std::fs::create_dir_all(&small).unwrap();
        std::fs::write(small.join(ICON_NAME), b"old").unwrap();
        let applications = data.join("applications");
        std::fs::create_dir_all(&applications).unwrap();
        std::fs::write(applications.join("Aveia.desktop"), "[Desktop Entry]\nName=Aveia\nExec=x\n").unwrap();

        assert!(refresh_in(&data));
        assert_eq!(std::fs::read(small.join(ICON_NAME)).unwrap(), ICONS[0].1);
        assert!(!data.join("icons/hicolor/512x512/apps").join(ICON_NAME).exists());
        assert!(std::fs::read_to_string(applications.join("Aveia.desktop")).unwrap().contains("Name=ZumZum"));
        assert!(!applications.join("aveia-desktop.desktop").exists());

        assert!(!refresh_in(&data));
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn nothing_happens_without_an_integrated_copy() {
        let data = scratch("empty");
        assert!(!refresh_in(&data));
        assert!(!data.join("icons").exists());
        let _ = std::fs::remove_dir_all(&data);
    }
}
