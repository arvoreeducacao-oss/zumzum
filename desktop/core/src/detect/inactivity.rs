#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InactivitySignal {
    Warning { stops_in_secs: u64 },
    Cancelled,
    Stop { silent_ms: u64 },
}

pub const DEFAULT_STOP_MINUTES: u32 = 15;
pub const DEFAULT_WARNING_SECONDS: u32 = 60;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InactivityConfig {
    pub stop_after_minutes: u32,
    pub warning_seconds: u32,
}

impl Default for InactivityConfig {
    fn default() -> Self {
        Self::minutes(DEFAULT_STOP_MINUTES)
    }
}

impl InactivityConfig {
    pub fn minutes(stop_after_minutes: u32) -> Self {
        Self { stop_after_minutes, warning_seconds: DEFAULT_WARNING_SECONDS }
    }

    fn stop_after_ms(self) -> Option<i64> {
        (self.stop_after_minutes > 0).then(|| self.stop_after_minutes as i64 * 60_000)
    }

    fn warning_lead_ms(self) -> i64 {
        self.stop_after_ms().map_or(0, |stop| (self.warning_seconds as i64 * 1000).min(stop / 2))
    }
}

pub struct InactivityWatch {
    config: InactivityConfig,
    last_sound_at: i64,
    warned: bool,
    stopped: bool,
}

impl InactivityWatch {
    pub fn new(config: InactivityConfig, now: i64) -> Self {
        Self { config, last_sound_at: now, warned: false, stopped: false }
    }

    pub fn set_config(&mut self, config: InactivityConfig) {
        self.config = config;
    }

    pub fn hear(&mut self, at: i64) -> Option<InactivitySignal> {
        self.sound_at(at)
    }

    pub fn reset(&mut self, now: i64) -> Option<InactivitySignal> {
        self.sound_at(now)
    }

    fn sound_at(&mut self, at: i64) -> Option<InactivitySignal> {
        if self.stopped {
            return None;
        }
        self.last_sound_at = self.last_sound_at.max(at);
        if self.warned {
            self.warned = false;
            return Some(InactivitySignal::Cancelled);
        }
        None
    }

    pub fn tick(&mut self, now: i64) -> Option<InactivitySignal> {
        let stop_after = self.config.stop_after_ms()?;
        if self.stopped {
            return None;
        }
        let quiet_for = now - self.last_sound_at;
        if quiet_for >= stop_after {
            self.stopped = true;
            return Some(InactivitySignal::Stop { silent_ms: quiet_for as u64 });
        }
        let warn_at = stop_after - self.config.warning_lead_ms();
        if !self.warned && quiet_for >= warn_at {
            self.warned = true;
            let stops_in_secs = ((stop_after - quiet_for) as u64).div_ceil(1000);
            return Some(InactivitySignal::Warning { stops_in_secs });
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ticks(watch: &mut InactivityWatch, from: i64, to: i64) -> Vec<(i64, InactivitySignal)> {
        let mut out = Vec::new();
        let mut now = from;
        while now <= to {
            if let Some(event) = watch.tick(now) {
                out.push((now, event));
            }
            now += 1_000;
        }
        out
    }

    #[test]
    fn silence_warns_then_stops() {
        let mut watch = InactivityWatch::new(InactivityConfig::minutes(2), 0);
        let events = ticks(&mut watch, 0, 200_000);
        assert_eq!(events, vec![(60_000, InactivitySignal::Warning { stops_in_secs: 60 }), (120_000, InactivitySignal::Stop { silent_ms: 120_000 })]);
    }

    #[test]
    fn sound_on_either_source_keeps_the_recording_alive() {
        let mut watch = InactivityWatch::new(InactivityConfig::minutes(2), 0);
        let mut now = 0;
        while now < 600_000 {
            watch.hear(now);
            assert!(watch.tick(now).is_none());
            now += 30_000;
        }
    }

    #[test]
    fn sound_after_the_warning_cancels_it() {
        let mut watch = InactivityWatch::new(InactivityConfig::minutes(2), 0);
        assert!(matches!(watch.tick(70_000), Some(InactivitySignal::Warning { .. })));
        assert_eq!(watch.hear(80_000), Some(InactivitySignal::Cancelled));
        assert!(ticks(&mut watch, 81_000, 139_000).is_empty());
        assert!(matches!(watch.tick(140_000), Some(InactivitySignal::Warning { .. })));
    }

    #[test]
    fn continuing_after_the_warning_restarts_the_count() {
        let mut watch = InactivityWatch::new(InactivityConfig::minutes(1), 0);
        assert_eq!(watch.tick(30_000), Some(InactivitySignal::Warning { stops_in_secs: 30 }));
        assert_eq!(watch.reset(40_000), Some(InactivitySignal::Cancelled));
        assert_eq!(ticks(&mut watch, 41_000, 100_000), vec![(70_000, InactivitySignal::Warning { stops_in_secs: 30 }), (100_000, InactivitySignal::Stop { silent_ms: 60_000 })]);
        assert!(watch.tick(200_000).is_none());
    }

    #[test]
    fn zero_minutes_turns_it_off() {
        let mut watch = InactivityWatch::new(InactivityConfig::minutes(0), 0);
        assert!(ticks(&mut watch, 0, 10_000_000).is_empty());
    }

    #[test]
    fn a_gap_without_blocks_counts_as_silence() {
        let mut watch = InactivityWatch::new(InactivityConfig::minutes(1), 0);
        watch.hear(5_000);
        assert!(watch.tick(34_000).is_none());
        assert!(matches!(watch.tick(35_000), Some(InactivitySignal::Warning { .. })));
        assert_eq!(watch.tick(65_000), Some(InactivitySignal::Stop { silent_ms: 60_000 }));
    }
}
