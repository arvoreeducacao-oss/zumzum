use super::folders::clean_name;
use super::{client, current, go, shared, spawn, text, with_pages, Pages};
use crate::home::{first_name, initials};
use crate::{AdminTeamRow, GlossaryRow, MainWindow, ReleaseRow, TeamMemberRow, TeamState, TeamsState};
use aveia_core::library::{AdminTeam, GlossaryTerm, TeamPage as TeamData};
use aveia_core::teams::{ReleaseRequest, TeamAccess, TeamKeysView};
use chrono::{DateTime, Datelike, Local};
use slint::{ComponentHandle, ModelRc, VecModel};
use std::cell::RefCell;
use std::collections::BTreeSet;

pub const PEOPLE_TAB: i32 = 2;
const EMAIL_CHARS: usize = 254;

#[derive(Default)]
pub struct TeamPage {
    id: RefCell<String>,
    data: RefCell<Option<TeamData>>,
    glossary: RefCell<Vec<GlossaryTerm>>,
    pending_tab: RefCell<Option<i32>>,
    generation: RefCell<u64>,
    teams_generation: RefCell<u64>,
    keys: RefCell<Option<TeamKeysView>>,
    keys_generation: RefCell<u64>,
    declined: RefCell<BTreeSet<String>>,
}

const SHOWN_RELEASERS: usize = 4;

pub fn count_label(count: i64, singular: &str, plural: &str) -> String {
    format!("{count} {}", if count == 1 { singular } else { plural })
}

pub fn admin_counts(team: &AdminTeam) -> String {
    format!("{} · {}", count_label(team.member_count, "pessoa", "pessoas"), count_label(team.meeting_count, "reunião", "reuniões"))
}

pub fn sorted_terms(mut terms: Vec<GlossaryTerm>) -> Vec<GlossaryTerm> {
    terms.sort_by_cached_key(|term| text::fold(&term.term));
    terms
}

pub fn leaves_out_of_sight(data: &TeamData, removed: &str) -> bool {
    removed == data.viewer_id && !data.viewer_is_admin && !data.team.is_public
}

pub fn joined_phrase(iso: &str, now: DateTime<Local>) -> String {
    let Some(moment) = DateTime::parse_from_rfc3339(iso).ok().map(|moment| moment.with_timezone(&Local)) else { return String::new() };
    let clock = moment.format("%H:%M");
    match now.date_naive().signed_duration_since(moment.date_naive()).num_days() {
        0 => format!("hoje, às {clock}"),
        1 => format!("ontem, às {clock}"),
        _ => format!("em {} de {}", moment.day(), text::MONTHS[moment.month0() as usize]),
    }
}

pub fn release_row(request: &ReleaseRequest, meetings: i64, now: DateTime<Local>) -> ReleaseRow {
    let name = if request.name.trim().is_empty() { request.email.clone() } else { request.name.trim().to_string() };
    let first = first_name(&name);
    let mut detail = request.email.clone();
    let joined = joined_phrase(&request.joined_at, now);
    if !joined.is_empty() {
        detail.push_str(&format!(" · entrou no time {joined}"));
        if let Some(inviter) = request.invited_by.as_deref().map(str::trim).filter(|inviter| !inviter.is_empty()) {
            detail.push_str(&format!(", convidado por {}", first_name(inviter)));
        }
    }
    let count = match meetings {
        0 => String::new(),
        1 => format!("{first} passa a abrir a reunião do time"),
        many => format!("{first} passa a abrir as {many} reuniões do time"),
    };
    ReleaseRow {
        email: shared(&request.email),
        key_version: i32::try_from(request.key_version).unwrap_or(i32::MAX),
        initials: shared(initials(&name)),
        title: shared(format!("{name} quer ver as reuniões do time")),
        detail: shared(detail),
        safety_label: shared(format!("CÓDIGO DE SEGURANÇA DE {}", first.to_uppercase())),
        safety: shared(&request.safety_code),
        hint: shared(format!("Se tiver dúvida, peça a {first} o código que aparece no ZumZum. Os números devem ser iguais.")),
        changed: request.key_changed,
        count: shared(count),
    }
}

pub fn holds_team_key(holders: &[String], email: &str) -> bool {
    let email = email.trim().to_lowercase();
    holders.iter().any(|holder| holder.trim().to_lowercase() == email)
}

pub fn releasers_label(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [only] => format!("{only} pode liberar"),
        [first, second] => format!("{first} e {second} podem liberar"),
        _ if names.len() <= SHOWN_RELEASERS => format!("{} e {} podem liberar", names[..names.len() - 1].join(", "), names[names.len() - 1]),
        _ => format!("{} e mais {} podem liberar", names[..SHOWN_RELEASERS].join(", "), names.len() - SHOWN_RELEASERS),
    }
}

pub fn waiting_count(meetings: i64) -> String {
    match meetings {
        0 => String::new(),
        1 => "1 reunião esperando liberação".to_string(),
        many => format!("{many} reuniões esperando liberação"),
    }
}

fn declined_key(team: &str, email: &str) -> String {
    format!("{team}/{email}")
}

fn render_keys(pages: &Pages, window: &MainWindow) {
    let state = window.global::<TeamState>();
    let keys = pages.team.keys.borrow();
    let data = pages.team.data.borrow();
    let (Some(view), Some(data)) = (keys.as_ref(), data.as_ref()) else {
        state.set_keys_state(Default::default());
        state.set_release_requests(Default::default());
        return;
    };
    let meetings = data.team.meeting_count;
    match view.access {
        TeamAccess::Open => {
            let declined = pages.team.declined.borrow();
            let now = Local::now();
            let rows: Vec<ReleaseRow> = view.requests.iter().filter(|request| !declined.contains(&declined_key(&data.team.id, &request.email))).map(|request| release_row(request, meetings, now)).collect();
            state.set_release_requests(ModelRc::new(VecModel::from(rows)));
            state.set_keys_state("open".into());
        }
        TeamAccess::Waiting => {
            let others: Vec<TeamMemberRow> = data
                .members
                .iter()
                .filter(|member| member.user_id != data.viewer_id && holds_team_key(&view.holders, &member.email))
                .map(|member| TeamMemberRow { user_id: shared(&member.user_id), name: shared(&member.name), email: shared(&member.email), initials: shared(&member.initials), me: false })
                .collect();
            let names: Vec<String> = others.iter().map(|member| first_name(if member.name.is_empty() { member.email.as_str() } else { member.name.as_str() })).collect();
            state.set_releasers_label(shared(releasers_label(&names)));
            state.set_releasers(ModelRc::new(VecModel::from(others.into_iter().take(SHOWN_RELEASERS).collect::<Vec<_>>())));
            state.set_waiting_count(shared(waiting_count(meetings)));
            state.set_my_safety(shared(&view.my_safety_code));
            state.set_keys_state("waiting".into());
        }
        TeamAccess::NoKeyYet => state.set_keys_state(Default::default()),
    }
}

fn load_keys(pages: &Pages, id: String) {
    if !aveia_core::settings::load().end_to_end {
        return;
    }
    let generation = {
        let mut current = pages.team.keys_generation.borrow_mut();
        *current += 1;
        *current
    };
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => aveia_core::teams::team_keys_view(&client, &id).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if *pages.team.keys_generation.borrow() != generation || *pages.team.id.borrow() != id {
                return;
            }
            match outcome {
                Ok(view) => {
                    pages.team.keys.replace(view);
                    render_keys(pages, window);
                }
                Err(error) => log::info!("team keys were not read: {error}"),
            }
        });
    });
}

fn release(email: String, key_version: i32) {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<TeamState>();
    let id = pages.team.id.borrow().clone();
    if id.is_empty() || !state.get_releasing().is_empty() {
        return;
    }
    let Ok(key_version) = u32::try_from(key_version) else { return };
    state.set_releasing(shared(&email));
    state.set_keys_error(Default::default());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => aveia_core::teams::release_member(&client, &id, &email, key_version).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<TeamState>();
            state.set_releasing(Default::default());
            if *pages.team.id.borrow() != id {
                return;
            }
            match outcome {
                Ok(()) => load_keys(pages, id),
                Err(error) => state.set_keys_error(shared(format!("Não consegui liberar as reuniões: {error}"))),
            }
        });
    });
}

fn decline(email: String) {
    let Some((pages, window)) = current() else { return };
    let id = pages.team.id.borrow().clone();
    pages.team.declined.borrow_mut().insert(declined_key(&id, &email));
    render_keys(&pages, &window);
}

pub fn open_on(tab: i32, id: &str) {
    if let Some((pages, _)) = current() {
        pages.team.pending_tab.replace(Some(tab));
    }
    go("time", id);
}

fn render(pages: &Pages, window: &MainWindow) {
    let state = window.global::<TeamState>();
    let data = pages.team.data.borrow();
    let Some(data) = data.as_ref() else { return };
    let members: Vec<TeamMemberRow> = data
        .members
        .iter()
        .map(|member| TeamMemberRow { user_id: shared(&member.user_id), name: shared(&member.name), email: shared(&member.email), initials: shared(&member.initials), me: member.user_id == data.viewer_id })
        .collect();
    let glossary: Vec<GlossaryRow> = pages.team.glossary.borrow().iter().map(|term| GlossaryRow { id: shared(&term.id), term: shared(&term.term), note: shared(&term.note) }).collect();
    state.set_id(shared(&data.team.id));
    state.set_name(shared(&data.team.name));
    state.set_is_public(data.team.is_public);
    state.set_is_member(data.team.is_member);
    state.set_admin(data.viewer_is_admin);
    state.set_meeting_count(data.team.meeting_count as i32);
    state.set_can_edit_glossary(data.can_edit_glossary);
    state.set_members(ModelRc::new(VecModel::from(members)));
    state.set_glossary(ModelRc::new(VecModel::from(glossary)));
    state.set_loaded(true);
}

fn load(pages: &Pages, id: String) {
    let generation = {
        let mut current = pages.team.generation.borrow_mut();
        *current += 1;
        *current
    };
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.team_page(&id).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if *pages.team.generation.borrow() != generation || *pages.team.id.borrow() != id {
                return;
            }
            let state = window.global::<TeamState>();
            match outcome {
                Ok(data) => {
                    pages.team.glossary.replace(sorted_terms(data.glossary.clone()));
                    pages.team.data.replace(Some(data));
                    state.set_load_error(Default::default());
                    render(pages, window);
                    render_keys(pages, window);
                    load_keys(pages, id.clone());
                }
                Err(error) => {
                    if pages.team.data.borrow().is_none() {
                        state.set_load_error(shared(error));
                    } else {
                        state.set_error(shared(error));
                    }
                }
            }
        });
    });
}

pub fn show(pages: &Pages, window: &MainWindow, id: &str) {
    let state = window.global::<TeamState>();
    let pending = pages.team.pending_tab.take();
    if *pages.team.id.borrow() != id {
        pages.team.id.replace(id.to_string());
        pages.team.data.replace(None);
        pages.team.glossary.replace(Vec::new());
        state.set_loaded(false);
        state.set_load_error(Default::default());
        state.set_id(shared(id));
        state.set_name(Default::default());
        state.set_members(Default::default());
        state.set_glossary(Default::default());
        state.set_busy(false);
        state.set_error(Default::default());
        state.set_renaming(false);
        state.set_archiving(false);
        state.set_new_term(Default::default());
        state.set_new_note(Default::default());
        state.set_new_email(Default::default());
        pages.team.keys.replace(None);
        state.set_keys_state(Default::default());
        state.set_release_requests(Default::default());
        state.set_releasers(Default::default());
        state.set_keys_error(Default::default());
        state.set_releasing(Default::default());
        state.set_tab(pending.unwrap_or(0));
    } else if let Some(tab) = pending {
        state.set_tab(tab);
    }
    load(pages, id.to_string());
}

fn act<T: Send + 'static>(
    work: impl FnOnce(aveia_core::AveiaClient, String) -> std::pin::Pin<Box<dyn std::future::Future<Output = anyhow::Result<T>> + Send>> + Send + 'static,
    done: impl FnOnce(&Pages, &MainWindow, T) + Send + 'static,
) {
    let Some((pages, window)) = current() else { return };
    let state = window.global::<TeamState>();
    let id = pages.team.id.borrow().clone();
    if id.is_empty() || state.get_busy() || pages.team.data.borrow().is_none() {
        return;
    }
    state.set_busy(true);
    state.set_error(Default::default());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => work(client, id.clone()).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if *pages.team.id.borrow() != id {
                return;
            }
            let state = window.global::<TeamState>();
            state.set_busy(false);
            match outcome {
                Ok(value) => done(pages, window, value),
                Err(error) => state.set_error(shared(error)),
            }
        });
    });
}

fn save_name(name: String) {
    let name = clean_name(&name);
    if name.is_empty() {
        return;
    }
    act(
        move |client, id| Box::pin(async move { client.rename_team(&id, &name).await }),
        |pages, window, ()| {
            window.global::<TeamState>().set_renaming(false);
            (pages.host.refresh_folders)();
            load(pages, pages.team.id.borrow().clone());
        },
    );
}

fn confirm_archive() {
    act(
        |client, id| Box::pin(async move { client.archive_team(&id).await }),
        |pages, window, ()| {
            window.global::<TeamState>().set_archiving(false);
            (pages.host.refresh_folders)();
            go("times", "");
        },
    );
}

fn set_public(is_public: bool) {
    act(
        move |client, id| Box::pin(async move { client.set_team_public(&id, is_public).await }),
        |pages, _, ()| {
            (pages.host.refresh_folders)();
            load(pages, pages.team.id.borrow().clone());
        },
    );
}

fn add_member(email: String) {
    let email: String = email.trim().chars().take(EMAIL_CHARS).collect();
    if email.is_empty() {
        return;
    }
    act(
        move |client, id| Box::pin(async move { client.add_team_member(&id, &email).await.map(|_| ()) }),
        |pages, window, ()| {
            window.global::<TeamState>().set_new_email(Default::default());
            (pages.host.refresh_folders)();
            load(pages, pages.team.id.borrow().clone());
        },
    );
}

fn remove_member(user: String) {
    let leaves = pages_data(|data| leaves_out_of_sight(data, &user)).unwrap_or(false);
    act(
        move |client, id| Box::pin(async move { client.remove_team_member(&id, &user).await }),
        move |pages, _, ()| {
            (pages.host.refresh_folders)();
            if leaves {
                go("inicio", "");
            } else {
                load(pages, pages.team.id.borrow().clone());
            }
        },
    );
}

fn pages_data<T>(read: impl FnOnce(&TeamData) -> T) -> Option<T> {
    let (pages, _) = current()?;
    let data = pages.team.data.borrow();
    data.as_ref().map(read)
}

fn add_term(term: String, note: String) {
    let (term, note) = (term.trim().to_string(), note.trim().to_string());
    if term.is_empty() {
        return;
    }
    act(
        move |client, id| Box::pin(async move { client.add_glossary_term(&id, &term, &note).await }),
        |pages, window, added| {
            let mut terms: Vec<GlossaryTerm> = pages.team.glossary.borrow().iter().filter(|entry| entry.id != added.id).cloned().collect();
            terms.push(added);
            pages.team.glossary.replace(sorted_terms(terms));
            let state = window.global::<TeamState>();
            state.set_new_term(Default::default());
            state.set_new_note(Default::default());
            render(pages, window);
        },
    );
}

fn remove_term(term: String) {
    let removed = term.clone();
    act(
        move |client, id| Box::pin(async move { client.remove_glossary_term(&id, &term).await }),
        move |pages, window, ()| {
            pages.team.glossary.borrow_mut().retain(|entry| entry.id != removed);
            render(pages, window);
        },
    );
}

pub fn show_teams(pages: &Pages, window: &MainWindow) {
    let generation = {
        let mut current = pages.team.teams_generation.borrow_mut();
        *current += 1;
        *current
    };
    let state = window.global::<TeamsState>();
    state.set_loading(true);
    state.set_load_error(Default::default());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.admin_teams().await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if *pages.team.teams_generation.borrow() != generation {
                return;
            }
            let state = window.global::<TeamsState>();
            state.set_loading(false);
            match outcome {
                Ok(teams) => {
                    let rows: Vec<AdminTeamRow> = teams.iter().map(|team| AdminTeamRow { id: shared(&team.id), name: shared(&team.name), is_public: team.is_public, counts: shared(admin_counts(team)) }).collect();
                    state.set_teams(ModelRc::new(VecModel::from(rows)));
                }
                Err(error) => state.set_load_error(shared(format!("Não consegui abrir os times: {error}"))),
            }
        });
    });
}

fn create_team(name: String, is_public: bool) {
    let Some((_, window)) = current() else { return };
    let state = window.global::<TeamsState>();
    let name = clean_name(&name);
    if name.is_empty() || state.get_busy() {
        return;
    }
    state.set_busy(true);
    state.set_error(Default::default());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.create_team(&name, is_public).await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            let state = window.global::<TeamsState>();
            state.set_busy(false);
            match outcome {
                Ok(id) => {
                    state.set_creating(false);
                    (pages.host.refresh_folders)();
                    open_on(PEOPLE_TAB, &id);
                }
                Err(error) => state.set_error(shared(error)),
            }
        });
    });
}

pub fn wire(window: &MainWindow) {
    let team = window.global::<TeamState>();
    team.on_pick_tab(|tab| {
        if let Some((_, window)) = current() {
            window.global::<TeamState>().set_tab(tab);
        }
    });
    team.on_rename(|| {
        if let Some((_, window)) = current() {
            let state = window.global::<TeamState>();
            state.set_error(Default::default());
            state.set_draft(state.get_name());
            state.set_renaming(true);
        }
    });
    team.on_ask_archive(|| {
        if let Some((_, window)) = current() {
            let state = window.global::<TeamState>();
            state.set_error(Default::default());
            state.set_archiving(true);
        }
    });
    team.on_close_dialog(|| {
        if let Some((_, window)) = current() {
            let state = window.global::<TeamState>();
            if !state.get_busy() {
                state.set_renaming(false);
                state.set_archiving(false);
            }
        }
    });
    team.on_save_name(|name| save_name(name.to_string()));
    team.on_confirm_archive(confirm_archive);
    team.on_set_public(set_public);
    team.on_add_member(|email| add_member(email.to_string()));
    team.on_remove_member(|user| remove_member(user.to_string()));
    team.on_add_term(|term, note| add_term(term.to_string(), note.to_string()));
    team.on_remove_term(|term| remove_term(term.to_string()));
    team.on_release(|email, key_version| release(email.to_string(), key_version));
    team.on_decline(|email| decline(email.to_string()));

    let teams = window.global::<TeamsState>();
    teams.on_start(|| {
        if let Some((_, window)) = current() {
            let state = window.global::<TeamsState>();
            state.set_draft(Default::default());
            state.set_make_public(false);
            state.set_error(Default::default());
            state.set_busy(false);
            state.set_creating(true);
        }
    });
    teams.on_close(|| {
        if let Some((_, window)) = current() {
            let state = window.global::<TeamsState>();
            if !state.get_busy() {
                state.set_creating(false);
            }
        }
    });
    teams.on_save(|name, is_public| create_team(name.to_string(), is_public));
    teams.on_open(|id| open_on(PEOPLE_TAB, &id));
    teams.on_retry(|| {
        if let Some((pages, window)) = current() {
            show_teams(&pages, &window);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use aveia_core::library::TeamSummary;

    fn term(id: &str, text: &str) -> GlossaryTerm {
        GlossaryTerm { id: id.into(), term: text.into(), note: String::new() }
    }

    fn request(name: &str, invited_by: Option<&str>, joined_at: &str) -> ReleaseRequest {
        ReleaseRequest {
            email: "rafael.lima@exemplo.com".into(),
            name: name.into(),
            invited_by: invited_by.map(Into::into),
            joined_at: joined_at.into(),
            key_version: 2,
            safety_code: "33070 88140 22690 50510".into(),
            key_changed: false,
        }
    }

    fn at(iso: &str) -> DateTime<Local> {
        DateTime::parse_from_rfc3339(iso).unwrap().with_timezone(&Local)
    }

    #[test]
    fn a_release_request_says_who_joined_when_and_by_whose_invitation() {
        let now = at("2026-12-15T18:00:00-03:00");
        let row = release_row(&request("Rafael Lima", Some("Gabriela Costa"), "2026-12-15T14:20:00-03:00"), 12, now);
        assert_eq!(row.title.as_str(), "Rafael Lima quer ver as reuniões do time");
        assert_eq!(row.detail.as_str(), format!("rafael.lima@exemplo.com · entrou no time hoje, às {}, convidado por Gabriela", at("2026-12-15T14:20:00-03:00").format("%H:%M")));
        assert_eq!(row.safety_label.as_str(), "CÓDIGO DE SEGURANÇA DE RAFAEL");
        assert_eq!(row.count.as_str(), "Rafael passa a abrir as 12 reuniões do time");
        assert_eq!(row.initials.as_str(), "RL");
        assert_eq!(row.key_version, 2);
        let lone = release_row(&request("", None, "not a date"), 1, now);
        assert_eq!(lone.title.as_str(), "rafael.lima@exemplo.com quer ver as reuniões do time");
        assert_eq!(lone.detail.as_str(), "rafael.lima@exemplo.com");
        assert_eq!(lone.count.as_str(), "rafael.lima@exemplo.com passa a abrir a reunião do time");
        assert_eq!(release_row(&request("Rafael Lima", None, ""), 0, now).count.as_str(), "");
    }

    #[test]
    fn the_join_moment_reads_as_today_yesterday_or_a_date() {
        let now = at("2026-12-15T18:00:00-03:00");
        assert!(joined_phrase("2026-12-14T10:00:00-03:00", now).starts_with("ontem, às "));
        assert_eq!(joined_phrase("2026-12-02T10:00:00-03:00", now), "em 2 de dezembro");
        assert_eq!(joined_phrase("", now), "");
    }

    #[test]
    fn the_waiting_card_names_who_can_release_and_counts_the_locked_meetings() {
        let names = |list: &[&str]| list.iter().map(|name| name.to_string()).collect::<Vec<_>>();
        assert!(holds_team_key(&names(&["caio@exemplo.com"]), " Caio@Exemplo.com "));
        assert!(!holds_team_key(&names(&["caio@exemplo.com"]), "rafa@exemplo.com"));
        assert_eq!(releasers_label(&[]), "");
        assert_eq!(releasers_label(&names(&["Lucas"])), "Lucas pode liberar");
        assert_eq!(releasers_label(&names(&["Lucas", "Tainá"])), "Lucas e Tainá podem liberar");
        assert_eq!(releasers_label(&names(&["Lucas", "Tainá", "Pedro", "Gabriela"])), "Lucas, Tainá, Pedro e Gabriela podem liberar");
        assert_eq!(releasers_label(&names(&["Lucas", "Tainá", "Pedro", "Gabriela", "Ana", "Caio"])), "Lucas, Tainá, Pedro, Gabriela e mais 2 podem liberar");
        assert_eq!(waiting_count(12), "12 reuniões esperando liberação");
        assert_eq!(waiting_count(1), "1 reunião esperando liberação");
        assert_eq!(waiting_count(0), "");
    }

    #[test]
    fn the_admin_list_counts_people_and_meetings_like_the_site() {
        let team = AdminTeam { id: "t".into(), name: "Comercial".into(), is_public: false, member_count: 1, meeting_count: 12 };
        assert_eq!(admin_counts(&team), "1 pessoa · 12 reuniões");
        let empty = AdminTeam { member_count: 0, meeting_count: 1, ..team };
        assert_eq!(admin_counts(&empty), "0 pessoas · 1 reunião");
    }

    #[test]
    fn the_glossary_is_sorted_without_caring_for_case_or_accents() {
        let sorted = sorted_terms(vec![term("1", "OKR"), term("2", "Ébano"), term("3", "bncc")]);
        assert_eq!(sorted.iter().map(|entry| entry.id.as_str()).collect::<Vec<_>>(), vec!["3", "2", "1"]);
    }

    #[test]
    fn leaving_a_private_team_takes_the_member_away_but_not_the_admin() {
        let data = TeamData { team: TeamSummary { id: "t".into(), is_public: false, ..Default::default() }, viewer_id: "me".into(), viewer_is_admin: false, ..Default::default() };
        assert!(leaves_out_of_sight(&data, "me"));
        assert!(!leaves_out_of_sight(&data, "someone"));
        assert!(!leaves_out_of_sight(&TeamData { viewer_is_admin: true, ..data.clone() }, "me"));
        let public = TeamData { team: TeamSummary { is_public: true, ..data.team.clone() }, ..data };
        assert!(!leaves_out_of_sight(&public, "me"));
    }
}
