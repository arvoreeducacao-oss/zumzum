use crate::api::Line;
use crate::sealed_capture::Window;

const LETTER_MS: i64 = 80;
const SHORTEST_SPEECH_MS: i64 = 2_000;
const SILENT_STRETCH_MS: i64 = 30_000;
const VOICED_MS: i64 = 5_000;
const UNCOVERED_STRETCH_MS: i64 = 10_000;
const UNCOVERED_VOICED_MS: i64 = 3_000;
const EDGE_MS: i64 = 1_000;
const MOST_WINDOWS: usize = 12;
pub const FRAME_MS: i64 = 100;

pub struct Track {
    pub started_at: i64,
    pub voiced: Vec<bool>,
}

impl Track {
    fn ends_at(&self) -> i64 {
        self.started_at + self.voiced.len() as i64 * FRAME_MS
    }

    fn hears(&self, at: i64) -> bool {
        at >= self.started_at && self.voiced.get(((at - self.started_at) / FRAME_MS) as usize).copied().unwrap_or(false)
    }
}

pub fn has_speech(voiced: &[bool]) -> bool {
    voiced.iter().filter(|heard| **heard).count() as i64 * FRAME_MS >= VOICED_MS
}

fn silent_stretches(lines: &[Line], from: i64, to: i64) -> Vec<Window> {
    let mut spoken: Vec<(i64, i64)> = lines.iter().map(|line| (line.seen_at, line.seen_at + (line.text.chars().count() as i64 * LETTER_MS).max(SHORTEST_SPEECH_MS))).collect();
    spoken.sort_unstable();
    let mut stretches = Vec::new();
    let mut open = from;
    for (start, end) in spoken {
        if start - open >= SILENT_STRETCH_MS && start <= to {
            stretches.push(Window { from: open, to: start });
        }
        open = open.max(end);
    }
    if to - open >= SILENT_STRETCH_MS {
        stretches.push(Window { from: open, to });
    }
    stretches
}

fn heard_part(tracks: &[Track], stretch: &Window, enough_ms: i64) -> Option<Window> {
    let voiced: Vec<i64> = (0..(stretch.to - stretch.from) / FRAME_MS).map(|frame| stretch.from + frame * FRAME_MS).filter(|at| tracks.iter().any(|track| track.hears(*at))).collect();
    if (voiced.len() as i64) * FRAME_MS < enough_ms {
        return None;
    }
    let (first, last) = (voiced.first()?, voiced.last()?);
    Some(Window { from: (first - EDGE_MS).max(stretch.from), to: (last + FRAME_MS + EDGE_MS).min(stretch.to) })
}

fn joined(mut windows: Vec<Window>) -> Vec<Window> {
    windows.sort_unstable_by_key(|window| window.from);
    let mut out: Vec<Window> = Vec::new();
    for window in windows {
        match out.last_mut() {
            Some(last) if window.from - last.to <= EDGE_MS => last.to = last.to.max(window.to),
            _ => out.push(window),
        }
    }
    out
}

pub fn missed_windows(lines: &[Line], tracks: &[Track], covers: Option<&Window>) -> Option<Vec<Window>> {
    let (Some(from), Some(to)) = (tracks.iter().map(|track| track.started_at).min(), tracks.iter().map(Track::ends_at).max()) else { return Some(Vec::new()) };
    let (covered_from, covered_to) = covers.map_or((from, to), |window| (window.from.clamp(from, to), window.to.clamp(from, to)));
    let joined_mid_speech = covers.is_some_and(|window| window.from < from);
    let first_line = lines.iter().map(|line| line.seen_at).min().unwrap_or(covered_to).clamp(covered_from, covered_to);
    let cut_start = Window { from: covered_from, to: if joined_mid_speech { first_line } else { covered_from } };
    let uncovered = [Window { from, to: covered_from }, cut_start, Window { from: covered_to, to }];
    let edges = uncovered.iter().filter(|stretch| stretch.to - stretch.from >= UNCOVERED_STRETCH_MS).filter_map(|stretch| heard_part(tracks, stretch, UNCOVERED_VOICED_MS));
    let stretches = silent_stretches(lines, covered_from, covered_to);
    let windows = joined(edges.chain(stretches.iter().filter_map(|stretch| heard_part(tracks, stretch, VOICED_MS))).collect());
    let missed: i64 = windows.iter().map(|window| window.to - window.from).sum();
    (windows.len() <= MOST_WINDOWS && missed * 2 < to - from).then_some(windows)
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: i64 = 1_797_000_000_000;

    fn line(second: i64, seconds: i64) -> Line {
        Line { key: format!("cap-{second:05}"), speaker: "Pessoa 1".into(), text: "a".repeat((seconds * 1000 / LETTER_MS) as usize), seen_at: START + second * 1000 }
    }

    fn track(from: i64, seconds: i64, voiced: &[(i64, i64)]) -> Track {
        let frames = (0..seconds * 10).map(|frame| voiced.iter().any(|(start, end)| (start * 10..end * 10).contains(&frame))).collect();
        Track { started_at: START + from * 1000, voiced: frames }
    }

    fn window(from: i64, to: i64) -> Window {
        Window { from: START + from * 1000, to: START + to * 1000 }
    }

    #[test]
    fn a_text_that_covers_the_whole_recording_misses_nothing() {
        let lines: Vec<Line> = (0..30).map(|index| line(index * 20, 18)).collect();
        assert_eq!(missed_windows(&lines, &[track(0, 600, &[(0, 600)])], None), Some(Vec::new()));
    }

    #[test]
    fn the_part_after_the_other_person_left_is_missed() {
        let lines: Vec<Line> = (0..20).map(|index| line(index * 20, 20)).collect();
        assert_eq!(missed_windows(&lines, &[track(0, 600, &[(0, 600)])], None), Some(vec![window(400, 600)]));
    }

    #[test]
    fn a_pause_of_the_other_person_is_missed_and_a_silence_of_everyone_is_not() {
        let lines: Vec<Line> = (0..30).filter(|index| !(5..10).contains(index) && !(15..20).contains(index)).map(|index| line(index * 20, 20)).collect();
        let found = missed_windows(&lines, &[track(0, 600, &[(0, 300), (400, 600)]), track(0, 600, &[(150, 160)])], None);
        assert_eq!(found, Some(vec![window(100, 200)]));
    }

    #[test]
    fn only_the_stretch_with_voices_is_cut() {
        let lines: Vec<Line> = (0..20).map(|index| line(index * 20, 20)).collect();
        assert_eq!(missed_windows(&lines, &[track(0, 600, &[(0, 400), (450, 480)])], None), Some(vec![window(449, 481)]));
    }

    #[test]
    fn a_text_that_misses_half_of_the_recording_is_left_aside() {
        let lines: Vec<Line> = (0..10).map(|index| line(index * 20, 20)).collect();
        assert_eq!(missed_windows(&lines, &[track(0, 600, &[(0, 600)])], None), None);
        assert_eq!(missed_windows(&[], &[track(0, 600, &[(0, 600)])], None), None);
        assert_eq!(missed_windows(&[], &[track(0, 600, &[])], None), Some(Vec::new()));
    }

    #[test]
    fn a_call_without_any_voice_is_not_offered_to_the_others() {
        assert!(!has_speech(&[false; 600]));
        assert!(has_speech(&[true; 60]));
    }

    #[test]
    fn what_was_said_right_after_the_other_person_stopped_is_missed_from_the_first_word() {
        let mut lines: Vec<Line> = (0..19).map(|index| line(index * 20, 20)).collect();
        lines.push(line(380, 45));
        let tracks = [track(0, 600, &[(0, 600)])];
        assert_eq!(missed_windows(&lines, &tracks, Some(&window(-60, 400))), Some(vec![window(400, 600)]));
    }

    #[test]
    fn a_short_start_before_the_other_person_is_missed_but_a_few_seconds_are_not() {
        let lines: Vec<Line> = (1..30).map(|index| line(index * 20, 20)).collect();
        let tracks = [track(0, 600, &[(0, 600)])];
        assert_eq!(missed_windows(&lines, &tracks, Some(&window(12, 700))), Some(vec![window(0, 12)]));
        assert_eq!(missed_windows(&lines, &tracks, Some(&window(6, 700))), Some(Vec::new()));
    }

    #[test]
    fn a_silence_that_reaches_the_end_of_the_other_recording_joins_what_came_after() {
        let lines: Vec<Line> = (0..15).map(|index| line(index * 20, 20)).collect();
        let tracks = [track(0, 600, &[(0, 420)])];
        assert_eq!(missed_windows(&lines, &tracks, Some(&window(0, 400))), Some(vec![window(300, 421)]));
    }

    #[test]
    fn who_joins_in_the_middle_of_a_long_line_hears_the_rest_of_it() {
        let lines: Vec<Line> = (1..30).map(|index| line(index * 20, 20)).collect();
        let tracks = [track(0, 600, &[(0, 600)])];
        assert_eq!(missed_windows(&lines, &tracks, Some(&window(-30, 700))), Some(vec![window(0, 20)]));
    }
}
