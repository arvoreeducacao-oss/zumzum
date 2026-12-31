use slint::winit_030::{winit, WinitWindowAccessor};
use aveia_core::settings::BarDock;
use winit::window::{WindowAttributes, WindowLevel};

pub const PILL_TITLE: &str = "ZumZum · gravando";
const BAR_TITLE: &str = "ZumZum · ditado";
const CARD_TITLE: &str = "ZumZum · reunião";
const PANEL_TITLE: &str = "ZumZum · texto do ditado";
#[cfg(target_os = "linux")]
const TOAST_TITLE: &str = "ZumZum · print";
#[cfg(target_os = "linux")]
const OVERLAY_TITLE: &str = "ZumZum · encaixe";
#[cfg(target_os = "linux")]
const FLOATING_TITLES: [&str; 6] = [PILL_TITLE, BAR_TITLE, CARD_TITLE, PANEL_TITLE, TOAST_TITLE, OVERLAY_TITLE];

pub const MAIN_TOP_INSET: f32 = if cfg!(target_os = "macos") { 28.0 } else { 0.0 };

thread_local! {
    static CREATING_FLOATING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static CREATING_BEHIND: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

pub fn behind_the_others<T>(behind: bool, create: impl FnOnce() -> T) -> T {
    CREATING_BEHIND.with(|creating| creating.set(behind));
    let created = create();
    CREATING_BEHIND.with(|creating| creating.set(false));
    created
}

pub fn floating<T>(create: impl FnOnce() -> T) -> T {
    CREATING_FLOATING.with(|creating| creating.set(true));
    let created = create();
    CREATING_FLOATING.with(|creating| creating.set(false));
    created
}

#[cfg(target_os = "macos")]
fn shape_main(attributes: WindowAttributes) -> WindowAttributes {
    use winit::platform::macos::WindowAttributesExtMacOS;
    attributes.with_titlebar_transparent(true).with_title_hidden(true).with_fullsize_content_view(true)
}

#[cfg(not(target_os = "macos"))]
fn shape_main(attributes: WindowAttributes) -> WindowAttributes {
    attributes
}

fn shape(attributes: WindowAttributes) -> WindowAttributes {
    if !CREATING_FLOATING.with(|creating| creating.get()) {
        return shape_main(attributes.with_active(!CREATING_BEHIND.with(|creating| creating.get())));
    }
    let attributes = attributes.with_active(false).with_content_protected(true).with_window_level(WindowLevel::AlwaysOnTop).with_decorations(false).with_resizable(false);
    #[cfg(target_os = "windows")]
    let attributes = {
        use winit::platform::windows::WindowAttributesExtWindows;
        attributes.with_skip_taskbar(true)
    };
    #[cfg(target_os = "linux")]
    let attributes = {
        use winit::platform::x11::{WindowAttributesExtX11, WindowType};
        attributes.with_x11_window_type(vec![WindowType::Utility])
    };
    attributes
}

#[cfg(target_os = "macos")]
fn event_loop(takes_focus: bool) -> slint::winit_030::EventLoopBuilder {
    use slint::winit_030::winit::{event_loop::EventLoop, platform::macos::EventLoopBuilderExtMacOS};
    let mut builder = EventLoop::with_user_event();
    builder.with_activate_ignoring_other_apps(takes_focus);
    builder
}

pub fn select_backend(takes_focus: bool) -> anyhow::Result<()> {
    let selector = slint::BackendSelector::new().backend_name("winit".into()).with_winit_window_attributes_hook(shape);
    #[cfg(target_os = "macos")]
    let selector = selector.with_winit_event_loop_builder(event_loop(takes_focus));
    #[cfg(not(target_os = "macos"))]
    let _ = takes_focus;
    selector.select()?;
    #[cfg(target_os = "linux")]
    slint::set_xdg_app_id(crate::launcher_entry::APP_ID)?;
    #[cfg(target_os = "linux")]
    if crate::sway::running() {
        crate::sway::float_without_focus(&FLOATING_TITLES);
    }
    Ok(())
}

pub fn raise(window: &slint::Window) {
    window.with_winit_window(|native| {
        native.set_minimized(false);
        native.set_visible(true);
        native.focus_window();
    });
}

pub fn minimize(window: &slint::Window) {
    window.with_winit_window(|native| native.set_minimized(true));
}

pub fn protect_and_float(window: &slint::Window) {
    window.with_winit_window(|native| {
        native.set_content_protected(true);
        native.set_window_level(WindowLevel::AlwaysOnTop);
    });
    without_system_shadow(window);
}

#[cfg(target_os = "macos")]
fn with_ns_window(window: &slint::Window, work: impl FnOnce(&objc2::runtime::AnyObject)) {
    use objc2::runtime::AnyObject;
    use winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};
    window.with_winit_window(|native| {
        let Ok(handle) = native.window_handle() else { return };
        let RawWindowHandle::AppKit(appkit) = handle.as_raw() else { return };
        let view = unsafe { &*(appkit.ns_view.as_ptr() as *const AnyObject) };
        let ns_window: *mut AnyObject = unsafe { objc2::msg_send![view, window] };
        if let Some(ns_window) = unsafe { ns_window.as_ref() } {
            work(ns_window);
        }
    });
}

#[cfg(target_os = "macos")]
pub fn with_ns_view(window: &slint::Window, work: impl FnOnce(*const std::ffi::c_void)) {
    use winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};
    window.with_winit_window(|native| {
        let Ok(handle) = native.window_handle() else { return };
        let RawWindowHandle::AppKit(appkit) = handle.as_raw() else { return };
        work(appkit.ns_view.as_ptr() as *const std::ffi::c_void);
    });
}

#[cfg(target_os = "macos")]
fn without_system_shadow(window: &slint::Window) {
    with_ns_window(window, |ns_window| {
        let _: () = unsafe { objc2::msg_send![ns_window, setHasShadow: false] };
    });
}

#[cfg(not(target_os = "macos"))]
fn without_system_shadow(_window: &slint::Window) {}

#[cfg(target_os = "macos")]
static CLASSES_BEFORE_PANEL: std::sync::Mutex<Vec<(usize, &'static objc2::runtime::AnyClass)>> = std::sync::Mutex::new(Vec::new());

#[cfg(target_os = "macos")]
fn floating_panel_class() -> Option<&'static objc2::runtime::AnyClass> {
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    const NAME: &std::ffi::CStr = c"AveiaFloatingPanel";
    if let Some(registered) = AnyClass::get(NAME) {
        return Some(registered);
    }
    unsafe extern "C-unwind" fn can_become_key(_this: &AnyObject, _cmd: Sel) -> Bool {
        Bool::YES
    }
    unsafe extern "C-unwind" fn close_as_window(this: &AnyObject, _cmd: Sel) {
        let address = this as *const AnyObject as usize;
        let original = CLASSES_BEFORE_PANEL.lock().ok().and_then(|mut classes| {
            let index = classes.iter().position(|(window, _)| *window == address)?;
            Some(classes.swap_remove(index).1)
        });
        match (original, AnyClass::get(c"NSPanel")) {
            (Some(original), _) => unsafe {
                AnyObject::set_class(this, original);
                let _: () = objc2::msg_send![this, close];
            },
            (None, Some(panel)) => unsafe {
                let _: () = objc2::msg_send![super(this, panel), close];
            },
            (None, None) => {}
        }
    }
    let mut builder = ClassBuilder::new(NAME, AnyClass::get(c"NSPanel")?)?;
    unsafe {
        builder.add_method(objc2::sel!(canBecomeKeyWindow), can_become_key as unsafe extern "C-unwind" fn(_, _) -> _);
        builder.add_method(objc2::sel!(close), close_as_window as unsafe extern "C-unwind" fn(_, _));
    }
    Some(builder.register())
}

#[cfg(target_os = "macos")]
fn into_nonactivating_panel(ns_window: &objc2::runtime::AnyObject) {
    const NONACTIVATING_PANEL: usize = 1 << 7;
    let Some(panel) = floating_panel_class() else { return };
    let current = ns_window.class();
    let already_panel: bool = unsafe { objc2::msg_send![ns_window, isKindOfClass: panel] };
    if already_panel || current.instance_size() != panel.instance_size() {
        return;
    }
    let Ok(mut classes) = CLASSES_BEFORE_PANEL.lock() else { return };
    classes.push((ns_window as *const objc2::runtime::AnyObject as usize, current));
    drop(classes);
    unsafe { objc2::runtime::AnyObject::set_class(ns_window, panel) };
    let style: usize = unsafe { objc2::msg_send![ns_window, styleMask] };
    let _: () = unsafe { objc2::msg_send![ns_window, setStyleMask: style | NONACTIVATING_PANEL] };
    let _: () = unsafe { objc2::msg_send![ns_window, setHidesOnDeactivate: false] };
}

#[cfg(target_os = "macos")]
pub fn follow_spaces(window: &slint::Window) {
    const CAN_JOIN_ALL_SPACES: usize = 1 << 0;
    const STATIONARY: usize = 1 << 4;
    const FULL_SCREEN_AUXILIARY: usize = 1 << 8;
    with_ns_window(window, |ns_window| {
        into_nonactivating_panel(ns_window);
        let _: () = unsafe { objc2::msg_send![ns_window, setCollectionBehavior: CAN_JOIN_ALL_SPACES | STATIONARY | FULL_SCREEN_AUXILIARY] };
    });
}

#[cfg(not(target_os = "macos"))]
pub fn follow_spaces(_window: &slint::Window) {}

pub fn place_right_edge(window: &slint::Window) -> bool {
    if window.with_winit_window(|_| ()).is_none() {
        return false;
    }
    place(window, PILL_TITLE, |origin, area, size, scale| {
        let x = origin.x + area.width as i32 - size.width as i32 - (20.0 * scale) as i32;
        let y = origin.y + (area.height as f64 * 0.22) as i32;
        slint::PhysicalPosition::new(x, y)
    });
    true
}

type Spot = fn(slint::PhysicalPosition, slint::PhysicalSize, slint::PhysicalSize, f64) -> slint::PhysicalPosition;

#[cfg(target_os = "linux")]
fn placed_by_sway(window: &slint::Window, title: &str, at: Spot) -> bool {
    if !crate::sway::running() {
        return false;
    }
    let logical = window.size().to_logical(window.scale_factor());
    if let Some(output) = crate::sway::focused_output() {
        let size = slint::PhysicalSize::new(logical.width.round() as u32, logical.height.round() as u32);
        let position = at(slint::PhysicalPosition::new(output.x, output.y), slint::PhysicalSize::new(output.width, output.height), size, 1.0);
        crate::sway::move_to(title, position.x, position.y);
    }
    true
}

#[cfg(not(target_os = "linux"))]
fn placed_by_sway(_window: &slint::Window, _title: &str, _at: Spot) -> bool {
    false
}

fn place(window: &slint::Window, title: &str, at: Spot) {
    if placed_by_sway(window, title, at) {
        return;
    }
    let size = window.size();
    let placed = window.with_winit_window(|native| {
        let monitor = native.current_monitor().or_else(|| native.primary_monitor())?;
        let origin = monitor.position();
        let area = monitor.size();
        Some(at(slint::PhysicalPosition::new(origin.x, origin.y), slint::PhysicalSize::new(area.width, area.height), size, native.scale_factor()))
    });
    if let Some(Some(position)) = placed {
        window.set_position(position);
    }
}

const BAR_BOTTOM_LIFT: f64 = 84.0;
const PANEL_BOTTOM_LIFT: f64 = 124.0;

pub struct Screen {
    pub origin: slint::PhysicalPosition,
    pub size: slint::PhysicalSize,
    pub scale: f64,
}

impl Screen {
    pub fn logical_size(&self) -> (f64, f64) {
        (self.size.width as f64 / self.scale, self.size.height as f64 / self.scale)
    }

    pub fn local_point(&self, (x, y): (f64, f64)) -> (f64, f64) {
        (x - self.origin.x as f64 / self.scale, y - self.origin.y as f64 / self.scale)
    }
}

fn monitor_under(native: &winit::window::Window, pointer: Option<(f64, f64)>) -> Option<winit::monitor::MonitorHandle> {
    let under_pointer = pointer.and_then(|(x, y)| {
        native.available_monitors().find(|monitor| {
            let scale = monitor.scale_factor();
            let (left, top) = (monitor.position().x as f64 / scale, monitor.position().y as f64 / scale);
            let (width, height) = (monitor.size().width as f64 / scale, monitor.size().height as f64 / scale);
            x >= left && x < left + width && y >= top && y < top + height
        })
    });
    under_pointer.or_else(|| native.current_monitor()).or_else(|| native.primary_monitor())
}

pub fn screen_under(window: &slint::Window, pointer: Option<(f64, f64)>) -> Option<Screen> {
    window
        .with_winit_window(|native| {
            let monitor = monitor_under(native, pointer)?;
            let (origin, size) = (monitor.position(), monitor.size());
            Some(Screen { origin: slint::PhysicalPosition::new(origin.x, origin.y), size: slint::PhysicalSize::new(size.width, size.height), scale: monitor.scale_factor() })
        })
        .flatten()
}

fn bottom_center(origin: slint::PhysicalPosition, area: slint::PhysicalSize, size: slint::PhysicalSize, scale: f64) -> slint::PhysicalPosition {
    let x = origin.x + (area.width as i32 - size.width as i32) / 2;
    let y = origin.y + area.height as i32 - size.height as i32 - (BAR_BOTTOM_LIFT * scale) as i32;
    slint::PhysicalPosition::new(x, y)
}

fn above_the_bar(origin: slint::PhysicalPosition, area: slint::PhysicalSize, size: slint::PhysicalSize, scale: f64) -> slint::PhysicalPosition {
    let x = origin.x + (area.width as i32 - size.width as i32) / 2;
    let y = origin.y + area.height as i32 - size.height as i32 - (PANEL_BOTTOM_LIFT * scale) as i32;
    slint::PhysicalPosition::new(x, y)
}

pub fn place_above_the_bar(window: &slint::Window, pointer: Option<(f64, f64)>) {
    if placed_by_sway(window, PANEL_TITLE, above_the_bar) {
        return;
    }
    let size = window.size();
    let Some(screen) = screen_under(window, pointer) else { return };
    window.set_position(above_the_bar(screen.origin, screen.size, size, screen.scale));
}

pub fn place_bar(window: &slint::Window, pointer: Option<(f64, f64)>, dock: BarDock) {
    if placed_by_sway(window, BAR_TITLE, bottom_center) {
        return;
    }
    let size = window.size();
    let Some(screen) = screen_under(window, pointer) else { return };
    let (origin, area) = (screen.origin, screen.size);
    let middle_y = origin.y + (area.height as i32 - size.height as i32) / 2;
    let (x, y) = match dock {
        BarDock::Right => (origin.x + area.width as i32 - size.width as i32, middle_y),
        BarDock::Left => (origin.x, middle_y),
        BarDock::Bottom => {
            let spot = bottom_center(origin, area, size, screen.scale);
            (spot.x, spot.y)
        }
    };
    window.set_position(slint::PhysicalPosition::new(x, y));
}

pub fn cover(window: &slint::Window, screen: &Screen) {
    window.set_position(screen.origin);
    window.set_size(screen.size);
}

pub fn place_top_right(window: &slint::Window) {
    place(window, CARD_TITLE, |origin, area, size, scale| {
        let x = origin.x + area.width as i32 - size.width as i32 - (2.0 * scale) as i32;
        let y = origin.y + (30.0 * scale) as i32;
        slint::PhysicalPosition::new(x, y)
    });
}

pub fn place_beside(window: &slint::Window, anchor: &slint::Window, inset: f32, top: f32) -> bool {
    #[cfg(target_os = "linux")]
    if crate::sway::running() {
        return false;
    }
    let scale = anchor.scale_factor();
    let at = anchor.position();
    let anchor_size = anchor.size();
    let size = window.size();
    let monitor_middle = anchor.with_winit_window(|native| native.current_monitor().map(|monitor| monitor.position().x + monitor.size().width as i32 / 2)).flatten();
    let anchor_middle = at.x + anchor_size.width as i32 / 2;
    let on_the_right = monitor_middle.is_none_or(|middle| anchor_middle >= middle);
    let inset = (inset * scale) as i32;
    let x = if on_the_right { at.x - size.width as i32 + inset } else { at.x + anchor_size.width as i32 - inset };
    let y = at.y + (top * scale) as i32;
    window.set_position(slint::PhysicalPosition::new(x, y));
    true
}

pub fn ignore_mouse(window: &slint::Window) {
    window.with_winit_window(|native| {
        let _ = native.set_cursor_hittest(false);
    });
}

pub fn float_click_through(window: &slint::Window) {
    protect_and_float(window);
    follow_spaces(window);
    ignore_mouse(window);
}

pub fn has_native(window: &slint::Window) -> bool {
    window.has_winit_window()
}

pub fn when_native<C: slint::ComponentHandle + 'static>(component: &C, ready: impl FnOnce(&C) + 'static) {
    if has_native(component.window()) {
        ready(component);
        return;
    }
    let pending = component.as_weak();
    let spawned = slint::spawn_local(async move {
        let Some(component) = pending.upgrade() else { return };
        if component.window().winit_window().await.is_ok() {
            ready(&component);
        }
    });
    if let Err(error) = spawned {
        log::warn!("janela flutuante sem ajuste nativo: {error}");
    }
}

pub fn exit_on_leave(window: &slint::Window) {
    window.on_winit_window_event(|window, event| {
        if matches!(event, winit::event::WindowEvent::CursorLeft { .. }) {
            window.dispatch_event(slint::platform::WindowEvent::PointerExited);
        }
        slint::winit_030::EventResult::Propagate
    });
}

pub enum Activity {
    Focus(bool),
    Typing,
}

pub fn on_activity(window: &slint::Window, happened: impl Fn(Activity) + 'static) {
    window.on_winit_window_event(move |_, event| {
        match event {
            winit::event::WindowEvent::Focused(focused) => happened(Activity::Focus(*focused)),
            winit::event::WindowEvent::KeyboardInput { event, is_synthetic: false, .. } if event.state.is_pressed() => happened(Activity::Typing),
            _ => {}
        }
        slint::winit_030::EventResult::Propagate
    });
}

pub fn drag(window: &slint::Window) {
    window.with_winit_window(|native| {
        let _ = native.drag_window();
    });
    let outside = slint::LogicalPosition::new(-1.0, -1.0);
    window.dispatch_event(slint::platform::WindowEvent::PointerReleased { position: outside, button: slint::platform::PointerEventButton::Left });
    window.dispatch_event(slint::platform::WindowEvent::PointerExited);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_windows_created_as_floating_skip_focus_and_float_on_top() {
        let main = shape(WindowAttributes::default());
        assert!(main.decorations);
        assert_eq!(main.window_level, WindowLevel::Normal);
        let bar = floating(|| shape(WindowAttributes::default()));
        assert!(!bar.decorations && !bar.active);
        assert_eq!(bar.window_level, WindowLevel::AlwaysOnTop);
        assert!(shape(WindowAttributes::default()).decorations);
        assert!(main.active);
        assert!(!behind_the_others(true, || shape(WindowAttributes::default())).active);
        assert!(shape(WindowAttributes::default()).active);
    }
}
