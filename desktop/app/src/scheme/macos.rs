use objc2::rc::Retained;
use objc2::runtime::NSObject;
use objc2::{define_class, msg_send, sel, AllocAnyThread};
use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager};
use std::sync::OnceLock;

type LinkHandler = Box<dyn Fn(String) + Send + Sync>;

static HANDLER: OnceLock<LinkHandler> = OnceLock::new();

const GET_URL: u32 = u32::from_be_bytes(*b"GURL");
const DIRECT_OBJECT: u32 = u32::from_be_bytes(*b"----");

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "AveiaLinkHandler"]
    struct LinkReceiver;

    impl LinkReceiver {
        #[unsafe(method(handleGetURLEvent:withReplyEvent:))]
        fn handle_get_url(&self, event: &NSAppleEventDescriptor, _reply: &NSAppleEventDescriptor) {
            let text = unsafe { event.paramDescriptorForKeyword(DIRECT_OBJECT) }.and_then(|descriptor| unsafe { descriptor.stringValue() });
            if let (Some(text), Some(handler)) = (text, HANDLER.get()) {
                handler(text.to_string());
            }
        }
    }
);

pub fn listen(on_link: impl Fn(String) + Send + Sync + 'static) {
    if HANDLER.set(Box::new(on_link)).is_err() {
        return;
    }
    let receiver: Retained<LinkReceiver> = unsafe { msg_send![LinkReceiver::alloc(), init] };
    let manager = unsafe { NSAppleEventManager::sharedAppleEventManager() };
    unsafe {
        manager.setEventHandler_andSelector_forEventClass_andEventID(&receiver, sel!(handleGetURLEvent:withReplyEvent:), GET_URL, GET_URL);
    }
    std::mem::forget(receiver);
}
