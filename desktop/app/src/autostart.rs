use anyhow::{anyhow, Result};
#[cfg(any(target_os = "macos", test))]
use aveia_core::build_identity::APP_ID;
use auto_launch::{AutoLaunch, AutoLaunchBuilder};

pub const HIDDEN_FLAG: &str = "--escondido";

fn launcher() -> Result<AutoLaunch> {
    let executable = std::env::var("APPIMAGE").map(std::path::PathBuf::from).or_else(|_| std::env::current_exe())?;
    let mut builder = AutoLaunchBuilder::new();
    builder.set_app_name("Aveia").set_app_path(&executable.to_string_lossy()).set_args(&[HIDDEN_FLAG]);
    #[cfg(target_os = "macos")]
    builder.set_macos_launch_mode(auto_launch::MacOSLaunchMode::LaunchAgent).set_bundle_identifiers(&[APP_ID]);
    builder.build().map_err(|error| anyhow!("não consegui preparar o início automático: {error}"))
}

pub fn set(enabled: bool) -> Result<()> {
    if aveia_core::settings::profile().is_some() {
        return Ok(());
    }
    let launcher = launcher()?;
    let active = launcher.is_enabled().unwrap_or(false);
    match (enabled, active) {
        (true, false) => launcher.enable().map_err(|error| anyhow!("não consegui ligar o início automático: {error}")),
        (false, true) => launcher.disable().map_err(|error| anyhow!("não consegui desligar o início automático: {error}")),
        _ => Ok(()),
    }
}

fn is_installed_mac_app(path: &str) -> bool {
    path.contains(".app/Contents/MacOS/") && !path.contains("AppTranslocation") && !path.starts_with("/Volumes/")
}

pub fn repair() -> Result<()> {
    if aveia_core::settings::profile().is_some() || !cfg!(target_os = "macos") {
        return Ok(());
    }
    if !is_installed_mac_app(&std::env::current_exe()?.to_string_lossy()) {
        return Ok(());
    }
    launcher()?.enable().map_err(|error| anyhow!("não consegui consertar o início automático: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_installed_app_repairs_the_login_item() {
        assert!(is_installed_mac_app("/Applications/Aveia.app/Contents/MacOS/aveia-desktop"));
        assert!(!is_installed_mac_app("/Users/eu/aveia/desktop/target/debug/aveia-desktop"));
        assert!(!is_installed_mac_app("/Volumes/Aveia/Aveia.app/Contents/MacOS/aveia-desktop"));
        assert!(!is_installed_mac_app("/private/var/folders/x/AppTranslocation/y/d/Aveia.app/Contents/MacOS/aveia-desktop"));
    }

    #[test]
    fn the_bundle_id_matches_the_package() {
        let manifest = include_str!("../Cargo.toml");
        assert!(manifest.contains(&format!("identifier = \"{APP_ID}\"")));
    }
}
