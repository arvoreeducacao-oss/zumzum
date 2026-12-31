use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cue {
    Start,
    Pause,
    Resume,
    Stop,
}

const RATE: u32 = 44_100;

fn notes(cue: Cue) -> &'static [(f32, u32)] {
    match cue {
        Cue::Start => &[(660.0, 110), (880.0, 160)],
        Cue::Pause => &[(587.0, 120), (440.0, 160)],
        Cue::Resume => &[(440.0, 110), (587.0, 160)],
        Cue::Stop => &[(880.0, 110), (660.0, 110), (523.0, 180)],
    }
}

pub fn samples(cue: Cue) -> Vec<f32> {
    let mut out = Vec::new();
    for &(frequency, millis) in notes(cue) {
        let count = (RATE as u64 * millis as u64 / 1000) as usize;
        let fade = (RATE as usize / 200).min(count / 2).max(1);
        for index in 0..count {
            let envelope = (index.min(count - index) as f32 / fade as f32).min(1.0);
            let phase = index as f32 * frequency * std::f32::consts::TAU / RATE as f32;
            out.push(0.18 * envelope * phase.sin());
        }
    }
    out
}

pub fn play(cue: Cue) {
    let _ = std::thread::Builder::new().name("aveia-som".into()).spawn(move || {
        let Ok(mut device) = rodio::DeviceSinkBuilder::open_default_sink() else { return };
        device.log_on_drop(false);
        let (Some(channels), Some(rate)) = (std::num::NonZero::new(1u16), std::num::NonZero::new(RATE)) else { return };
        let data = samples(cue);
        let length = Duration::from_millis(data.len() as u64 * 1000 / RATE as u64 + 80);
        let player = rodio::Player::connect_new(device.mixer());
        player.append(rodio::buffer::SamplesBuffer::new(channels, rate, data));
        std::thread::sleep(length);
        player.stop();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_cue_is_short_and_quiet() {
        for cue in [Cue::Start, Cue::Pause, Cue::Resume, Cue::Stop] {
            let data = samples(cue);
            assert!(!data.is_empty());
            assert!(data.len() < RATE as usize);
            assert!(data.iter().all(|sample| sample.abs() <= 0.2));
            assert!(data[0].abs() < 0.01);
        }
    }
}
