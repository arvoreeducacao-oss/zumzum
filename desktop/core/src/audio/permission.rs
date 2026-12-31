#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Permission {
    Granted,
    Undecided,
    Denied,
}

pub const SETTINGS_URL: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";

#[cfg(target_os = "macos")]
mod platform {
    use super::Permission;
    use block2::RcBlock;
    use objc2::runtime::{AnyClass, Bool};
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;

    const AUDIO: &str = "soun";
    const UNDECIDED: isize = 0;
    const AUTHORIZED: isize = 3;

    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {}

    fn capture_device() -> &'static AnyClass {
        class!(AVCaptureDevice)
    }

    pub fn current() -> Permission {
        let status: isize = unsafe { msg_send![capture_device(), authorizationStatusForMediaType: &*NSString::from_str(AUDIO)] };
        match status {
            AUTHORIZED => Permission::Granted,
            UNDECIDED => Permission::Undecided,
            _ => Permission::Denied,
        }
    }

    pub fn ask() {
        let answered = RcBlock::new(|granted: Bool| log::info!("the microphone permission was answered: {}", granted.as_bool()));
        unsafe {
            let _: () = msg_send![capture_device(), requestAccessForMediaType: &*NSString::from_str(AUDIO), completionHandler: &*answered];
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::Permission;

    pub fn current() -> Permission {
        Permission::Granted
    }

    pub fn ask() {}
}

pub use platform::{ask, current};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_system_answers_without_asking_the_person() {
        let answer = current();
        assert_eq!(answer, current());
        #[cfg(not(target_os = "macos"))]
        assert_eq!(answer, Permission::Granted);
    }
}
