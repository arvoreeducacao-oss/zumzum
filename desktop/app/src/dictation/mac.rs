use super::{BarAreas, Delivery, Readiness, Sender, Target};
use aveia_core::build_identity::APP_ID;
use aveia_core::dictation::{Hotkey, Input};
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread};
use objc2_app_kit::{NSPasteboard, NSPasteboardContentsOptions, NSPasteboardItem, NSPasteboardItemDataProvider, NSPasteboardTypeString, NSPasteboardWriting, NSWorkspace};
use objc2_foundation::{NSArray, NSData, NSDictionary, NSDistributedNotificationCenter, NSNumber, NSString};
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU16, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

type EventRef = *mut c_void;
type MachPortRef = *mut c_void;
type TapCallback = extern "C" fn(*mut c_void, u32, EventRef, *mut c_void) -> EventRef;

#[repr(C)]
#[derive(Clone, Copy)]
struct Point {
    x: f64,
    y: f64,
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventTapCreate(tap: u32, place: u32, options: u32, events_of_interest: u64, callback: TapCallback, user_info: *mut c_void) -> MachPortRef;
    fn CGEventTapEnable(tap: MachPortRef, enable: bool);
    fn CGEventGetFlags(event: EventRef) -> u64;
    fn CGEventGetIntegerValueField(event: EventRef, field: u32) -> i64;
    fn CGEventGetLocation(event: EventRef) -> Point;
    fn CGEventCreate(source: *const c_void) -> EventRef;
    fn CGEventCreateKeyboardEvent(source: *const c_void, keycode: u16, down: bool) -> EventRef;
    fn CGEventSetFlags(event: EventRef, flags: u64);
    fn CGEventPost(tap: u32, event: EventRef);
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFMachPortCreateRunLoopSource(allocator: *const c_void, port: MachPortRef, order: isize) -> *mut c_void;
    fn CFRunLoopGetCurrent() -> *mut c_void;
    fn CFRunLoopAddSource(run_loop: *mut c_void, source: *mut c_void, mode: *const c_void);
    fn CFRunLoopRun();
    fn CFRelease(object: *const c_void);
    static kCFRunLoopCommonModes: *const c_void;
}

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn TISCopyCurrentKeyboardLayoutInputSource() -> *mut c_void;
    fn TISCopyCurrentASCIICapableKeyboardLayoutInputSource() -> *mut c_void;
    fn TISGetInputSourceProperty(source: *mut c_void, key: *const c_void) -> *const c_void;
    fn UCKeyTranslate(layout: *const c_void, code: u16, action: u16, modifiers: u32, keyboard: u32, options: u32, dead_keys: *mut u32, room: usize, length: *mut usize, text: *mut u16) -> i32;
    fn LMGetKbdType() -> u8;
    static kTISPropertyUnicodeKeyLayoutData: *const c_void;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFDataGetBytePtr(data: *const c_void) -> *const u8;
    fn CFEqual(left: *const c_void, right: *const c_void) -> bool;
    fn CFGetTypeID(object: *const c_void) -> usize;
    fn CFStringGetTypeID() -> usize;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateSystemWide() -> *const c_void;
    fn AXUIElementCopyAttributeValue(element: *const c_void, attribute: *const c_void, value: *mut *const c_void) -> i32;
    fn AXIsProcessTrusted() -> bool;
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> *const c_void;
    fn AXUIElementSetMessagingTimeout(element: *const c_void, seconds: f32) -> i32;
    static kAXTrustedCheckOptionPrompt: *const c_void;
}

const SESSION_TAP: u32 = 1;
const HID_TAP: u32 = 0;
const HEAD_INSERT: u32 = 0;
const TAP_DEFAULT: u32 = 0;
const LEFT_MOUSE_DOWN: u32 = 1;
const LEFT_MOUSE_UP: u32 = 2;
const RIGHT_MOUSE_DOWN: u32 = 3;
const RIGHT_MOUSE_UP: u32 = 4;
const MOUSE_MOVED: u32 = 5;
const LEFT_MOUSE_DRAGGED: u32 = 6;
const DRAG_START: f64 = 4.0;
const OTHER_MOUSE_DOWN: u32 = 25;
const OTHER_MOUSE_UP: u32 = 26;
const BUTTON_FIELD: u32 = 3;
const AUTOREPEAT_FIELD: u32 = 8;
const MOUSE_4: i64 = 3;
const MOUSE_5: i64 = 4;
const KEY_DOWN: u32 = 10;
const KEY_UP: u32 = 11;
const FLAGS_CHANGED: u32 = 12;
const TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
const TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFF_FFFF;
const KEYCODE_FIELD: u32 = 9;
const PAGE_DOWN: u16 = 121;
const GLOBE_TAP: u16 = 179;
const FN_FLAG: u64 = 0x0080_0000;
const CONTROL_FLAG: u64 = 0x0004_0000;
const COMMAND_FLAG: u64 = 0x0010_0000;
const OPTION_FLAG: u64 = 0x0008_0000;
const SHIFT_FLAG: u64 = 0x0002_0000;
const RIGHT_OPTION_FLAG: u64 = 0x0000_0040;
const ESCAPE: u16 = 53;
const KEY_C: u16 = 8;
const KEY_V: u16 = 9;
const KEY_ACTION_DISPLAY: u16 = 3;
const COMMAND_MODIFIER_STATE: u32 = 1;
const NO_DEAD_KEYS: u32 = 1;
const TRANSIENT_TYPE: &str = "org.nspasteboard.TransientType";
const FIELD_SETTLE: Duration = Duration::from_millis(300);
const FIELD_POLL: Duration = Duration::from_millis(500);
const FIELD_QUIET: Duration = Duration::from_secs(3);
const SETTINGS_URL: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
const RETRY: Duration = Duration::from_secs(2);
const COPY_WAIT: Duration = Duration::from_millis(600);
const ASK_APP_SECONDS: f32 = 0.25;
const FINDER: &str = "com.apple.finder";
const NOT_FOR_TYPING: [&str; 6] = ["AXButton", "AXLink", "AXImage", "AXList", "AXOutline", "AXTable"];
const WEB_PAGE: &str = "AXWebArea";
const FOR_TYPING: [&str; 4] = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"];

static TAP: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
static SEND: OnceLock<Sender> = OnceLock::new();
static HELD: Mutex<(bool, bool)> = Mutex::new((false, false));
static ESCAPE_SWALLOWED: AtomicBool = AtomicBool::new(false);
static AREAS: Mutex<Option<BarAreas>> = Mutex::new(None);
static RIGHT_SWALLOWED: AtomicBool = AtomicBool::new(false);
static POINTER_INSIDE: AtomicBool = AtomicBool::new(false);
static PRESS: Mutex<Option<Press>> = Mutex::new(None);
static HAS_LAST: AtomicBool = AtomicBool::new(false);
static PASTE_KEY: AtomicU16 = AtomicU16::new(KEY_V);
static COPY_KEY: AtomicU16 = AtomicU16::new(KEY_C);
static SHORTCUT_SWALLOWED: AtomicU16 = AtomicU16::new(0);
static PROMISED: Mutex<String> = Mutex::new(String::new());
static PROMISE_TAKEN: AtomicBool = AtomicBool::new(false);

struct Press {
    start: Point,
    target: Target,
    dragging: bool,
}

fn send(input: Input) {
    if let Some(send) = SEND.get() {
        send(input);
    }
}

fn on_flags(flags: u64) {
    let keys = super::keys();
    let held = keys.enabled
        && match keys.hotkey {
            Hotkey::Fn => flags & FN_FLAG != 0,
            Hotkey::RightOption => flags & RIGHT_OPTION_FLAG != 0,
            Hotkey::PageDown | Hotkey::Mouse4 | Hotkey::Mouse5 => HELD.lock().map(|state| state.0).unwrap_or(false),
            _ => false,
        };
    update_held(held, flags);
}

fn is_hotkey_key(event: EventRef) -> bool {
    let keys = super::keys();
    keys.enabled && keys.hotkey == Hotkey::PageDown && unsafe { CGEventGetIntegerValueField(event, KEYCODE_FIELD) } as u16 == PAGE_DOWN
}

fn is_hotkey_button(event: EventRef) -> bool {
    let keys = super::keys();
    let button = unsafe { CGEventGetIntegerValueField(event, BUTTON_FIELD) };
    keys.enabled && matches!((keys.hotkey, button), (Hotkey::Mouse4, MOUSE_4) | (Hotkey::Mouse5, MOUSE_5))
}

fn last_text_shortcut(code: u16, flags: u64) -> bool {
    let both = COMMAND_FLAG | CONTROL_FLAG;
    super::keys().enabled && HAS_LAST.load(Ordering::Relaxed) && (code == KEY_V || code == KEY_C) && flags & both == both && flags & (OPTION_FLAG | SHIFT_FLAG) == 0
}

pub fn set_has_last(has: bool) {
    HAS_LAST.store(has, Ordering::Relaxed);
}

fn is_globe_tap(code: u16, keys: super::Keys) -> bool {
    keys.enabled && keys.hotkey == Hotkey::Fn && code == GLOBE_TAP
}

fn update_held(held: bool, flags: u64) {
    let keys = super::keys();
    let command = held && keys.command_mode && flags & CONTROL_FLAG != 0;
    let Ok(mut state) = HELD.lock() else { return };
    let (was_held, was_command) = *state;
    *state = (held, command);
    drop(state);
    if held && !was_held {
        send(Input::Press);
    }
    if command && !was_command {
        send(Input::Command);
    }
    if !held && was_held {
        send(Input::Release);
    }
}

fn bar_areas() -> Option<BarAreas> {
    AREAS.lock().ok().and_then(|areas| *areas)
}

fn location(event: EventRef) -> Point {
    unsafe { CGEventGetLocation(event) }
}

pub fn set_areas(areas: Option<BarAreas>) {
    if let Ok(mut current) = AREAS.lock() {
        *current = areas;
    }
    if areas.is_none() {
        POINTER_INSIDE.store(false, Ordering::Relaxed);
    }
}

pub fn pointer_position() -> Option<(f64, f64)> {
    let event = unsafe { CGEventCreate(std::ptr::null()) };
    if event.is_null() {
        return None;
    }
    let point = unsafe { CGEventGetLocation(event) };
    unsafe { CFRelease(event) };
    Some((point.x, point.y))
}

pub fn takes_clicks() -> bool {
    !TAP.load(Ordering::Relaxed).is_null()
}

extern "C" fn on_event(_proxy: *mut c_void, kind: u32, event: EventRef, _info: *mut c_void) -> EventRef {
    match kind {
        TAP_DISABLED_BY_TIMEOUT | TAP_DISABLED_BY_USER_INPUT => {
            let tap = TAP.load(Ordering::Relaxed);
            if !tap.is_null() {
                unsafe { CGEventTapEnable(tap, true) };
            }
        }
        FLAGS_CHANGED => on_flags(unsafe { CGEventGetFlags(event) }),
        MOUSE_MOVED => {
            let point = location(event);
            let inside = bar_areas().is_some_and(|areas| areas.reach.contains(point.x, point.y));
            if POINTER_INSIDE.swap(inside, Ordering::Relaxed) != inside {
                super::pointer(inside);
            }
        }
        LEFT_MOUSE_DOWN => {
            let point = location(event);
            if let Some(target) = bar_areas().and_then(|areas| areas.target_at(point.x, point.y)) {
                if let Ok(mut press) = PRESS.lock() {
                    *press = Some(Press { start: point, target, dragging: false });
                }
                return std::ptr::null_mut();
            }
        }
        RIGHT_MOUSE_DOWN => {
            let point = location(event);
            if bar_areas().is_some_and(|areas| areas.opens_menu && areas.reach.contains(point.x, point.y)) {
                RIGHT_SWALLOWED.store(true, Ordering::Relaxed);
                super::menu_requested();
                return std::ptr::null_mut();
            }
        }
        RIGHT_MOUSE_UP if RIGHT_SWALLOWED.swap(false, Ordering::Relaxed) => return std::ptr::null_mut(),
        LEFT_MOUSE_DRAGGED => {
            let Ok(mut press) = PRESS.lock() else { return event };
            let Some(press) = press.as_mut() else { return event };
            let point = location(event);
            if !press.dragging && press.target == Target::Dictate && (point.x - press.start.x).hypot(point.y - press.start.y) >= DRAG_START {
                press.dragging = true;
                super::drag_started((point.x, point.y));
            } else if press.dragging {
                super::drag_moved((point.x, point.y));
            }
            return std::ptr::null_mut();
        }
        LEFT_MOUSE_UP => {
            if let Some(press) = PRESS.lock().ok().and_then(|mut press| press.take()) {
                if press.dragging {
                    let point = location(event);
                    super::drag_ended((point.x, point.y));
                } else {
                    super::pressed(press.target);
                }
                return std::ptr::null_mut();
            }
        }
        OTHER_MOUSE_DOWN | OTHER_MOUSE_UP if is_hotkey_button(event) => {
            update_held(kind == OTHER_MOUSE_DOWN, unsafe { CGEventGetFlags(event) });
            return std::ptr::null_mut();
        }
        KEY_DOWN | KEY_UP if is_hotkey_key(event) => {
            update_held(kind == KEY_DOWN, unsafe { CGEventGetFlags(event) });
            return std::ptr::null_mut();
        }
        KEY_DOWN | KEY_UP if is_globe_tap(unsafe { CGEventGetIntegerValueField(event, KEYCODE_FIELD) } as u16, super::keys()) => return std::ptr::null_mut(),
        KEY_DOWN => {
            let code = unsafe { CGEventGetIntegerValueField(event, KEYCODE_FIELD) } as u16;
            if last_text_shortcut(code, unsafe { CGEventGetFlags(event) }) {
                SHORTCUT_SWALLOWED.store(code, Ordering::Relaxed);
                if unsafe { CGEventGetIntegerValueField(event, AUTOREPEAT_FIELD) } == 0 {
                    if code == KEY_V {
                        super::paste_last();
                    } else {
                        super::copy_last();
                    }
                }
                return std::ptr::null_mut();
            }
            if code == ESCAPE && super::is_listening() {
                ESCAPE_SWALLOWED.store(true, Ordering::Relaxed);
                send(Input::Escape);
                return std::ptr::null_mut();
            }
            let held = HELD.lock().map(|state| state.0).unwrap_or(false);
            if held || super::is_listening() {
                send(Input::OtherKey);
            }
        }
        KEY_UP => {
            let code = unsafe { CGEventGetIntegerValueField(event, KEYCODE_FIELD) } as u16;
            if code == ESCAPE && ESCAPE_SWALLOWED.swap(false, Ordering::Relaxed) {
                return std::ptr::null_mut();
            }
            if code != 0 && SHORTCUT_SWALLOWED.compare_exchange(code, 0, Ordering::Relaxed, Ordering::Relaxed).is_ok() {
                return std::ptr::null_mut();
            }
        }
        _ => {}
    }
    event
}

pub fn listen(sender: Sender) {
    if SEND.set(sender).is_err() {
        return;
    }
    let _ = std::thread::Builder::new().name("aveia-atalho".into()).spawn(|| loop {
        let mask = [KEY_DOWN, KEY_UP, FLAGS_CHANGED, LEFT_MOUSE_DOWN, LEFT_MOUSE_UP, RIGHT_MOUSE_DOWN, RIGHT_MOUSE_UP, MOUSE_MOVED, LEFT_MOUSE_DRAGGED, OTHER_MOUSE_DOWN, OTHER_MOUSE_UP].iter().fold(0u64, |mask, kind| mask | (1u64 << kind));
        let tap = unsafe { CGEventTapCreate(SESSION_TAP, HEAD_INSERT, TAP_DEFAULT, mask, on_event, std::ptr::null_mut()) };
        if tap.is_null() {
            std::thread::sleep(RETRY);
            continue;
        }
        TAP.store(tap, Ordering::Relaxed);
        super::tap_ready();
        unsafe {
            let source = CFMachPortCreateRunLoopSource(std::ptr::null(), tap, 0);
            CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
            CGEventTapEnable(tap, true);
            CFRunLoopRun();
        }
        break;
    });
}

pub fn readiness() -> Readiness {
    if unsafe { AXIsProcessTrusted() } {
        Readiness { ready: true, line: "Acessibilidade liberada. O ZumZum ouve o atalho e cola o texto onde está o cursor.".into(), action: String::new() }
    } else {
        Readiness { ready: false, line: "Falta liberar o ZumZum em Acessibilidade, nos Ajustes do Sistema, para ouvir o atalho e colar o texto.".into(), action: "Liberar acesso".into() }
    }
}

pub fn note() -> &'static str {
    "Com o Fn no ditado, a tecla deixa de abrir os emojis. Para ver os emojis, use ⌃⌘Espaço."
}

pub fn ask_permission() {
    autoreleasepool(|_| {
        let key: &NSString = unsafe { &*(kAXTrustedCheckOptionPrompt as *const NSString) };
        let options = NSDictionary::from_slices(&[key], &[&*NSNumber::new_bool(true)]);
        unsafe { AXIsProcessTrustedWithOptions(Retained::as_ptr(&options) as *const c_void) };
    });
    if let Err(error) = open::that_detached(SETTINGS_URL) {
        log::warn!("não abri os Ajustes do Sistema: {error}");
    }
}

pub fn announce_dictating(dictating: bool) {
    let name = NSString::from_str(&format!("{APP_ID}.dictation.{}", if dictating { "began" } else { "ended" }));
    autoreleasepool(|_| unsafe { NSDistributedNotificationCenter::defaultCenter().postNotificationName_object_userInfo_deliverImmediately(&name, None, None, true) });
}

pub fn frontmost_app() -> Option<String> {
    autoreleasepool(|_| NSWorkspace::sharedWorkspace().frontmostApplication()?.localizedName().map(|name| name.to_string()))
}

fn layout_key(source: *mut c_void, character: char) -> Option<u16> {
    if source.is_null() {
        return None;
    }
    let data = unsafe { TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) };
    let found = (!data.is_null()).then(|| {
        let layout = unsafe { CFDataGetBytePtr(data) } as *const c_void;
        (0u16..128).find(|code| {
            let (mut dead_keys, mut length, mut text) = (0u32, 0usize, [0u16; 4]);
            let status = unsafe { UCKeyTranslate(layout, *code, KEY_ACTION_DISPLAY, COMMAND_MODIFIER_STATE, LMGetKbdType() as u32, NO_DEAD_KEYS, &mut dead_keys, text.len(), &mut length, text.as_mut_ptr()) };
            status == 0 && String::from_utf16_lossy(&text[..length.min(text.len())]) == character.to_string()
        })
    });
    unsafe { CFRelease(source) };
    found.flatten()
}

fn shortcut_key(character: char) -> Option<u16> {
    layout_key(unsafe { TISCopyCurrentKeyboardLayoutInputSource() }, character).or_else(|| layout_key(unsafe { TISCopyCurrentASCIICapableKeyboardLayoutInputSource() }, character))
}

// Text Input Source calls assert they run on the main queue and kill the process otherwise.
pub fn read_keyboard_layout() {
    if let Some(code) = shortcut_key('v') {
        PASTE_KEY.store(code, Ordering::Relaxed);
    }
    if let Some(code) = shortcut_key('c') {
        COPY_KEY.store(code, Ordering::Relaxed);
    }
}

fn ax_copy(element: *const c_void, attribute: &str) -> Option<*const c_void> {
    let name = NSString::from_str(attribute);
    let mut value: *const c_void = std::ptr::null();
    let status = unsafe { AXUIElementCopyAttributeValue(element, Retained::as_ptr(&name) as *const c_void, &mut value) };
    (status == 0 && !value.is_null()).then_some(value)
}

fn focused_element() -> Option<*const c_void> {
    let system = unsafe { AXUIElementCreateSystemWide() };
    if system.is_null() {
        return None;
    }
    let focused = ax_copy(system, "AXFocusedUIElement");
    unsafe { CFRelease(system) };
    focused
}

fn text_of(element: *const c_void) -> Option<String> {
    let value = ax_copy(element, "AXValue")?;
    let text = (unsafe { CFGetTypeID(value) == CFStringGetTypeID() }).then(|| unsafe { &*(value as *const NSString) }.to_string());
    unsafe { CFRelease(value) };
    text
}

fn still_focused(element: *const c_void) -> bool {
    focused_element().is_some_and(|current| {
        let same = unsafe { CFEqual(current, element) };
        unsafe { CFRelease(current) };
        same
    })
}

pub fn watch_field(pasted: &str, window: Duration) -> Option<String> {
    if !unsafe { AXIsProcessTrusted() } || pasted.trim().is_empty() {
        return None;
    }
    std::thread::sleep(FIELD_SETTLE);
    autoreleasepool(|_| {
        let element = focused_element()?;
        let watched = (|| {
            let first = text_of(element).filter(|text| text.contains(pasted.trim()))?;
            let deadline = Instant::now() + window;
            let mut last = first.clone();
            let mut changed_at: Option<Instant> = None;
            while Instant::now() < deadline && !changed_at.is_some_and(|at| at.elapsed() >= FIELD_QUIET) {
                std::thread::sleep(FIELD_POLL);
                if !still_focused(element) {
                    break;
                }
                match text_of(element) {
                    Some(value) if value.trim().is_empty() => break,
                    Some(value) if value != last => {
                        last = value;
                        changed_at = Some(Instant::now());
                    }
                    Some(_) => {}
                    None => break,
                }
            }
            (last != first).then_some(last)
        })();
        unsafe { CFRelease(element) };
        watched
    })
}

fn command_key(keycode: u16) -> bool {
    unsafe {
        let down = CGEventCreateKeyboardEvent(std::ptr::null(), keycode, true);
        let up = CGEventCreateKeyboardEvent(std::ptr::null(), keycode, false);
        if down.is_null() || up.is_null() {
            for event in [down, up].into_iter().filter(|event| !event.is_null()) {
                CFRelease(event);
            }
            return false;
        }
        CGEventSetFlags(down, COMMAND_FLAG);
        CGEventSetFlags(up, COMMAND_FLAG);
        CGEventPost(HID_TAP, down);
        CGEventPost(HID_TAP, up);
        CFRelease(down);
        CFRelease(up);
    }
    true
}

struct Snapshot(Vec<Vec<(Retained<NSString>, Retained<NSData>)>>);

fn snapshot(board: &NSPasteboard) -> Snapshot {
    let items = board.pasteboardItems().map(|items| items.to_vec()).unwrap_or_default();
    Snapshot(items.iter().map(|item| item.types().iter().filter_map(|kind| item.dataForType(&kind).map(|data| (kind, data))).collect()).collect())
}

fn restore(board: &NSPasteboard, saved: Snapshot) {
    board.clearContents();
    if saved.0.is_empty() {
        return;
    }
    let items: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = saved
        .0
        .into_iter()
        .map(|pairs| {
            let item = NSPasteboardItem::new();
            for (kind, data) in &pairs {
                item.setData_forType(data, kind);
            }
            ProtocolObject::from_retained(item)
        })
        .collect();
    board.writeObjects(&NSArray::from_retained_slice(&items));
}

pub fn copy_selection() -> Option<String> {
    if !unsafe { AXIsProcessTrusted() } {
        return None;
    }
    autoreleasepool(|_| {
        let board = NSPasteboard::generalPasteboard();
        let saved = snapshot(&board);
        let before = board.changeCount();
        if !command_key(COPY_KEY.load(Ordering::Relaxed)) {
            return None;
        }
        let deadline = Instant::now() + COPY_WAIT;
        while board.changeCount() == before && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        if board.changeCount() == before {
            return None;
        }
        let copied = board.stringForType(unsafe { NSPasteboardTypeString }).map(|text| text.to_string());
        restore(&board, saved);
        copied
    })
}

fn copy_attribute(element: *const c_void, name: &str) -> Option<*const c_void> {
    let attribute = NSString::from_str(name);
    let mut value = std::ptr::null();
    let status = unsafe { AXUIElementCopyAttributeValue(element, Retained::as_ptr(&attribute).cast(), &mut value) };
    (status == 0 && !value.is_null()).then_some(value)
}

fn focused_role(pid: i32) -> Option<String> {
    let app = unsafe { AXUIElementCreateApplication(pid) };
    if app.is_null() {
        return None;
    }
    unsafe { AXUIElementSetMessagingTimeout(app, ASK_APP_SECONDS) };
    let focused = copy_attribute(app, "AXFocusedUIElement");
    unsafe { CFRelease(app) };
    let focused = focused?;
    unsafe { AXUIElementSetMessagingTimeout(focused, ASK_APP_SECONDS) };
    let role = copy_attribute(focused, "AXRole");
    unsafe { CFRelease(focused) };
    let role = role?;
    let text = unsafe { (*role.cast::<NSString>()).to_string() };
    unsafe { CFRelease(role) };
    Some(text)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Field {
    Present,
    WebPage,
    Absent,
    Unknown,
}

fn field_for(role: Option<&str>, bundle: &str) -> Field {
    match role {
        Some(role) if FOR_TYPING.contains(&role) => Field::Present,
        Some(WEB_PAGE) => Field::WebPage,
        Some(role) if NOT_FOR_TYPING.contains(&role) || (bundle == FINDER && role == "AXGroup") => Field::Absent,
        _ => Field::Unknown,
    }
}

fn focused_field() -> Field {
    autoreleasepool(|_| {
        let Some(app) = NSWorkspace::sharedWorkspace().frontmostApplication() else { return Field::Unknown };
        let bundle = app.bundleIdentifier().map(|name| name.to_string()).unwrap_or_default();
        let pid: i32 = unsafe { objc2::msg_send![&*app, processIdentifier] };
        field_for(focused_role(pid).as_deref(), &bundle)
    })
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "AveiaPastePromise"]
    struct PastePromise;

    unsafe impl NSObjectProtocol for PastePromise {}

    unsafe impl NSPasteboardItemDataProvider for PastePromise {
        #[unsafe(method(pasteboard:item:provideDataForType:))]
        fn provide(&self, _board: Option<&NSPasteboard>, item: &NSPasteboardItem, kind: &NSString) {
            let text = PROMISED.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
            item.setString_forType(&NSString::from_str(&text), kind);
            PROMISE_TAKEN.store(true, Ordering::SeqCst);
        }
    }
);

struct SharedPromise(&'static PastePromise);

// The provider holds no state of its own and AppKit only calls it to read PROMISED.
unsafe impl Send for SharedPromise {}
unsafe impl Sync for SharedPromise {}

fn paste_promise() -> &'static ProtocolObject<dyn NSPasteboardItemDataProvider> {
    static PROMISE: OnceLock<SharedPromise> = OnceLock::new();
    let promise = PROMISE.get_or_init(|| {
        let created: Retained<PastePromise> = unsafe { msg_send![PastePromise::alloc(), init] };
        SharedPromise(unsafe { &*Retained::into_raw(created) })
    });
    ProtocolObject::from_ref(promise.0)
}

fn promise_text(board: &NSPasteboard, text: &str) {
    *PROMISED.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = text.to_string();
    PROMISE_TAKEN.store(false, Ordering::SeqCst);
    board.prepareForNewContentsWithOptions(NSPasteboardContentsOptions::CurrentHostOnly);
    let item = NSPasteboardItem::new();
    item.setDataProvider_forTypes(paste_promise(), &NSArray::from_slice(&[unsafe { NSPasteboardTypeString }]));
    item.setData_forType(&NSData::new(), &NSString::from_str(TRANSIENT_TYPE));
    board.writeObjects(&NSArray::from_retained_slice(&[ProtocolObject::from_retained(item)]));
}

fn copy_plain(board: &NSPasteboard, text: &str) {
    board.clearContents();
    board.setString_forType(&NSString::from_str(text), unsafe { NSPasteboardTypeString });
}

fn after_paste(taken: bool, field: Field) -> Delivery {
    match (taken, field) {
        (true, _) => Delivery::Pasted,
        (false, Field::WebPage) => Delivery::NoField,
        (false, _) => Delivery::NotPasted,
    }
}

pub fn deliver(text: &str) -> Delivery {
    let field = if unsafe { AXIsProcessTrusted() } { focused_field() } else { Field::Unknown };
    if field == Field::Absent {
        return Delivery::NoField;
    }
    autoreleasepool(|_| {
        let board = NSPasteboard::generalPasteboard();
        let saved = snapshot(&board);
        if !unsafe { AXIsProcessTrusted() } {
            copy_plain(&board, text);
            return Delivery::Copied;
        }
        promise_text(&board, text);
        if !command_key(PASTE_KEY.load(Ordering::Relaxed)) {
            copy_plain(&board, text);
            return Delivery::Copied;
        }
        let ours = board.changeCount();
        std::thread::sleep(super::RESTORE_AFTER);
        let taken = PROMISE_TAKEN.load(Ordering::SeqCst);
        if board.changeCount() == ours {
            restore(&board, saved);
        }
        after_paste(taken, field)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_globe_signal_is_swallowed_only_when_fn_dictates() {
        let keys = super::super::Keys { enabled: true, hotkey: Hotkey::Fn, command_mode: false };
        assert!(is_globe_tap(GLOBE_TAP, keys));
        assert!(!is_globe_tap(KEY_V, keys));
        assert!(!is_globe_tap(GLOBE_TAP, super::super::Keys { enabled: false, ..keys }));
        assert!(!is_globe_tap(GLOBE_TAP, super::super::Keys { hotkey: Hotkey::RightOption, ..keys }));
    }

    #[test]
    fn only_a_clear_sign_blocks_the_paste() {
        assert_eq!(field_for(Some("AXWebArea"), "company.thebrowser.Browser"), Field::WebPage);
        assert_eq!(field_for(Some("AXButton"), "com.apple.Notes"), Field::Absent);
        assert_eq!(field_for(Some("AXGroup"), FINDER), Field::Absent);
        assert_eq!(field_for(Some("AXGroup"), "net.whatsapp.WhatsApp"), Field::Unknown);
        assert_eq!(field_for(Some("AXTextArea"), "company.thebrowser.Browser"), Field::Present);
        assert_eq!(field_for(Some("AXTextField"), FINDER), Field::Present);
        assert_eq!(field_for(None, "com.tinyspeck.slackmacgap"), Field::Unknown);
    }

    #[test]
    fn reading_the_promised_text_marks_it_as_taken() {
        let board = NSPasteboard::pasteboardWithUniqueName();
        promise_text(&board, "olá, turma");
        assert!(!PROMISE_TAKEN.load(Ordering::SeqCst));
        let read = board.stringForType(unsafe { NSPasteboardTypeString }).map(|text| text.to_string());
        let _: () = unsafe { msg_send![&*board, releaseGlobally] };
        assert_eq!(read.as_deref(), Some("olá, turma"));
        assert!(PROMISE_TAKEN.load(Ordering::SeqCst));
    }

    #[test]
    fn only_an_app_that_took_the_text_counts_as_pasted() {
        assert_eq!(after_paste(true, Field::Unknown), Delivery::Pasted);
        assert_eq!(after_paste(true, Field::WebPage), Delivery::Pasted);
        assert_eq!(after_paste(false, Field::Present), Delivery::NotPasted);
        assert_eq!(after_paste(false, Field::Unknown), Delivery::NotPasted);
        assert_eq!(after_paste(false, Field::WebPage), Delivery::NoField);
    }
}
