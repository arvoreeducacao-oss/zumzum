use crate::api::{AveiaClient, Line};
use crate::library::valid_id;
use anyhow::{anyhow, Result};
use serde::Deserialize;
use std::collections::HashMap;

const TURN_LAG_MS: i64 = 400;
const SHORTEST_TURN_MS: i64 = 200;
const LINE_MIN_COVER: f64 = 0.6;
const MS_PER_WORD: i64 = 380;
const SHORTEST_LINE_MS: i64 = 1500;
const LONGEST_LINE_MS: i64 = 60_000;
const LABEL_SHARE: f64 = 0.6;
const LABEL_MIN_MS: i64 = 1500;
const LINE_SHARE: f64 = 0.7;
const ANONYMOUS_PREFIX: &str = "Pessoa ";
const MIXED_LABELS: [&str; 2] = ["Chamada", "Som da aba"];
const SELF_LABELS: [&str; 7] = ["você", "voce", "you", "tú", "tu", "vous", "du"];

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Turn {
    pub speaker: String,
    pub from: i64,
    pub to: i64,
}

#[derive(Deserialize)]
struct TurnsAnswer {
    turns: Vec<Turn>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Naming {
    pub by_label: HashMap<String, String>,
    pub by_key: HashMap<String, String>,
}

impl Naming {
    pub fn is_empty(&self) -> bool {
        self.by_label.is_empty() && self.by_key.is_empty()
    }
}

impl AveiaClient {
    pub async fn speaker_turns(&self, meeting_id: &str, from: i64, to: i64) -> Result<Vec<Turn>> {
        if !valid_id(meeting_id) {
            return Err(anyhow!("id de reunião inválido"));
        }
        let answer: TurnsAnswer = self.read(&format!("/api/app/e2e/meetings/{meeting_id}/speaker-turns"), &[("from", from.to_string()), ("to", to.to_string())]).await?;
        Ok(answer.turns)
    }
}

pub fn is_anonymous(speaker: &str) -> bool {
    speaker.strip_prefix(ANONYMOUS_PREFIX).is_some_and(|number| (1..=2).contains(&number.len()) && number.bytes().all(|byte| byte.is_ascii_digit()))
}

fn is_mixed(speaker: &str) -> bool {
    MIXED_LABELS.contains(&speaker)
}

fn asked(line: &Line) -> bool {
    is_anonymous(&line.speaker) || is_mixed(&line.speaker)
}

fn is_self(speaker: &str, own_name: &str) -> bool {
    let said = speaker.trim().to_lowercase();
    let own = own_name.trim().to_lowercase();
    SELF_LABELS.contains(&said.as_str()) || (!own.is_empty() && said == own)
}

struct Span<'a> {
    label: &'a str,
    from: i64,
    to: i64,
}

fn line_spans<'a>(lines: &[&'a Line]) -> Vec<(Span<'a>, &'a str)> {
    let mut sorted = lines.to_vec();
    sorted.sort_by_key(|line| line.seen_at);
    (0..sorted.len())
        .map(|index| {
            let line = sorted[index];
            let words = i64::try_from(line.text.split_whitespace().count()).unwrap_or(i64::MAX);
            let spoken = words.saturating_mul(MS_PER_WORD).clamp(SHORTEST_LINE_MS, LONGEST_LINE_MS);
            let next = sorted.get(index + 1).map_or(i64::MAX, |after| after.seen_at);
            let from = line.seen_at;
            let to = (from + SHORTEST_LINE_MS).max((line.seen_at + spoken).min(next));
            (Span { label: &line.speaker, from, to }, line.key.as_str())
        })
        .collect()
}

fn turn_spans<'a>(turns: &[&'a Turn]) -> Vec<Span<'a>> {
    let mut sorted = turns.to_vec();
    sorted.sort_by_key(|turn| turn.from);
    sorted
        .into_iter()
        .map(|turn| {
            let from = turn.from - TURN_LAG_MS;
            Span { label: turn.speaker.trim(), from, to: (from + SHORTEST_TURN_MS).max(turn.to - TURN_LAG_MS) }
        })
        .collect()
}

fn add(votes: &mut Vec<(String, i64)>, name: &str, value: i64) {
    match votes.iter_mut().find(|(candidate, _)| candidate == name) {
        Some((_, total)) => *total += value,
        None => votes.push((name.to_string(), value)),
    }
}

fn top_of(votes: &[(String, i64)]) -> Option<(&str, i64, i64)> {
    let total = votes.iter().map(|(_, value)| value).sum();
    let mut best: Option<(&str, i64)> = None;
    for (name, value) in votes {
        if best.is_none_or(|(_, weight)| *value > weight) {
            best = Some((name, *value));
        }
    }
    best.filter(|(_, weight)| *weight > 0).map(|(name, weight)| (name, weight, total))
}

pub fn match_turn_names(lines: &[Line], turns: &[Turn], own_name: &str) -> Naming {
    let kept: Vec<&Turn> = turns.iter().filter(|turn| !turn.speaker.trim().is_empty() && !is_self(&turn.speaker, own_name)).collect();
    let targets: Vec<&Line> = lines.iter().filter(|line| asked(line)).collect();
    let mut naming = Naming::default();
    if kept.is_empty() || targets.is_empty() {
        return naming;
    }
    let named = turn_spans(&kept);
    let mut label_votes: Vec<(&str, Vec<(String, i64)>)> = Vec::new();
    let mut first = 0;
    for (line, key) in line_spans(&targets) {
        while named.get(first).is_some_and(|turn| turn.to < line.from - LONGEST_LINE_MS) {
            first += 1;
        }
        let mut votes: Vec<(String, i64)> = Vec::new();
        for turn in &named[first..] {
            if turn.from > line.to {
                break;
            }
            let overlap = line.to.min(turn.to) - line.from.max(turn.from);
            if overlap > 0 {
                add(&mut votes, turn.label, overlap);
            }
        }
        if is_mixed(line.label) {
            if let Some((name, weight, total)) = top_of(&votes) {
                let covered = weight as f64 / (line.to - line.from) as f64;
                if weight as f64 >= total as f64 * LINE_SHARE && covered >= LINE_MIN_COVER {
                    naming.by_key.insert(key.to_string(), name.to_string());
                }
            }
            continue;
        }
        let tally = match label_votes.iter().position(|(label, _)| *label == line.label) {
            Some(index) => &mut label_votes[index].1,
            None => {
                label_votes.push((line.label, Vec::new()));
                &mut label_votes.last_mut().expect("just pushed").1
            }
        };
        for (name, value) in votes {
            add(tally, &name, value);
        }
    }
    for (label, tally) in &label_votes {
        if let Some((name, weight, total)) = top_of(tally) {
            if weight >= LABEL_MIN_MS && weight as f64 >= total as f64 * LABEL_SHARE {
                naming.by_label.insert((*label).to_string(), name.to_string());
            }
        }
    }
    naming
}

pub fn apply(lines: Vec<Line>, naming: &Naming) -> Vec<Line> {
    lines
        .into_iter()
        .map(|line| {
            let named = naming.by_key.get(&line.key).or_else(|| naming.by_label.get(&line.speaker)).cloned();
            match named {
                Some(speaker) => Line { speaker, ..line },
                None => line,
            }
        })
        .collect()
}

pub async fn name_call_voices(client: &AveiaClient, meeting_id: &str, own_name: &str, lines: Vec<Line>) -> Vec<Line> {
    let times: Vec<i64> = lines.iter().filter(|line| asked(line)).map(|line| line.seen_at).collect();
    let (Some(from), Some(last)) = (times.iter().min().copied(), times.iter().max().copied()) else { return lines };
    match client.speaker_turns(meeting_id, from, last + LONGEST_LINE_MS).await {
        Ok(turns) => {
            let naming = match_turn_names(&lines, &turns, own_name);
            log::info!("the call voices of {meeting_id} met {} turns from the meeting: {} voices and {} lines named", turns.len(), naming.by_label.len(), naming.by_key.len());
            apply(lines, &naming)
        }
        Err(error) => {
            log::info!("the call voices of {meeting_id} keep their numbers, because the turns did not come: {error:#}");
            lines
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: i64 = 1_700_000_000_000;

    fn line(key: &str, speaker: &str, second: i64, text: &str) -> Line {
        Line { key: key.into(), speaker: speaker.into(), text: text.into(), seen_at: START + second * 1000 }
    }

    fn turn(speaker: &str, from: i64, to: i64) -> Turn {
        Turn { speaker: speaker.into(), from: START + from * 1000, to: START + to * 1000 }
    }

    fn speakers(lines: &[Line]) -> Vec<&str> {
        lines.iter().map(|line| line.speaker.as_str()).collect()
    }

    #[test]
    fn each_voice_takes_the_name_that_spoke_most_over_its_lines() {
        let lines = vec![
            line("a-dia-00001", "Pessoa 1", 1, "abrimos a pauta com os números da semana"),
            line("a-mic-00001", "Você", 7, "pode seguir"),
            line("a-dia-00002", "Pessoa 2", 10, "eu queria falar da entrega do mês que vem"),
            line("a-dia-00003", "Pessoa 1", 20, "fechado então seguimos assim"),
        ];
        let turns = vec![turn("Bia Prado", 1, 6), turn("Davi Lins", 10, 16), turn("Bia Prado", 20, 23)];
        let naming = match_turn_names(&lines, &turns, "Lia Moreira");
        assert_eq!(naming.by_label, HashMap::from([("Pessoa 1".to_string(), "Bia Prado".to_string()), ("Pessoa 2".to_string(), "Davi Lins".to_string())]));
        assert_eq!(speakers(&apply(lines, &naming)), vec!["Bia Prado", "Você", "Davi Lins", "Bia Prado"]);
    }

    #[test]
    fn the_person_who_records_stays_as_themself() {
        let lines = vec![line("a-dia-00001", "Pessoa 1", 1, "um eco da própria voz na chamada"), line("a-mic-00001", "Você", 1, "um eco da própria voz na chamada")];
        let turns = vec![turn("Lia Moreira", 1, 8), turn("Você", 1, 8)];
        let naming = match_turn_names(&lines, &turns, " lia moreira ");
        assert!(naming.is_empty());
        assert_eq!(speakers(&apply(lines, &naming)), vec!["Pessoa 1", "Você"]);
    }

    #[test]
    fn a_voice_without_a_clear_majority_keeps_its_number() {
        let lines = vec![line("a-dia-00001", "Pessoa 1", 1, "falamos ao mesmo tempo sobre a pauta inteira de hoje"), line("a-dia-00002", "Pessoa 2", 30, "ninguém falava no Meet agora")];
        let turns = vec![turn("Bia Prado", 1, 3), turn("Davi Lins", 3, 5)];
        let naming = match_turn_names(&lines, &turns, "Lia Moreira");
        assert!(naming.is_empty());
    }

    #[test]
    fn a_short_overlap_does_not_name_a_voice() {
        let lines = vec![line("a-dia-00001", "Pessoa 1", 10, "sim")];
        let turns = vec![turn("Bia Prado", 11, 12)];
        assert!(match_turn_names(&lines, &turns, "").is_empty());
    }

    #[test]
    fn a_mixed_call_line_is_named_alone_when_one_person_covers_it() {
        let lines = vec![
            line("a-sys-00001", "Chamada", 0, "uma fala só da Bia"),
            line("a-sys-00002", "Chamada", 10, "a Bia e o Davi falaram juntos aqui"),
        ];
        let turns = vec![turn("Bia Prado", 0, 3), turn("Bia Prado", 10, 11), turn("Davi Lins", 11, 12)];
        let naming = match_turn_names(&lines, &turns, "");
        assert_eq!(naming.by_key, HashMap::from([("a-sys-00001".to_string(), "Bia Prado".to_string())]));
        assert!(naming.by_label.is_empty());
        assert_eq!(speakers(&apply(lines, &naming)), vec!["Bia Prado", "Chamada"]);
    }

    #[test]
    fn the_meet_indicator_lights_up_a_little_after_the_voice() {
        let lines = vec![line("a-dia-00001", "Pessoa 1", 10, "sim")];
        let late = vec![Turn { speaker: "Bia Prado".into(), from: START + 10_400, to: START + 11_900 }];
        assert_eq!(match_turn_names(&lines, &late, "").by_label.get("Pessoa 1").map(String::as_str), Some("Bia Prado"));
    }

    #[test]
    fn only_numbered_voices_and_call_lines_are_asked() {
        assert!(is_anonymous("Pessoa 1"));
        assert!(is_anonymous("Pessoa 12"));
        assert!(!is_anonymous("Pessoa 123"));
        assert!(!is_anonymous("Pessoa"));
        assert!(!is_anonymous("Pessoa Um"));
        let lines = vec![line("a-mic-00001", "Você", 1, "minha fala"), line("cap-00001", "Caio Tavares", 1, "fala já com nome")];
        assert!(match_turn_names(&lines, &[turn("Bia Prado", 0, 10)], "").is_empty());
    }

    #[tokio::test]
    async fn the_app_asks_the_server_for_the_turns_of_the_recording() {
        let server = crate::upload::stub::serve(|_| (200, format!(r#"{{"turns":[{{"speaker":"Bia Prado","from":{},"to":{}}}]}}"#, START + 1000, START + 6000)));
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        let lines = vec![line("a-dia-00001", "Pessoa 1", 1, "abrimos a pauta"), line("a-mic-00001", "Você", 90, "até mais")];
        let named = name_call_voices(&client, "m1abc", "Lia Moreira", lines).await;
        assert_eq!(speakers(&named), vec!["Bia Prado", "Você"]);
        let seen = server.seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].method, "GET");
        assert_eq!(seen[0].path, format!("/api/app/e2e/meetings/m1abc/speaker-turns?from={}&to={}", START + 1000, START + 1000 + LONGEST_LINE_MS));
    }

    #[tokio::test]
    async fn without_the_turns_the_voices_keep_their_numbers() {
        let server = crate::upload::stub::serve(|_| (404, r#"{"error":"not-found"}"#.into()));
        let client = AveiaClient::new(&server.base, "token-de-teste-com-tamanho").unwrap();
        let lines = vec![line("a-dia-00001", "Pessoa 1", 1, "abrimos a pauta")];
        assert_eq!(speakers(&name_call_voices(&client, "m1abc", "", lines).await), vec!["Pessoa 1"]);
        let untouched = vec![line("a-mic-00001", "Você", 1, "só eu")];
        assert_eq!(speakers(&name_call_voices(&client, "m1abc", "", untouched).await), vec!["Você"]);
        assert_eq!(server.seen.lock().unwrap().len(), 1);
    }
}
