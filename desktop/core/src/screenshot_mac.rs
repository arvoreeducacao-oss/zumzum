use std::ffi::{c_void, CStr, CString};
use std::os::raw::c_char;
use std::ptr;

type CfRef = *const c_void;
type DisplayId = u32;

#[repr(C)]
#[derive(Clone, Copy)]
struct Point {
    x: f64,
    y: f64,
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventCreate(source: CfRef) -> CfRef;
    fn CGEventGetLocation(event: CfRef) -> Point;
    fn CGGetDisplaysWithPoint(point: Point, max: u32, displays: *mut DisplayId, count: *mut u32) -> i32;
    fn CGGetActiveDisplayList(max: u32, displays: *mut DisplayId, count: *mut u32) -> i32;
    fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> CfRef;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(object: *const c_void);
    fn CFArrayGetCount(array: CfRef) -> isize;
    fn CFArrayGetValueAtIndex(array: CfRef, index: isize) -> CfRef;
    fn CFDictionaryGetValue(dictionary: CfRef, key: CfRef) -> CfRef;
    fn CFStringCreateWithCString(allocator: CfRef, text: *const c_char, encoding: u32) -> CfRef;
    fn CFStringGetCString(string: CfRef, buffer: *mut c_char, size: isize, encoding: u32) -> u8;
    fn CFNumberGetValue(number: CfRef, kind: isize, value: *mut c_void) -> u8;
}

const UTF8: u32 = 0x0800_0100;
const ON_SCREEN_ONLY: u32 = 1;
const EXCLUDE_DESKTOP: u32 = 16;
const NUMBER_SINT64: isize = 4;
const MAX_DISPLAYS: u32 = 16;

pub fn display_under_pointer() -> Option<u32> {
    let event = unsafe { CGEventCreate(ptr::null()) };
    if event.is_null() {
        return None;
    }
    let pointer = unsafe { CGEventGetLocation(event) };
    unsafe { CFRelease(event) };
    let mut under: DisplayId = 0;
    let mut found: u32 = 0;
    if unsafe { CGGetDisplaysWithPoint(pointer, 1, &mut under, &mut found) } != 0 || found == 0 {
        return None;
    }
    let mut displays = [0 as DisplayId; MAX_DISPLAYS as usize];
    let mut count: u32 = 0;
    if unsafe { CGGetActiveDisplayList(MAX_DISPLAYS, displays.as_mut_ptr(), &mut count) } != 0 {
        return None;
    }
    displays.iter().take(count as usize).position(|display| *display == under).map(|index| index as u32 + 1)
}

struct Key(CfRef);

impl Key {
    fn new(name: &str) -> Option<Self> {
        let text = CString::new(name).ok()?;
        let key = unsafe { CFStringCreateWithCString(ptr::null(), text.as_ptr(), UTF8) };
        (!key.is_null()).then_some(Self(key))
    }
}

impl Drop for Key {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0) };
    }
}

fn text_of(dictionary: CfRef, key: &Key) -> Option<String> {
    let value = unsafe { CFDictionaryGetValue(dictionary, key.0) };
    if value.is_null() {
        return None;
    }
    let mut buffer = vec![0 as c_char; 1024];
    if unsafe { CFStringGetCString(value, buffer.as_mut_ptr(), buffer.len() as isize, UTF8) } == 0 {
        return None;
    }
    let text = unsafe { CStr::from_ptr(buffer.as_ptr()) }.to_string_lossy().trim().to_string();
    (!text.is_empty()).then_some(text)
}

fn number_of(dictionary: CfRef, key: &Key) -> Option<i64> {
    let value = unsafe { CFDictionaryGetValue(dictionary, key.0) };
    if value.is_null() {
        return None;
    }
    let mut number: i64 = 0;
    (unsafe { CFNumberGetValue(value, NUMBER_SINT64, &mut number as *mut i64 as *mut c_void) } != 0).then_some(number)
}

pub fn front_window() -> (Option<String>, Option<String>) {
    let (Some(layer), Some(owner_pid), Some(owner_name), Some(window_name)) =
        (Key::new("kCGWindowLayer"), Key::new("kCGWindowOwnerPID"), Key::new("kCGWindowOwnerName"), Key::new("kCGWindowName"))
    else {
        return (None, None);
    };
    let windows = unsafe { CGWindowListCopyWindowInfo(ON_SCREEN_ONLY | EXCLUDE_DESKTOP, 0) };
    if windows.is_null() {
        return (None, None);
    }
    let own = i64::from(std::process::id());
    let mut found = (None, None);
    for index in 0..unsafe { CFArrayGetCount(windows) } {
        let window = unsafe { CFArrayGetValueAtIndex(windows, index) };
        if window.is_null() || number_of(window, &layer) != Some(0) || number_of(window, &owner_pid) == Some(own) {
            continue;
        }
        let app = text_of(window, &owner_name);
        if app.is_none() {
            continue;
        }
        found = (app, text_of(window, &window_name));
        break;
    }
    unsafe { CFRelease(windows) };
    found
}
