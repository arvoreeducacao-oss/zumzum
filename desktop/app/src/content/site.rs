use super::{after, client, copy_text, current, shared, spawn, with_pages, Pages};
use crate::{AppChip, ChoiceRow, MainWindow, SiteSettings as SiteState};
use aveia_core::library::{KnownApp, SiteCapture, SiteSettings, SettingsTeam};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};
use std::cell::RefCell;
use std::time::Duration;

pub const STOP_MINUTES: [u32; 10] = [0, 5, 10, 15, 20, 30, 45, 60, 90, 120];
const COPY_LABEL: &str = "Copiar aviso";
const COPY_RESET: Duration = Duration::from_millis(2500);

#[derive(Default)]
pub struct SitePage {
    data: RefCell<Option<SiteSettings>>,
    generation: RefCell<u64>,
    copy_generation: RefCell<u64>,
}

pub fn stop_label(minutes: u32) -> String {
    match minutes {
        0 => "Nunca".to_string(),
        1 => "1 minuto sem som".to_string(),
        minutes => format!("{minutes} minutos sem som"),
    }
}

pub fn stop_options(current: u32) -> Vec<u32> {
    let mut options = STOP_MINUTES.to_vec();
    if !options.contains(&current) {
        options.push(current);
        options.sort_unstable();
    }
    options
}

pub fn app_chips(known: &[KnownApp], muted: &[String]) -> Vec<AppChip> {
    let mut chips: Vec<AppChip> = known.iter().map(|app| AppChip { id: shared(&app.id), name: shared(&app.name), muted: muted.contains(&app.id) }).collect();
    chips.extend(muted.iter().filter(|id| !known.iter().any(|app| &app.id == *id)).map(|id| AppChip { id: shared(id), name: shared(id), muted: true }));
    chips
}

pub fn toggled_apps(muted: &[String], app: &str) -> Vec<String> {
    if muted.iter().any(|id| id == app) {
        muted.iter().filter(|id| *id != app).cloned().collect()
    } else {
        muted.iter().cloned().chain(std::iter::once(app.to_string())).collect()
    }
}

pub fn clipped_consent(text: &str, limit: usize) -> Option<String> {
    (text.chars().count() > limit).then(|| text.chars().take(limit).collect())
}

pub fn consent_changed(draft: &str, saved: &str) -> bool {
    draft.trim() != saved
}

pub fn team_choices(teams: &[SettingsTeam]) -> Vec<ChoiceRow> {
    std::iter::once(ChoiceRow { id: SharedString::new(), label: shared("Só você"), hint: SharedString::new() })
        .chain(teams.iter().map(|team| ChoiceRow { id: shared(&team.id), label: shared(format!("Time {}", team.name)), hint: SharedString::new() }))
        .collect()
}

pub fn team_index(teams: &[SettingsTeam], chosen: Option<&str>) -> i32 {
    chosen.and_then(|id| teams.iter().position(|team| team.id == id)).map_or(0, |index| index as i32 + 1)
}

fn render_capture(state: &SiteState, data: &SiteSettings) {
    let capture = &data.capture;
    state.set_detection_notify(capture.meeting_detection_notify);
    state.set_auto_start(capture.auto_start);
    state.set_apps(ModelRc::new(VecModel::from(app_chips(&data.known_apps, &capture.muted_apps))));
    let options = stop_options(capture.inactivity_stop_minutes);
    let choices: Vec<ChoiceRow> = options.iter().map(|minutes| ChoiceRow { id: shared(minutes.to_string()), label: shared(stop_label(*minutes)), hint: SharedString::new() }).collect();
    state.set_stop_choices(ModelRc::new(VecModel::from(choices)));
    state.set_stop_index(options.iter().position(|minutes| *minutes == capture.inactivity_stop_minutes).unwrap_or(0) as i32);
    state.set_paste_in_meet(capture.consent_auto_post_meet);
    state.set_recurring_same_team(capture.recurring_same_team);
    state.set_agenda_reminder(capture.agenda_reminder);
    state.set_consent_changed(consent_changed(&state.get_consent_draft(), &capture.consent_message));
}

fn render_draft(state: &SiteState, draft: &str, data: &SiteSettings) {
    state.set_consent_draft(shared(draft));
    state.set_consent_count(draft.chars().count() as i32);
    state.set_consent_changed(consent_changed(draft, &data.capture.consent_message));
}

fn render_team(state: &SiteState, data: &SiteSettings) {
    state.set_team_choices(ModelRc::new(VecModel::from(team_choices(&data.teams))));
    state.set_team_index(team_index(&data.teams, data.default_team_id.as_deref()));
    state.set_has_teams(!data.teams.is_empty());
}

fn render_calendar(state: &SiteState, data: &SiteSettings) {
    state.set_calendar_available(data.calendar.available);
    state.set_calendar_email(shared(data.calendar.google_email.as_deref().unwrap_or_default()));
    state.set_calendar_has_photo(data.calendar.has_photo);
}

fn render(state: &SiteState, data: &SiteSettings, keep_draft: bool) {
    state.set_consent_limit(data.consent_message_chars as i32);
    if keep_draft {
        let draft = state.get_consent_draft().to_string();
        render_draft(state, &draft, data);
    } else {
        render_draft(state, &data.capture.consent_message, data);
    }
    render_capture(state, data);
    render_team(state, data);
    render_calendar(state, data);
    state.set_extension_connected(data.extension_connected);
    state.set_loaded(true);
}

pub fn load(pages: &Pages, window: &MainWindow) {
    let state = window.global::<SiteState>();
    state.set_error(SharedString::new());
    let generation = {
        let mut generation = pages.site.generation.borrow_mut();
        *generation += 1;
        *generation
    };
    state.set_loading(true);
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.site_settings().await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if *pages.site.generation.borrow() != generation {
                return;
            }
            let state = window.global::<SiteState>();
            state.set_loading(false);
            match outcome {
                Ok(data) => {
                    let keep_draft = pages.site.data.borrow().as_ref().is_some_and(|previous| consent_changed(&state.get_consent_draft(), &previous.capture.consent_message));
                    state.set_load_error(SharedString::new());
                    render(&state, &data, keep_draft);
                    pages.site.data.replace(Some(data));
                }
                Err(error) if pages.site.data.borrow().is_none() => state.set_load_error(shared(error)),
                Err(error) => log::warn!("site settings: {error}"),
            }
        });
    });
}

fn save_capture(patch: serde_json::Value, consent: bool) {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<SiteState>();
    if state.get_saving() || pages.site.data.borrow().is_none() {
        return;
    }
    state.set_saving(true);
    state.set_error(SharedString::new());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.save_capture(&patch).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<SiteState>();
            state.set_saving(false);
            let mut slot = pages.site.data.borrow_mut();
            let Some(data) = slot.as_mut() else { return };
            match outcome {
                Ok(capture) => {
                    data.capture = capture;
                    if consent {
                        render_draft(&state, &data.capture.consent_message, data);
                    }
                    render_capture(&state, data);
                    (pages.host.refresh_preferences)();
                }
                Err(error) => {
                    state.set_error(shared(error));
                    render_capture(&state, data);
                }
            }
        });
    });
}

fn capture_of<T>(read: impl FnOnce(&SiteCapture) -> T) -> Option<T> {
    let (pages, _) = current()?;
    let data = pages.site.data.borrow();
    data.as_ref().map(|data| read(&data.capture))
}

pub fn switch_patch(key: &str, value: bool) -> Option<serde_json::Value> {
    const KEYS: [&str; 5] = ["meetingDetectionNotify", "autoStart", "consentAutoPostMeet", "recurringSameTeam", "agendaReminder"];
    KEYS.contains(&key).then(|| serde_json::Value::Object(serde_json::Map::from_iter([(key.to_string(), serde_json::Value::Bool(value))])))
}

fn set_switch(key: &str, value: bool) {
    if let Some(patch) = switch_patch(key, value) {
        save_capture(patch, false);
    }
}

fn pick_stop(index: i32) {
    let picked = capture_of(|capture| usize::try_from(index).ok().and_then(|index| stop_options(capture.inactivity_stop_minutes).get(index).copied()).filter(|minutes| *minutes != capture.inactivity_stop_minutes));
    if let Some(Some(minutes)) = picked {
        save_capture(serde_json::json!({ "inactivityStopMinutes": minutes }), false);
    }
}

fn toggle_app(app: String) {
    if let Some(muted) = capture_of(|capture| toggled_apps(&capture.muted_apps, &app)) {
        save_capture(serde_json::json!({ "mutedApps": muted }), false);
    }
}

fn consent_edited(text: String) {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<SiteState>();
    let data = pages.site.data.borrow();
    let Some(data) = data.as_ref() else { return };
    let text = clipped_consent(&text, data.consent_message_chars).unwrap_or(text);
    render_draft(&state, &text, data);
}

fn save_consent() {
    let Some((_, window)) = current() else { return };
    let draft = window.global::<SiteState>().get_consent_draft().to_string();
    save_capture(serde_json::json!({ "consentMessage": draft }), true);
}

fn copy_consent() {
    let Some((pages, window)) = current() else { return };
    let Some(message) = pages.site.data.borrow().as_ref().map(|data| data.capture.consent_message.clone()) else { return };
    let label = if copy_text(&message) { "Aviso copiado" } else { "Não consegui copiar" };
    window.global::<SiteState>().set_copy_label(shared(label));
    let generation = {
        let mut generation = pages.site.copy_generation.borrow_mut();
        *generation += 1;
        *generation
    };
    after(COPY_RESET, move || {
        if let Some((pages, window)) = current() {
            if *pages.site.copy_generation.borrow() == generation {
                window.global::<SiteState>().set_copy_label(shared(COPY_LABEL));
            }
        }
    });
}

fn pick_team(index: i32) {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<SiteState>();
    let chosen = {
        let data = pages.site.data.borrow();
        let Some(data) = data.as_ref() else { return };
        if state.get_saving() || index == team_index(&data.teams, data.default_team_id.as_deref()) {
            return;
        }
        if index > 0 {
            match data.teams.get(index as usize - 1) {
                Some(team) => Some(team.id.clone()),
                None => return,
            }
        } else {
            None
        }
    };
    state.set_team_index(index);
    state.set_saving(true);
    state.set_error(SharedString::new());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.set_default_team(chosen.as_deref()).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<SiteState>();
            state.set_saving(false);
            let mut slot = pages.site.data.borrow_mut();
            let Some(data) = slot.as_mut() else { return };
            match outcome {
                Ok(()) => data.default_team_id = chosen,
                Err(error) => state.set_error(shared(error)),
            }
            render_team(&state, data);
        });
    });
}

fn disconnect_calendar() {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<SiteState>();
    if state.get_calendar_busy() || pages.site.data.borrow().is_none() {
        return;
    }
    state.set_calendar_busy(true);
    state.set_error(SharedString::new());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.disconnect_calendar().await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<SiteState>();
            state.set_calendar_busy(false);
            let mut slot = pages.site.data.borrow_mut();
            let Some(data) = slot.as_mut() else { return };
            match outcome {
                Ok(()) => {
                    data.calendar.google_email = None;
                    data.calendar.has_photo = false;
                    render_calendar(&state, data);
                    (pages.host.refresh_agenda)();
                }
                Err(error) => state.set_error(shared(error)),
            }
        });
    });
}

pub fn wire(window: &MainWindow) {
    let state = window.global::<SiteState>();
    state.on_set_switch(|key, value| set_switch(&key, value));
    state.on_pick_stop(pick_stop);
    state.on_pick_team(pick_team);
    state.on_toggle_app(|app| toggle_app(app.to_string()));
    state.on_consent_edited(|text| consent_edited(text.to_string()));
    state.on_save_consent(save_consent);
    state.on_copy_consent(copy_consent);
    state.on_disconnect_calendar(disconnect_calendar);
    state.on_retry(|| {
        if let Some((pages, window)) = current() {
            load(&pages, &window);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(id: &str, name: &str) -> KnownApp {
        KnownApp { id: id.into(), name: name.into() }
    }

    fn team(id: &str, name: &str) -> SettingsTeam {
        SettingsTeam { id: id.into(), name: name.into() }
    }

    #[test]
    fn the_silence_stop_reads_like_the_site_and_keeps_an_odd_value() {
        assert_eq!(stop_label(0), "Nunca");
        assert_eq!(stop_label(1), "1 minuto sem som");
        assert_eq!(stop_label(15), "15 minutos sem som");
        assert_eq!(stop_options(15), STOP_MINUTES.to_vec());
        assert_eq!(stop_options(25), vec![0, 5, 10, 15, 20, 25, 30, 45, 60, 90, 120]);
    }

    #[test]
    fn muted_apps_outside_the_known_list_still_show_and_can_be_unmuted() {
        let known = [app("zoom", "Zoom"), app("slack", "Slack")];
        let muted = vec!["slack".to_string(), "obs".to_string()];
        let chips: Vec<(String, bool)> = app_chips(&known, &muted).iter().map(|chip| (chip.name.to_string(), chip.muted)).collect();
        assert_eq!(chips, vec![("Zoom".into(), false), ("Slack".into(), true), ("obs".into(), true)]);
        assert_eq!(toggled_apps(&muted, "obs"), vec!["slack".to_string()]);
        assert_eq!(toggled_apps(&muted, "zoom"), vec!["slack".to_string(), "obs".to_string(), "zoom".to_string()]);
    }

    #[test]
    fn the_notice_is_cut_at_the_limit_and_counts_as_changed_only_when_it_differs() {
        assert_eq!(clipped_consent("abcdef", 4), Some("abcd".to_string()));
        assert_eq!(clipped_consent("açaí", 4), None);
        assert!(!consent_changed("  Oi!  ", "Oi!"));
        assert!(consent_changed("Oi, gente!", "Oi!"));
    }

    #[test]
    fn a_switch_sends_only_its_own_field_and_unknown_keys_send_nothing() {
        assert_eq!(switch_patch("autoStart", true), Some(serde_json::json!({ "autoStart": true })));
        assert_eq!(switch_patch("consentMessage", true), None);
    }

    #[test]
    fn the_default_team_starts_with_only_you_and_falls_back_when_the_team_is_gone() {
        let teams = [team("t1", "Produto"), team("t2", "Comercial")];
        let labels: Vec<String> = team_choices(&teams).iter().map(|choice| choice.label.to_string()).collect();
        assert_eq!(labels, vec!["Só você", "Time Produto", "Time Comercial"]);
        assert_eq!(team_index(&teams, Some("t2")), 2);
        assert_eq!(team_index(&teams, Some("gone")), 0);
        assert_eq!(team_index(&teams, None), 0);
    }
}
