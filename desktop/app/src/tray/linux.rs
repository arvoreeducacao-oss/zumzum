use super::{entries, icon_rgba, Entry, TrayHandler, TrayModel};
use ksni::TrayMethods;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

const QUICK_TRIES: u32 = 60;
const QUICK_WAIT: Duration = Duration::from_secs(2);
const SLOW_WAIT: Duration = Duration::from_secs(30);

struct AveiaTray {
    model: TrayModel,
    handler: TrayHandler,
    shown: Arc<AtomicBool>,
}

fn wait_after(failures: u32) -> Duration {
    if failures < QUICK_TRIES {
        QUICK_WAIT
    } else {
        SLOW_WAIT
    }
}

async fn until_it_works<T, E: std::fmt::Display, F: Future<Output = Result<T, E>>>(mut attempt: impl FnMut() -> F) -> T {
    let mut failures = 0;
    loop {
        match attempt().await {
            Ok(done) => return done,
            Err(error) => {
                if failures == 0 {
                    log::warn!("bandeja indisponível, vou tentar de novo: {error}");
                }
                tokio::time::sleep(wait_after(failures)).await;
                failures = failures.saturating_add(1);
            }
        }
    }
}

fn menu_items(entries: Vec<Entry>) -> Vec<ksni::MenuItem<AveiaTray>> {
    entries
        .into_iter()
        .map(|entry| match entry {
            Entry::Separator => ksni::MenuItem::Separator,
            Entry::Item { label, action } => {
                let enabled = action.is_some();
                ksni::menu::StandardItem {
                    label,
                    enabled,
                    activate: Box::new(move |tray: &mut AveiaTray| {
                        if let Some(action) = action.clone() {
                            (tray.handler)(action);
                        }
                    }),
                    ..Default::default()
                }
                .into()
            }
            Entry::Group { label, entries } => ksni::menu::SubMenu { label, submenu: menu_items(entries), ..Default::default() }.into(),
        })
        .collect()
}

impl ksni::Tray for AveiaTray {
    fn id(&self) -> String {
        aveia_core::build_identity::APP_ID.into()
    }

    fn title(&self) -> String {
        "ZumZum".into()
    }

    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        let (mut data, width, height) = icon_rgba();
        for pixel in data.chunks_exact_mut(4) {
            pixel.rotate_right(1);
        }
        vec![ksni::Icon { width: width as i32, height: height as i32, data }]
    }

    fn tool_tip(&self) -> ksni::ToolTip {
        let description = if self.model.recording { format!("Gravando · {}", self.model.clock) } else { String::new() };
        ksni::ToolTip { title: "ZumZum".into(), description, ..Default::default() }
    }

    fn activate(&mut self, _x: i32, _y: i32) {
        (self.handler)(super::TrayAction::Show);
    }

    fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
        menu_items(entries(&self.model))
    }

    fn watcher_online(&self) {
        log::info!("a bandeja voltou");
        self.shown.store(true, Ordering::Relaxed);
    }

    fn watcher_offline(&self, reason: ksni::OfflineReason) -> bool {
        log::warn!("a bandeja saiu: {reason:?}");
        self.shown.store(false, Ordering::Relaxed);
        true
    }
}

struct Content {
    model: TrayModel,
    handle: Option<ksni::Handle<AveiaTray>>,
}

fn lock(content: &Mutex<Content>) -> MutexGuard<'_, Content> {
    content.lock().unwrap_or_else(PoisonError::into_inner)
}

async fn show_latest(handle: ksni::Handle<AveiaTray>, content: Arc<Mutex<Content>>) {
    handle.update(move |tray| tray.model = lock(&content).model.clone()).await;
}

pub struct Tray {
    content: Arc<Mutex<Content>>,
    shown: Arc<AtomicBool>,
    runtime: tokio::runtime::Handle,
}

impl Tray {
    pub fn start(runtime: tokio::runtime::Handle, model: TrayModel, handler: TrayHandler) -> Self {
        let content = Arc::new(Mutex::new(Content { model, handle: None }));
        let shown = Arc::new(AtomicBool::new(false));
        let (waiting, visible) = (content.clone(), shown.clone());
        runtime.spawn(async move {
            let handle = until_it_works(|| {
                let tray = AveiaTray { model: lock(&waiting).model.clone(), handler: handler.clone(), shown: visible.clone() };
                visible.store(true, Ordering::Relaxed);
                let visible = visible.clone();
                async move { tray.spawn().await.inspect_err(|_| visible.store(false, Ordering::Relaxed)) }
            })
            .await;
            log::info!("ícone na bandeja");
            lock(&waiting).handle = Some(handle.clone());
            show_latest(handle, waiting).await;
        });
        Self { content, shown, runtime }
    }

    pub fn update(&self, model: TrayModel) {
        let handle = {
            let mut content = lock(&self.content);
            content.model = model;
            content.handle.clone()
        };
        if let Some(handle) = handle {
            self.runtime.spawn(show_latest(handle, self.content.clone()));
        }
    }

    pub fn set_title(&self, _title: Option<String>) {}

    pub fn available(&self) -> bool {
        self.shown.load(Ordering::Relaxed) && lock(&self.content).handle.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_icon_appears_when_the_panel_opens_after_the_app() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_time().build().unwrap();
        let mut tries = 0;
        let started = std::time::Instant::now();
        let icon = runtime.block_on(until_it_works(|| {
            tries += 1;
            let panel_is_open = tries > 1;
            async move { if panel_is_open { Ok("icon") } else { Err("ServiceUnknown") } }
        }));
        assert_eq!((icon, tries), ("icon", 2));
        assert!(started.elapsed() >= QUICK_WAIT);
    }

    #[test]
    fn a_desktop_without_a_tray_is_asked_less_often_after_the_login() {
        assert_eq!(wait_after(0), QUICK_WAIT);
        assert_eq!(wait_after(QUICK_TRIES - 1), QUICK_WAIT);
        assert_eq!(wait_after(QUICK_TRIES), SLOW_WAIT);
    }
}
