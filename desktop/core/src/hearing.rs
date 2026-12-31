use crate::audio::permission::Permission;
use crate::audio::{Source, SILENCE_RMS};
use serde::Serialize;

pub const TICK_MS: u64 = 1_000;
const LONGEST_TICK_MS: i64 = 3 * TICK_MS as i64;
const SOUND_BLOCKS: u32 = 3;
pub const MICROPHONE_STOPPED_MS: i64 = 15_000;
pub const MICROPHONE_ALL_ZEROS_MS: i64 = 8_000;
pub const PERMISSION_UNANSWERED_MS: i64 = 20_000;
pub const NOTHING_AT_START_MS: i64 = 60_000;
pub const NOTHING_LATER_MS: i64 = 5 * 60_000;
pub const QUIET_MICROPHONE_MS: i64 = 5 * 60_000;
pub const CALL_STILL_TALKING_MS: i64 = 60_000;
pub const NO_WORDS_MS: i64 = 3 * 60_000;
const WORDLESS_AUDIO_MS: i64 = 60_000;
const STILL_WORDLESS_MS: i64 = 60_000;

#[cfg(target_os = "macos")]
const PERMISSION_HINT: &str = "Se a reunião já começou, confira o volume e a permissão do ZumZum em Ajustes do Sistema, Privacidade e Segurança, Microfone.";
#[cfg(not(target_os = "macos"))]
const PERMISSION_HINT: &str = "Se a reunião já começou, confira se o microfone está ligado e se o som do computador não está no mudo.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Problem {
    MicrophoneBlocked,
    MicrophoneAllZeros,
    MicrophoneStopped,
    NothingHeard,
    QuietMicrophone,
    NoWords,
}

impl Problem {
    pub fn title(self) -> &'static str {
        match self {
            Problem::MicrophoneBlocked => "O ZumZum está sem permissão para usar o microfone",
            Problem::MicrophoneAllZeros => "O microfone não manda som nenhum",
            Problem::MicrophoneStopped => "O microfone parou de mandar som",
            Problem::NothingHeard => "Não estou ouvindo nada",
            Problem::QuietMicrophone => "Não ouço o seu microfone",
            Problem::NoWords => "Ouço som, mas nenhuma fala virou texto",
        }
    }

    pub fn advice(self, microphone: Option<&str>) -> String {
        match self {
            Problem::MicrophoneBlocked => "A gravação continua, mas sem a sua voz. Libere o ZumZum em Ajustes do Sistema, Privacidade e Segurança, Microfone.".to_string(),
            Problem::MicrophoneAllZeros => match microphone {
                Some(name) => format!("O ZumZum está usando “{name}”. Confira se ele está no mudo ou escolha outro em Configurações."),
                None => "Confira se ele está no mudo ou escolha outro em Configurações.".to_string(),
            },
            Problem::MicrophoneStopped => "Estou tentando abrir de novo. Confira se ele está conectado ou escolha outro em Configurações.".to_string(),
            Problem::NothingHeard => format!("A gravação continua, mas pode sair vazia. {PERMISSION_HINT}"),
            Problem::QuietMicrophone => "Ouço a chamada, mas nada do microfone desde o começo. Confira em Configurações qual microfone o ZumZum usa e se ele está ligado.".to_string(),
            Problem::NoWords => "A gravação continua. Fale mais perto do microfone e confira em Configurações se ele é o certo.".to_string(),
        }
    }

}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Warning {
    pub problem: Problem,
    pub microphone: Option<String>,
}

impl Warning {
    pub fn title(&self) -> &'static str {
        self.problem.title()
    }

    pub fn advice(&self) -> String {
        self.problem.advice(self.microphone.as_deref())
    }

    pub fn message(&self) -> String {
        format!("{}. {}", self.title(), self.advice())
    }
}

#[derive(Debug, Default)]
struct SourceHearing {
    loud_blocks: u32,
    first_heard_at: Option<i64>,
    last_heard_at: Option<i64>,
}

impl SourceHearing {
    fn block(&mut self, level: f32, at: i64) {
        self.loud_blocks = if level > SILENCE_RMS { self.loud_blocks + 1 } else { 0 };
        if self.loud_blocks >= SOUND_BLOCKS {
            self.sound(at);
        }
    }

    fn sound(&mut self, at: i64) {
        self.first_heard_at.get_or_insert(at);
        self.last_heard_at = self.last_heard_at.max(Some(at));
    }
}

#[derive(Debug, Default)]
struct Wordless {
    first_at: i64,
    last_at: i64,
    audio_ms: i64,
}

#[derive(Debug)]
struct Gap {
    ended_at: i64,
    ms: i64,
}

#[derive(Debug, Default)]
pub struct Hearing {
    recorded_ms: i64,
    ticked_at: Option<i64>,
    gaps: Vec<Gap>,
    microphone_block_at: i64,
    microphone: SourceHearing,
    call: SourceHearing,
    wordless: Option<Wordless>,
    permission: Option<Permission>,
    microphone_alive: bool,
    all_zeros_since: Option<i64>,
}

impl Hearing {
    pub fn tick(&mut self, now: i64, paused: bool) {
        let since = (now - self.ticked_at.unwrap_or(now)).max(0);
        let recorded = if paused { 0 } else { since.min(LONGEST_TICK_MS) };
        self.recorded_ms += recorded;
        if since > recorded {
            self.add_gap(now, since - recorded);
        }
        self.ticked_at = Some(now);
    }

    fn add_gap(&mut self, now: i64, ms: i64) {
        match self.gaps.last_mut() {
            Some(last) if Some(last.ended_at) == self.ticked_at => {
                last.ended_at = now;
                last.ms += ms;
            }
            _ => self.gaps.push(Gap { ended_at: now, ms }),
        }
    }

    fn not_recorded_since(&self, at: i64) -> i64 {
        self.gaps.iter().filter(|gap| gap.ended_at > at).map(|gap| gap.ms).sum()
    }

    pub fn hear(&mut self, source: Source, level: f32) {
        match source {
            Source::Mic => {
                self.microphone_block_at = self.recorded_ms;
                if level > 0.0 {
                    self.microphone_alive = true;
                    self.all_zeros_since = None;
                } else if !self.microphone_alive {
                    self.all_zeros_since.get_or_insert(self.recorded_ms);
                }
                self.microphone.block(level, self.recorded_ms);
            }
            Source::System => self.call.block(level, self.recorded_ms),
        }
    }

    pub fn words(&mut self, source: Source, ended_at: i64) {
        self.wordless = None;
        let age = (self.ticked_at.unwrap_or(ended_at) - ended_at - self.not_recorded_since(ended_at)).max(0);
        let at = (self.recorded_ms - age).max(0);
        match source {
            Source::Mic => self.microphone.sound(at),
            Source::System => self.call.sound(at),
        }
    }

    pub fn no_words(&mut self, audio_ms: i64) {
        let now = self.recorded_ms;
        let wordless = self.wordless.get_or_insert(Wordless { first_at: now, ..Wordless::default() });
        wordless.last_at = now;
        wordless.audio_ms += audio_ms;
    }

    pub fn permission(&mut self, permission: Permission) -> bool {
        let allowed_now = permission == Permission::Granted && self.permission.is_some_and(|before| before != Permission::Granted);
        if allowed_now {
            self.all_zeros_since = None;
        }
        self.permission = Some(permission);
        allowed_now
    }

    fn microphone_blocked(&self) -> bool {
        match self.permission {
            Some(Permission::Denied) => true,
            Some(Permission::Undecided) => self.recorded_ms >= PERMISSION_UNANSWERED_MS,
            _ => false,
        }
    }

    pub fn problem(&self) -> Option<Problem> {
        if self.microphone_blocked() {
            return Some(Problem::MicrophoneBlocked);
        }
        if self.recorded_ms - self.microphone_block_at >= MICROPHONE_STOPPED_MS {
            return Some(Problem::MicrophoneStopped);
        }
        if self.permission != Some(Permission::Undecided) && self.all_zeros_since.is_some_and(|since| self.recorded_ms - since >= MICROPHONE_ALL_ZEROS_MS) {
            return Some(Problem::MicrophoneAllZeros);
        }
        if self.nothing_heard() {
            return Some(Problem::NothingHeard);
        }
        if self.quiet_microphone() {
            return Some(Problem::QuietMicrophone);
        }
        self.without_words().then_some(Problem::NoWords)
    }

    fn nothing_heard(&self) -> bool {
        match self.microphone.last_heard_at.max(self.call.last_heard_at) {
            None => self.recorded_ms >= NOTHING_AT_START_MS,
            Some(last) => self.recorded_ms - last >= NOTHING_LATER_MS,
        }
    }

    fn quiet_microphone(&self) -> bool {
        let (None, Some(first), Some(last)) = (self.microphone.first_heard_at, self.call.first_heard_at, self.call.last_heard_at) else { return false };
        self.recorded_ms - last <= CALL_STILL_TALKING_MS && self.recorded_ms - first >= QUIET_MICROPHONE_MS
    }

    fn without_words(&self) -> bool {
        self.wordless.as_ref().is_some_and(|wordless| {
            wordless.audio_ms >= WORDLESS_AUDIO_MS && self.recorded_ms - wordless.first_at >= NO_WORDS_MS && self.recorded_ms - wordless.last_at <= STILL_WORDLESS_MS
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOUD: f32 = 0.2;
    const QUIET: f32 = 0.001;
    const ZEROS: f32 = 0.0;
    const SECOND: i64 = 1_000;
    const MINUTE: i64 = 60 * SECOND;

    struct Recording {
        hearing: Hearing,
        now: i64,
    }

    impl Recording {
        fn start() -> Self {
            let mut hearing = Hearing::default();
            hearing.tick(1_000_000, false);
            Self { hearing, now: 1_000_000 }
        }

        fn run(&mut self, ms: i64, microphone: Option<f32>, call: Option<f32>) -> Option<Problem> {
            let end = self.now + ms;
            while self.now < end {
                self.now += SECOND;
                self.hearing.tick(self.now, false);
                for _ in 0..10 {
                    if let Some(level) = microphone {
                        self.hearing.hear(Source::Mic, level);
                    }
                    if let Some(level) = call {
                        self.hearing.hear(Source::System, level);
                    }
                }
            }
            self.hearing.problem()
        }
    }

    #[test]
    fn warns_when_the_microphone_stops_sending_blocks_and_clears_when_it_returns() {
        let mut recording = Recording::start();
        assert_eq!(recording.run(MINUTE, Some(LOUD), Some(LOUD)), None);
        assert_eq!(recording.run(MICROPHONE_STOPPED_MS - SECOND, None, Some(LOUD)), None);
        assert_eq!(recording.run(SECOND, None, Some(LOUD)), Some(Problem::MicrophoneStopped));
        assert_eq!(recording.run(SECOND, Some(LOUD), Some(LOUD)), None);
    }

    #[test]
    fn a_microphone_that_never_sent_a_block_is_a_stopped_one() {
        assert_eq!(Recording::start().run(MICROPHONE_STOPPED_MS, None, None), Some(Problem::MicrophoneStopped));
    }

    #[test]
    fn warns_after_one_minute_when_nothing_was_heard_since_the_start() {
        let mut recording = Recording::start();
        assert_eq!(recording.run(NOTHING_AT_START_MS - SECOND, Some(QUIET), Some(QUIET)), None);
        assert_eq!(recording.run(SECOND, Some(QUIET), Some(QUIET)), Some(Problem::NothingHeard));
        assert_eq!(recording.run(SECOND, Some(QUIET), Some(LOUD)), None);
    }

    #[test]
    fn a_pause_in_the_talk_is_left_alone_for_five_minutes() {
        let mut recording = Recording::start();
        recording.run(MINUTE, Some(LOUD), Some(QUIET));
        assert_eq!(recording.run(NOTHING_LATER_MS - SECOND, Some(QUIET), None), None);
        assert_eq!(recording.run(SECOND, Some(QUIET), None), Some(Problem::NothingHeard));
    }

    #[test]
    fn a_click_is_not_sound() {
        let mut recording = Recording::start();
        for _ in 0..60 {
            recording.run(SECOND, Some(QUIET), Some(QUIET));
            recording.hearing.hear(Source::Mic, LOUD);
        }
        assert_eq!(recording.hearing.problem(), Some(Problem::NothingHeard));
    }

    #[test]
    fn paused_time_and_a_sleeping_computer_do_not_count() {
        let mut recording = Recording::start();
        recording.run(30 * SECOND, Some(QUIET), Some(QUIET));
        for _ in 0..600 {
            recording.now += SECOND;
            recording.hearing.tick(recording.now, true);
        }
        assert_eq!(recording.hearing.problem(), None);
        recording.now += 60 * MINUTE;
        assert_eq!(recording.run(SECOND, Some(QUIET), Some(QUIET)), None);
        assert_eq!(recording.run(30 * SECOND, Some(QUIET), Some(QUIET)), Some(Problem::NothingHeard));
    }

    #[test]
    fn warns_after_five_minutes_of_call_sound_with_nothing_from_the_microphone() {
        let mut recording = Recording::start();
        assert_eq!(recording.run(QUIET_MICROPHONE_MS, Some(QUIET), Some(LOUD)), None);
        assert_eq!(recording.run(SECOND, Some(QUIET), Some(LOUD)), Some(Problem::QuietMicrophone));
        assert_eq!(recording.run(SECOND, Some(LOUD), Some(LOUD)), None);
        assert_eq!(recording.run(QUIET_MICROPHONE_MS, Some(QUIET), Some(LOUD)), None);
    }

    #[test]
    fn warns_when_three_minutes_of_sound_bring_no_words() {
        let mut recording = Recording::start();
        let mut warned_at = None;
        for second in (0..240).step_by(10) {
            recording.run(10 * SECOND, Some(LOUD), None);
            recording.hearing.no_words(10 * SECOND);
            if warned_at.is_none() && recording.hearing.problem() == Some(Problem::NoWords) {
                warned_at = Some(second + 10);
            }
        }
        assert_eq!(warned_at, Some(190));
        recording.hearing.words(Source::Mic, recording.now);
        assert_eq!(recording.hearing.problem(), None);
    }

    #[test]
    fn short_noises_far_apart_do_not_ask_for_words() {
        let mut recording = Recording::start();
        for _ in 0..10 {
            recording.run(MINUTE, Some(LOUD), None);
            recording.hearing.no_words(2 * SECOND);
        }
        assert_eq!(recording.hearing.problem(), None);
    }

    #[test]
    fn a_recording_that_only_transcribes_at_the_end_never_asks_for_words() {
        assert_eq!(Recording::start().run(30 * MINUTE, Some(LOUD), Some(LOUD)), None);
    }

    #[test]
    fn words_from_a_very_low_voice_count_as_sound() {
        let mut recording = Recording::start();
        recording.run(50 * SECOND, Some(0.004), None);
        recording.hearing.words(Source::Mic, recording.now);
        assert_eq!(recording.run(MINUTE, Some(0.004), None), None);
    }

    #[test]
    fn words_of_a_late_part_are_not_sound_heard_now() {
        let mut recording = Recording::start();
        recording.run(MINUTE, Some(LOUD), None);
        let spoken_at = recording.now;
        assert_eq!(recording.run(NOTHING_LATER_MS, Some(QUIET), None), Some(Problem::NothingHeard));
        recording.hearing.words(Source::Mic, spoken_at);
        assert_eq!(recording.hearing.problem(), Some(Problem::NothingHeard));
    }

    #[test]
    fn a_microphone_that_only_sends_zeros_is_told_in_eight_seconds_with_its_name() {
        let mut recording = Recording::start();
        assert_eq!(recording.run(MICROPHONE_ALL_ZEROS_MS, Some(ZEROS), Some(LOUD)), None);
        assert_eq!(recording.run(SECOND, Some(ZEROS), Some(LOUD)), Some(Problem::MicrophoneAllZeros));
        let warning = Warning { problem: Problem::MicrophoneAllZeros, microphone: Some("Interno".to_string()) };
        assert!(warning.advice().contains("“Interno”"));
        assert_eq!(recording.run(SECOND, Some(QUIET), Some(LOUD)), None);
    }

    #[test]
    fn a_microphone_muted_after_it_worked_waits_for_the_longer_rule() {
        let mut recording = Recording::start();
        recording.run(SECOND, Some(QUIET), None);
        assert_eq!(recording.run(50 * SECOND, Some(ZEROS), None), None);
    }

    #[test]
    fn a_denied_microphone_is_told_at_once_and_clears_when_the_person_allows_it() {
        let mut recording = Recording::start();
        assert!(!recording.hearing.permission(Permission::Denied));
        assert_eq!(recording.hearing.problem(), Some(Problem::MicrophoneBlocked));
        recording.run(MINUTE, Some(ZEROS), Some(LOUD));
        assert!(recording.hearing.permission(Permission::Granted));
        assert_eq!(recording.hearing.problem(), None);
        assert!(!recording.hearing.permission(Permission::Granted));
    }

    #[test]
    fn an_open_permission_question_waits_twenty_seconds() {
        let mut recording = Recording::start();
        recording.hearing.permission(Permission::Undecided);
        assert_eq!(recording.run(PERMISSION_UNANSWERED_MS - SECOND, Some(ZEROS), Some(LOUD)), None);
        assert_eq!(recording.run(SECOND, Some(ZEROS), Some(LOUD)), Some(Problem::MicrophoneBlocked));
    }

    #[test]
    fn a_pause_does_not_make_a_late_part_older() {
        let mut recording = Recording::start();
        recording.run(MINUTE, Some(QUIET), None);
        let spoken_at = recording.now;
        for _ in 0..600 {
            recording.now += SECOND;
            recording.hearing.tick(recording.now, true);
        }
        recording.hearing.words(Source::Mic, spoken_at);
        assert_eq!(recording.run(4 * MINUTE, Some(QUIET), None), None);
        assert_eq!(recording.run(MINUTE, Some(QUIET), None), Some(Problem::NothingHeard));
    }

    #[test]
    fn every_warning_says_what_to_do() {
        for problem in [Problem::MicrophoneBlocked, Problem::MicrophoneAllZeros, Problem::MicrophoneStopped, Problem::NothingHeard, Problem::QuietMicrophone, Problem::NoWords] {
            let message = Warning { problem, microphone: None }.message().to_lowercase();
            assert!(message.contains("confira") || message.contains("libere"), "{problem:?}");
        }
    }
}
