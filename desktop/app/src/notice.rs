use notify_rust::Notification;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const ICON: &str = "aveia-desktop";
const QUESTION_TIMEOUT_MS: u32 = 60_000;
const SAME_WARNING_AGAIN: Duration = Duration::from_secs(10 * 60);
pub const HEARING_TAG: &str = "escuta";

fn open_questions() -> &'static Mutex<HashMap<&'static str, u32>> {
    static OPEN: OnceLock<Mutex<HashMap<&'static str, u32>>> = OnceLock::new();
    OPEN.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn prepare() {
    #[cfg(target_os = "macos")]
    {
        let _ = notify_rust::set_application(aveia_core::build_identity::APP_ID);
    }
}

pub fn show(title: &str, body: &str) {
    let title = title.to_string();
    let body = body.to_string();
    let _ = std::thread::Builder::new().name("aveia-aviso".into()).spawn(move || {
        let mut notification = Notification::new();
        notification.summary(&title).body(&body).appname("ZumZum");
        #[cfg(target_os = "linux")]
        notification.icon(ICON);
        if let Err(error) = notification.show() {
            log::warn!("notificação falhou: {error}");
        }
    });
}

pub type OnChoice = Box<dyn FnOnce(&str) + Send>;

pub struct Question<'a> {
    pub tag: &'static str,
    pub title: &'a str,
    pub body: &'a str,
    pub actions: &'a [(&'a str, &'a str)],
    pub on_click: Option<&'a str>,
}

pub fn ask(question: Question<'_>, on_choice: impl FnOnce(&str) + Send + 'static) {
    dismiss(question.tag);
    #[cfg(not(target_os = "linux"))]
    crate::card::ask(&question, Box::new(on_choice));
    let tag = question.tag;
    let title = question.title.to_string();
    let body = question.body.to_string();
    let actions: Vec<(String, String)> = question.actions.iter().map(|(key, label)| (key.to_string(), label.to_string())).collect();
    let on_click = question.on_click.map(str::to_string);
    let _ = std::thread::Builder::new().name("aveia-pergunta".into()).spawn(move || {
        let mut notification = Notification::new();
        notification.summary(&title).body(&body).appname("ZumZum");
        #[cfg(target_os = "linux")]
        {
            notification.icon(ICON).timeout(notify_rust::Timeout::Milliseconds(QUESTION_TIMEOUT_MS));
            for (key, label) in &actions {
                notification.action(key, label);
            }
            if let Ok(handle) = notification.show() {
                if let Ok(mut open) = open_questions().lock() {
                    open.insert(tag, handle.id());
                }
                let mut chosen = String::new();
                handle.wait_for_action(|action| chosen = action.to_string());
                if let Ok(mut open) = open_questions().lock() {
                    open.remove(tag);
                }
                if chosen == "default" {
                    chosen = on_click.unwrap_or_default();
                }
                on_choice(&chosen);
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (&actions, &on_click, tag, QUESTION_TIMEOUT_MS);
            let _ = notification.show();
        }
    });
}

#[derive(Default)]
pub struct Warned(HashMap<String, Instant>);

impl Warned {
    pub fn is_new(&mut self, title: &str, now: Instant) -> bool {
        if self.0.get(title).is_some_and(|at| now.duration_since(*at) < SAME_WARNING_AGAIN) {
            return false;
        }
        self.0.insert(title.to_string(), now);
        true
    }

    pub fn forget(&mut self) {
        self.0.clear();
    }
}

pub fn dismiss(tag: &'static str) {
    let id = open_questions().lock().ok().and_then(|mut open| open.remove(tag));
    #[cfg(target_os = "linux")]
    if let Some(id) = id {
        let _ = std::thread::Builder::new().name("aveia-aviso-fecha".into()).spawn(move || {
            let mut replacement = Notification::new();
            replacement.id(id).summary("ZumZum").appname("ZumZum").timeout(notify_rust::Timeout::Milliseconds(1));
            if let Ok(handle) = replacement.show() {
                handle.close();
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = id;
        crate::card::dismiss(tag);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_warning_waits_ten_minutes_and_another_one_does_not() {
        let mut warned = Warned::default();
        let start = Instant::now();
        assert!(warned.is_new("mic", start));
        assert!(!warned.is_new("mic", start + Duration::from_secs(60)));
        assert!(warned.is_new("nothing", start + Duration::from_secs(60)));
        assert!(warned.is_new("mic", start + SAME_WARNING_AGAIN));
        warned.forget();
        assert!(warned.is_new("mic", start + SAME_WARNING_AGAIN));
    }
}
