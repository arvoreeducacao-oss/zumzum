#[cfg(target_os = "macos")]
pub fn on_click(handler: impl Fn() + Send + Sync + 'static) {
    macos::listen(Box::new(handler));
}

#[cfg(not(target_os = "macos"))]
pub fn on_click(_handler: impl Fn() + Send + Sync + 'static) {}

#[cfg(target_os = "macos")]
mod macos {
    use objc2::rc::Retained;
    use objc2::runtime::NSObject;
    use objc2::{define_class, msg_send, sel, AllocAnyThread};
    use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager};
    use std::sync::OnceLock;

    type ClickHandler = Box<dyn Fn() + Send + Sync>;

    static HANDLER: OnceLock<ClickHandler> = OnceLock::new();

    const CORE_EVENT: u32 = u32::from_be_bytes(*b"aevt");
    const REOPEN_APPLICATION: u32 = u32::from_be_bytes(*b"rapp");

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "AveiaDockClick"]
        struct DockReceiver;

        impl DockReceiver {
            #[unsafe(method(handleReopenEvent:withReplyEvent:))]
            fn handle_reopen(&self, _event: &NSAppleEventDescriptor, _reply: &NSAppleEventDescriptor) {
                if let Some(handler) = HANDLER.get() {
                    handler();
                }
            }
        }
    );

    pub fn listen(handler: ClickHandler) {
        if HANDLER.set(handler).is_err() {
            return;
        }
        let receiver: Retained<DockReceiver> = unsafe { msg_send![DockReceiver::alloc(), init] };
        let manager = unsafe { NSAppleEventManager::sharedAppleEventManager() };
        unsafe {
            manager.setEventHandler_andSelector_forEventClass_andEventID(&receiver, sel!(handleReopenEvent:withReplyEvent:), CORE_EVENT, REOPEN_APPLICATION);
        }
        std::mem::forget(receiver);
    }
}
