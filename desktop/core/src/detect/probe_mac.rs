use super::apps::ProcessIdentity;
use super::MicUsers;
use anyhow::{anyhow, Result};
use std::ffi::c_void;
use std::os::raw::c_char;
use std::ptr;

type AudioObjectId = u32;
type OsStatus = i32;
type CfStringRef = *const c_void;

#[repr(C)]
struct PropertyAddress {
    selector: u32,
    scope: u32,
    element: u32,
}

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectGetPropertyDataSize(object: AudioObjectId, address: *const PropertyAddress, qualifier_size: u32, qualifier: *const c_void, size: *mut u32) -> OsStatus;
    fn AudioObjectGetPropertyData(object: AudioObjectId, address: *const PropertyAddress, qualifier_size: u32, qualifier: *const c_void, size: *mut u32, data: *mut c_void) -> OsStatus;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringGetCString(string: CfStringRef, buffer: *mut c_char, size: isize, encoding: u32) -> u8;
    fn CFRelease(object: *const c_void);
}

const fn four_cc(code: &[u8; 4]) -> u32 {
    ((code[0] as u32) << 24) | ((code[1] as u32) << 16) | ((code[2] as u32) << 8) | code[3] as u32
}

const SYSTEM_OBJECT: AudioObjectId = 1;
const SCOPE_GLOBAL: u32 = four_cc(b"glob");
const ELEMENT_MAIN: u32 = 0;
const PROCESS_OBJECT_LIST: u32 = four_cc(b"prs#");
const PROCESS_PID: u32 = four_cc(b"ppid");
const PROCESS_BUNDLE_ID: u32 = four_cc(b"pbid");
const PROCESS_IS_RUNNING_INPUT: u32 = four_cc(b"piri");
const DEFAULT_INPUT_DEVICE: u32 = four_cc(b"dIn ");
const DEVICE_IS_RUNNING_SOMEWHERE: u32 = four_cc(b"gone");
const UTF8: u32 = 0x0800_0100;

fn address(selector: u32) -> PropertyAddress {
    PropertyAddress { selector, scope: SCOPE_GLOBAL, element: ELEMENT_MAIN }
}

fn read_u32(object: AudioObjectId, selector: u32) -> Option<u32> {
    let mut value: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let status = unsafe { AudioObjectGetPropertyData(object, &address(selector), 0, ptr::null(), &mut size, &mut value as *mut u32 as *mut c_void) };
    (status == 0).then_some(value)
}

fn read_string(object: AudioObjectId, selector: u32) -> Option<String> {
    let mut value: CfStringRef = ptr::null();
    let mut size = std::mem::size_of::<CfStringRef>() as u32;
    let status = unsafe { AudioObjectGetPropertyData(object, &address(selector), 0, ptr::null(), &mut size, &mut value as *mut CfStringRef as *mut c_void) };
    if status != 0 || value.is_null() {
        return None;
    }
    let mut buffer = vec![0 as c_char; 512];
    let copied = unsafe { CFStringGetCString(value, buffer.as_mut_ptr(), buffer.len() as isize, UTF8) };
    unsafe { CFRelease(value) };
    if copied == 0 {
        return None;
    }
    let text = unsafe { std::ffi::CStr::from_ptr(buffer.as_ptr()) };
    Some(text.to_string_lossy().into_owned())
}

fn process_objects() -> Option<Vec<AudioObjectId>> {
    let list = address(PROCESS_OBJECT_LIST);
    let mut size: u32 = 0;
    if unsafe { AudioObjectGetPropertyDataSize(SYSTEM_OBJECT, &list, 0, ptr::null(), &mut size) } != 0 {
        return None;
    }
    let mut objects = vec![0 as AudioObjectId; size as usize / std::mem::size_of::<AudioObjectId>()];
    if objects.is_empty() {
        return Some(objects);
    }
    if unsafe { AudioObjectGetPropertyData(SYSTEM_OBJECT, &list, 0, ptr::null(), &mut size, objects.as_mut_ptr() as *mut c_void) } != 0 {
        return None;
    }
    objects.truncate(size as usize / std::mem::size_of::<AudioObjectId>());
    Some(objects)
}

fn default_input_in_use() -> Result<bool> {
    let device = read_u32(SYSTEM_OBJECT, DEFAULT_INPUT_DEVICE).ok_or_else(|| anyhow!("não achei o microfone padrão"))?;
    Ok(read_u32(device, DEVICE_IS_RUNNING_SOMEWHERE).unwrap_or(0) != 0)
}

pub fn mic_users() -> Result<MicUsers> {
    crate::audio::with_devices(read_mic_users)
}

fn read_mic_users() -> Result<MicUsers> {
    let Some(objects) = process_objects() else {
        return Ok(MicUsers { processes: Vec::new(), unattributed: default_input_in_use()? });
    };
    let processes = objects
        .into_iter()
        .filter(|object| read_u32(*object, PROCESS_IS_RUNNING_INPUT).unwrap_or(0) != 0)
        .map(|object| ProcessIdentity { pid: read_u32(object, PROCESS_PID), bundle_id: read_string(object, PROCESS_BUNDLE_ID), ..ProcessIdentity::default() })
        .collect();
    Ok(MicUsers { processes, unattributed: false })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn four_character_codes_match_core_audio() {
        assert_eq!(SCOPE_GLOBAL, 0x676C_6F62);
        assert_eq!(PROCESS_OBJECT_LIST, 0x7072_7323);
    }

    #[test]
    fn the_probe_answers_without_crashing() {
        assert!(mic_users().is_ok() || default_input_in_use().is_err());
    }
}
