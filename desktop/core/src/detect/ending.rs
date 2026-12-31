use super::apps::CallApp;

pub const END_WAIT_MS: i64 = 60_000;
pub const CALL_SOUND_MS: i64 = 2_000;
pub const CALL_SOUND_GAP_MS: i64 = 5_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EndingSignal {
    Cancelled(&'static CallApp),
    Stop(&'static CallApp),
}

struct Pending {
    app: &'static CallApp,
    since: i64,
    call_sound: Option<(i64, i64)>,
}

#[derive(Default)]
pub struct EndingWatch {
    pending: Option<Pending>,
}

impl EndingWatch {
    pub fn begin(&mut self, app: &'static CallApp, now: i64) {
        self.pending = Some(Pending { app, since: now, call_sound: None });
    }

    pub fn clear(&mut self) {
        self.pending = None;
    }

    pub fn is_pending(&self) -> bool {
        self.pending.is_some()
    }

    pub fn heard_call_sound(&mut self, now: i64) -> Option<EndingSignal> {
        let pending = self.pending.as_mut()?;
        let first = match pending.call_sound {
            Some((first, last)) if now - last <= CALL_SOUND_GAP_MS => first,
            _ => now,
        };
        pending.call_sound = Some((first, now));
        if now - first < CALL_SOUND_MS {
            return None;
        }
        let app = pending.app;
        self.pending = None;
        Some(EndingSignal::Cancelled(app))
    }

    pub fn tick(&mut self, now: i64, call_app_on_mic: bool) -> Option<EndingSignal> {
        let pending = self.pending.as_ref()?;
        let app = pending.app;
        if call_app_on_mic {
            self.pending = None;
            return Some(EndingSignal::Cancelled(app));
        }
        if now - pending.since >= END_WAIT_MS {
            self.pending = None;
            return Some(EndingSignal::Stop(app));
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::super::apps::by_key;
    use super::*;

    fn zoom() -> &'static CallApp {
        by_key("zoom").unwrap()
    }

    #[test]
    fn a_closed_mic_stops_the_recording_after_a_minute() {
        let mut watch = EndingWatch::default();
        watch.begin(zoom(), 10_000);
        assert!(watch.tick(69_000, false).is_none());
        assert_eq!(watch.tick(70_000, false), Some(EndingSignal::Stop(zoom())));
        assert!(watch.tick(200_000, false).is_none());
    }

    #[test]
    fn the_call_sound_coming_back_cancels_the_stop() {
        let mut watch = EndingWatch::default();
        watch.begin(zoom(), 0);
        assert!(watch.heard_call_sound(10_000).is_none());
        assert!(watch.heard_call_sound(11_000).is_none());
        assert_eq!(watch.heard_call_sound(12_000), Some(EndingSignal::Cancelled(zoom())));
        assert!(watch.tick(120_000, false).is_none());
    }

    #[test]
    fn a_short_ping_does_not_cancel_the_stop() {
        let mut watch = EndingWatch::default();
        watch.begin(zoom(), 0);
        assert!(watch.heard_call_sound(20_000).is_none());
        assert!(watch.heard_call_sound(20_500).is_none());
        assert!(watch.heard_call_sound(40_000).is_none());
        assert!(watch.heard_call_sound(41_000).is_none());
        assert_eq!(watch.tick(60_000, false), Some(EndingSignal::Stop(zoom())));
    }

    #[test]
    fn a_call_app_back_on_the_mic_cancels_the_stop() {
        let mut watch = EndingWatch::default();
        watch.begin(zoom(), 0);
        assert_eq!(watch.tick(20_000, true), Some(EndingSignal::Cancelled(zoom())));
        assert!(!watch.is_pending());
    }

    #[test]
    fn nothing_happens_without_an_ended_call() {
        let mut watch = EndingWatch::default();
        assert!(watch.heard_call_sound(0).is_none());
        assert!(watch.tick(1_000_000, false).is_none());
    }
}
