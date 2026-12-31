use super::{after, client, current, go, shared, spawn, with_pages, Pages};
use crate::{GranolaFolderRow, GranolaSettings as GranolaState, MainWindow};
use aveia_core::library::{ApiError, GranolaAction, GranolaImport, GranolaPreview, GranolaSelection, GranolaStatus};
use chrono::{DateTime, Local, TimeZone};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};
use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::fmt::Display;
use std::time::Duration;

const POLL_EVERY: Duration = Duration::from_millis(2000);
const SETTLE_AFTER_STOP: Duration = Duration::from_millis(3000);
const SECONDS_PER_MEETING: f64 = 0.65;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Unavailable,
    Start,
    Preview,
    Copying,
    Stopped,
    Done,
}

impl Phase {
    fn name(self) -> &'static str {
        match self {
            Phase::Unavailable => "unavailable",
            Phase::Start => "start",
            Phase::Preview => "preview",
            Phase::Copying => "copying",
            Phase::Stopped => "stopped",
            Phase::Done => "done",
        }
    }

    fn chip(self) -> (&'static str, &'static str) {
        match self {
            Phase::Unavailable => ("Indisponível", ""),
            Phase::Start => ("Não trazido", ""),
            Phase::Preview => ("Conectado", "g"),
            Phase::Copying => ("Trazendo", ""),
            Phase::Stopped => ("Parou", "w"),
            Phase::Done => ("Trazido", "g"),
        }
    }
}

#[derive(Default)]
pub struct GranolaPage {
    status: RefCell<Option<GranolaStatus>>,
    preview: RefCell<Option<GranolaPreview>>,
    unchecked: RefCell<HashSet<String>>,
    skip_unfiled: Cell<bool>,
    skip_templates: Cell<bool>,
    generation: Cell<u64>,
    preview_generation: Cell<u64>,
    notice_hidden: Cell<bool>,
    poll: slint::Timer,
}

pub fn phase(status: &GranolaStatus) -> Phase {
    let current = status.import.as_ref();
    if !status.available && current.is_none_or(|current| current.state != "done") {
        return Phase::Unavailable;
    }
    let Some(current) = current else { return Phase::Start };
    match current.state.as_str() {
        "done" => Phase::Done,
        "copying" => Phase::Copying,
        "stopped" => Phase::Stopped,
        _ if current.connected => Phase::Preview,
        _ => Phase::Start,
    }
}

pub fn count_label(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

pub fn copy_estimate(meetings: usize) -> String {
    let seconds = meetings as f64 * SECONDS_PER_MEETING;
    if seconds < 60.0 {
        return "menos de um minuto".to_string();
    }
    let minutes = (seconds / 60.0).round() as u64;
    if minutes <= 1 {
        "cerca de um minuto".to_string()
    } else {
        format!("uns {minutes} minutos")
    }
}

pub fn chosen_meetings(preview: &GranolaPreview, unchecked: &HashSet<String>, include_unfiled: bool) -> usize {
    preview
        .meetings
        .iter()
        .filter(|meeting| !meeting.copied && if meeting.folder_ids.is_empty() { include_unfiled } else { meeting.folder_ids.iter().any(|id| !unchecked.contains(id)) })
        .count()
}

pub fn selection(preview: &GranolaPreview, unchecked: &HashSet<String>, include_unfiled: bool, include_templates: bool) -> GranolaSelection {
    GranolaSelection {
        folder_ids: preview.folders.iter().filter(|folder| !unchecked.contains(&folder.id)).map(|folder| folder.id.clone()).collect(),
        include_unfiled,
        include_templates: include_templates && preview.templates > 0,
    }
}

pub fn stop_title(error: Option<&str>) -> &'static str {
    match error {
        Some("paused") => "Você parou a cópia",
        Some("revoked") => "O Granola pediu o login de novo",
        _ => "O Granola parou de responder",
    }
}

pub fn progress_label(copied: u32, total: u32) -> String {
    if total > 0 {
        format!("{copied} de {}", count_label(total as usize, "reunião", "reuniões"))
    } else {
        "Lendo o seu Granola".to_string()
    }
}

pub fn description<Tz: TimeZone>(phase: Phase, current: Option<&GranolaImport>, zone: &Tz) -> String
where
    Tz::Offset: Display,
{
    let Some(current) = current else { return String::new() };
    match phase {
        Phase::Done => current
            .finished_at
            .as_deref()
            .and_then(|iso| DateTime::parse_from_rfc3339(iso).ok())
            .map(|moment| format!("Trazido em {}", moment.with_timezone(zone).format("%d/%m/%Y")))
            .unwrap_or_default(),
        Phase::Preview | Phase::Copying | Phase::Stopped => current.granola_email.clone(),
        Phase::Unavailable | Phase::Start => String::new(),
    }
}

pub fn subfolders_label(subfolders: &[String]) -> String {
    if subfolders.is_empty() {
        String::new()
    } else {
        format!("inclui {}", subfolders.join(", "))
    }
}

fn bump(counter: &Cell<u64>) -> u64 {
    counter.set(counter.get() + 1);
    counter.get()
}

fn render_notice(page: &GranolaPage, state: &GranolaState) {
    let status = page.status.borrow();
    let notice = status.as_ref().and_then(|status| status.notice.as_ref()).filter(|_| !page.notice_hidden.get());
    state.set_notice_kind(shared(notice.map_or("", |notice| notice.kind.as_str())));
    state.set_notice_title(shared(notice.map_or("", |notice| notice.title.as_str())));
    state.set_notice_connected(notice.is_some_and(|notice| notice.connected));
}

fn render_status(page: &GranolaPage, state: &GranolaState) {
    let status = page.status.borrow();
    let Some(status) = status.as_ref() else { return };
    let phase = phase(status);
    let (label, tone) = phase.chip();
    state.set_phase(shared(phase.name()));
    state.set_status_label(shared(label));
    state.set_status_tone(shared(tone));
    let current = status.import.as_ref();
    state.set_description(shared(description(phase, current, &Local)));
    state.set_email(shared(current.map_or("", |current| current.granola_email.as_str())));
    state.set_connected(current.is_some_and(|current| current.connected));
    if let Some(current) = current {
        state.set_progress_label(shared(progress_label(current.copied, current.total)));
        let left = current.total.saturating_sub(current.copied) as usize;
        state.set_progress_hint(shared(if current.total > 0 { copy_estimate(left) } else { String::new() }));
        state.set_progress(if current.total > 0 { current.copied as f32 / current.total as f32 } else { 0.0 });
        state.set_stop_title(shared(stop_title(current.error.as_deref())));
    }
    let counts = status.counts.clone().unwrap_or_default();
    state.set_meetings(counts.meetings as i32);
    state.set_folder_count(counts.folders as i32);
    state.set_templates(counts.templates as i32);
    state.set_templates_missing(counts.templates_missing_instructions > 0);
    render_notice(page, state);
    state.set_loaded(true);
}

fn render_preview(page: &GranolaPage, state: &GranolaState) {
    let preview = page.preview.borrow();
    let Some(preview) = preview.as_ref() else {
        state.set_preview_ready(false);
        return;
    };
    let unchecked = page.unchecked.borrow();
    let include_unfiled = !page.skip_unfiled.get();
    let include_templates = !page.skip_templates.get() && preview.templates > 0;
    let chosen = chosen_meetings(preview, &unchecked, include_unfiled);
    let already = preview.meetings.iter().filter(|meeting| meeting.copied).count();
    state.set_preview_total(shared(count_label(preview.total as usize, "reunião", "reuniões")));
    state.set_preview_range(shared(if preview.range.is_empty() { String::new() } else { format!(", {}", preview.range) }));
    state.set_preview_copied(shared(if already > 0 { format!(" · {}", count_label(already, "já veio", "já vieram")) } else { String::new() }));
    state.set_plan_warning(shared(preview.plan_warning.as_deref().unwrap_or_default()));
    state.set_has_meetings(preview.total > 0);
    let folders: Vec<GranolaFolderRow> = preview
        .folders
        .iter()
        .map(|folder| GranolaFolderRow {
            id: shared(&folder.id),
            title: shared(&folder.title),
            subfolders: shared(subfolders_label(&folder.subfolders)),
            count: folder.count as i32,
            checked: !unchecked.contains(&folder.id),
        })
        .collect();
    state.set_folders(ModelRc::new(VecModel::from(folders)));
    state.set_unfiled(preview.unfiled as i32);
    state.set_include_unfiled(include_unfiled);
    state.set_templates_label(shared(if preview.templates > 0 { count_label(preview.templates as usize, "modelo que você criou", "modelos que você criou") } else { String::new() }));
    state.set_include_templates(!page.skip_templates.get());
    state.set_bring_label(shared(if chosen > 0 { format!("Trazer {}", count_label(chosen, "reunião", "reuniões")) } else { "Trazer".to_string() }));
    state.set_bring_ready(chosen > 0 || include_templates);
    state.set_bring_hint(shared(format!("Só você vê. Leva {}.", copy_estimate(chosen))));
    state.set_preview_ready(true);
}

fn forget_preview(page: &GranolaPage, state: &GranolaState) {
    bump(&page.preview_generation);
    page.preview.replace(None);
    page.unchecked.borrow_mut().clear();
    page.skip_unfiled.set(false);
    page.skip_templates.set(false);
    state.set_preview_loading(false);
    state.set_preview_ready(false);
    state.set_preview_error(SharedString::new());
    state.set_preview_reconnect(false);
}

fn without_final_period(message: &str) -> String {
    message.trim_end().trim_end_matches('.').to_string()
}

fn sync_poll(pages: &Pages, window: &MainWindow) {
    let copying = pages.granola.status.borrow().as_ref().is_some_and(|status| phase(status) == Phase::Copying);
    if copying && window.get_settings_open() {
        if !pages.granola.poll.running() {
            pages.granola.poll.start(slint::TimerMode::Repeated, POLL_EVERY, || {
                if let Some((pages, window)) = current() {
                    load(&pages, &window);
                }
            });
        }
    } else {
        pages.granola.poll.stop();
    }
}

fn apply(pages: &Pages, window: &MainWindow, status: GranolaStatus) {
    let state = window.global::<GranolaState>();
    let next = phase(&status);
    let email = status.import.as_ref().map(|current| current.granola_email.clone()).unwrap_or_default();
    pages.granola.status.replace(Some(status));
    render_status(&pages.granola, &state);
    if next == Phase::Preview {
        let stale = pages.granola.preview.borrow().as_ref().is_none_or(|preview| preview.email != email);
        if stale && !state.get_preview_loading() {
            load_preview(pages, window);
        }
    } else {
        forget_preview(&pages.granola, &state);
    }
    sync_poll(pages, window);
}

pub fn load(pages: &Pages, window: &MainWindow) {
    let state = window.global::<GranolaState>();
    let generation = bump(&pages.granola.generation);
    state.set_loading(true);
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.granola_status().await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if pages.granola.generation.get() != generation {
                return;
            }
            let state = window.global::<GranolaState>();
            state.set_loading(false);
            match outcome {
                Ok(status) => {
                    state.set_load_error(SharedString::new());
                    apply(pages, window, status);
                }
                Err(error) if pages.granola.status.borrow().is_none() => state.set_load_error(shared(error)),
                Err(error) => log::warn!("granola: {error}"),
            }
        });
    });
}

fn load_preview(pages: &Pages, window: &MainWindow) {
    let state = window.global::<GranolaState>();
    let generation = bump(&pages.granola.preview_generation);
    state.set_preview_loading(true);
    state.set_preview_error(SharedString::new());
    state.set_preview_reconnect(false);
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.granola_preview().await.map_err(|error| {
                let reconnect = error.downcast_ref::<ApiError>().is_some_and(|refusal| refusal.status == 409);
                (error.to_string(), reconnect)
            }),
            Err(error) => Err((error, false)),
        };
        with_pages(move |pages, window| {
            if pages.granola.preview_generation.get() != generation {
                return;
            }
            let state = window.global::<GranolaState>();
            state.set_preview_loading(false);
            match outcome {
                Ok(preview) => {
                    pages.granola.preview.replace(Some(preview));
                    render_preview(&pages.granola, &state);
                }
                Err((message, reconnect)) => {
                    state.set_preview_error(shared(without_final_period(&message)));
                    state.set_preview_reconnect(reconnect);
                }
            }
        });
    });
}

pub fn settings_closed(pages: &Pages, window: &MainWindow) {
    pages.granola.poll.stop();
    let state = window.global::<GranolaState>();
    state.set_confirming(false);
    state.set_error(SharedString::new());
}

fn toggle_folder(id: String) {
    let Some((pages, window)) = current() else { return };
    {
        let mut unchecked = pages.granola.unchecked.borrow_mut();
        if !unchecked.remove(&id) {
            unchecked.insert(id);
        }
    }
    render_preview(&pages.granola, &window.global::<GranolaState>());
}

fn toggle_unfiled() {
    let Some((pages, window)) = current() else { return };
    pages.granola.skip_unfiled.set(!pages.granola.skip_unfiled.get());
    render_preview(&pages.granola, &window.global::<GranolaState>());
}

fn toggle_templates() {
    let Some((pages, window)) = current() else { return };
    pages.granola.skip_templates.set(!pages.granola.skip_templates.get());
    render_preview(&pages.granola, &window.global::<GranolaState>());
}

fn bring() {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<GranolaState>();
    if state.get_busy() {
        return;
    }
    let chosen = pages.granola.preview.borrow().as_ref().map(|preview| selection(preview, &pages.granola.unchecked.borrow(), !pages.granola.skip_unfiled.get(), !pages.granola.skip_templates.get()));
    let Some(chosen) = chosen else { return };
    state.set_busy(true);
    state.set_error(SharedString::new());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.start_granola_copy(&chosen).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<GranolaState>();
            state.set_busy(false);
            match outcome {
                Ok(()) => {
                    let mut status = pages.granola.status.borrow().clone().unwrap_or_default();
                    if let Some(current) = status.import.as_mut() {
                        current.state = "copying".to_string();
                        current.total = 0;
                        current.copied = 0;
                        current.error = None;
                    }
                    status.counts = None;
                    apply(pages, window, status);
                    load(pages, window);
                }
                Err(error) => state.set_error(shared(without_final_period(&error))),
            }
        });
    });
}

fn act(action: GranolaAction) {
    let Some((_, window)) = current() else { return };
    let state = window.global::<GranolaState>();
    if state.get_busy() {
        return;
    }
    state.set_busy(true);
    state.set_error(SharedString::new());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.granola_action(action).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<GranolaState>();
            state.set_busy(false);
            match outcome {
                Ok(()) => {
                    if action == GranolaAction::Remove {
                        state.set_confirming(false);
                        let mut status = pages.granola.status.borrow().clone().unwrap_or_default();
                        status.import = None;
                        status.counts = None;
                        apply(pages, window, status);
                    }
                    load(pages, window);
                    if action == GranolaAction::Stop {
                        after(SETTLE_AFTER_STOP, || {
                            if let Some((pages, window)) = current() {
                                load(&pages, &window);
                            }
                        });
                    }
                }
                Err(error) => state.set_error(shared(without_final_period(&error))),
            }
        });
    });
}

fn dismiss_notice() {
    let Some((pages, window)) = current() else { return };
    pages.granola.notice_hidden.set(true);
    render_notice(&pages.granola, &window.global::<GranolaState>());
    spawn(async move {
        if let Ok(client) = client().await {
            if let Err(error) = client.granola_action(GranolaAction::DismissNotice).await {
                log::warn!("granola notice: {error}");
            }
        }
    });
}

fn resume_from_notice() {
    let Some((_, window)) = current() else { return };
    let state = window.global::<GranolaState>();
    if state.get_busy() {
        return;
    }
    state.set_busy(true);
    spawn(async move {
        if let Ok(client) = client().await {
            if let Err(error) = client.granola_action(GranolaAction::Continue).await {
                log::warn!("granola continue: {error}");
            }
        }
        with_pages(|_, window| {
            window.global::<GranolaState>().set_busy(false);
            go("configuracoes", "granola");
        });
    });
}

fn retry() {
    if let Some((pages, window)) = current() {
        load(&pages, &window);
    }
}

fn retry_preview() {
    if let Some((pages, window)) = current() {
        load_preview(&pages, &window);
    }
}

pub fn wire(window: &MainWindow) {
    let state = window.global::<GranolaState>();
    state.on_toggle_folder(|id| toggle_folder(id.to_string()));
    state.on_toggle_unfiled(toggle_unfiled);
    state.on_toggle_templates(toggle_templates);
    state.on_bring(bring);
    state.on_stop(|| act(GranolaAction::Stop));
    state.on_resume(|| act(GranolaAction::Continue));
    state.on_remove(|| act(GranolaAction::Remove));
    state.on_retry(retry);
    state.on_retry_preview(retry_preview);
    state.on_dismiss_notice(dismiss_notice);
    state.on_resume_from_notice(resume_from_notice);
}

#[cfg(test)]
mod tests {
    use super::*;
    use aveia_core::library::{GranolaPreviewFolder, GranolaPreviewMeeting};
    use chrono::FixedOffset;

    fn import(state: &str, connected: bool) -> GranolaImport {
        GranolaImport { granola_email: "lia@granola.exemplo.com".to_string(), connected, state: state.to_string(), total: 268, copied: 112, error: None, finished_at: Some("2026-12-01T01:30:00.000Z".to_string()) }
    }

    fn status(current: Option<GranolaImport>, available: bool) -> GranolaStatus {
        GranolaStatus { import: current, counts: None, available, notice: None }
    }

    fn meeting(folders: &[&str], copied: bool) -> GranolaPreviewMeeting {
        GranolaPreviewMeeting { folder_ids: folders.iter().map(|id| id.to_string()).collect(), copied }
    }

    fn preview() -> GranolaPreview {
        GranolaPreview {
            email: "lia@granola.exemplo.com".to_string(),
            total: 5,
            folders: vec![
                GranolaPreviewFolder { id: "f1".to_string(), title: "Ciclo 2026".to_string(), subfolders: vec![], count: 2 },
                GranolaPreviewFolder { id: "f2".to_string(), title: "Consultoria".to_string(), subfolders: vec![], count: 2 },
            ],
            unfiled: 1,
            templates: 2,
            meetings: vec![meeting(&["f1"], false), meeting(&["f1", "f2"], false), meeting(&["f2"], false), meeting(&["f2"], true), meeting(&[], false)],
            range: String::new(),
            plan_warning: None,
        }
    }

    #[test]
    fn the_phase_follows_the_site() {
        assert_eq!(phase(&status(None, false)), Phase::Unavailable);
        assert_eq!(phase(&status(Some(import("done", false)), false)), Phase::Done);
        assert_eq!(phase(&status(None, true)), Phase::Start);
        assert_eq!(phase(&status(Some(import("previewing", false)), true)), Phase::Start);
        assert_eq!(phase(&status(Some(import("previewing", true)), true)), Phase::Preview);
        assert_eq!(phase(&status(Some(import("copying", true)), true)), Phase::Copying);
        assert_eq!(phase(&status(Some(import("stopped", false)), true)), Phase::Stopped);
        assert_eq!(Phase::Stopped.chip(), ("Parou", "w"));
        assert_eq!(Phase::Done.chip(), ("Trazido", "g"));
    }

    #[test]
    fn only_new_meetings_of_a_marked_folder_count() {
        let preview = preview();
        let none = HashSet::new();
        assert_eq!(chosen_meetings(&preview, &none, true), 4);
        assert_eq!(chosen_meetings(&preview, &none, false), 3);
        let consultoria: HashSet<String> = ["f2".to_string()].into();
        assert_eq!(chosen_meetings(&preview, &consultoria, false), 2);
        let both: HashSet<String> = ["f1".to_string(), "f2".to_string()].into();
        assert_eq!(chosen_meetings(&preview, &both, false), 0);
    }

    #[test]
    fn the_selection_sends_the_marked_folders_and_templates_only_when_there_are_any() {
        let mut preview = preview();
        let consultoria: HashSet<String> = ["f2".to_string()].into();
        let chosen = selection(&preview, &consultoria, false, true);
        assert_eq!(chosen.folder_ids, vec!["f1".to_string()]);
        assert!(!chosen.include_unfiled);
        assert!(chosen.include_templates);
        preview.templates = 0;
        assert!(!selection(&preview, &consultoria, false, true).include_templates);
    }

    #[test]
    fn the_estimate_matches_the_site() {
        assert_eq!(copy_estimate(0), "menos de um minuto");
        assert_eq!(copy_estimate(92), "menos de um minuto");
        assert_eq!(copy_estimate(93), "cerca de um minuto");
        assert_eq!(copy_estimate(268), "uns 3 minutos");
    }

    #[test]
    fn the_labels_read_like_the_site() {
        assert_eq!(count_label(1, "reunião", "reuniões"), "1 reunião");
        assert_eq!(progress_label(112, 268), "112 de 268 reuniões");
        assert_eq!(progress_label(0, 0), "Lendo o seu Granola");
        assert_eq!(stop_title(Some("paused")), "Você parou a cópia");
        assert_eq!(stop_title(Some("revoked")), "O Granola pediu o login de novo");
        assert_eq!(stop_title(None), "O Granola parou de responder");
        assert_eq!(subfolders_label(&["Discovery".to_string(), "Pesquisa".to_string()]), "inclui Discovery, Pesquisa");
        assert_eq!(without_final_period("Marque pelo menos uma pasta para trazer."), "Marque pelo menos uma pasta para trazer");
    }

    #[test]
    fn the_header_says_the_account_or_when_the_copy_finished() {
        let sao_paulo = FixedOffset::west_opt(3 * 3600).unwrap();
        let done = import("done", false);
        assert_eq!(description(Phase::Done, Some(&done), &sao_paulo), "Trazido em 30/11/2026");
        assert_eq!(description(Phase::Preview, Some(&done), &sao_paulo), "lia@granola.exemplo.com");
        assert_eq!(description(Phase::Start, Some(&done), &sao_paulo), "");
        assert_eq!(description(Phase::Start, None, &sao_paulo), "");
    }
}
