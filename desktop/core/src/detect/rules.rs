use super::apps::{AppKind, CallApp};
use std::collections::{HashMap, HashSet};

pub const SETTLE_MS: i64 = 2_000;
pub const COOLDOWN_MS: i64 = 120_000;
pub const END_GRACE_MS: i64 = 3_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RulesConfig {
    pub enabled: bool,
    pub muted_apps: HashSet<String>,
}

impl Default for RulesConfig {
    fn default() -> Self {
        Self { enabled: true, muted_apps: HashSet::new() }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Signal {
    Detected(&'static CallApp),
    Ended(&'static CallApp),
}

struct Stint {
    app: &'static CallApp,
    since: i64,
    last_seen: i64,
    announced: bool,
    tracked: bool,
}

#[derive(Default)]
pub struct MeetingRules {
    stints: HashMap<&'static str, Stint>,
    last_announced: HashMap<&'static str, i64>,
    was_recording: bool,
}

impl MeetingRules {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn observe(&mut self, now: i64, active: &[&'static CallApp], recording: bool, config: &RulesConfig) -> Vec<Signal> {
        let mut signals = Vec::new();
        if self.was_recording && !recording {
            for stint in self.stints.values_mut() {
                stint.announced = true;
                stint.tracked = false;
            }
        }
        self.was_recording = recording;

        for app in active {
            let stint = self.stints.entry(app.key).or_insert(Stint { app, since: now, last_seen: now, announced: false, tracked: false });
            stint.last_seen = now;
            if recording {
                stint.tracked = true;
            }
        }

        let gone: Vec<&'static str> = self.stints.iter().filter(|(_, stint)| now - stint.last_seen >= END_GRACE_MS).map(|(key, _)| *key).collect();
        for key in gone {
            if let Some(stint) = self.stints.remove(key) {
                if stint.tracked {
                    signals.push(Signal::Ended(stint.app));
                }
            }
        }

        if config.enabled && !recording {
            if let Some(app) = self.next_announcement(now, config) {
                self.last_announced.insert(app.key, now);
                if let Some(stint) = self.stints.get_mut(app.key) {
                    stint.announced = true;
                    stint.tracked = true;
                }
                signals.push(Signal::Detected(app));
            }
        }
        signals
    }

    fn next_announcement(&self, now: i64, config: &RulesConfig) -> Option<&'static CallApp> {
        let mut candidates: Vec<&Stint> = self
            .stints
            .values()
            .filter(|stint| stint.last_seen == now)
            .filter(|stint| !stint.announced)
            .filter(|stint| now - stint.since >= SETTLE_MS)
            .filter(|stint| !config.muted_apps.contains(stint.app.key))
            .filter(|stint| self.last_announced.get(stint.app.key).is_none_or(|at| now - at >= COOLDOWN_MS))
            .collect();
        candidates.sort_by_key(|stint| (stint.app.kind == AppKind::Browser, stint.since, stint.app.key));
        let chosen = candidates.first()?.app;
        let other_announced_now = self.stints.values().any(|stint| stint.announced && stint.tracked && stint.last_seen == now && stint.app.key != chosen.key);
        if other_announced_now {
            return None;
        }
        Some(chosen)
    }
}

#[cfg(test)]
mod tests {
    use super::super::apps::by_key;
    use super::*;

    fn app(key: &str) -> &'static CallApp {
        by_key(key).unwrap()
    }

    fn run(rules: &mut MeetingRules, from: i64, to: i64, active: &[&'static CallApp], recording: bool, config: &RulesConfig) -> Vec<(i64, Signal)> {
        let mut out = Vec::new();
        let mut now = from;
        while now <= to {
            for signal in rules.observe(now, active, recording, config) {
                out.push((now, signal));
            }
            now += 1_000;
        }
        out
    }

    #[test]
    fn a_call_app_on_the_mic_is_announced_after_two_seconds() {
        let mut rules = MeetingRules::new();
        let config = RulesConfig::default();
        let signals = run(&mut rules, 0, 10_000, &[app("zoom")], false, &config);
        assert_eq!(signals, vec![(2_000, Signal::Detected(app("zoom")))]);
    }

    #[test]
    fn a_short_blip_on_the_mic_is_not_announced() {
        let mut rules = MeetingRules::new();
        let config = RulesConfig::default();
        assert!(run(&mut rules, 0, 1_000, &[app("chrome")], false, &config).is_empty());
        assert!(run(&mut rules, 2_000, 6_000, &[], false, &config).is_empty());
    }

    #[test]
    fn nothing_is_announced_while_recording() {
        let mut rules = MeetingRules::new();
        let config = RulesConfig::default();
        assert!(run(&mut rules, 0, 10_000, &[app("teams")], true, &config).is_empty());
    }

    #[test]
    fn muted_apps_and_disabled_detection_stay_quiet() {
        let mut rules = MeetingRules::new();
        let muted = RulesConfig { enabled: true, muted_apps: ["slack".to_string()].into() };
        assert!(run(&mut rules, 0, 10_000, &[app("slack")], false, &muted).is_empty());
        let mut rules = MeetingRules::new();
        let disabled = RulesConfig { enabled: false, muted_apps: HashSet::new() };
        assert!(run(&mut rules, 0, 10_000, &[app("zoom")], false, &disabled).is_empty());
    }

    #[test]
    fn the_cooldown_holds_back_a_rejoin_of_the_same_app() {
        let mut rules = MeetingRules::new();
        let config = RulesConfig::default();
        let first = run(&mut rules, 0, 5_000, &[app("zoom")], false, &config);
        assert_eq!(first.len(), 1);
        let ended = run(&mut rules, 6_000, 10_000, &[], false, &config);
        assert_eq!(ended, vec![(8_000, Signal::Ended(app("zoom")))]);
        assert!(run(&mut rules, 30_000, 60_000, &[app("zoom")], false, &config).is_empty());
        assert!(run(&mut rules, 61_000, 65_000, &[], false, &config).is_empty());
        let again = run(&mut rules, 130_000, 135_000, &[app("zoom")], false, &config);
        assert_eq!(again, vec![(132_000, Signal::Detected(app("zoom")))]);
    }

    #[test]
    fn the_cooldown_is_per_app() {
        let mut rules = MeetingRules::new();
        let config = RulesConfig::default();
        run(&mut rules, 0, 5_000, &[app("zoom")], false, &config);
        run(&mut rules, 6_000, 10_000, &[], false, &config);
        let other = run(&mut rules, 11_000, 15_000, &[app("teams")], false, &config);
        assert_eq!(other, vec![(13_000, Signal::Detected(app("teams")))]);
    }

    #[test]
    fn a_long_call_is_announced_once() {
        let mut rules = MeetingRules::new();
        let config = RulesConfig::default();
        let signals = run(&mut rules, 0, 600_000, &[app("zoom")], false, &config);
        assert_eq!(signals.len(), 1);
    }

    #[test]
    fn a_call_app_wins_over_a_browser_at_the_same_time() {
        let mut rules = MeetingRules::new();
        let config = RulesConfig::default();
        let signals = run(&mut rules, 0, 10_000, &[app("chrome"), app("zoom")], false, &config);
        assert_eq!(signals, vec![(2_000, Signal::Detected(app("zoom")))]);
    }

    #[test]
    fn the_end_of_a_recorded_call_is_signaled() {
        let mut rules = MeetingRules::new();
        let config = RulesConfig::default();
        assert!(run(&mut rules, 0, 60_000, &[app("chrome")], true, &config).is_empty());
        let ended = run(&mut rules, 61_000, 70_000, &[], true, &config);
        assert_eq!(ended, vec![(63_000, Signal::Ended(app("chrome")))]);
    }

    #[test]
    fn a_brief_drop_of_the_mic_is_not_an_end() {
        let mut rules = MeetingRules::new();
        let config = RulesConfig::default();
        run(&mut rules, 0, 10_000, &[app("teams")], true, &config);
        assert!(run(&mut rules, 11_000, 12_000, &[], true, &config).is_empty());
        assert!(run(&mut rules, 13_000, 30_000, &[app("teams")], true, &config).is_empty());
    }

    #[test]
    fn an_ongoing_call_is_not_announced_again_after_its_recording_stops() {
        let mut rules = MeetingRules::new();
        let config = RulesConfig::default();
        run(&mut rules, 0, 30_000, &[app("zoom")], true, &config);
        assert!(run(&mut rules, 31_000, 60_000, &[app("zoom")], false, &config).is_empty());
        assert!(run(&mut rules, 61_000, 70_000, &[], false, &config).is_empty());
    }

    #[test]
    fn an_app_that_never_got_announced_ends_silently() {
        let mut rules = MeetingRules::new();
        let muted = RulesConfig { enabled: true, muted_apps: ["discord".to_string()].into() };
        run(&mut rules, 0, 10_000, &[app("discord")], false, &muted);
        assert!(run(&mut rules, 11_000, 20_000, &[], false, &muted).is_empty());
    }
}
