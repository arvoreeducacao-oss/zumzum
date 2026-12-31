use global_hotkey::hotkey::{Code, HotKey, Modifiers};
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};

#[cfg(target_os = "macos")]
const MODIFIERS: Modifiers = Modifiers::SUPER.union(Modifiers::SHIFT);
#[cfg(not(target_os = "macos"))]
const MODIFIERS: Modifiers = Modifiers::CONTROL.union(Modifiers::SHIFT);

pub const LABEL: &str = if cfg!(target_os = "macos") { "⌘⇧S" } else { "Ctrl+Shift+S" };

pub struct PrintShortcut {
    manager: GlobalHotKeyManager,
    hotkey: HotKey,
    on: bool,
}

impl PrintShortcut {
    pub fn new(on_press: impl Fn() + Send + Sync + 'static) -> Option<Self> {
        let manager = match GlobalHotKeyManager::new() {
            Ok(manager) => manager,
            Err(error) => {
                log::warn!("sem atalho de print neste sistema: {error}");
                return None;
            }
        };
        let hotkey = HotKey::new(Some(MODIFIERS), Code::KeyS);
        let id = hotkey.id();
        GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
            if event.id == id && event.state == HotKeyState::Pressed {
                on_press();
            }
        }));
        Some(Self { manager, hotkey, on: false })
    }

    pub fn set(&mut self, on: bool) {
        if on == self.on {
            return;
        }
        let outcome = if on { self.manager.register(self.hotkey) } else { self.manager.unregister(self.hotkey) };
        match outcome {
            Ok(()) => self.on = on,
            Err(error) => log::warn!("não consegui {} o atalho de print: {error}", if on { "ligar" } else { "desligar" }),
        }
    }
}
