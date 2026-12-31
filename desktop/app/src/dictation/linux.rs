use super::{Delivery, Readiness, Sender};
use aveia_core::dictation::{Hotkey, Input};
use evdev::uinput::VirtualDevice;
use evdev::{AttributeSet, EventType, InputEvent, KeyCode};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::xproto::ConnectionExt;

const POLL: Duration = Duration::from_millis(25);
const RETRY: Duration = Duration::from_secs(5);
const RESCAN: Duration = Duration::from_secs(5);
const KEY_GAP: Duration = Duration::from_millis(12);
const UINPUT: &str = "/dev/uinput";
const PASTER_NAME: &str = "aveia-colar";
const CONTROL_R: u32 = 0xffe4;
const ALT_L: u32 = 0xffe9;
const ALT_R: u32 = 0xffea;
const ESCAPE: u32 = 0xff1b;
const NOT_TYPING: [KeyCode; 11] = [
    KeyCode::KEY_LEFTCTRL,
    KeyCode::KEY_RIGHTCTRL,
    KeyCode::KEY_LEFTSHIFT,
    KeyCode::KEY_RIGHTSHIFT,
    KeyCode::KEY_LEFTALT,
    KeyCode::KEY_RIGHTALT,
    KeyCode::KEY_LEFTMETA,
    KeyCode::KEY_RIGHTMETA,
    KeyCode::KEY_CAPSLOCK,
    KeyCode::KEY_NUMLOCK,
    KeyCode::KEY_ESC,
];
const TERMINALS: [&str; 13] = [
    "kitty",
    "foot",
    "footclient",
    "Alacritty",
    "org.wezfurlong.wezterm",
    "com.mitchellh.ghostty",
    "org.gnome.Terminal",
    "org.gnome.Ptyxis",
    "org.gnome.Console",
    "org.kde.konsole",
    "com.gexperts.Tilix",
    "terminator",
    "xterm",
];

static PASTER: Mutex<Option<VirtualDevice>> = Mutex::new(None);

fn wayland() -> bool {
    std::env::var("XDG_SESSION_TYPE").is_ok_and(|kind| kind == "wayland") || (std::env::var_os("WAYLAND_DISPLAY").is_some() && std::env::var_os("DISPLAY").is_none())
}

fn installed(tool: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|paths| std::env::split_paths(&paths).any(|dir| dir.join(tool).is_file()))
}

struct Pressed {
    right_ctrl: bool,
    alt: bool,
    escape: bool,
    another: bool,
}

#[derive(Default)]
struct Held {
    hotkey: bool,
    command: bool,
    escape: bool,
}

impl Held {
    fn update(&mut self, sender: &Sender, pressed: Pressed) {
        let settings = super::keys();
        let hotkey = settings.enabled && settings.hotkey == Hotkey::RightCtrl && pressed.right_ctrl;
        let command = hotkey && settings.command_mode && pressed.alt;
        if hotkey && !self.hotkey {
            sender(Input::Press);
        }
        if command && !self.command {
            sender(Input::Command);
        }
        if !hotkey && self.hotkey {
            sender(Input::Release);
        }
        if pressed.escape && !self.escape && super::is_listening() {
            sender(Input::Escape);
        }
        if pressed.another && (hotkey || super::is_listening()) {
            sender(Input::OtherKey);
        }
        *self = Held { hotkey, command, escape: pressed.escape };
    }
}

struct Keymap {
    right_ctrl: Vec<u8>,
    alt: Vec<u8>,
    escape: Vec<u8>,
    ignored: [u8; 32],
}

fn is_down(keys: &[u8; 32], code: u8) -> bool {
    keys[code as usize / 8] & (1 << (code % 8)) != 0
}

fn any_down(keys: &[u8; 32], codes: &[u8]) -> bool {
    codes.iter().any(|code| is_down(keys, *code))
}

fn read_keymap(connection: &impl Connection) -> anyhow::Result<Keymap> {
    let setup = connection.setup();
    let (min, max) = (setup.min_keycode, setup.max_keycode);
    let mapping = connection.get_keyboard_mapping(min, max - min + 1)?.reply()?;
    let per = (mapping.keysyms_per_keycode as usize).max(1);
    let codes_of = |wanted: &[u32]| -> Vec<u8> {
        mapping.keysyms.chunks(per).enumerate().filter(|(_, syms)| syms.iter().any(|sym| wanted.contains(sym))).map(|(index, _)| min + index as u8).collect()
    };
    let mut ignored = [0u8; 32];
    let modifiers = connection.get_modifier_mapping()?.reply()?.keycodes;
    let escape = codes_of(&[ESCAPE]);
    for code in modifiers.iter().chain(escape.iter()).copied().filter(|code| *code != 0) {
        ignored[code as usize / 8] |= 1 << (code % 8);
    }
    Ok(Keymap { right_ctrl: codes_of(&[CONTROL_R]), alt: codes_of(&[ALT_L, ALT_R]), escape, ignored })
}

fn watch_x11(sender: &Sender) -> anyhow::Result<()> {
    let (connection, _) = x11rb::connect(None)?;
    let keymap = read_keymap(&connection)?;
    let mut previous = [0u8; 32];
    let mut held = Held::default();
    loop {
        std::thread::sleep(POLL);
        let keys = connection.query_keymap()?.reply()?.keys;
        let another = keys.iter().zip(previous.iter()).zip(keymap.ignored.iter()).any(|((now, before), ignored)| now & !before & !ignored != 0);
        held.update(sender, Pressed { right_ctrl: any_down(&keys, &keymap.right_ctrl), alt: any_down(&keys, &keymap.alt), escape: any_down(&keys, &keymap.escape), another });
        previous = keys;
    }
}

fn keyboards() -> Vec<evdev::Device> {
    evdev::enumerate().map(|(_, device)| device).filter(|device| device.supported_keys().is_some_and(|keys| keys.contains(KeyCode::KEY_RIGHTCTRL))).collect()
}

fn watch_keyboards(sender: &Sender) -> anyhow::Result<()> {
    let mut devices = keyboards();
    anyhow::ensure!(!devices.is_empty(), "sem permissão para ler nenhum teclado em /dev/input");
    let mut scanned = Instant::now();
    let mut previous = AttributeSet::<KeyCode>::new();
    let mut held = Held::default();
    loop {
        std::thread::sleep(POLL);
        if scanned.elapsed() >= RESCAN {
            devices = keyboards();
            scanned = Instant::now();
        }
        let mut down = AttributeSet::<KeyCode>::new();
        for state in devices.iter().filter_map(|device| device.get_key_state().ok()) {
            state.iter().for_each(|key| down.insert(key));
        }
        let another = down.iter().any(|key| key.code() < KeyCode::BTN_0.code() && !NOT_TYPING.contains(&key) && !previous.contains(key));
        let alt = down.contains(KeyCode::KEY_LEFTALT) || down.contains(KeyCode::KEY_RIGHTALT);
        held.update(sender, Pressed { right_ctrl: down.contains(KeyCode::KEY_RIGHTCTRL), alt, escape: down.contains(KeyCode::KEY_ESC), another });
        previous = down;
    }
}

fn virtual_keyboard() -> std::io::Result<VirtualDevice> {
    let mut keys = AttributeSet::<KeyCode>::new();
    [KeyCode::KEY_LEFTCTRL, KeyCode::KEY_LEFTSHIFT, KeyCode::KEY_V].into_iter().for_each(|key| keys.insert(key));
    VirtualDevice::builder()?.name(PASTER_NAME).with_keys(&keys)?.build()
}

fn prepare_paster() {
    let mut paster = PASTER.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if paster.is_none() {
        match virtual_keyboard() {
            Ok(device) => *paster = Some(device),
            Err(error) => log::warn!("teclado virtual do ditado: {error}"),
        }
    }
}

fn can_write_uinput() -> bool {
    PASTER.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_some() || std::fs::OpenOptions::new().write(true).open(UINPUT).is_ok()
}

fn press_with_uinput(combo: &[KeyCode]) -> bool {
    let mut paster = PASTER.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(device) = paster.as_mut() else { return false };
    let mut send = |key: &KeyCode, value: i32| {
        let sent = device.emit(&[InputEvent::new(EventType::KEY.0, key.code(), value)]);
        std::thread::sleep(KEY_GAP);
        sent
    };
    combo.iter().try_for_each(|key| send(key, 1)).and_then(|_| combo.iter().rev().try_for_each(|key| send(key, 0))).is_ok()
}

pub fn listen(sender: Sender) {
    if wayland() {
        prepare_paster();
    }
    let _ = std::thread::Builder::new().name("aveia-atalho".into()).spawn(move || loop {
        let watched = if wayland() { watch_keyboards(&sender) } else { watch_x11(&sender) };
        if let Err(error) = watched {
            log::warn!("atalho do ditado: {error}");
        }
        std::thread::sleep(RETRY);
    });
}

pub fn readiness() -> Readiness {
    let paster = if wayland() { "wtype" } else { "xdotool" };
    if wayland() && keyboards().is_empty() {
        Readiness { ready: false, line: "No Wayland o app ouve o atalho direto do teclado. Para liberar, rode sudo usermod -aG input $USER e entre de novo na sessão.".into(), action: String::new() }
    } else if !(wayland() && can_write_uinput()) && !installed(paster) {
        Readiness { ready: true, line: format!("Instale o {paster} para o texto entrar sozinho. Sem ele, o texto fica copiado para você colar."), action: String::new() }
    } else {
        Readiness { ready: true, line: String::new(), action: String::new() }
    }
}

pub fn note() -> &'static str {
    ""
}

pub fn ask_permission() {}

pub fn frontmost_app() -> Option<String> {
    if crate::sway::running() {
        if let Some(app) = crate::sway::focused_app() {
            return Some(app);
        }
    }
    let output = Command::new("xdotool").args(["getactivewindow", "getwindowclassname"]).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (output.status.success() && !name.is_empty()).then_some(name)
}

pub fn copy_selection() -> Option<String> {
    use arboard::{GetExtLinux, LinuxClipboardKind};
    let mut clipboard = arboard::Clipboard::new().ok()?;
    clipboard.get().clipboard(LinuxClipboardKind::Primary).text().ok().filter(|text| !text.is_empty())
}

fn paste_keys() -> bool {
    let sent = if wayland() {
        let terminal = frontmost_app().is_some_and(|app| TERMINALS.contains(&app.as_str()));
        let combo: &[KeyCode] = if terminal { &[KeyCode::KEY_LEFTCTRL, KeyCode::KEY_LEFTSHIFT, KeyCode::KEY_V] } else { &[KeyCode::KEY_LEFTCTRL, KeyCode::KEY_V] };
        if press_with_uinput(combo) {
            return true;
        }
        let keys: &[&str] = if terminal { &["-M", "ctrl", "-M", "shift", "-k", "v", "-m", "shift", "-m", "ctrl"] } else { &["-M", "ctrl", "-k", "v", "-m", "ctrl"] };
        Command::new("wtype").args(keys).stdin(Stdio::null()).stderr(Stdio::null()).status()
    } else {
        Command::new("xdotool").args(["key", "--clearmodifiers", "ctrl+v"]).stdin(Stdio::null()).stderr(Stdio::null()).status()
    };
    sent.is_ok_and(|status| status.success())
}

pub fn deliver(text: &str) -> Delivery {
    super::deliver_with(text, paste_keys)
}

pub fn set_areas(_areas: Option<super::BarAreas>) {}

pub fn set_has_last(_has: bool) {}

pub fn pointer_position() -> Option<(f64, f64)> {
    None
}

pub fn takes_clicks() -> bool {
    false
}

pub fn watch_field(_pasted: &str, _window: std::time::Duration) -> Option<String> {
    None
}

pub fn read_keyboard_layout() {}

pub fn announce_dictating(_dictating: bool) {}
