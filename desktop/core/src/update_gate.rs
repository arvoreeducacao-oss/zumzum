use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

#[derive(Default)]
struct State {
    starting: usize,
    updating: bool,
}

#[derive(Clone, Default)]
pub struct UpdateGate(Arc<Mutex<State>>);

pub struct RecordingStart(UpdateGate);

pub struct UpdateHold(UpdateGate);

impl UpdateGate {
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn start_recording(&self) -> Option<RecordingStart> {
        let mut state = self.state();
        if state.updating {
            return None;
        }
        state.starting += 1;
        Some(RecordingStart(self.clone()))
    }

    pub fn hold(&self) -> Option<UpdateHold> {
        let mut state = self.state();
        if state.updating || state.starting > 0 {
            return None;
        }
        state.updating = true;
        Some(UpdateHold(self.clone()))
    }
}

impl Drop for RecordingStart {
    fn drop(&mut self) {
        self.0.state().starting -= 1;
    }
}

impl Drop for UpdateHold {
    fn drop(&mut self) {
        self.0.state().updating = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_update_never_starts_while_a_recording_is_starting() {
        let gate = UpdateGate::default();
        let first = gate.start_recording().unwrap();
        let second = gate.start_recording().unwrap();
        assert!(gate.hold().is_none());
        drop(first);
        assert!(gate.hold().is_none());
        drop(second);
        assert!(gate.hold().is_some());
    }

    #[test]
    fn a_recording_waits_for_the_update_and_starts_again_when_it_gives_up() {
        let gate = UpdateGate::default();
        let hold = gate.hold().unwrap();
        assert!(gate.start_recording().is_none());
        assert!(gate.hold().is_none());
        drop(hold);
        assert!(gate.start_recording().is_some());
    }
}
