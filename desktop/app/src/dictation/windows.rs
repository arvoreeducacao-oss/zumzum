use super::{Delivery, Readiness, Sender};
use aveia_core::dictation::{Hotkey, Input};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{CloseHandle, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_C, VK_CONTROL, VK_ESCAPE, VK_LCONTROL, VK_LMENU, VK_LWIN, VK_MENU, VK_NEXT, VK_RCONTROL, VK_RMENU, VK_RWIN,
    VK_SHIFT, VK_V,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, SetWindowsHookExW, HC_ACTION, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG, WH_KEYBOARD_LL, WM_KEYDOWN, WM_SYSKEYDOWN,
};

const UNASSIGNED_KEY: VIRTUAL_KEY = VIRTUAL_KEY(0xE8);
const COPY_WAIT: Duration = Duration::from_millis(600);
const MODIFIERS_WAIT: Duration = Duration::from_millis(800);

#[derive(Default)]
struct Pressed {
    left_ctrl: bool,
    right_ctrl: bool,
    win: bool,
    alt: bool,
    page_down: bool,
    held: bool,
    command: bool,
}

static SEND: OnceLock<Sender> = OnceLock::new();
static PRESSED: Mutex<Pressed> = Mutex::new(Pressed { left_ctrl: false, right_ctrl: false, win: false, alt: false, page_down: false, held: false, command: false });
static ESCAPE_SWALLOWED: AtomicBool = AtomicBool::new(false);

fn send(input: Input) {
    if let Some(send) = SEND.get() {
        send(input);
    }
}

fn key(code: VIRTUAL_KEY, up: bool) -> INPUT {
    let flags = if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) };
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: code, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}

fn send_keys(inputs: &[INPUT]) -> bool {
    let sent = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
    sent as usize == inputs.len()
}

fn on_modifiers(pressed: &mut Pressed) -> Vec<Input> {
    let keys = super::keys();
    let held = keys.enabled
        && match keys.hotkey {
            Hotkey::CtrlWin => (pressed.left_ctrl || pressed.right_ctrl) && pressed.win,
            Hotkey::RightCtrl => pressed.right_ctrl,
            Hotkey::PageDown => pressed.page_down,
            _ => false,
        };
    let command = held && keys.command_mode && pressed.alt;
    let mut inputs = Vec::new();
    if held && !pressed.held {
        if keys.hotkey == Hotkey::CtrlWin {
            send_keys(&[key(UNASSIGNED_KEY, false), key(UNASSIGNED_KEY, true)]);
        }
        inputs.push(Input::Press);
    }
    if command && !pressed.command {
        inputs.push(Input::Command);
    }
    if !held && pressed.held {
        inputs.push(Input::Release);
    }
    pressed.held = held;
    pressed.command = command;
    inputs
}

unsafe extern "system" fn on_key(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let event = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
        if !event.flags.contains(LLKHF_INJECTED) {
            let down = wparam.0 as u32 == WM_KEYDOWN || wparam.0 as u32 == WM_SYSKEYDOWN;
            let code = VIRTUAL_KEY(event.vkCode as u16);
            let mut inputs = Vec::new();
            let mut swallow = false;
            if let Ok(mut pressed) = PRESSED.lock() {
                let keys = super::keys();
                let modifier = match code {
                    VK_LCONTROL => Some(&mut pressed.left_ctrl),
                    VK_RCONTROL => Some(&mut pressed.right_ctrl),
                    VK_LWIN | VK_RWIN => Some(&mut pressed.win),
                    VK_LMENU | VK_RMENU => Some(&mut pressed.alt),
                    VK_NEXT if keys.enabled && keys.hotkey == Hotkey::PageDown => {
                        swallow = true;
                        Some(&mut pressed.page_down)
                    }
                    _ => None,
                };
                if let Some(state) = modifier {
                    *state = down;
                    inputs = on_modifiers(&mut pressed);
                } else if code == VK_ESCAPE && super::is_listening() && down {
                    ESCAPE_SWALLOWED.store(true, Ordering::Relaxed);
                    inputs.push(Input::Escape);
                    swallow = true;
                } else if code == VK_ESCAPE && !down && ESCAPE_SWALLOWED.swap(false, Ordering::Relaxed) {
                    swallow = true;
                } else if down && (pressed.held || super::is_listening()) {
                    inputs.push(Input::OtherKey);
                }
            }
            for input in inputs {
                send(input);
            }
            if swallow {
                return LRESULT(1);
            }
        }
    }
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

pub fn listen(sender: Sender) {
    if SEND.set(sender).is_err() {
        return;
    }
    let _ = std::thread::Builder::new().name("aveia-atalho".into()).spawn(|| {
        let module = unsafe { GetModuleHandleW(None) }.ok();
        let hook = unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), module.map(Into::into), 0) };
        if let Err(error) = hook {
            log::warn!("atalho do ditado: {error}");
            return;
        }
        let mut message = MSG::default();
        while unsafe { GetMessageW(&mut message, None, 0, 0) }.as_bool() {}
    });
}

pub fn readiness() -> Readiness {
    Readiness { ready: true, line: String::new(), action: String::new() }
}

pub fn note() -> &'static str {
    ""
}

pub fn ask_permission() {}

pub fn frontmost_app() -> Option<String> {
    unsafe {
        let window = GetForegroundWindow();
        let mut process_id = 0u32;
        GetWindowThreadProcessId(window, Some(&mut process_id as *mut u32));
        if process_id == 0 {
            return None;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id).ok()?;
        let mut buffer = [0u16; 1024];
        let mut size = buffer.len() as u32;
        let named = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, windows::core::PWSTR(buffer.as_mut_ptr()), &mut size);
        let _ = CloseHandle(process);
        named.ok()?;
        let path = String::from_utf16_lossy(&buffer[..size as usize]);
        std::path::Path::new(&path).file_stem().map(|stem| stem.to_string_lossy().into_owned())
    }
}

fn wait_for_modifiers() {
    let deadline = Instant::now() + MODIFIERS_WAIT;
    while Instant::now() < deadline && [VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN].iter().any(|key| unsafe { GetAsyncKeyState(key.0 as i32) } < 0) {
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn control_key(code: VIRTUAL_KEY) -> bool {
    wait_for_modifiers();
    send_keys(&[key(VK_CONTROL, false), key(code, false), key(code, true), key(VK_CONTROL, true)])
}

pub fn copy_selection() -> Option<String> {
    let mut clipboard = arboard::Clipboard::new().ok()?;
    let saved = clipboard.get_text().ok();
    let _ = clipboard.clear();
    if !control_key(VK_C) {
        return None;
    }
    let deadline = Instant::now() + COPY_WAIT;
    let mut copied = None;
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(25));
        if let Some(text) = clipboard.get_text().ok().filter(|text| !text.is_empty()) {
            copied = Some(text);
            break;
        }
    }
    super::put_back(&mut clipboard, saved);
    copied
}

pub fn deliver(text: &str) -> Delivery {
    super::deliver_with(text, || control_key(VK_V))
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
