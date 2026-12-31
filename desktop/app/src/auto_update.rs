use crate::updater::{self, Found, InstallKind};
use crate::{content, core, dictation, notice, on_ui, placement, Ui};
use anyhow::Result;
use aveia_core::update_gate::UpdateHold;
use serde::{Deserialize, Serialize};
use slint::ComponentHandle;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub const RETRY_EVERY_SECS: u64 = 30;
const SAME_VERSION_AGAIN_MS: i64 = 24 * 60 * 60 * 1000;
const ARRIVAL_MS: i64 = 10 * 60 * 1000;
const REST_AFTER_TYPING: Duration = Duration::from_secs(5 * 60);
const TIME_TO_READ_THE_NOTE: Duration = Duration::from_secs(3);
const ATTEMPT_FILE: &str = "update-attempt.json";
const UPDATING: &str = "Atualizando o ZumZum";

static WAITING: AtomicBool = AtomicBool::new(false);

#[derive(Debug)]
pub enum Outcome {
    Waiting,
    Installed,
    Failed(anyhow::Error),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Window {
    #[default]
    Front,
    Behind,
    Hidden,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Attempt {
    version: String,
    at: i64,
    #[serde(default)]
    pub window: Window,
    #[serde(default)]
    pub page: String,
    #[serde(default)]
    pub page_arg: String,
}

pub trait Steps {
    type Hold;
    fn at_rest(&self) -> bool;
    fn fetch(&self) -> Result<Vec<u8>>;
    fn verify(&self, bytes: &[u8]) -> Result<()>;
    fn hold(&self) -> Option<Self::Hold>;
    fn remember(&self);
    fn install(&self, bytes: &[u8]) -> Result<PathBuf>;
    fn restart(&self, path: PathBuf, hold: Self::Hold);
}

pub fn run(steps: &impl Steps) -> Outcome {
    if !steps.at_rest() {
        return Outcome::Waiting;
    }
    let bytes = match steps.fetch() {
        Ok(bytes) => bytes,
        Err(error) => return Outcome::Failed(error),
    };
    if let Err(error) = steps.verify(&bytes) {
        steps.remember();
        return Outcome::Failed(error);
    }
    let Some(hold) = steps.hold() else { return Outcome::Waiting };
    steps.remember();
    match steps.install(&bytes) {
        Ok(path) => {
            steps.restart(path, hold);
            Outcome::Installed
        }
        Err(error) => Outcome::Failed(error),
    }
}

pub fn installs_alone(kind: InstallKind) -> bool {
    matches!(kind, InstallKind::AppImage | InstallKind::MacApp | InstallKind::WindowsSetup)
}

fn tried_recently(attempt: Option<&Attempt>, version: &str, now: i64) -> bool {
    attempt.is_some_and(|attempt| attempt.version == version && (0..SAME_VERSION_AGAIN_MS).contains(&(now - attempt.at)))
}

fn just_arrived(attempt: &Attempt, current: &str, now: i64) -> bool {
    attempt.version == current && (0..ARRIVAL_MS).contains(&(now - attempt.at))
}

fn attempt_path() -> Result<PathBuf> {
    Ok(aveia_core::settings::data_dir()?.join(ATTEMPT_FILE))
}

fn last_attempt() -> Option<Attempt> {
    serde_json::from_str(&std::fs::read_to_string(attempt_path().ok()?).ok()?).ok()
}

fn remember_attempt(attempt: &Attempt) -> Result<()> {
    std::fs::write(attempt_path()?, serde_json::to_string(attempt)?)?;
    Ok(())
}

pub fn arrive() -> Option<Attempt> {
    let attempt = last_attempt()?;
    if attempt.version != updater::VERSION {
        return None;
    }
    if let Ok(path) = attempt_path() {
        let _ = std::fs::remove_file(path);
    }
    just_arrived(&attempt, updater::VERSION, aveia_core::api::now_millis()).then_some(attempt)
}

fn at_rest(ui: &Ui) -> bool {
    let typing = ui.memory.borrow().typed_at.is_some_and(|at| at.elapsed() < REST_AFTER_TYPING);
    !typing && !ui.main.get_link_asking() && !content::keys_in_use() && dictation::idle() && core().at_rest()
}

fn window_of(ui: &Ui) -> Window {
    match (ui.main.window().is_visible(), ui.memory.borrow().main_focused) {
        (false, _) => Window::Hidden,
        (true, false) => Window::Behind,
        (true, true) => Window::Front,
    }
}

fn page_of(ui: &Ui) -> (String, String) {
    let memory = ui.memory.borrow();
    (memory.page.clone(), memory.page_arg.clone())
}

fn ask_ui<T: Send + 'static>(question: impl FnOnce(&Ui) -> T + Send + 'static) -> Option<T> {
    let (answer, answered) = std::sync::mpsc::channel();
    on_ui(move |ui| {
        let _ = answer.send(question(ui));
    });
    answered.recv().ok()
}

struct Download {
    found: Found,
    server: String,
}

impl Steps for Download {
    type Hold = UpdateHold;

    fn at_rest(&self) -> bool {
        ask_ui(at_rest).unwrap_or(false)
    }

    fn fetch(&self) -> Result<Vec<u8>> {
        let started = Instant::now();
        let bytes = updater::fetch(&self.found, &self.server)?;
        std::thread::sleep(TIME_TO_READ_THE_NOTE.saturating_sub(started.elapsed()));
        Ok(bytes)
    }

    fn verify(&self, bytes: &[u8]) -> Result<()> {
        updater::verify(bytes, &self.found.entry.signature)
    }

    fn hold(&self) -> Option<UpdateHold> {
        ask_ui(|ui| if at_rest(ui) { core().hold_recordings() } else { None }).flatten()
    }

    fn remember(&self) {
        let (window, (page, page_arg)) = ask_ui(|ui| (window_of(ui), page_of(ui))).unwrap_or_default();
        let attempt = Attempt { version: self.found.version.clone(), at: aveia_core::api::now_millis(), window, page, page_arg };
        if let Err(error) = remember_attempt(&attempt) {
            log::warn!("the update attempt was not written down: {error:#}");
        }
    }

    fn install(&self, bytes: &[u8]) -> Result<PathBuf> {
        updater::install(&self.found, bytes, true)
    }

    fn restart(&self, path: PathBuf, hold: UpdateHold) {
        let found = self.found.clone();
        on_ui(move |_| restart_after_dictation(found, path, hold));
    }
}

fn restart_after_dictation(found: Found, path: PathBuf, hold: UpdateHold) {
    if !dictation::idle() {
        slint::Timer::single_shot(Duration::from_secs(1), move || restart_after_dictation(found, path, hold));
        return;
    }
    log::info!("version {} installed, reopening", found.version);
    on_ui(move |ui| {
        std::mem::forget(hold);
        updater::restart(ui, &found, Path::new(&path), window_of(ui) == Window::Front);
    });
}

fn show_updating(ui: &Ui, updating: bool) {
    ui.main.set_update_busy(updating);
    ui.main.set_update_by_itself(updating);
}

fn offer(ui: &Ui, found: &Found, message: String, tell: bool) {
    let fresh = updater::offer(ui, found);
    ui.main.set_update_message(message.into());
    if tell && fresh && ui.memory.borrow().settings.notify {
        notice::show("Atualização do ZumZum", &format!("A versão {} está pronta. Clique em Atualizar, no topo da janela do ZumZum.", found.version));
    }
}

fn wait(ui: &Ui, found: &Found) {
    WAITING.store(true, Ordering::Relaxed);
    log::info!("version {} waits for the recording, the pending audio or the person", found.version);
    offer(ui, found, format!("Versão {} disponível. O ZumZum se atualiza sozinho quando terminar o que está fazendo.", found.version), false);
}

pub fn arrived(ui: &Ui, found: Found, server: String) {
    WAITING.store(false, Ordering::Relaxed);
    if found.kind == InstallKind::MacApp && placement::misplaced() {
        let fresh = updater::offer(ui, &found);
        ui.main.set_update_message(format!("Versão {} disponível. Mova o ZumZum para Aplicativos para atualizar.", found.version).into());
        if fresh {
            placement::ask(ui);
        }
        return;
    }
    if !installs_alone(found.kind) || tried_recently(last_attempt().as_ref(), &found.version, aveia_core::api::now_millis()) {
        offer(ui, &found, format!("Versão {} disponível.", found.version), true);
        return;
    }
    if !at_rest(ui) {
        wait(ui, &found);
        return;
    }
    show_updating(ui, true);
    ui.main.set_update_message(UPDATING.into());
    std::thread::spawn(move || {
        let download = Download { found, server };
        let outcome = run(&download);
        let found = download.found;
        on_ui(move |ui| match outcome {
            Outcome::Installed => {}
            Outcome::Waiting => {
                show_updating(ui, false);
                wait(ui, &found);
            }
            Outcome::Failed(error) => {
                log::warn!("the app did not update itself to {}: {error:#}", found.version);
                show_updating(ui, false);
                offer(ui, &found, format!("Não consegui atualizar sozinho: {error}"), true);
                placement::ask(ui);
            }
        });
    });
}

pub fn retry() {
    if !WAITING.load(Ordering::Relaxed) {
        return;
    }
    on_ui(|ui| {
        if at_rest(ui) {
            updater::check_quietly();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    struct Rehearsal {
        rest: RefCell<Vec<bool>>,
        package: Vec<u8>,
        installs: bool,
        done: RefCell<Vec<&'static str>>,
        held: Cell<bool>,
    }

    impl Rehearsal {
        fn new(rest: &[bool]) -> Self {
            Self { rest: RefCell::new(rest.iter().rev().copied().collect()), package: updater::tests::PACKAGE.to_vec(), installs: true, done: RefCell::default(), held: Cell::new(false) }
        }

        fn note(&self, step: &'static str) {
            self.done.borrow_mut().push(step);
        }

        fn steps(&self) -> Vec<&'static str> {
            self.done.borrow().clone()
        }
    }

    impl Steps for Rehearsal {
        type Hold = ();

        fn at_rest(&self) -> bool {
            self.rest.borrow_mut().pop().unwrap_or(false)
        }

        fn fetch(&self) -> Result<Vec<u8>> {
            self.note("fetch");
            Ok(self.package.clone())
        }

        fn verify(&self, bytes: &[u8]) -> Result<()> {
            updater::tests::verify_with_the_test_key(bytes)
        }

        fn hold(&self) -> Option<()> {
            let rest = self.at_rest();
            self.held.set(rest);
            rest.then_some(())
        }

        fn remember(&self) {
            self.note("remember");
        }

        fn install(&self, _bytes: &[u8]) -> Result<PathBuf> {
            assert!(self.held.get(), "recordings have to be held before the app is replaced");
            self.note("install");
            if self.installs {
                Ok(PathBuf::from("/opt/Aveia.AppImage"))
            } else {
                Err(anyhow::anyhow!("no space left"))
            }
        }

        fn restart(&self, path: PathBuf, (): ()) {
            assert_eq!(path, PathBuf::from("/opt/Aveia.AppImage"));
            self.note("restart");
        }
    }

    fn attempt() -> Attempt {
        Attempt { version: "0.4.53".into(), at: 1_000_000, window: Window::Hidden, page: "nota".into(), page_arg: "abc-1".into() }
    }

    #[test]
    fn nothing_is_downloaded_while_recording_or_with_audio_waiting() {
        let rehearsal = Rehearsal::new(&[false]);
        assert!(matches!(run(&rehearsal), Outcome::Waiting));
        assert!(rehearsal.steps().is_empty());
    }

    #[test]
    fn a_recording_that_starts_during_the_download_is_not_interrupted() {
        let rehearsal = Rehearsal::new(&[true, false]);
        assert!(matches!(run(&rehearsal), Outcome::Waiting));
        assert_eq!(rehearsal.steps(), vec!["fetch"]);
    }

    #[test]
    fn a_package_with_the_wrong_signature_is_never_installed() {
        let mut rehearsal = Rehearsal::new(&[true, true]);
        rehearsal.package = b"pacote trocado".to_vec();
        let Outcome::Failed(error) = run(&rehearsal) else { panic!("the forged package went through") };
        assert_eq!(error.to_string(), "a assinatura da atualização não confere");
        assert_eq!(rehearsal.steps(), vec!["fetch", "remember"]);
    }

    #[test]
    fn the_app_opens_again_after_the_install() {
        let rehearsal = Rehearsal::new(&[true, true]);
        assert!(matches!(run(&rehearsal), Outcome::Installed));
        assert_eq!(rehearsal.steps(), vec!["fetch", "remember", "install", "restart"]);
    }

    #[test]
    fn a_failed_install_keeps_the_app_open() {
        let mut rehearsal = Rehearsal::new(&[true, true]);
        rehearsal.installs = false;
        assert!(matches!(run(&rehearsal), Outcome::Failed(_)));
        assert_eq!(rehearsal.steps(), vec!["fetch", "remember", "install"]);
    }

    #[test]
    fn only_packages_that_need_no_password_install_alone() {
        assert!([InstallKind::AppImage, InstallKind::MacApp, InstallKind::WindowsSetup].into_iter().all(installs_alone));
        assert!(![InstallKind::Deb, InstallKind::Rpm].into_iter().any(installs_alone));
    }

    #[test]
    fn the_same_version_is_not_tried_again_on_the_same_day() {
        let attempt = attempt();
        assert!(tried_recently(Some(&attempt), "0.4.53", 1_000_000 + 60_000));
        assert!(!tried_recently(Some(&attempt), "0.4.54", 1_000_000 + 60_000));
        assert!(!tried_recently(Some(&attempt), "0.4.53", 1_000_000 + SAME_VERSION_AGAIN_MS));
        assert!(!tried_recently(Some(&attempt), "0.4.53", 900_000));
        assert!(!tried_recently(None, "0.4.53", 1_000_000));
    }

    #[test]
    fn the_window_and_the_open_note_come_back_the_way_they_were() {
        let attempt = attempt();
        assert!(just_arrived(&attempt, "0.4.53", 1_020_000));
        assert!(!just_arrived(&attempt, "0.4.52", 1_020_000));
        assert!(!just_arrived(&attempt, "0.4.53", 1_000_000 + ARRIVAL_MS));
        let written = serde_json::to_string(&attempt).unwrap();
        assert_eq!(serde_json::from_str::<Attempt>(&written).unwrap(), attempt);
        let older: Attempt = serde_json::from_str(r#"{"version":"0.4.53","at":1,"window":"behind"}"#).unwrap();
        assert_eq!((older.window, older.page.as_str()), (Window::Behind, ""));
    }
}
