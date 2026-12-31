use super::{client, copy_text, current, go, shared, spawn, text, with_pages, Pages};
use crate::{KeysState, LinkedDeviceRow, MainWindow};
use aveia_core::device_link::{self, Incoming, NewStep, Pending, Verdict};
use aveia_core::keys::{self, KeyState, Keychain, Setup};
use aveia_core::library::ApiError;
use aveia_core::linked_devices::LinkedDevice;
use slint::{ComponentHandle, ModelRc, SharedString, TimerMode, VecModel};
use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

const FILE_NAME: &str = "zumzum-codigos-de-recuperacao.txt";
const FOLLOW_EVERY: Duration = Duration::from_secs(2);
const WATCH_EVERY: Duration = Duration::from_secs(8);
const LINK_GONE: &str = "O pedido foi recusado ou venceu. Peça de novo.";
const UNLINK_FAILED: &str = "Não consegui desligar agora. Confira a internet e tente de novo.";

#[derive(Default)]
pub struct KeysPage {
    email: RefCell<Option<String>>,
    codes: RefCell<Vec<String>>,
    generation: RefCell<u64>,
    pending: RefCell<Option<Arc<Pending>>>,
    return_stage: RefCell<String>,
    follow_timer: slint::Timer,
    following: Cell<bool>,
    watch_timer: slint::Timer,
    watching: Cell<bool>,
    incoming: RefCell<Option<Incoming>>,
    devices: RefCell<Vec<LinkedDevice>>,
    devices_generation: Cell<u64>,
}

pub fn device_detail(device: &LinkedDevice) -> String {
    let kind = if device.is_browser() { "Navegador" } else { "Computador" };
    let linked = text::day_month_of(&device.created_at);
    match device.last_used_at.as_deref().map(text::day_month_time_of).filter(|used| !used.is_empty()) {
        Some(used) => format!("{kind} · ligado em {linked} · usado em {used}"),
        None => format!("{kind} · ligado em {linked}"),
    }
}

fn requester(from_browser: bool) -> &'static str {
    if from_browser {
        "navegador"
    } else {
        "computador novo"
    }
}

pub fn incoming_gone(from_browser: bool) -> String {
    format!("O pedido foi cancelado ou venceu. Para tentar de novo, peça de novo no {}.", requester(from_browser))
}

pub fn approved_text(from_browser: bool) -> String {
    format!("O {} já abre as suas reuniões.", requester(from_browser))
}

pub fn not_ready_text(from_browser: bool) -> String {
    format!("O {} ainda não mostrou o código. Espere alguns segundos e tente de novo.", requester(from_browser))
}

pub fn cancelled_text(from_browser: bool) -> String {
    format!("O código foi digitado errado 3 vezes. Para tentar de novo, peça de novo no {}.", requester(from_browser))
}

pub fn refused_text(from_browser: bool) -> String {
    format!("O {} não recebeu a chave das suas reuniões.", requester(from_browser))
}

pub fn incoming_title(from_browser: bool) -> &'static str {
    if from_browser {
        "Um navegador quer entrar"
    } else {
        "Um computador novo quer entrar"
    }
}

pub fn status_of(state: KeyState) -> &'static str {
    match state {
        KeyState::Ready => "ready",
        KeyState::Missing => "missing",
        KeyState::NeedsRecovery => "recover",
        KeyState::Replaced => "replaced",
    }
}

pub fn stage_of(state: KeyState) -> &'static str {
    match state {
        KeyState::Ready => "",
        KeyState::Missing => "intro",
        KeyState::NeedsRecovery => "recover",
        KeyState::Replaced => "replaced",
    }
}

pub fn blocking_stage(status: &str) -> Option<&'static str> {
    match status {
        "missing" => Some("intro"),
        "recover" => Some("recover"),
        "replaced" => Some("replaced"),
        _ => None,
    }
}

pub fn loses_work_on_restart(stage: &str, typed: &str, busy: bool) -> bool {
    matches!(stage, "codes" | "check" | "link" | "approve") || !typed.is_empty() || busy
}

pub fn in_use(window: &MainWindow) -> bool {
    let state = window.global::<KeysState>();
    loses_work_on_restart(&state.get_stage(), &state.get_typed(), state.get_busy() || state.get_status_busy())
}

pub fn codes_text(codes: &[String]) -> String {
    let lines: Vec<String> = codes.iter().enumerate().map(|(index, code)| format!("{}. {code}", index + 1)).collect();
    format!("Códigos de recuperação do ZumZum\nCada código vale uma vez. Guarde num gerenciador de senhas.\n\n{}\n", lines.join("\n"))
}

pub fn pick_number(seed: u128) -> i32 {
    (seed % 10) as i32 + 1
}

fn set_codes(window: &MainWindow, codes: &[String]) {
    let model: Vec<SharedString> = codes.iter().map(shared).collect();
    window.global::<KeysState>().set_codes(ModelRc::new(VecModel::from(model)));
}

fn forget_codes(pages: &Pages, window: &MainWindow) {
    pages.keys.codes.borrow_mut().clear();
    set_codes(window, &[]);
}

fn show_stage(window: &MainWindow, stage: &str) {
    let state = window.global::<KeysState>();
    state.set_stage(shared(stage));
    state.set_busy(false);
    state.set_error(SharedString::new());
    state.set_link_error(SharedString::new());
    state.set_notice(SharedString::new());
    state.set_typed(SharedString::new());
}

fn show_done(window: &MainWindow, title: &str, detail: &str) {
    let state = window.global::<KeysState>();
    state.set_done_title(shared(title));
    state.set_done_text(shared(detail));
    show_stage(window, "link-done");
}

pub fn wrong_code_message(attempts_left: u8) -> String {
    match attempts_left {
        1 => "Esse código não confere. Resta 1 tentativa.".to_string(),
        left => format!("Esse código não confere. Restam {left} tentativas."),
    }
}

fn finish(pages: &Pages, window: &MainWindow) {
    forget_codes(pages, window);
    let state = window.global::<KeysState>();
    state.set_saved(false);
    state.set_renewing(false);
    show_stage(window, "");
}

pub fn account(end_to_end: bool, email: &str) {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<KeysState>();
    if !end_to_end || email.is_empty() {
        pages.keys.email.replace(None);
        *pages.keys.generation.borrow_mut() += 1;
        pages.keys.watch_timer.stop();
        drop_pending(&pages);
        pages.keys.incoming.replace(None);
        forget_devices(&pages, &window);
        finish(&pages, &window);
        state.set_active(false);
        state.set_status(SharedString::new());
        return;
    }
    if pages.keys.email.borrow().as_deref() == Some(email) {
        return;
    }
    pages.keys.email.replace(Some(email.to_string()));
    forget_devices(&pages, &window);
    state.set_active(true);
    pages.keys.watch_timer.start(TimerMode::Repeated, WATCH_EVERY, watch);
    look(&pages, &window, true);
    name_this_computer();
}

pub fn load_status(pages: &Pages, window: &MainWindow) {
    if window.global::<KeysState>().get_active() {
        look(pages, window, false);
        load_devices(pages, window);
    }
}

fn name_this_computer() {
    spawn(async move {
        let result = match client().await {
            Ok(client) => client.name_this_device(&device_link::device_label()).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        if let Err(error) = result {
            log::info!("this computer did not send its name: {error}");
        }
    });
}

fn forget_devices(pages: &Pages, window: &MainWindow) {
    pages.keys.devices_generation.set(pages.keys.devices_generation.get() + 1);
    pages.keys.devices.borrow_mut().clear();
    let state = window.global::<KeysState>();
    state.set_devices(ModelRc::new(VecModel::<LinkedDeviceRow>::default()));
    state.set_devices_loaded(false);
    state.set_devices_busy(false);
    state.set_devices_error(SharedString::new());
    state.set_unlink_id(SharedString::new());
    state.set_unlink_busy(false);
}

fn show_devices(pages: &Pages, window: &MainWindow, devices: Vec<LinkedDevice>) {
    let rows: Vec<LinkedDeviceRow> = devices
        .iter()
        .map(|device| LinkedDeviceRow { id: shared(&device.id), label: shared(&device.label), detail: shared(device_detail(device)), browser: device.is_browser(), current: device.current })
        .collect();
    let state = window.global::<KeysState>();
    state.set_devices(ModelRc::new(VecModel::from(rows)));
    state.set_devices_loaded(true);
    pages.keys.devices.replace(devices);
}

fn load_devices(pages: &Pages, window: &MainWindow) {
    let generation = pages.keys.devices_generation.get() + 1;
    pages.keys.devices_generation.set(generation);
    let state = window.global::<KeysState>();
    state.set_devices_busy(true);
    state.set_devices_error(SharedString::new());
    spawn(async move {
        let result = match client().await {
            Ok(client) => client.linked_devices().await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if pages.keys.devices_generation.get() != generation {
                return;
            }
            let state = window.global::<KeysState>();
            state.set_devices_busy(false);
            match result {
                Ok(devices) => show_devices(pages, window, devices),
                Err(error) => {
                    log::warn!("could not list the account's devices: {error}");
                    state.set_devices_error(shared("O servidor não respondeu. Confira a internet e tente de novo."));
                }
            }
        });
    });
}

fn reload_devices() {
    if let Some((pages, window)) = current() {
        load_devices(&pages, &window);
    }
}

fn ask_unlink(id: SharedString) {
    let Some((pages, window)) = current() else { return };
    let Some(device) = pages.keys.devices.borrow().iter().find(|device| device.id == id.as_str() && !device.current).cloned() else { return };
    let state = window.global::<KeysState>();
    state.set_unlink_label(shared(&device.label));
    state.set_unlink_error(SharedString::new());
    state.set_unlink_busy(false);
    state.set_unlink_id(shared(&device.id));
}

fn keep_device() {
    if let Some((_, window)) = current() {
        let state = window.global::<KeysState>();
        state.set_unlink_id(SharedString::new());
        state.set_unlink_error(SharedString::new());
    }
}

fn unlink_device() {
    let Some((_, window)) = current() else { return };
    let state = window.global::<KeysState>();
    let id = state.get_unlink_id().to_string();
    if id.is_empty() || state.get_unlink_busy() {
        return;
    }
    state.set_unlink_busy(true);
    state.set_unlink_error(SharedString::new());
    spawn(async move {
        let result = match client().await {
            Ok(client) => client.unlink_device(&id).await.map_err(|error| error.downcast_ref::<ApiError>().map(|found| found.message.clone()).unwrap_or_else(|| UNLINK_FAILED.to_string())),
            Err(_) => Err(UNLINK_FAILED.to_string()),
        };
        with_pages(move |pages, window| {
            let state = window.global::<KeysState>();
            state.set_unlink_busy(false);
            match result {
                Ok(()) => {
                    let left: Vec<LinkedDevice> = pages.keys.devices.borrow().iter().filter(|device| device.id != id).cloned().collect();
                    show_devices(pages, window, left);
                    state.set_unlink_id(SharedString::new());
                    load_devices(pages, window);
                }
                Err(message) => {
                    log::warn!("could not unlink a device: {message}");
                    state.set_unlink_error(shared(message));
                }
            }
        });
    });
}

async fn read_status() -> Result<(KeyState, usize), String> {
    let client = client().await?;
    let state = keys::key_state(&client, &Keychain).await.map_err(|error| error.to_string())?;
    let left = match state {
        KeyState::Ready => client.own_key().await.map_err(|error| error.to_string())?.map(|key| key.recovery_slots.len()).unwrap_or_default(),
        _ => 0,
    };
    Ok((state, left))
}

fn look(pages: &Pages, window: &MainWindow, open: bool) {
    let generation = {
        let mut generation = pages.keys.generation.borrow_mut();
        *generation += 1;
        *generation
    };
    let state = window.global::<KeysState>();
    state.set_status_busy(true);
    state.set_status_error(SharedString::new());
    spawn(async move {
        let result = read_status().await;
        with_pages(move |pages, window| {
            if *pages.keys.generation.borrow() != generation {
                return;
            }
            let state = window.global::<KeysState>();
            state.set_status_busy(false);
            match result {
                Ok((key_state, left)) => {
                    state.set_status(shared(status_of(key_state)));
                    state.set_codes_left(i32::try_from(left).unwrap_or_default());
                    if (open || blocking_stage(status_of(key_state)).is_some()) && state.get_stage().is_empty() {
                        show_stage(window, stage_of(key_state));
                    }
                }
                Err(error) => {
                    log::warn!("could not read the account key state: {error}");
                    state.set_status(shared("failed"));
                    state.set_status_error(shared("O servidor não respondeu. Confira a internet e tente de novo."));
                }
            }
        });
    });
}

fn start() {
    let Some((pages, window)) = current() else { return };
    let Some(email) = pages.keys.email.borrow().clone() else { return };
    let state = window.global::<KeysState>();
    state.set_busy(true);
    state.set_error(SharedString::new());
    spawn(async move {
        let result = match client().await {
            Ok(client) => keys::set_up(&client, &Keychain, &email).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| match result {
            Ok(Setup::Created { codes, .. }) => {
                let codes: Vec<String> = codes.iter().map(|code| code.display()).collect();
                set_codes(window, &codes);
                pages.keys.codes.replace(codes);
                window.global::<KeysState>().set_saved(false);
                show_stage(window, "codes");
            }
            Ok(Setup::Ready { .. }) => {
                finish(pages, window);
                look(pages, window, false);
            }
            Ok(Setup::NeedsRecovery) => show_stage(window, "recover"),
            Ok(Setup::Replaced { .. }) => show_stage(window, "replaced"),
            Err(error) => {
                log::warn!("could not create the account key: {error}");
                let state = window.global::<KeysState>();
                state.set_busy(false);
                state.set_error(shared("Não consegui preparar a sua chave. Confira a internet e tente de novo."));
            }
        });
    });
}

fn copy() {
    let Some((pages, window)) = current() else { return };
    let text = codes_text(&pages.keys.codes.borrow());
    let notice = if copy_text(&text) { "Copiado" } else { "Não consegui copiar" };
    window.global::<KeysState>().set_notice(shared(notice));
}

fn download_path() -> Option<PathBuf> {
    dirs::download_dir().or_else(dirs::home_dir).map(|folder| folder.join(FILE_NAME))
}

pub fn saved_notice(path: &std::path::Path) -> String {
    let folder = path.parent().and_then(|folder| folder.file_name()).map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    format!("Salvo na pasta {folder} como {FILE_NAME}")
}

fn write_private(path: &PathBuf, text: &str) -> std::io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(path)?;
    #[cfg(unix)]
    file.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
    std::io::Write::write_all(&mut file, text.as_bytes())
}

fn download() {
    let Some((pages, window)) = current() else { return };
    let text = codes_text(&pages.keys.codes.borrow());
    let notice = match download_path() {
        Some(path) => match write_private(&path, &text) {
            Ok(()) => saved_notice(&path),
            Err(error) => {
                log::warn!("could not save the recovery codes file: {error}");
                "Não consegui salvar o arquivo".to_string()
            }
        },
        None => "Não achei a pasta de downloads".to_string(),
    };
    window.global::<KeysState>().set_notice(shared(notice));
}

fn confirm_saved() {
    let Some((_, window)) = current() else { return };
    let seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|elapsed| elapsed.as_nanos()).unwrap_or_default();
    show_stage(&window, "check");
    window.global::<KeysState>().set_check_number(pick_number(seed));
}

fn check() {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<KeysState>();
    let number = state.get_check_number();
    let matches = pages.keys.codes.borrow().get((number - 1).max(0) as usize).is_some_and(|code| keys::code_matches(&state.get_typed(), code));
    if matches {
        finish(&pages, &window);
        look(&pages, &window, false);
    } else {
        state.set_error(shared(format!("Esse não é o código {number}. Confira e tente de novo.")));
    }
}

fn show_again() {
    if let Some((_, window)) = current() {
        show_stage(&window, "codes");
    }
}

fn recover() {
    let Some((_, window)) = current() else { return };
    let state = window.global::<KeysState>();
    let typed = state.get_typed().to_string();
    state.set_busy(true);
    state.set_error(SharedString::new());
    spawn(async move {
        let result = match client().await {
            Ok(client) => keys::recover(&client, &Keychain, &typed).await.map(|_| ()).map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| match result {
            Ok(()) => {
                finish(pages, window);
                look(pages, window, false);
                (pages.host.refresh_meetings)();
            }
            Err(error) => {
                let state = window.global::<KeysState>();
                state.set_busy(false);
                state.set_error(shared(error));
            }
        });
    });
}

fn retry() {
    if let Some((pages, window)) = current() {
        look(&pages, &window, false);
    }
}

fn later() {
    let Some((pages, window)) = current() else { return };
    match blocking_stage(&window.global::<KeysState>().get_status()) {
        Some(stage) => show_stage(&window, stage),
        None => finish(&pages, &window),
    }
}

fn switch_account() {
    go("configuracoes", "voce");
}

fn open_stage(stage: SharedString) {
    if let Some((_, window)) = current() {
        show_stage(&window, &stage);
    }
}

fn renew() {
    let Some((_, window)) = current() else { return };
    let state = window.global::<KeysState>();
    if state.get_status_busy() {
        return;
    }
    state.set_status_busy(true);
    state.set_status_error(SharedString::new());
    spawn(async move {
        let result = async {
            let identity = keys::current_identity().map_err(|error| error.to_string())?.ok_or_else(|| "Este computador ainda não tem a chave das reuniões.".to_string())?;
            let client = client().await?;
            keys::renew_codes(&client, &identity).await.map_err(|error| error.to_string())
        }
        .await;
        with_pages(move |pages, window| {
            let state = window.global::<KeysState>();
            state.set_status_busy(false);
            match result {
                Ok(codes) => {
                    let codes: Vec<String> = codes.iter().map(|code| code.display()).collect();
                    state.set_codes_left(i32::try_from(codes.len()).unwrap_or_default());
                    set_codes(window, &codes);
                    pages.keys.codes.replace(codes);
                    state.set_saved(false);
                    state.set_renewing(true);
                    show_stage(window, "codes");
                }
                Err(error) => {
                    log::warn!("could not renew the recovery codes: {error}");
                    state.set_status_error(shared(error));
                }
            }
        });
    });
}

pub fn wire(window: &MainWindow) {
    let state = window.global::<KeysState>();
    state.on_start(start);
    state.on_copy(copy);
    state.on_download(download);
    state.on_confirm_saved(confirm_saved);
    state.on_check(check);
    state.on_show_again(show_again);
    state.on_recover(recover);
    state.on_retry(retry);
    state.on_later(later);
    state.on_switch_account(switch_account);
    state.on_open_stage(open_stage);
    state.on_renew(renew);
    state.on_ask_link(ask_link);
    state.on_cancel_link(cancel_link);
    state.on_approve_link(approve_link);
    state.on_refuse_link(refuse_link);
    state.on_load_devices(reload_devices);
    state.on_ask_unlink(ask_unlink);
    state.on_keep_device(keep_device);
    state.on_unlink_device(unlink_device);
}

fn drop_pending(pages: &Pages) {
    pages.keys.follow_timer.stop();
    if let Some(pending) = pages.keys.pending.borrow_mut().take() {
        spawn(async move {
            if let Ok(client) = client().await {
                if let Err(error) = device_link::give_up(&client, &pending).await {
                    log::info!("the device link request was not cancelled: {error}");
                }
            }
        });
    }
}

fn ask_link() {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<KeysState>();
    let stage = state.get_stage().to_string();
    if stage == "recover" || stage == "replaced" {
        pages.keys.return_stage.replace(stage.clone());
    }
    pages.keys.follow_timer.stop();
    pages.keys.pending.replace(None);
    state.set_busy(true);
    state.set_error(SharedString::new());
    state.set_link_error(SharedString::new());
    spawn(async move {
        let result = match client().await {
            Ok(client) => device_link::ask(&client, &device_link::device_label()).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<KeysState>();
            match result {
                Ok(pending) => {
                    pages.keys.pending.replace(Some(Arc::new(pending)));
                    state.set_link_code(SharedString::new());
                    state.set_link_ended(false);
                    show_stage(window, "link");
                    pages.keys.follow_timer.start(TimerMode::Repeated, FOLLOW_EVERY, follow);
                }
                Err(error) => {
                    log::warn!("could not ask the other computer: {error}");
                    state.set_busy(false);
                    if state.get_stage() == "link" {
                        state.set_error(shared(error));
                    } else {
                        state.set_link_error(shared(error));
                    }
                }
            }
        });
    });
}

fn follow() {
    let Some((pages, _)) = current() else { return };
    if pages.keys.following.get() {
        return;
    }
    let Some(pending) = pages.keys.pending.borrow().clone() else {
        pages.keys.follow_timer.stop();
        return;
    };
    let id = pending.id.clone();
    pages.keys.following.set(true);
    spawn(async move {
        let result = match client().await {
            Ok(client) => device_link::follow(&client, &pending, &Keychain).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            pages.keys.following.set(false);
            if pages.keys.pending.borrow().as_ref().map(|pending| pending.id.as_str()) != Some(id.as_str()) {
                return;
            }
            let state = window.global::<KeysState>();
            match result {
                Ok(NewStep::Waiting) => state.set_error(SharedString::new()),
                Ok(NewStep::Code(code)) => {
                    state.set_link_code(shared(code));
                    state.set_error(SharedString::new());
                }
                Ok(NewStep::Linked) => {
                    pages.keys.follow_timer.stop();
                    pages.keys.pending.replace(None);
                    show_done(window, "Pronto", "Este computador já abre as suas reuniões.");
                    look(pages, window, false);
                    (pages.host.refresh_meetings)();
                }
                Ok(NewStep::Gone) => {
                    pages.keys.follow_timer.stop();
                    pages.keys.pending.replace(None);
                    state.set_link_ended(true);
                    state.set_link_code(SharedString::new());
                    if state.get_error().is_empty() {
                        state.set_error(shared(LINK_GONE));
                    }
                }
                Err(error) => {
                    log::warn!("the device link did not advance: {error}");
                    state.set_error(shared(error));
                }
            }
        });
    });
}

fn cancel_link() {
    let Some((pages, window)) = current() else { return };
    drop_pending(&pages);
    let back = pages.keys.return_stage.borrow().clone();
    show_stage(&window, if back.is_empty() { "recover" } else { &back });
}

pub fn looks_again(active: bool, status: &str, busy: bool, stage: &str) -> bool {
    active && status == "failed" && !busy && stage.is_empty()
}

fn watch() {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<KeysState>();
    let stage = state.get_stage();
    if looks_again(state.get_active(), &state.get_status(), state.get_status_busy(), &stage) {
        look(&pages, &window, false);
        return;
    }
    if !state.get_active() || state.get_status() != "ready" || pages.keys.watching.get() || !(stage.is_empty() || stage == "approve") {
        return;
    }
    pages.keys.watching.set(true);
    spawn(async move {
        let result = async {
            let identity = keys::current_identity().map_err(|error| error.to_string())?.ok_or_else(|| "this computer has no account key".to_string())?;
            let client = client().await?;
            device_link::incoming(&client, &identity).await.map_err(|error| error.to_string())
        }
        .await;
        with_pages(move |pages, window| {
            pages.keys.watching.set(false);
            match result {
                Ok(found) => show_incoming(pages, window, found),
                Err(error) => log::info!("device link requests were not checked: {error}"),
            }
        });
    });
}

fn show_incoming(pages: &Pages, window: &MainWindow, found: Option<Incoming>) {
    let state = window.global::<KeysState>();
    let stage = state.get_stage().to_string();
    let Some(incoming) = found else {
        if stage == "approve" && !state.get_busy() {
            pages.keys.incoming.replace(None);
            show_done(window, "Pedido encerrado", &incoming_gone(state.get_incoming_browser()));
        }
        return;
    };
    if !(stage.is_empty() || stage == "approve") {
        return;
    }
    let fresh = pages.keys.incoming.borrow().as_ref().is_none_or(|shown| shown.id != incoming.id);
    state.set_incoming_label(shared(&incoming.label));
    state.set_incoming_time(shared(text::clock_of(&incoming.created_at)));
    state.set_incoming_browser(incoming.from_browser);
    if stage.is_empty() || fresh {
        show_stage(window, "approve");
    }
    if stage.is_empty() {
        (pages.host.show_window)();
        if fresh {
            crate::notice::show(incoming_title(incoming.from_browser), "Abra o ZumZum para aprovar ou recusar.");
        }
    }
    pages.keys.incoming.replace(Some(incoming));
}

fn approve_link() {
    let Some((pages, window)) = current() else { return };
    let Some(id) = pages.keys.incoming.borrow().as_ref().map(|incoming| incoming.id.clone()) else { return };
    let state = window.global::<KeysState>();
    if state.get_busy() {
        return;
    }
    let typed = state.get_typed().to_string();
    state.set_busy(true);
    state.set_error(SharedString::new());
    spawn(async move {
        let result = async {
            let identity = keys::current_identity().map_err(|error| error.to_string())?.ok_or_else(|| "this computer has no account key".to_string())?;
            let client = client().await?;
            device_link::approve(&client, &identity, &id, &typed).await.map_err(|error| error.to_string())
        }
        .await;
        with_pages(move |pages, window| {
            let state = window.global::<KeysState>();
            state.set_busy(false);
            let from_browser = state.get_incoming_browser();
            match result {
                Ok(Verdict::Approved) => {
                    pages.keys.incoming.replace(None);
                    show_done(window, "Pronto", &approved_text(from_browser));
                    if from_browser {
                        load_devices(pages, window);
                    }
                }
                Ok(Verdict::Incomplete) => state.set_error(shared("Digite os 8 números do código.")),
                Ok(Verdict::NotReady) => state.set_error(shared(not_ready_text(from_browser))),
                Ok(Verdict::WrongCode { attempts_left }) => {
                    state.set_typed(SharedString::new());
                    state.set_error(shared(wrong_code_message(attempts_left)));
                }
                Ok(Verdict::Cancelled) => {
                    pages.keys.incoming.replace(None);
                    show_done(window, "Pedido cancelado", &cancelled_text(from_browser));
                }
                Ok(Verdict::Gone) => {
                    pages.keys.incoming.replace(None);
                    show_done(window, "Pedido encerrado", &incoming_gone(from_browser));
                }
                Err(error) => {
                    log::warn!("could not approve the new computer: {error}");
                    state.set_error(shared("Não consegui aprovar agora. Confira a internet e tente de novo."));
                }
            }
        });
    });
}

fn refuse_link() {
    let Some((pages, window)) = current() else { return };
    let Some(id) = pages.keys.incoming.borrow().as_ref().map(|incoming| incoming.id.clone()) else { return };
    let state = window.global::<KeysState>();
    if state.get_busy() {
        return;
    }
    state.set_busy(true);
    state.set_error(SharedString::new());
    spawn(async move {
        let result = match client().await {
            Ok(client) => device_link::refuse(&client, &id).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<KeysState>();
            state.set_busy(false);
            match result {
                Ok(()) => {
                    pages.keys.incoming.replace(None);
                    show_done(window, "Pedido recusado", &refused_text(state.get_incoming_browser()));
                }
                Err(error) => {
                    log::warn!("could not refuse the new computer: {error}");
                    state.set_error(shared("Não consegui recusar agora. Confira a internet e tente de novo."));
                }
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_key_check_is_tried_again_only_while_nothing_else_is_open() {
        assert!(looks_again(true, "failed", false, ""));
        assert!(!looks_again(true, "failed", true, ""));
        assert!(!looks_again(true, "failed", false, "recover"));
        assert!(!looks_again(false, "failed", false, ""));
        for status in ["ready", "missing", "recover", "replaced", ""] {
            assert!(!looks_again(true, status, false, ""));
        }
    }

    #[test]
    fn a_computer_without_a_working_key_stays_on_the_key_screen() {
        assert_eq!(blocking_stage("missing"), Some("intro"));
        assert_eq!(blocking_stage("recover"), Some("recover"));
        assert_eq!(blocking_stage("replaced"), Some("replaced"));
        for status in ["ready", "failed", ""] {
            assert_eq!(blocking_stage(status), None, "{status}");
        }
    }

    #[test]
    fn an_update_waits_while_a_restart_would_lose_the_codes_or_the_link() {
        for stage in ["codes", "check", "link", "approve"] {
            assert!(loses_work_on_restart(stage, "", false), "{stage}");
        }
        for stage in ["", "intro", "recover", "replaced", "link-done"] {
            assert!(!loses_work_on_restart(stage, "", false), "{stage}");
        }
        assert!(loses_work_on_restart("recover", "ABCD", false));
        assert!(loses_work_on_restart("", "", true));
    }

    #[test]
    fn each_key_state_has_a_settings_status() {
        assert_eq!(status_of(KeyState::Ready), "ready");
        assert_eq!(status_of(KeyState::Missing), "missing");
        assert_eq!(status_of(KeyState::NeedsRecovery), "recover");
        assert_eq!(status_of(KeyState::Replaced), "replaced");
    }

    #[test]
    fn each_key_state_opens_its_screen() {
        assert_eq!(stage_of(KeyState::Ready), "");
        assert_eq!(stage_of(KeyState::Missing), "intro");
        assert_eq!(stage_of(KeyState::NeedsRecovery), "recover");
        assert_eq!(stage_of(KeyState::Replaced), "replaced");
    }

    #[test]
    fn the_saved_file_numbers_every_code() {
        let codes: Vec<String> = (0..10).map(|index| format!("AAAA-BBBB-CCCC-DDD{index}")).collect();
        let text = codes_text(&codes);
        assert!(text.contains("1. AAAA-BBBB-CCCC-DDD0"));
        assert!(text.contains("10. AAAA-BBBB-CCCC-DDD9"));
    }

    #[test]
    fn the_saved_notice_names_only_the_folder_and_the_file() {
        let path = std::path::Path::new("/home/lia/Downloads").join(FILE_NAME);
        assert_eq!(saved_notice(&path), format!("Salvo na pasta Downloads como {FILE_NAME}"));
    }

    #[cfg(unix)]
    #[test]
    fn an_old_codes_file_ends_readable_only_by_its_owner() {
        use std::os::unix::fs::PermissionsExt;
        let folder = std::env::temp_dir().join(format!("zumzum-keys-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join(FILE_NAME);
        std::fs::write(&path, "old").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        write_private(&path, "new").unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new");
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_wrong_code_says_how_many_tries_are_left() {
        assert_eq!(wrong_code_message(2), "Esse código não confere. Restam 2 tentativas.");
        assert_eq!(wrong_code_message(1), "Esse código não confere. Resta 1 tentativa.");
    }

    #[test]
    fn a_request_from_a_browser_never_says_computer() {
        for text in [incoming_title(true).to_string(), incoming_gone(true), approved_text(true), not_ready_text(true), cancelled_text(true), refused_text(true)] {
            assert!(text.contains("navegador"), "{text}");
            assert!(!text.contains("computador"), "{text}");
        }
        assert_eq!(incoming_title(false), "Um computador novo quer entrar");
        assert_eq!(approved_text(false), "O computador novo já abre as suas reuniões.");
        assert_eq!(incoming_gone(false), "O pedido foi cancelado ou venceu. Para tentar de novo, peça de novo no computador novo.");
        assert_eq!(refused_text(true), "O navegador não recebeu a chave das suas reuniões.");
    }

    #[test]
    fn each_device_says_its_kind_when_it_was_linked_and_last_used() {
        use chrono::{Local, TimeZone};
        let at = |day: u32, hour: u32| Local.with_ymd_and_hms(2026, 12, day, hour, 5, 0).unwrap().to_rfc3339();
        let browser = LinkedDevice { id: "b".into(), kind: "web".into(), label: "Chrome no Mac".into(), created_at: at(3, 9), last_used_at: Some(at(18, 14)), current: false };
        assert_eq!(device_detail(&browser), "Navegador · ligado em 3 de dezembro · usado em 18 de dezembro, às 14:05");
        let computer = LinkedDevice { kind: "app".into(), last_used_at: None, ..browser };
        assert_eq!(device_detail(&computer), "Computador · ligado em 3 de dezembro");
    }

    #[test]
    fn the_code_to_check_is_one_of_the_ten() {
        assert!((0..1000u128).map(pick_number).all(|number| (1..=10).contains(&number)));
    }
}
