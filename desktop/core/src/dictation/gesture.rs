use super::Mode;

pub const ARM_MS: i64 = 180;
pub const TAP_MS: i64 = 280;
pub const DOUBLE_TAP_MS: i64 = 380;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Input {
    Press,
    Release,
    Command,
    OtherKey,
    Escape,
    Click,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Begin,
    Show,
    Command,
    Lock,
    Finish(Mode),
    Cancel,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    Idle,
    Held { since: i64, shown: bool },
    Tapped { released_at: i64 },
    Locked { pressed: bool },
}

#[derive(Debug)]
pub struct Gesture {
    state: State,
    command: bool,
}

impl Default for Gesture {
    fn default() -> Self {
        Self { state: State::Idle, command: false }
    }
}

impl Gesture {
    pub fn is_active(&self) -> bool {
        self.state != State::Idle
    }

    fn mode(&self) -> Mode {
        if self.command {
            Mode::Command
        } else {
            Mode::Dictate
        }
    }

    fn finish(&mut self) -> Vec<Action> {
        let mode = self.mode();
        self.state = State::Idle;
        self.command = false;
        vec![Action::Finish(mode)]
    }

    fn cancel(&mut self) -> Vec<Action> {
        self.state = State::Idle;
        self.command = false;
        vec![Action::Cancel]
    }

    pub fn on(&mut self, input: Input, now: i64) -> Vec<Action> {
        match (self.state, input) {
            (State::Idle, Input::Press) => {
                self.state = State::Held { since: now, shown: false };
                self.command = false;
                vec![Action::Begin]
            }
            (State::Idle, Input::Click) => {
                self.state = State::Locked { pressed: false };
                self.command = false;
                vec![Action::Begin, Action::Show, Action::Lock]
            }
            (State::Idle, _) => Vec::new(),
            (_, Input::Escape) => self.cancel(),
            (State::Locked { .. }, Input::Click) => self.finish(),
            (_, Input::Click) => Vec::new(),
            (_, Input::Command) if !self.command => {
                self.command = true;
                vec![Action::Command]
            }
            (_, Input::Command) => Vec::new(),
            (State::Held { since, shown }, Input::Release) => {
                if now - since >= TAP_MS {
                    let mut actions = if shown { Vec::new() } else { vec![Action::Show] };
                    actions.extend(self.finish());
                    actions
                } else {
                    self.state = State::Tapped { released_at: now };
                    Vec::new()
                }
            }
            (State::Held { .. } | State::Tapped { .. }, Input::OtherKey) => self.cancel(),
            (State::Held { .. }, Input::Press) => Vec::new(),
            (State::Tapped { .. }, Input::Press) => {
                self.state = State::Locked { pressed: true };
                vec![Action::Show, Action::Lock]
            }
            (State::Tapped { .. }, Input::Release) => Vec::new(),
            (State::Locked { .. }, Input::OtherKey) => Vec::new(),
            (State::Locked { .. }, Input::Release) => {
                self.state = State::Locked { pressed: false };
                Vec::new()
            }
            (State::Locked { pressed: true }, Input::Press) => Vec::new(),
            (State::Locked { pressed: false }, Input::Press) => self.finish(),
        }
    }

    pub fn tick(&mut self, now: i64) -> Vec<Action> {
        match self.state {
            State::Held { since, shown: false } if now - since >= ARM_MS => {
                self.state = State::Held { since, shown: true };
                vec![Action::Show]
            }
            State::Tapped { released_at } if now - released_at > DOUBLE_TAP_MS => self.cancel(),
            _ => Vec::new(),
        }
    }

    pub fn stop(&mut self) -> Vec<Action> {
        if self.is_active() {
            self.finish()
        } else {
            Vec::new()
        }
    }

    pub fn abort(&mut self) -> Vec<Action> {
        if self.is_active() {
            self.cancel()
        } else {
            Vec::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(gesture: &mut Gesture, steps: &[(i64, Option<Input>)]) -> Vec<Action> {
        let mut actions = Vec::new();
        for (at, input) in steps {
            actions.extend(gesture.tick(*at));
            if let Some(input) = input {
                actions.extend(gesture.on(*input, *at));
            }
        }
        actions
    }

    #[test]
    fn holding_the_key_records_and_releasing_it_pastes() {
        let mut gesture = Gesture::default();
        let actions = run(&mut gesture, &[(0, Some(Input::Press)), (100, None), (200, None), (1_500, Some(Input::Release))]);
        assert_eq!(actions, vec![Action::Begin, Action::Show, Action::Finish(Mode::Dictate)]);
        assert!(!gesture.is_active());
    }

    #[test]
    fn a_quick_chord_with_another_key_is_dropped_without_showing_anything() {
        let mut gesture = Gesture::default();
        let actions = run(&mut gesture, &[(0, Some(Input::Press)), (60, Some(Input::OtherKey)), (90, Some(Input::Release))]);
        assert_eq!(actions, vec![Action::Begin, Action::Cancel]);
    }

    #[test]
    fn a_lone_tap_is_forgotten_after_the_double_tap_window() {
        let mut gesture = Gesture::default();
        let actions = run(&mut gesture, &[(0, Some(Input::Press)), (100, Some(Input::Release)), (300, None), (600, None)]);
        assert_eq!(actions, vec![Action::Begin, Action::Cancel]);
        assert!(!gesture.is_active());
    }

    #[test]
    fn a_double_tap_locks_and_the_next_press_stops() {
        let mut gesture = Gesture::default();
        let actions = run(
            &mut gesture,
            &[(0, Some(Input::Press)), (90, Some(Input::Release)), (250, Some(Input::Press)), (330, Some(Input::Release)), (5_000, Some(Input::OtherKey)), (9_000, Some(Input::Press)), (9_100, Some(Input::Release))],
        );
        assert_eq!(actions, vec![Action::Begin, Action::Show, Action::Lock, Action::Finish(Mode::Dictate)]);
        assert!(!gesture.is_active());
    }

    #[test]
    fn a_click_dictates_hands_free_until_the_next_click() {
        let mut gesture = Gesture::default();
        let actions = run(&mut gesture, &[(0, Some(Input::Click)), (500, None), (4_000, Some(Input::OtherKey)), (8_000, Some(Input::Click))]);
        assert_eq!(actions, vec![Action::Begin, Action::Show, Action::Lock, Action::Finish(Mode::Dictate)]);
        assert!(!gesture.is_active());
    }

    #[test]
    fn the_hotkey_stops_a_dictation_started_by_a_click() {
        let mut gesture = Gesture::default();
        let actions = run(&mut gesture, &[(0, Some(Input::Click)), (3_000, Some(Input::Press)), (3_100, Some(Input::Release))]);
        assert_eq!(actions, vec![Action::Begin, Action::Show, Action::Lock, Action::Finish(Mode::Dictate)]);
    }

    #[test]
    fn a_click_while_holding_the_hotkey_changes_nothing() {
        let mut gesture = Gesture::default();
        let actions = run(&mut gesture, &[(0, Some(Input::Press)), (400, Some(Input::Click)), (1_500, Some(Input::Release))]);
        assert_eq!(actions, vec![Action::Begin, Action::Show, Action::Finish(Mode::Dictate)]);
    }

    #[test]
    fn escape_cancels_at_any_moment() {
        let mut gesture = Gesture::default();
        let actions = run(&mut gesture, &[(0, Some(Input::Press)), (90, Some(Input::Release)), (200, Some(Input::Press)), (3_000, Some(Input::Escape))]);
        assert_eq!(actions.last(), Some(&Action::Cancel));
        assert!(!gesture.is_active());
        assert!(gesture.on(Input::Escape, 3_100).is_empty());
    }

    #[test]
    fn control_while_holding_turns_it_into_a_command() {
        let mut gesture = Gesture::default();
        let actions = run(&mut gesture, &[(0, Some(Input::Press)), (50, Some(Input::Command)), (60, Some(Input::Command)), (2_000, Some(Input::Release))]);
        assert_eq!(actions, vec![Action::Begin, Action::Command, Action::Show, Action::Finish(Mode::Command)]);
        let next = run(&mut gesture, &[(3_000, Some(Input::Press)), (5_000, Some(Input::Release))]);
        assert_eq!(next.last(), Some(&Action::Finish(Mode::Dictate)));
    }

    #[test]
    fn a_release_after_a_long_hold_without_ticks_still_shows_before_finishing() {
        let mut gesture = Gesture::default();
        assert_eq!(gesture.on(Input::Press, 0), vec![Action::Begin]);
        assert_eq!(gesture.on(Input::Release, 900), vec![Action::Show, Action::Finish(Mode::Dictate)]);
    }

    #[test]
    fn stop_and_abort_only_act_while_listening() {
        let mut gesture = Gesture::default();
        assert!(gesture.stop().is_empty());
        gesture.on(Input::Press, 0);
        assert_eq!(gesture.stop(), vec![Action::Finish(Mode::Dictate)]);
        gesture.on(Input::Press, 10);
        assert_eq!(gesture.abort(), vec![Action::Cancel]);
        assert!(gesture.abort().is_empty());
    }
}
