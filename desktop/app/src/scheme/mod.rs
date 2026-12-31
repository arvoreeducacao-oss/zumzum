#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

pub fn register() {
    if aveia_core::settings::profile().is_some() {
        return;
    }
    #[cfg(target_os = "linux")]
    if let Err(error) = linux::register() {
        log::warn!("não registrei o link aveia://: {error}");
    }
    #[cfg(target_os = "windows")]
    if let Err(error) = windows::register() {
        log::warn!("não registrei o link aveia://: {error}");
    }
}

pub fn listen(on_link: impl Fn(String) + Send + Sync + 'static) {
    #[cfg(target_os = "macos")]
    macos::listen(on_link);
    #[cfg(not(target_os = "macos"))]
    let _ = on_link;
}
