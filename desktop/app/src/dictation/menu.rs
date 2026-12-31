use crate::{on_ui, window};
use slint::Model;
use std::collections::HashMap;
use std::sync::Mutex;
use tray_icon::menu::{CheckMenuItem, ContextMenu, IsMenuItem, Menu, MenuId, MenuItem, PredefinedMenuItem, Submenu};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Pick {
    PasteLast,
    History,
    Microphone(i32),
    Language(i32),
    HideForAnHour,
    Settings,
}

static PICKS: Mutex<Option<HashMap<MenuId, Pick>>> = Mutex::new(None);

struct Choices {
    labels: Vec<String>,
    selected: i32,
}

struct Builder {
    picks: HashMap<MenuId, Pick>,
}

impl Builder {
    fn item(&mut self, label: &str, enabled: bool, pick: Pick) -> MenuItem {
        let item = MenuItem::new(label, enabled, None);
        self.picks.insert(item.id().clone(), pick);
        item
    }

    fn group(&mut self, label: &str, choices: &Choices, pick: fn(i32) -> Pick) -> Submenu {
        let items: Vec<CheckMenuItem> = choices
            .labels
            .iter()
            .enumerate()
            .map(|(index, name)| {
                let item = CheckMenuItem::new(name, true, index as i32 == choices.selected, None);
                self.picks.insert(item.id().clone(), pick(index as i32));
                item
            })
            .collect();
        let references: Vec<&dyn IsMenuItem> = items.iter().map(|item| item as &dyn IsMenuItem).collect();
        Submenu::with_items(label, !items.is_empty(), &references).unwrap_or_else(|_| Submenu::new(label, false))
    }
}

fn build(has_last: bool, microphones: &Choices, languages: &Choices) -> Option<(Menu, HashMap<MenuId, Pick>)> {
    let mut builder = Builder { picks: HashMap::new() };
    let paste = builder.item("Colar o último ditado", has_last, Pick::PasteLast);
    let history = builder.item("Histórico de ditados", true, Pick::History);
    let microphone = builder.group("Microfone", microphones, Pick::Microphone);
    let language = builder.group("Idioma", languages, Pick::Language);
    let hide = builder.item("Esconder por 1 hora", true, Pick::HideForAnHour);
    let settings = builder.item("Configurações", true, Pick::Settings);
    let line = PredefinedMenuItem::separator();
    let other_line = PredefinedMenuItem::separator();
    let menu = Menu::with_items(&[&paste, &history, &line, &microphone, &language, &other_line, &hide, &settings]).ok()?;
    Some((menu, builder.picks))
}

pub fn open(bar: &slint::Window, has_last: bool) {
    let weak = crate::UI.with(|slot| slot.borrow().clone());
    let Some(ui) = weak else { return };
    let microphones = Choices { labels: ui.main.get_microphones().iter().map(|row| row.label.to_string()).collect(), selected: ui.main.get_microphone_index() };
    let languages = Choices { labels: ui.main.get_languages().iter().map(|name| name.to_string()).collect(), selected: ui.main.get_language_index() };
    let Some((menu, picks)) = build(has_last, &microphones, &languages) else { return };
    if let Ok(mut current) = PICKS.lock() {
        *current = Some(picks);
    }
    window::with_ns_view(bar, |view| unsafe {
        menu.show_context_menu_for_nsview(view, None);
    });
}

pub fn picked(id: &MenuId) {
    let pick = PICKS.lock().ok().and_then(|picks| picks.as_ref().and_then(|map| map.get(id).copied()));
    let Some(pick) = pick else { return };
    on_ui(move |ui| match pick {
        Pick::PasteLast => super::paste_last(),
        Pick::History => {
            ui.navigate("ditado", "");
            ui.show_main();
        }
        Pick::Microphone(index) => ui.pick_microphone(index),
        Pick::Language(index) => {
            ui.main.set_language_index(index);
            ui.main.invoke_settings_changed();
        }
        Pick::HideForAnHour => super::hide_for_an_hour(),
        Pick::Settings => {
            ui.navigate("configuracoes", "");
            ui.show_main();
        }
    });
}
