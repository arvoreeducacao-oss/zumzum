use aveia_core::api::Search;
use chrono::{DateTime, Datelike, Duration, Local};

use crate::home;

pub const QUICK_RESULTS_PER_GROUP: usize = 3;
pub const PAGE_RESULTS_PER_GROUP: usize = 200;

const SHORT_MONTHS: [&str; 12] = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MatchParts {
    pub before: String,
    pub matched: String,
    pub after: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HitView {
    pub index: usize,
    pub id: String,
    pub title: MatchParts,
    pub snippet: MatchParts,
    pub date: String,
    pub source: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GroupView {
    pub label: String,
    pub hits: Vec<HitView>,
}

fn lower(letter: char) -> char {
    letter.to_lowercase().next().unwrap_or(letter)
}

pub fn split_match(text: &str, query: &str) -> MatchParts {
    let needle: Vec<char> = query.trim().chars().map(lower).collect();
    let letters: Vec<(usize, char)> = text.char_indices().collect();
    if !needle.is_empty() && needle.len() <= letters.len() {
        for start in 0..=letters.len() - needle.len() {
            let window = &letters[start..start + needle.len()];
            if window.iter().zip(&needle).all(|((_, letter), wanted)| lower(*letter) == *wanted) {
                let from = letters[start].0;
                let to = letters.get(start + needle.len()).map_or(text.len(), |(offset, _)| *offset);
                return MatchParts { before: text[..from].to_string(), matched: text[from..to].to_string(), after: text[to..].to_string() };
            }
        }
    }
    MatchParts { before: text.to_string(), ..MatchParts::default() }
}

pub fn short_day(moment: DateTime<Local>, now: DateTime<Local>) -> String {
    let date = moment.date_naive();
    if date == now.date_naive() {
        return "Hoje".to_string();
    }
    if date == (now - Duration::days(1)).date_naive() {
        return "Ontem".to_string();
    }
    let body = format!("{} de {}", moment.day(), SHORT_MONTHS[moment.month0() as usize]);
    if moment.year() == now.year() {
        body
    } else {
        format!("{body} de {}", moment.year())
    }
}

pub fn group_views(search: &Search, now: DateTime<Local>) -> Vec<GroupView> {
    let mut index = 0;
    search
        .groups
        .iter()
        .filter(|group| !group.results.is_empty())
        .map(|group| GroupView {
            label: group.label.clone(),
            hits: group
                .results
                .iter()
                .map(|hit| {
                    index += 1;
                    let title = if hit.meeting.title.is_empty() { "Sem título" } else { hit.meeting.title.as_str() };
                    let mut snippet = split_match(&hit.snippet, &search.query);
                    if !hit.speaker.is_empty() && !hit.snippet.is_empty() {
                        snippet.before = format!("{}: {}", hit.speaker, snippet.before);
                    }
                    HitView {
                        index,
                        id: hit.meeting.id.clone(),
                        title: split_match(title, &search.query),
                        snippet,
                        date: home::parse_local(&hit.meeting.started_at).map(|moment| short_day(moment, now)).unwrap_or_default(),
                        source: hit.meeting.source.clone(),
                    }
                })
                .collect(),
        })
        .collect()
}

pub fn hit_at(search: &Search, index: usize) -> Option<(String, String)> {
    search
        .groups
        .iter()
        .flat_map(|group| group.results.iter())
        .nth(index.checked_sub(1)?)
        .map(|hit| (hit.meeting.id.clone(), hit.meeting.title.clone()))
}

pub fn hit_count(search: &Search) -> usize {
    search.groups.iter().map(|group| group.results.len()).sum()
}

pub fn count_label(total: usize, limited: bool) -> String {
    if limited {
        format!("Mais de {total} resultados")
    } else {
        home::count_label(total, "resultado", "resultados")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use aveia_core::api::{MeetingSummary, SearchGroup, SearchHit};
    use chrono::TimeZone;

    fn local(year: i32, month: u32, day: u32, hour: u32) -> DateTime<Local> {
        Local.with_ymd_and_hms(year, month, day, hour, 0, 0).unwrap()
    }

    fn hit(id: &str, title: &str, snippet: &str, speaker: &str) -> SearchHit {
        SearchHit {
            meeting: MeetingSummary { id: id.to_string(), title: title.to_string(), started_at: local(2026, 11, 27, 9).to_rfc3339(), source: "captions".to_string(), ..MeetingSummary::default() },
            snippet: snippet.to_string(),
            speaker: speaker.to_string(),
        }
    }

    fn sample() -> Search {
        Search {
            query: "piloto".to_string(),
            total: 3,
            limited: false,
            groups: vec![
                SearchGroup { matched_in: "title".to_string(), label: "No título".to_string(), results: vec![hit("a", "Devolutiva do Piloto", "", "")] },
                SearchGroup { matched_in: "notes".to_string(), label: "Nas notas".to_string(), results: vec![] },
                SearchGroup {
                    matched_in: "transcript".to_string(),
                    label: "Nas transcrições".to_string(),
                    results: vec![hit("b", "Retro", "o piloto atrasou", "Caio"), hit("c", "", "piloto já", "")],
                },
            ],
        }
    }

    #[test]
    fn the_first_match_is_split_without_caring_about_case() {
        assert_eq!(
            split_match("Devolutiva do Piloto e do piloto", "piloto"),
            MatchParts { before: "Devolutiva do ".to_string(), matched: "Piloto".to_string(), after: " e do piloto".to_string() }
        );
        assert_eq!(split_match("Reunião ÉPICA", "épica").matched, "ÉPICA");
    }

    #[test]
    fn a_text_without_the_match_stays_whole() {
        assert_eq!(split_match("Retro", "piloto"), MatchParts { before: "Retro".to_string(), ..MatchParts::default() });
        assert_eq!(split_match("ab", "abc").before, "ab");
        assert_eq!(split_match("abc", "   ").before, "abc");
    }

    #[test]
    fn the_day_is_short_and_says_today_and_yesterday() {
        let now = local(2026, 11, 27, 18);
        assert_eq!(short_day(local(2026, 11, 27, 9), now), "Hoje");
        assert_eq!(short_day(local(2026, 11, 26, 9), now), "Ontem");
        assert_eq!(short_day(local(2026, 10, 28, 9), now), "28 de out");
        assert_eq!(short_day(local(2025, 3, 2, 9), now), "2 de mar de 2025");
    }

    #[test]
    fn the_groups_number_every_hit_and_skip_empty_groups() {
        let views = group_views(&sample(), local(2026, 11, 27, 18));
        assert_eq!(views.iter().map(|group| group.label.as_str()).collect::<Vec<_>>(), ["No título", "Nas transcrições"]);
        assert_eq!(views[0].hits[0].index, 1);
        assert_eq!(views[0].hits[0].title.matched, "Piloto");
        assert_eq!(views[1].hits[0].index, 2);
        assert_eq!(views[1].hits[0].snippet.before, "Caio: o ");
        assert_eq!(views[1].hits[0].snippet.matched, "piloto");
        assert_eq!(views[1].hits[0].date, "Hoje");
        assert_eq!(views[1].hits[1].title.before, "Sem título");
        assert_eq!(views[1].hits[1].snippet.before, "");
    }

    #[test]
    fn a_hit_is_found_by_its_number() {
        let search = sample();
        assert_eq!(hit_at(&search, 0), None);
        assert_eq!(hit_at(&search, 1), Some(("a".to_string(), "Devolutiva do Piloto".to_string())));
        assert_eq!(hit_at(&search, 3), Some(("c".to_string(), String::new())));
        assert_eq!(hit_at(&search, 4), None);
        assert_eq!(hit_count(&search), 3);
    }

    #[test]
    fn the_count_says_when_the_search_stopped_early() {
        assert_eq!(count_label(1, false), "1 resultado");
        assert_eq!(count_label(12, false), "12 resultados");
        assert_eq!(count_label(200, true), "Mais de 200 resultados");
    }
}
