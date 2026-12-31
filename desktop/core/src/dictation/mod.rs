pub mod capture;
pub mod gesture;
pub mod learn;
pub mod live;

pub use capture::Capture;
pub use live::{Finish, Live, LiveFeed, LiveOutcome};
pub use gesture::{Action, Gesture, Input};

pub const MAX_RECORDING_MS: i64 = 6 * 60 * 1000;
const MIN_SPEECH_MS: i64 = 300;
const SPEECH_PEAK: f32 = 0.02;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Dictate,
    Command,
}

impl Mode {
    pub fn key(self) -> &'static str {
        match self {
            Mode::Dictate => "dictate",
            Mode::Command => "command",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hotkey {
    Fn,
    RightOption,
    CtrlWin,
    RightCtrl,
    PageDown,
    Mouse4,
    Mouse5,
}

impl Hotkey {
    pub fn choices() -> &'static [Hotkey] {
        if cfg!(target_os = "macos") {
            &[Hotkey::Fn, Hotkey::RightOption, Hotkey::PageDown, Hotkey::Mouse4, Hotkey::Mouse5]
        } else if cfg!(target_os = "windows") {
            &[Hotkey::CtrlWin, Hotkey::RightCtrl, Hotkey::PageDown]
        } else {
            &[Hotkey::RightCtrl]
        }
    }

    pub fn parse(raw: &str) -> Hotkey {
        Self::choices().iter().copied().find(|choice| choice.key() == raw).unwrap_or(Self::choices()[0])
    }

    pub fn key(self) -> &'static str {
        match self {
            Hotkey::Fn => "fn",
            Hotkey::RightOption => "right-option",
            Hotkey::CtrlWin => "ctrl-win",
            Hotkey::RightCtrl => "right-ctrl",
            Hotkey::PageDown => "page-down",
            Hotkey::Mouse4 => "mouse-4",
            Hotkey::Mouse5 => "mouse-5",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Hotkey::Fn => "Fn",
            Hotkey::RightOption => "Option da direita",
            Hotkey::CtrlWin => "Ctrl + Win",
            Hotkey::RightCtrl => "Ctrl da direita",
            Hotkey::PageDown => "Page Down",
            Hotkey::Mouse4 => "Mouse 4",
            Hotkey::Mouse5 => "Mouse 5",
        }
    }

    pub fn command_label(self) -> &'static str {
        match self {
            Hotkey::Fn => "Fn + Control",
            Hotkey::RightOption => "Option da direita + Control",
            Hotkey::CtrlWin => "Ctrl + Win + Alt",
            Hotkey::RightCtrl => "Ctrl da direita + Alt",
            Hotkey::PageDown if cfg!(target_os = "windows") => "Page Down + Alt",
            Hotkey::PageDown => "Page Down + Control",
            Hotkey::Mouse4 => "Mouse 4 + Control",
            Hotkey::Mouse5 => "Mouse 5 + Control",
        }
    }
}

pub fn heard_speech(pcm: &[f32]) -> bool {
    crate::audio::duration_ms(pcm) >= MIN_SPEECH_MS && pcm.iter().any(|sample| sample.abs() > SPEECH_PEAK)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unknown_or_foreign_hotkey_falls_back_to_the_platform_default() {
        assert_eq!(Hotkey::parse(""), Hotkey::choices()[0]);
        assert_eq!(Hotkey::parse("nada"), Hotkey::choices()[0]);
        for choice in Hotkey::choices() {
            assert_eq!(Hotkey::parse(choice.key()), *choice);
        }
        if cfg!(target_os = "macos") {
            assert_eq!(Hotkey::parse("ctrl-win"), Hotkey::Fn);
        }
    }

    #[test]
    fn silence_or_a_blip_is_not_speech() {
        assert!(!heard_speech(&vec![0.0; 16_000]));
        assert!(!heard_speech(&vec![0.3; 1_600]));
        let speech: Vec<f32> = (0..16_000).map(|index| 0.2 * (index as f32 * 0.3).sin()).collect();
        assert!(heard_speech(&speech));
    }
}
