use crate::updater::{self, InstallKind};
use crate::{on_ui, MoveState, Ui};
use anyhow::{anyhow, Context, Result};
use slint::ComponentHandle;
use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

pub const FAKE_BUNDLE: &str = "ZUMZUM_FAKE_APP_PATH";
const APPLICATIONS: &str = "/Applications";
const VERSION_KEY: &str = "<key>CFBundleShortVersionString</key>";
const FINISH_RECORDING_FIRST: &str = "Termine a gravação antes de mover o ZumZum.";
const COULD_NOT_MOVE: &str = "Não consegui mover o ZumZum sozinho. Faça a mudança com os passos abaixo.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Spot {
    Updatable,
    MountedVolume,
    Translocated,
    ReadOnlyFolder,
}

impl Spot {
    pub fn key(self) -> &'static str {
        match self {
            Spot::Updatable => "",
            Spot::MountedVolume => "volume",
            Spot::Translocated => "translocated",
            Spot::ReadOnlyFolder => "read-only",
        }
    }
}

static CURRENT: OnceLock<Option<(PathBuf, Spot)>> = OnceLock::new();

pub fn bundle_of(executable: &Path) -> Option<PathBuf> {
    executable.ancestors().find(|path| path.extension().is_some_and(|extension| extension == "app")).map(Path::to_path_buf)
}

fn in_applications(bundle: &Path, home: Option<&Path>) -> bool {
    let Some(folder) = bundle.parent() else { return false };
    folder == Path::new(APPLICATIONS) || home.is_some_and(|home| folder == home.join("Applications"))
}

pub fn spot(bundle: &Path, home: Option<&Path>, writable: impl Fn(&Path) -> bool) -> Spot {
    if bundle.components().any(|part| part == Component::Normal(OsStr::new("AppTranslocation"))) {
        return Spot::Translocated;
    }
    if bundle.starts_with("/Volumes") {
        return Spot::MountedVolume;
    }
    if in_applications(bundle, home) {
        return Spot::Updatable;
    }
    match bundle.parent() {
        Some(folder) if !writable(folder) => Spot::ReadOnlyFolder,
        _ => Spot::Updatable,
    }
}

fn writable(folder: &Path) -> bool {
    let probe = folder.join(format!(".zumzum-{}", std::process::id()));
    let outcome = std::fs::OpenOptions::new().write(true).create_new(true).open(&probe);
    let usable = match &outcome {
        Ok(_) => true,
        Err(error) => error.kind() == std::io::ErrorKind::AlreadyExists,
    };
    if usable {
        let _ = std::fs::remove_file(&probe);
    }
    usable
}

fn running_bundle() -> Option<PathBuf> {
    if let Some(fake) = std::env::var_os(FAKE_BUNDLE).filter(|fake| !fake.is_empty()) {
        return Some(PathBuf::from(fake));
    }
    if !cfg!(target_os = "macos") {
        return None;
    }
    bundle_of(&std::env::current_exe().ok()?)
}

fn current() -> Option<&'static (PathBuf, Spot)> {
    CURRENT
        .get_or_init(|| {
            let bundle = running_bundle()?;
            let found = spot(&bundle, dirs::home_dir().as_deref(), writable);
            Some((bundle, found))
        })
        .as_ref()
}

pub fn misplaced() -> bool {
    current().is_some_and(|(_, found)| *found != Spot::Updatable)
}

fn plist_version(plist: &str) -> Option<String> {
    let after = plist.split(VERSION_KEY).nth(1)?.trim_start().strip_prefix("<string>")?;
    let value = after.split("</string>").next()?.trim();
    (!value.is_empty()).then(|| value.to_string())
}

fn keeps_installed(installed: Option<&str>, ours: &str) -> bool {
    installed.is_some_and(|installed| !updater::newer(ours, installed))
}

fn targets(bundle: &Path, home: Option<&Path>) -> Result<Vec<PathBuf>> {
    let name = bundle.file_name().context("o app não tem nome de pasta")?;
    let mut folders = vec![PathBuf::from(APPLICATIONS)];
    folders.extend(home.map(|home| home.join("Applications")));
    Ok(folders.into_iter().map(|folder| folder.join(name)).collect())
}

#[cfg(target_os = "macos")]
fn place(bundle: &Path, target: &Path) -> Result<PathBuf> {
    use std::process::Command;
    let folder = target.parent().context("a pasta Aplicativos não existe")?;
    std::fs::create_dir_all(folder)?;
    let installed = std::fs::read_to_string(target.join("Contents/Info.plist")).ok().and_then(|plist| plist_version(&plist));
    if keeps_installed(installed.as_deref(), updater::VERSION) {
        return Ok(target.to_path_buf());
    }
    let fresh = folder.join(".Aveia-mudanca.app");
    let old = folder.join(".Aveia-anterior.app");
    let _ = std::fs::remove_dir_all(&fresh);
    let _ = std::fs::remove_dir_all(&old);
    let copied = Command::new("/usr/bin/ditto").arg(bundle).arg(&fresh).output().context("o Mac não copiou o app")?;
    if !copied.status.success() {
        let _ = std::fs::remove_dir_all(&fresh);
        let reason = String::from_utf8_lossy(&copied.stderr).trim().to_string();
        return Err(anyhow!("a cópia falhou: {reason}"));
    }
    let _ = Command::new("/usr/bin/xattr").args(["-dr", "com.apple.quarantine"]).arg(&fresh).output();
    if target.exists() {
        std::fs::rename(target, &old).context("não consegui tirar a versão antiga de Aplicativos")?;
    }
    if let Err(error) = std::fs::rename(&fresh, target) {
        let _ = std::fs::rename(&old, target);
        let _ = std::fs::remove_dir_all(&fresh);
        return Err(error.into());
    }
    let _ = std::fs::remove_dir_all(&old);
    Ok(target.to_path_buf())
}

#[cfg(not(target_os = "macos"))]
fn place(_bundle: &Path, _target: &Path) -> Result<PathBuf> {
    Err(anyhow!("só o Mac move o app sozinho"))
}

fn move_to_applications(bundle: &Path) -> Result<PathBuf> {
    let mut failure = None;
    for target in targets(bundle, dirs::home_dir().as_deref())? {
        match place(bundle, &target) {
            Ok(placed) => return Ok(placed),
            Err(error) => {
                log::warn!("the app was not moved to an Applications folder: {error:#}");
                failure = Some(error);
            }
        }
    }
    Err(failure.unwrap_or_else(|| anyhow!("não achei a pasta Aplicativos")))
}

pub fn ask(ui: &Ui) {
    let Some((_, found)) = current() else { return };
    if *found == Spot::Updatable {
        return;
    }
    let state = ui.main.global::<MoveState>();
    state.set_spot(found.key().into());
    state.set_asked(true);
    ui.show_main();
}

fn recording(ui: &Ui) -> bool {
    let memory = ui.memory.borrow();
    memory.status.recording || memory.status.stopping
}

fn start_move(ui: &Ui) {
    let state = ui.main.global::<MoveState>();
    if recording(ui) {
        state.set_error(FINISH_RECORDING_FIRST.into());
        return;
    }
    let Some((bundle, _)) = current() else { return };
    state.set_busy(true);
    state.set_error(Default::default());
    state.set_detail(Default::default());
    let bundle = bundle.clone();
    std::thread::spawn(move || {
        let outcome = move_to_applications(&bundle);
        on_ui(move |ui| {
            let state = ui.main.global::<MoveState>();
            state.set_busy(false);
            match outcome {
                Ok(target) => {
                    log::info!("the app moved to Applications, reopening from there");
                    updater::relaunch(&target, InstallKind::MacApp, true);
                    ui.quit_now();
                }
                Err(error) => {
                    state.set_by_hand(true);
                    state.set_error(COULD_NOT_MOVE.into());
                    state.set_detail(error.to_string().into());
                }
            }
        });
    });
}

pub fn install(ui: &Ui) {
    let state = ui.main.global::<MoveState>();
    state.on_move(|| on_ui(|ui| start_move(ui)));
    state.on_later(|| on_ui(|ui| ui.main.global::<MoveState>().set_asked(false)));
    state.on_open_applications(|| {
        if let Err(error) = open::that_detached(APPLICATIONS) {
            log::warn!("the Applications folder did not open: {error}");
        }
    });
    state.on_quit(|| on_ui(|ui| ui.quit()));
    ask(ui);
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "/Users/lia";

    fn spot_of(bundle: &str, writable: bool) -> Spot {
        spot(Path::new(bundle), Some(Path::new(HOME)), |_| writable)
    }

    #[test]
    fn the_bundle_is_found_from_the_executable_inside_it() {
        assert_eq!(bundle_of(Path::new("/Volumes/ZumZum/Aveia.app/Contents/MacOS/aveia-desktop")), Some(PathBuf::from("/Volumes/ZumZum/Aveia.app")));
        assert_eq!(bundle_of(Path::new("/usr/bin/aveia-desktop")), None);
    }

    #[test]
    fn an_app_opened_from_the_installer_disk_is_asked_to_move() {
        assert_eq!(spot_of("/Volumes/ZumZum/Aveia.app", false), Spot::MountedVolume);
        assert_eq!(spot_of("/Volumes/ZumZum 1/Aveia.app", true), Spot::MountedVolume);
    }

    #[test]
    fn an_app_the_mac_moved_to_a_temporary_copy_is_asked_to_move() {
        assert_eq!(spot_of("/private/var/folders/x1/abc/T/AppTranslocation/6F1C-44A2/d/Aveia.app", false), Spot::Translocated);
        assert_eq!(spot_of("/Users/lia/Downloads/AppTranslocationNotes/Aveia.app", true), Spot::Updatable);
    }

    #[test]
    fn an_app_in_a_folder_it_cannot_write_is_asked_to_move() {
        assert_eq!(spot_of("/Users/Shared/Aveia.app", false), Spot::ReadOnlyFolder);
        assert_eq!(spot_of("/Users/lia/Downloads/Aveia.app", true), Spot::Updatable);
    }

    #[test]
    fn an_app_already_in_applications_stays_where_it_is() {
        assert_eq!(spot_of("/Applications/Aveia.app", false), Spot::Updatable);
        assert_eq!(spot_of("/Users/lia/Applications/Aveia.app", false), Spot::Updatable);
        assert_eq!(spot_of("/Applications/Tools/Aveia.app", false), Spot::ReadOnlyFolder);
    }

    #[test]
    fn the_move_tries_the_shared_applications_folder_before_the_personal_one() {
        let found = targets(Path::new("/Volumes/ZumZum/Aveia.app"), Some(Path::new(HOME))).unwrap();
        assert_eq!(found, vec![PathBuf::from("/Applications/Aveia.app"), PathBuf::from("/Users/lia/Applications/Aveia.app")]);
        assert_eq!(targets(Path::new("/Volumes/ZumZum/Aveia.app"), None).unwrap(), vec![PathBuf::from("/Applications/Aveia.app")]);
    }

    #[test]
    fn a_newer_copy_in_applications_is_kept_and_an_older_one_is_replaced() {
        let plist = "<dict>\n  <key>CFBundleName</key>\n  <string>Aveia</string>\n  <key>CFBundleShortVersionString</key>\n  <string>0.4.57</string>\n</dict>";
        assert_eq!(plist_version(plist).as_deref(), Some("0.4.57"));
        assert_eq!(plist_version("<dict><key>CFBundleName</key><string>Aveia</string></dict>"), None);
        assert!(keeps_installed(Some("0.4.57"), "0.4.56"));
        assert!(keeps_installed(Some("0.4.56"), "0.4.56"));
        assert!(!keeps_installed(Some("0.4.50"), "0.4.56"));
        assert!(!keeps_installed(None, "0.4.56"));
    }

    #[test]
    fn the_write_probe_tells_a_usable_folder_and_leaves_nothing_behind() {
        let folder = std::env::temp_dir().join(format!("zumzum-placement-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        assert!(writable(&folder));
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);
        assert!(!writable(&folder.join("missing")));
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
