use aveia_core::api::{AgendaItem, Face, FacePerson, FeedQuery, MeetingSummary, SidebarFolder};
use chrono::{DateTime, Datelike, Duration, Local, Timelike};

const WEEKDAYS: [&str; 7] = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"];
const MONTHS: [&str; 12] = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const FACE_TONES: [&str; 4] = ["c1", "c2", "c3", "c4"];
const AGENDA_LIMIT: usize = 4;
pub const AGENDA_DAY_RANGE: i32 = 14;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    All,
    Mine,
    Shared,
    Folder,
    PersonalFolder,
    Search,
    Trash,
}

impl Scope {
    pub fn of_page(page: &str) -> Option<Scope> {
        match page {
            "inicio" => Some(Scope::All),
            "minhas" => Some(Scope::Mine),
            "compartilhadas" => Some(Scope::Shared),
            "time" => Some(Scope::Folder),
            "pasta" => Some(Scope::PersonalFolder),
            "busca" => Some(Scope::Search),
            "lixeira" => Some(Scope::Trash),
            _ => None,
        }
    }

    pub fn feed_query(self, arg: &str) -> FeedQuery {
        let view = match self {
            Scope::Mine => "mine",
            Scope::Shared => "shared",
            Scope::Trash => "trash",
            _ => "all",
        };
        FeedQuery {
            view: view.to_string(),
            folder_id: if self == Scope::Folder { arg.to_string() } else { String::new() },
            personal_folder_id: if self == Scope::PersonalFolder { arg.to_string() } else { String::new() },
            search: if self == Scope::Search { arg.to_string() } else { String::new() },
        }
    }
}

pub fn empty_state(scope: Scope) -> (&'static str, &'static str, &'static str) {
    match scope {
        Scope::Search => ("Nada encontrado", "Nenhuma nota ou transcrição que você pode ver tem essas palavras. Tente outras palavras ou um nome de pessoa.", "search"),
        Scope::Trash => ("A lixeira está vazia", "Quando você manda uma reunião para a lixeira, ela sai das listas e da busca e fica guardada aqui. Nada é apagado.", "trash"),
        Scope::Folder => ("Nenhuma reunião neste time", "Quando alguém compartilhar uma reunião com este time, ela aparece aqui para todo o time.", "people"),
        Scope::PersonalFolder => ("Pasta vazia", "Abra uma reunião e use Pastas.", "folder"),
        Scope::Shared => ("Nada compartilhado com você", "Quando alguém compartilhar uma reunião com você, ela aparece aqui.", "people"),
        Scope::All | Scope::Mine => ("Nenhuma reunião por aqui", "As reuniões que você gravar aparecem aqui. Comece pelo botão Nova gravação.", "notes"),
    }
}

pub fn parse_local(iso: &str) -> Option<DateTime<Local>> {
    DateTime::parse_from_rfc3339(iso).ok().map(|moment| moment.with_timezone(&Local))
}

fn capitalize(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

pub fn day_label(moment: DateTime<Local>, now: DateTime<Local>) -> String {
    let weekday = WEEKDAYS[moment.weekday().num_days_from_monday() as usize];
    let month = MONTHS[moment.month0() as usize];
    let body = format!("{weekday} {} de {month}", moment.day());
    let date = moment.date_naive();
    if date == now.date_naive() {
        format!("Hoje, {body}")
    } else if date == (now - Duration::days(1)).date_naive() {
        format!("Ontem, {body}")
    } else {
        capitalize(&body)
    }
}

pub fn clock_time(iso: &str) -> String {
    parse_local(iso).map(|moment| format!("{:02}:{:02}", moment.hour(), moment.minute())).unwrap_or_default()
}

pub fn meeting_clock(meeting: &MeetingSummary) -> String {
    meeting.clock.clone().unwrap_or_else(|| clock_time(&meeting.started_at))
}

pub fn greeting(now: DateTime<Local>) -> &'static str {
    match now.hour() {
        0..=4 => "Boa noite",
        5..=11 => "Bom dia",
        12..=17 => "Boa tarde",
        _ => "Boa noite",
    }
}

pub fn first_name(name: &str) -> String {
    name.split_whitespace().next().unwrap_or(name).to_string()
}

pub fn initials(name: &str) -> String {
    let words: Vec<&str> = name.split_whitespace().collect();
    let Some(first) = words.first() else { return "?".to_string() };
    let mut out: String = first.chars().take(1).collect();
    if words.len() > 1 {
        out.extend(words[words.len() - 1].chars().take(1));
    }
    out.to_uppercase()
}

pub fn count_label(count: usize, singular: &str, plural: &str) -> String {
    format!("{count} {}", if count == 1 { singular } else { plural })
}

pub fn is_own(meeting: &MeetingSummary) -> bool {
    meeting.mine || meeting.recorded
}

pub fn week_summary(meetings: &[MeetingSummary], now: DateTime<Local>) -> String {
    let week_ago = now - Duration::days(7);
    let recent: Vec<&MeetingSummary> = meetings.iter().filter(|meeting| is_own(meeting) && parse_local(&meeting.started_at).is_some_and(|moment| moment >= week_ago)).collect();
    if recent.is_empty() {
        return "Nenhuma reunião gravada esta semana.".to_string();
    }
    let without_summary = recent.iter().filter(|meeting| meeting.state == "summarizing" || meeting.state == "summary-failed").count();
    let recorded = format!("{} esta semana.", count_label(recent.len(), "reunião gravada", "reuniões gravadas"));
    match without_summary {
        0 => recorded,
        1 => format!("{recorded} Uma ainda sem resumo."),
        many => format!("{recorded} {many} ainda sem resumo."),
    }
}

pub fn tone_of(name: &str) -> &'static str {
    let hash = name.chars().fold(0u32, |hash, char| hash.wrapping_mul(31).wrapping_add(char as u32));
    FACE_TONES[(hash % FACE_TONES.len() as u32) as usize]
}

pub fn meeting_face(meeting: &MeetingSummary) -> Face {
    match &meeting.face {
        Some(face) if !face.people.is_empty() => face.clone(),
        _ => Face { people: vec![FacePerson { initials: initials(&meeting.owner), photo_url: None, tone: if meeting.mine { "me" } else { tone_of(&meeting.owner) }.to_string() }], rest: 0 },
    }
}

pub fn access_kind(meeting: &MeetingSummary) -> &'static str {
    match meeting.visibility.as_str() {
        "folder" => "team",
        "people" => "people",
        "link" => "link",
        _ => "private",
    }
}

pub fn access_label(meeting: &MeetingSummary) -> String {
    match meeting.visibility.as_str() {
        "folder" => format!("Time {}", meeting.folder_name.as_deref().unwrap_or_default()).trim().to_string(),
        "people" => meeting.shared_with_label.clone().filter(|label| !label.trim().is_empty()).unwrap_or_else(|| "Pessoas específicas".to_string()),
        "link" => "Quem tem o link".to_string(),
        _ => "Só você".to_string(),
    }
}

pub struct AgendaDayParts {
    pub day: String,
    pub month: String,
    pub label: String,
}

pub fn agenda_day_parts(day: DateTime<Local>, now: DateTime<Local>) -> AgendaDayParts {
    let date = day.date_naive();
    let label = if date == now.date_naive() {
        "Hoje".to_string()
    } else if date == (now + Duration::days(1)).date_naive() {
        "Amanhã".to_string()
    } else if date == (now - Duration::days(1)).date_naive() {
        "Ontem".to_string()
    } else {
        capitalize(WEEKDAYS[day.weekday().num_days_from_monday() as usize])
    };
    AgendaDayParts { day: day.day().to_string(), month: MONTHS[day.month0() as usize].to_string(), label }
}

pub fn agenda_offset(current: i32, step: i32) -> i32 {
    (current + step).clamp(0, AGENDA_DAY_RANGE)
}

pub fn starts_in_label(starts_at: &str, now: DateTime<Local>) -> String {
    let Some(start) = parse_local(starts_at) else { return String::new() };
    let minutes = ((start - now).num_milliseconds() as f64 / 60_000.0).ceil() as i64;
    if minutes <= 0 {
        "Agora".to_string()
    } else if minutes < 60 {
        format!("Em {minutes} min")
    } else {
        format!("Em {} h", minutes / 60)
    }
}

pub fn agenda_is_past(item: &AgendaItem, now: DateTime<Local>) -> bool {
    match parse_local(&item.ends_at) {
        Some(end) => end <= now,
        None => item.moment == "past",
    }
}

pub struct AgendaView<'a> {
    pub next: Option<&'a AgendaItem>,
    pub rows: Vec<&'a AgendaItem>,
    pub rest: usize,
    pub empty: &'static str,
}

pub fn agenda_view(items: &[AgendaItem], offset: i32, now: DateTime<Local>) -> AgendaView<'_> {
    let today = offset == 0;
    let upcoming: Vec<&AgendaItem> = items.iter().filter(|item| !today || !agenda_is_past(item, now)).collect();
    let shown: Vec<&AgendaItem> = upcoming.iter().take(AGENDA_LIMIT).copied().collect();
    let rest = upcoming.len() - shown.len();
    let next = if today { shown.first().copied() } else { None };
    let rows = if next.is_some() { shown[1..].to_vec() } else { shown };
    let empty = if !today {
        "Nenhuma reunião com chamada neste dia."
    } else if items.is_empty() {
        "Nenhuma reunião com chamada hoje."
    } else {
        "Mais nenhuma reunião com chamada hoje."
    };
    AgendaView { next, rows, rest, empty }
}

pub struct DayBucket<'a> {
    pub label: String,
    pub meetings: Vec<&'a MeetingSummary>,
}

pub fn followed_list(fresh: Vec<MeetingSummary>, fresh_cursor: Option<String>, shown: Vec<MeetingSummary>, shown_cursor: Option<String>) -> (Vec<MeetingSummary>, Option<String>) {
    if fresh_cursor.is_none() || shown.len() <= fresh.len() {
        return (fresh, fresh_cursor);
    }
    let start = fresh.last().and_then(|last| shown.iter().position(|meeting| meeting.id == last.id)).map_or(fresh.len(), |at| at + 1);
    let listed: std::collections::HashSet<String> = fresh.iter().map(|meeting| meeting.id.clone()).collect();
    let tail: Vec<MeetingSummary> = shown.into_iter().skip(start).filter(|meeting| !listed.contains(&meeting.id)).collect();
    let mut merged = fresh;
    merged.extend(tail);
    (merged, shown_cursor)
}

pub fn group_by_day(meetings: &[MeetingSummary], now: DateTime<Local>) -> Vec<DayBucket<'_>> {
    let mut groups: Vec<(String, DayBucket)> = Vec::new();
    for meeting in meetings {
        let moment = parse_local(&meeting.started_at);
        let key = meeting.day_key.clone().or_else(|| moment.map(|value| value.date_naive().to_string())).unwrap_or_default();
        match groups.last_mut() {
            Some((last, bucket)) if *last == key => bucket.meetings.push(meeting),
            _ => {
                let label = meeting.day_label.clone().or_else(|| moment.map(|value| day_label(value, now))).unwrap_or_else(|| "Sem data".to_string());
                groups.push((key, DayBucket { label, meetings: vec![meeting] }));
            }
        }
    }
    groups.into_iter().map(|(_, bucket)| bucket).collect()
}

pub fn agenda_range(item: &AgendaItem) -> String {
    let start = clock_time(&item.starts_at);
    let end = clock_time(&item.ends_at);
    if end.is_empty() {
        start
    } else {
        format!("{start} às {end}")
    }
}

pub const VISIBLE_PERSONAL_FOLDERS: usize = 5;

pub fn split_personal_folders(folders: &[SidebarFolder]) -> (&[SidebarFolder], &[SidebarFolder]) {
    let shown = if folders.len() > VISIBLE_PERSONAL_FOLDERS + 1 { VISIBLE_PERSONAL_FOLDERS } else { folders.len() };
    folders.split_at(shown)
}

pub fn split_folders<'a>(folders: &'a [SidebarFolder], featured_ids: &[String]) -> (Vec<&'a SidebarFolder>, Vec<&'a SidebarFolder>) {
    if featured_ids.is_empty() {
        return (folders.iter().collect(), Vec::new());
    }
    let featured = featured_ids.iter().filter_map(|id| folders.iter().find(|folder| &folder.id == id)).collect();
    let others = folders.iter().filter(|folder| !featured_ids.contains(&folder.id)).collect();
    (featured, others)
}

pub fn meeting_start_label(starts_at: &str, now: DateTime<Local>) -> (String, String) {
    let Some(start) = parse_local(starts_at) else { return (String::new(), String::new()) };
    let time = format!("{:02}:{:02}", start.hour(), start.minute());
    let minutes = ((start - now).num_milliseconds() as f64 / 60_000.0).ceil() as i64;
    if minutes <= 0 {
        return (format!("Começou às {time}"), String::new());
    }
    if start.date_naive() == now.date_naive() {
        let detail = if minutes < 60 { format!("em {minutes} min") } else { format!("em {} h", minutes / 60) };
        return (format!("Começa às {time}"), detail);
    }
    if Some(start.date_naive()) == now.date_naive().succ_opt() {
        return (format!("Começa amanhã às {time}"), String::new());
    }
    (format!("Começa em {} de {}, às {time}", start.day(), MONTHS[start.month0() as usize]), String::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn meeting(started_at: &str, mine: bool, state: &str) -> MeetingSummary {
        MeetingSummary { id: "m".into(), title: "Daily".into(), started_at: started_at.into(), mine, state: state.into(), ..Default::default() }
    }

    fn listed(ids: &[&str]) -> Vec<MeetingSummary> {
        ids.iter().map(|id| MeetingSummary { id: (*id).into(), ..Default::default() }).collect()
    }

    #[test]
    fn a_followed_list_keeps_the_meetings_loaded_past_the_fresh_page() {
        let (merged, cursor) = followed_list(listed(&["n", "a", "b"]), Some("c1".into()), listed(&["a", "b", "c", "d"]), Some("c9".into()));
        let ids: Vec<&str> = merged.iter().map(|meeting| meeting.id.as_str()).collect();
        assert_eq!(ids, vec!["n", "a", "b", "c", "d"]);
        assert_eq!(cursor.as_deref(), Some("c9"));
        let (merged, cursor) = followed_list(listed(&["n", "a"]), None, listed(&["a", "b"]), Some("c9".into()));
        assert_eq!(merged.len(), 2);
        assert_eq!(cursor, None);
    }

    #[test]
    fn the_start_of_a_meeting_is_told_like_the_site() {
        let now = Local.with_ymd_and_hms(2026, 11, 30, 14, 52, 0).unwrap();
        let at = |day: u32, hour: u32, minute: u32| Local.with_ymd_and_hms(2026, if day > 30 { 12 } else { 11 }, if day > 30 { day - 30 } else { day }, hour, minute, 0).unwrap().to_rfc3339();
        assert_eq!(meeting_start_label(&at(30, 15, 0), now), ("Começa às 15:00".to_string(), "em 8 min".to_string()));
        assert_eq!(meeting_start_label(&at(30, 17, 30), now), ("Começa às 17:30".to_string(), "em 2 h".to_string()));
        assert_eq!(meeting_start_label(&at(30, 14, 30), now), ("Começou às 14:30".to_string(), String::new()));
        assert_eq!(meeting_start_label(&at(31, 9, 0), now), ("Começa amanhã às 09:00".to_string(), String::new()));
        assert_eq!(meeting_start_label(&at(33, 10, 15), now), ("Começa em 3 de dezembro, às 10:15".to_string(), String::new()));
        assert_eq!(meeting_start_label("", now), (String::new(), String::new()));
    }

    #[test]
    fn days_are_named_like_the_site() {
        let now = Local.with_ymd_and_hms(2026, 10, 22, 18, 0, 0).unwrap();
        assert_eq!(day_label(Local.with_ymd_and_hms(2026, 10, 22, 9, 0, 0).unwrap(), now), "Hoje, quinta 22 de outubro");
        assert_eq!(day_label(Local.with_ymd_and_hms(2026, 10, 21, 9, 0, 0).unwrap(), now), "Ontem, quarta 21 de outubro");
        assert_eq!(day_label(Local.with_ymd_and_hms(2026, 10, 19, 9, 0, 0).unwrap(), now), "Segunda 19 de outubro");
    }

    #[test]
    fn the_greeting_follows_the_hour() {
        assert_eq!(greeting(Local.with_ymd_and_hms(2026, 10, 22, 9, 0, 0).unwrap()), "Bom dia");
        assert_eq!(greeting(Local.with_ymd_and_hms(2026, 10, 22, 13, 0, 0).unwrap()), "Boa tarde");
        assert_eq!(greeting(Local.with_ymd_and_hms(2026, 10, 22, 21, 0, 0).unwrap()), "Boa noite");
        assert_eq!(greeting(Local.with_ymd_and_hms(2026, 10, 22, 3, 0, 0).unwrap()), "Boa noite");
    }

    #[test]
    fn names_become_initials_and_first_names() {
        assert_eq!(initials("Hugo Tadeu Salerno"), "HS");
        assert_eq!(initials("ana"), "A");
        assert_eq!(initials("  "), "?");
        assert_eq!(first_name("Hugo Salerno"), "Hugo");
    }

    #[test]
    fn the_week_summary_counts_only_my_recent_meetings() {
        let now = Local.with_ymd_and_hms(2026, 10, 22, 18, 0, 0).unwrap();
        let recent = Local.with_ymd_and_hms(2026, 10, 21, 9, 0, 0).unwrap().to_rfc3339();
        let old = Local.with_ymd_and_hms(2026, 10, 1, 9, 0, 0).unwrap().to_rfc3339();
        assert_eq!(week_summary(&[], now), "Nenhuma reunião gravada esta semana.");
        let list = vec![meeting(&recent, true, "ready"), meeting(&recent, true, "summarizing"), meeting(&recent, false, "ready"), meeting(&old, true, "ready")];
        assert_eq!(week_summary(&list, now), "2 reuniões gravadas esta semana. Uma ainda sem resumo.");
        assert_eq!(week_summary(&list[..1], now), "1 reunião gravada esta semana.");
        let recorded = MeetingSummary { recorded: true, ..meeting(&recent, false, "ready") };
        assert!(is_own(&recorded) && !is_own(&meeting(&recent, false, "ready")));
        assert_eq!(week_summary(&[recorded], now), "1 reunião gravada esta semana.");
    }

    #[test]
    fn meetings_are_grouped_by_day_in_order() {
        let now = Local.with_ymd_and_hms(2026, 10, 22, 18, 0, 0).unwrap();
        let a = Local.with_ymd_and_hms(2026, 10, 22, 11, 0, 0).unwrap().to_rfc3339();
        let b = Local.with_ymd_and_hms(2026, 10, 22, 9, 0, 0).unwrap().to_rfc3339();
        let c = Local.with_ymd_and_hms(2026, 10, 20, 9, 0, 0).unwrap().to_rfc3339();
        let list = vec![meeting(&a, true, "ready"), meeting(&b, true, "ready"), meeting(&c, true, "ready")];
        let groups = group_by_day(&list, now);
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].meetings.len(), 2);
        assert_eq!(groups[1].label, "Terça 20 de outubro");
    }

    #[test]
    fn the_face_falls_back_to_the_owner_and_says_who_sees_the_note() {
        let mut item = meeting("2026-10-22T12:00:00Z", true, "ready");
        item.owner = "Lia Moreira".into();
        let face = meeting_face(&item);
        assert_eq!((face.people[0].initials.as_str(), face.people[0].tone.as_str(), face.rest), ("LM", "me", 0));
        item.mine = false;
        assert_eq!(meeting_face(&item).people[0].tone, tone_of("Lia Moreira"));
        item.face = Some(Face { people: vec![FacePerson { initials: "CT".into(), photo_url: None, tone: "c2".into() }], rest: 4 });
        assert_eq!(meeting_face(&item).rest, 4);
        assert_eq!((access_kind(&item), access_label(&item)), ("private", "Só você".to_string()));
        item.visibility = "folder".into();
        item.folder_name = Some("Produto".into());
        assert_eq!((access_kind(&item), access_label(&item)), ("team", "Time Produto".to_string()));
        item.visibility = "link".into();
        assert_eq!((access_kind(&item), access_label(&item)), ("link", "Quem tem o link".to_string()));
        item.visibility = "people".into();
        assert_eq!((access_kind(&item), access_label(&item)), ("people", "Pessoas específicas".to_string()));
        item.shared_with_label = Some("Rui e Ana".into());
        assert_eq!(access_label(&item), "Rui e Ana");
    }

    #[test]
    fn tones_match_the_site_hash() {
        assert_eq!(tone_of(""), "c1");
        assert_eq!(tone_of("Caio Tavares"), "c1");
        assert_eq!(tone_of("Bruna Reis"), "c2");
        assert_eq!(tone_of("Ação Ímpar 🌱 longo nome que estoura o inteiro de 32 bits"), "c4");
    }

    #[test]
    fn the_agenda_day_is_named_like_the_site() {
        let now = Local.with_ymd_and_hms(2026, 11, 3, 14, 52, 0).unwrap();
        let parts = agenda_day_parts(now, now);
        assert_eq!((parts.day.as_str(), parts.month.as_str(), parts.label.as_str()), ("3", "novembro", "Hoje"));
        assert_eq!(agenda_day_parts(now + Duration::days(1), now).label, "Amanhã");
        assert_eq!(agenda_day_parts(now - Duration::days(1), now).label, "Ontem");
        assert_eq!(agenda_day_parts(now + Duration::days(2), now).label, "Quinta");
        assert_eq!(agenda_offset(13, 1), 14);
        assert_eq!(agenda_offset(14, 1), 14);
        assert_eq!(agenda_offset(0, -1), 0);
        assert_eq!(agenda_offset(1, -1), 0);
    }

    #[test]
    fn the_next_meeting_says_when_it_starts() {
        let now = Local.with_ymd_and_hms(2026, 11, 3, 14, 52, 0).unwrap();
        let at = |minutes: i64| (now + Duration::minutes(minutes)).to_rfc3339();
        assert_eq!(starts_in_label(&at(8), now), "Em 8 min");
        assert_eq!(starts_in_label(&at(0), now), "Agora");
        assert_eq!(starts_in_label(&at(-5), now), "Agora");
        assert_eq!(starts_in_label(&at(130), now), "Em 2 h");
    }

    #[test]
    fn today_hides_what_ended_and_shows_up_to_four() {
        let now = Local.with_ymd_and_hms(2026, 11, 3, 14, 52, 0).unwrap();
        let event = |id: &str, start: i64| AgendaItem {
            id: id.into(),
            title: id.into(),
            starts_at: (now + Duration::minutes(start)).to_rfc3339(),
            ends_at: (now + Duration::minutes(start + 30)).to_rfc3339(),
            ..AgendaItem::default()
        };
        let items = vec![event("cedo", -120), event("agora", -10), event("depois", 60), event("tarde", 120), event("noite", 240), event("fim", 300)];
        let today = agenda_view(&items, 0, now);
        assert_eq!(today.next.map(|item| item.id.as_str()), Some("agora"));
        assert_eq!(today.rows.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(), ["depois", "tarde", "noite"]);
        assert_eq!(today.rest, 1);
        let tomorrow = agenda_view(&items, 1, now);
        assert!(tomorrow.next.is_none());
        assert_eq!(tomorrow.rows.len(), 4);
        assert_eq!(tomorrow.rest, 2);
        assert_eq!(agenda_view(&[], 1, now).empty, "Nenhuma reunião com chamada neste dia.");
        assert_eq!(agenda_view(&[], 0, now).empty, "Nenhuma reunião com chamada hoje.");
        let finished = agenda_view(&items[..1], 0, now);
        assert!(finished.next.is_none() && finished.rows.is_empty());
        assert_eq!(finished.empty, "Mais nenhuma reunião com chamada hoje.");
    }

    #[test]
    fn featured_teams_come_first_in_the_server_order_and_the_rest_waits_folded() {
        let folder = |id: &str| SidebarFolder { id: id.into(), name: id.into(), ..Default::default() };
        let folders = vec![folder("tecnologia"), folder("comercial"), folder("people"), folder("financeiro")];
        let (featured, others) = split_folders(&folders, &["people".to_string(), "tecnologia".to_string()]);
        assert_eq!(featured.iter().map(|folder| folder.id.as_str()).collect::<Vec<_>>(), ["people", "tecnologia"]);
        assert_eq!(others.iter().map(|folder| folder.id.as_str()).collect::<Vec<_>>(), ["comercial", "financeiro"]);
        let (everything, none) = split_folders(&folders, &[]);
        assert_eq!(everything.len(), 4);
        assert!(none.is_empty());
    }

    #[test]
    fn personal_folders_fold_after_five_only_when_more_than_one_would_hide() {
        let folders: Vec<SidebarFolder> = (0..7).map(|index| SidebarFolder { id: format!("p{index}"), ..Default::default() }).collect();
        let (shown, hidden) = split_personal_folders(&folders);
        assert_eq!((shown.len(), hidden.len()), (5, 2));
        let (shown, hidden) = split_personal_folders(&folders[..6]);
        assert_eq!((shown.len(), hidden.len()), (6, 0));
    }

    #[test]
    fn a_personal_folder_lists_only_its_meetings() {
        assert_eq!(Scope::of_page("pasta"), Some(Scope::PersonalFolder));
        let query = Scope::PersonalFolder.feed_query("p1");
        assert_eq!(query.personal_folder_id, "p1");
        assert!(query.folder_id.is_empty());
        assert!(Scope::Folder.feed_query("t1").personal_folder_id.is_empty());
    }
}
