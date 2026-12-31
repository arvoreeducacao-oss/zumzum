use super::{entries, Entry, TrayAction, TrayHandler, TrayModel};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tray_icon::menu::{IsMenuItem, Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem, Submenu};
use tray_icon::{TrayIcon, TrayIconBuilder};

type Actions = Arc<Mutex<HashMap<MenuId, TrayAction>>>;

fn append(entries: Vec<Entry>, actions: &mut HashMap<MenuId, TrayAction>) -> Vec<Box<dyn IsMenuItem>> {
    entries
        .into_iter()
        .map(|entry| -> Box<dyn IsMenuItem> {
            match entry {
                Entry::Separator => Box::new(PredefinedMenuItem::separator()),
                Entry::Item { label, action } => {
                    let item = MenuItem::new(label, action.is_some(), None);
                    if let Some(action) = action {
                        actions.insert(item.id().clone(), action);
                    }
                    Box::new(item)
                }
                Entry::Group { label, entries } => {
                    let children = append(entries, actions);
                    let references: Vec<&dyn IsMenuItem> = children.iter().map(|child| child.as_ref()).collect();
                    Box::new(Submenu::with_items(label, true, &references).expect("submenu da bandeja"))
                }
            }
        })
        .collect()
}

fn build_menu(model: &TrayModel, actions: &Actions) -> Menu {
    let mut map = HashMap::new();
    let items = append(entries(model), &mut map);
    let references: Vec<&dyn IsMenuItem> = items.iter().map(|item| item.as_ref()).collect();
    let menu = Menu::with_items(&references).expect("menu da bandeja");
    if let Ok(mut current) = actions.lock() {
        *current = map;
    }
    menu
}

fn tray_image((rgba, width, height): (Vec<u8>, u32, u32)) -> Option<tray_icon::Icon> {
    tray_icon::Icon::from_rgba(rgba, width, height).ok()
}

pub struct Tray {
    icon: Option<TrayIcon>,
    actions: Actions,
}

impl Tray {
    pub fn start(_runtime: tokio::runtime::Handle, model: TrayModel, handler: TrayHandler) -> Self {
        let actions: Actions = Arc::new(Mutex::new(HashMap::new()));
        let menu = build_menu(&model, &actions);
        let lookup = actions.clone();
        MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
            let action = lookup.lock().ok().and_then(|map| map.get(&event.id).cloned());
            match action {
                Some(action) => handler(action),
                None => crate::dictation::menu_picked(&event.id),
            }
        }));
        let mut builder = TrayIconBuilder::new().with_menu(Box::new(menu)).with_tooltip("ZumZum");
        #[cfg(target_os = "macos")]
        if let Some(icon) = tray_image(super::template_rgba()) {
            builder = builder.with_icon_templated(icon);
        }
        #[cfg(not(target_os = "macos"))]
        if let Some(icon) = tray_image(super::icon_rgba()) {
            builder = builder.with_icon(icon);
        }
        let icon = match builder.build() {
            Ok(icon) => Some(icon),
            Err(error) => {
                log::warn!("bandeja indisponível: {error}");
                None
            }
        };
        Self { icon, actions }
    }

    pub fn update(&self, model: TrayModel) {
        if let Some(icon) = self.icon.as_ref() {
            icon.set_menu(Some(Box::new(build_menu(&model, &self.actions))));
            let tooltip = if model.recording { format!("ZumZum · gravando {}", model.clock) } else { "ZumZum".to_string() };
            let _ = icon.set_tooltip(Some(tooltip));
        }
    }

    pub fn set_title(&self, title: Option<String>) {
        if let Some(icon) = self.icon.as_ref() {
            icon.set_title(title);
        }
    }

    pub fn available(&self) -> bool {
        self.icon.is_some()
    }
}
