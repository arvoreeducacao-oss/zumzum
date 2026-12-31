use super::LiveFeed;
use crate::audio::microphone::{self, MicHandle, Microphone, Sink};
use crate::audio::{rms, SAMPLE_RATE};
use anyhow::Result;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const MAX_SAMPLES: usize = (super::MAX_RECORDING_MS as usize / 1000 + 5) * SAMPLE_RATE as usize;
const LEAD_IN_SAMPLES: usize = SAMPLE_RATE as usize * 300 / 1000;

struct Buffer {
    recording: bool,
    samples: Vec<f32>,
    feed: Option<LiveFeed>,
}

impl Buffer {
    fn keep(&mut self, block: &[f32]) {
        if self.recording {
            if self.samples.len() < MAX_SAMPLES {
                self.samples.extend_from_slice(block);
            }
            if let Some(feed) = &self.feed {
                feed.push(block);
            }
            return;
        }
        self.samples.extend_from_slice(block);
        let excess = self.samples.len().saturating_sub(LEAD_IN_SAMPLES);
        self.samples.drain(..excess);
    }
}

pub struct Capture {
    stop: Arc<AtomicBool>,
    buffer: Arc<Mutex<Buffer>>,
    _microphone: MicHandle,
}

impl Capture {
    pub fn start(wanted: Option<Microphone>, on_level: impl Fn(f32) + Send + Sync + 'static) -> Result<Self> {
        let stop = Arc::new(AtomicBool::new(false));
        let buffer = Arc::new(Mutex::new(Buffer { recording: true, samples: Vec::with_capacity(SAMPLE_RATE as usize * 20), feed: None }));
        let kept = buffer.clone();
        let stopped = stop.clone();
        let sink: Sink = Arc::new(move |block: Vec<f32>| {
            if stopped.load(Ordering::Relaxed) {
                return;
            }
            let Ok(mut buffer) = kept.lock() else { return };
            if buffer.recording {
                on_level(rms(&block));
            }
            buffer.keep(&block);
        });
        let microphone = microphone::start(wanted, sink, Box::new(|_| {}), stop.clone())?;
        Ok(Self { stop, buffer, _microphone: microphone })
    }

    pub fn stream_to(&self, feed: LiveFeed) {
        if let Ok(mut buffer) = self.buffer.lock() {
            if !buffer.samples.is_empty() {
                feed.push(&buffer.samples);
            }
            buffer.feed = Some(feed);
        }
    }

    pub fn resume(&self) {
        if let Ok(mut buffer) = self.buffer.lock() {
            buffer.recording = true;
            buffer.feed = None;
        }
    }

    pub fn take(&self) -> Vec<f32> {
        self.buffer
            .lock()
            .map(|mut buffer| {
                buffer.recording = false;
                buffer.feed = None;
                std::mem::take(&mut buffer.samples)
            })
            .unwrap_or_default()
    }

    pub fn finish(self) -> Vec<f32> {
        self.stop.store(true, Ordering::Relaxed);
        self.take()
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn between_dictations_only_the_last_moment_is_kept_for_the_next_one() {
        let mut buffer = Buffer { recording: false, samples: Vec::new(), feed: None };
        buffer.keep(&vec![0.1; LEAD_IN_SAMPLES * 3]);
        buffer.keep(&[0.5; 10]);
        assert_eq!(buffer.samples.len(), LEAD_IN_SAMPLES);
        assert_eq!(buffer.samples.last(), Some(&0.5));
        buffer.recording = true;
        buffer.keep(&vec![0.2; LEAD_IN_SAMPLES * 3]);
        assert_eq!(buffer.samples.len(), LEAD_IN_SAMPLES * 4);
    }
}
