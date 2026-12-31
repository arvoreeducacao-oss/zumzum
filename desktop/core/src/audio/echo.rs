use super::{Block, BLOCK_SAMPLES, SAMPLE_RATE};
use sonora::config::EchoCanceller as EchoCancellerConfig;
use sonora::{AudioProcessing, Config, StreamConfig};
use std::collections::VecDeque;

const FRAME_SAMPLES: usize = SAMPLE_RATE as usize / 100;
const HELD_BLOCKS: usize = 2;
const REFERENCE_AT_RELEASE: usize = HELD_BLOCKS * BLOCK_SAMPLES;
const REFERENCE_KEPT: usize = (HELD_BLOCKS + 2) * BLOCK_SAMPLES;

pub struct EchoCanceller {
    processor: AudioProcessing,
    reference: VecDeque<f32>,
    held: VecDeque<Block>,
    heard_call: bool,
}

impl Default for EchoCanceller {
    fn default() -> Self {
        Self::new()
    }
}

impl EchoCanceller {
    pub fn new() -> Self {
        let stream = StreamConfig::new(SAMPLE_RATE, 1);
        let processor = AudioProcessing::builder()
            .config(Config { echo_canceller: Some(EchoCancellerConfig::default()), ..Default::default() })
            .capture_config(stream)
            .render_config(stream)
            .build();
        Self { processor, reference: VecDeque::new(), held: VecDeque::new(), heard_call: false }
    }

    pub fn hear_call(&mut self, samples: &[f32]) {
        self.heard_call = true;
        self.reference.extend(samples);
        keep_newest(&mut self.reference, REFERENCE_KEPT);
    }

    pub fn clean(&mut self, block: Block) -> Option<Block> {
        self.held.push_back(block);
        if self.held.len() <= HELD_BLOCKS {
            return None;
        }
        let oldest = self.held.pop_front()?;
        Some(self.cancel(oldest))
    }

    pub fn flush(&mut self) -> Vec<Block> {
        let held: Vec<Block> = self.held.drain(..).collect();
        let cleaned = held.into_iter().map(|block| self.cancel(block)).collect();
        self.reference.clear();
        cleaned
    }

    fn cancel(&mut self, mut block: Block) -> Block {
        if !self.heard_call {
            return block;
        }
        keep_newest(&mut self.reference, REFERENCE_AT_RELEASE);
        let mut render = [0.0f32; FRAME_SAMPLES];
        let mut render_out = [0.0f32; FRAME_SAMPLES];
        let mut clean = [0.0f32; FRAME_SAMPLES];
        let (frames, _) = block.samples.as_chunks_mut::<FRAME_SAMPLES>();
        for frame in frames {
            let available = self.reference.len().min(FRAME_SAMPLES);
            render.fill(0.0);
            for (slot, sample) in render.iter_mut().zip(self.reference.drain(..available)) {
                *slot = sample;
            }
            let rendered = self.processor.process_render_f32(&[&render], &mut [&mut render_out]).is_ok();
            if rendered && self.processor.process_capture_f32(&[frame.as_slice()], &mut [&mut clean]).is_ok() {
                frame.copy_from_slice(&clean);
            }
        }
        block
    }
}

fn keep_newest(samples: &mut VecDeque<f32>, most: usize) {
    if samples.len() > most {
        let excess = samples.len() - most;
        samples.drain(..excess);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::{rms, Source};

    const ECHO_DELAY_SAMPLES: usize = 640;

    fn noise(length: usize, seed: u64, level: f32) -> Vec<f32> {
        let mut state = seed;
        (0..length)
            .map(|_| {
                state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
                ((state >> 40) as f32 / (1u64 << 24) as f32 * 2.0 - 1.0) * level
            })
            .collect()
    }

    fn echo_of(call: &[f32]) -> Vec<f32> {
        (0..call.len()).map(|index| if index >= ECHO_DELAY_SAMPLES { call[index - ECHO_DELAY_SAMPLES] * 0.5 } else { 0.0 }).collect()
    }

    fn mic_block(samples: &[f32], at: i64) -> Block {
        Block { source: Source::Mic, samples: samples.to_vec(), at }
    }

    #[test]
    fn a_microphone_block_comes_out_two_blocks_later_with_its_own_time() {
        let mut canceller = EchoCanceller::new();
        let silence = vec![0.0; BLOCK_SAMPLES];
        assert!(canceller.clean(mic_block(&silence, 100)).is_none());
        assert!(canceller.clean(mic_block(&silence, 200)).is_none());
        let released = canceller.clean(mic_block(&silence, 300)).unwrap();
        assert_eq!(released.at, 100);
        assert_eq!(released.samples.len(), BLOCK_SAMPLES);
    }

    #[test]
    fn without_call_audio_the_microphone_passes_untouched() {
        let mut canceller = EchoCanceller::new();
        let voice = noise(4 * BLOCK_SAMPLES, 7, 0.1);
        let mut released = Vec::new();
        for (index, chunk) in voice.chunks(BLOCK_SAMPLES).enumerate() {
            released.extend(canceller.clean(mic_block(chunk, index as i64 * 100)));
        }
        released.extend(canceller.flush());
        let samples: Vec<f32> = released.into_iter().flat_map(|block| block.samples).collect();
        assert_eq!(samples, voice);
    }

    #[test]
    fn flush_returns_the_held_blocks_in_order() {
        let mut canceller = EchoCanceller::new();
        let silence = vec![0.0; BLOCK_SAMPLES];
        canceller.clean(mic_block(&silence, 100));
        canceller.clean(mic_block(&silence, 200));
        let times: Vec<i64> = canceller.flush().iter().map(|block| block.at).collect();
        assert_eq!(times, vec![100, 200]);
        assert!(canceller.flush().is_empty());
    }

    #[test]
    fn call_audio_without_microphone_does_not_pile_up() {
        let mut canceller = EchoCanceller::new();
        let call = noise(BLOCK_SAMPLES, 3, 0.1);
        for _ in 0..600 {
            canceller.hear_call(&call);
        }
        assert!(canceller.reference.len() <= REFERENCE_KEPT);
    }

    #[test]
    fn the_call_echo_fades_and_the_voice_after_it_stays() {
        let echo_blocks = 100;
        let voice_blocks = 30;
        let call = noise(echo_blocks * BLOCK_SAMPLES, 11, 0.2);
        let mut mic = echo_of(&call);
        mic.extend(noise(voice_blocks * BLOCK_SAMPLES, 29, 0.05));
        let mut canceller = EchoCanceller::new();
        let mut released = Vec::new();
        for (index, chunk) in mic.chunks(BLOCK_SAMPLES).enumerate() {
            if index < echo_blocks {
                canceller.hear_call(&call[index * BLOCK_SAMPLES..(index + 1) * BLOCK_SAMPLES]);
            }
            released.extend(canceller.clean(mic_block(chunk, index as i64 * 100)));
        }
        released.extend(canceller.flush());
        let clean: Vec<f32> = released.into_iter().flat_map(|block| block.samples).collect();
        assert_eq!(clean.len(), mic.len());
        let settled = (echo_blocks - 30) * BLOCK_SAMPLES..echo_blocks * BLOCK_SAMPLES;
        let echo_left = rms(&clean[settled.clone()]) / rms(&mic[settled]);
        assert!(echo_left < 0.25, "echo kept {echo_left:.3} of its level");
        let voice = (echo_blocks + 5) * BLOCK_SAMPLES..mic.len();
        let voice_kept = rms(&clean[voice.clone()]) / rms(&mic[voice]);
        assert!(voice_kept > 0.8, "voice kept {voice_kept:.3} of its level");
    }
}
