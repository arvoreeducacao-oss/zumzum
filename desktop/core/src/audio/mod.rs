use anyhow::{anyhow, Result};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::mpsc;

pub const SAMPLE_RATE: u32 = 16_000;
pub const BLOCK_SAMPLES: usize = 1600;
pub(crate) const SILENCE_RMS: f32 = 0.006;
const SPEECH_PEAK: f32 = 0.015;
const SILENCE_CLOSES_MS: i64 = 800;
const MIN_SEGMENT_MS: i64 = 1200;
const MAX_SEGMENT_MS: i64 = 20_000;
const LEADING_SILENCE_KEEP_MS: i64 = 300;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Mic,
    System,
}

impl Source {
    pub fn speaker(self) -> &'static str {
        match self {
            Source::Mic => "Você",
            Source::System => "Chamada",
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Source::Mic => "mic",
            Source::System => "sys",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChunkKind {
    Mic,
    Tab,
}

impl ChunkKind {
    pub fn key(self) -> &'static str {
        match self {
            ChunkKind::Mic => "mic",
            ChunkKind::Tab => "tab",
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        match key {
            "mic" => Some(ChunkKind::Mic),
            "tab" => Some(ChunkKind::Tab),
            _ => None,
        }
    }

    pub fn of(source: Source) -> Self {
        match source {
            Source::Mic => ChunkKind::Mic,
            Source::System => ChunkKind::Tab,
        }
    }

    pub fn source(self) -> Source {
        match self {
            ChunkKind::Mic => Source::Mic,
            ChunkKind::Tab => Source::System,
        }
    }
}

fn wav_spec() -> hound::WavSpec {
    hound::WavSpec { channels: 1, sample_rate: SAMPLE_RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int }
}

pub fn wav_bytes(pcm: &[f32]) -> Result<Vec<u8>> {
    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut writer = hound::WavWriter::new(&mut cursor, wav_spec())?;
        for sample in pcm {
            writer.write_sample((sample.clamp(-1.0, 1.0) * 32767.0) as i16)?;
        }
        writer.finalize()?;
    }
    Ok(cursor.into_inner())
}

struct WavSource {
    reader: hound::WavReader<std::io::BufReader<std::fs::File>>,
    buffer: Vec<i32>,
}

impl flacenc::source::Source for WavSource {
    fn channels(&self) -> usize {
        1
    }

    fn bits_per_sample(&self) -> usize {
        16
    }

    fn sample_rate(&self) -> usize {
        SAMPLE_RATE as usize
    }

    fn read_samples<F: flacenc::source::Fill>(&mut self, block_size: usize, dest: &mut F) -> std::result::Result<usize, flacenc::error::SourceError> {
        self.buffer.clear();
        for sample in self.reader.samples::<i16>().take(block_size) {
            self.buffer.push(sample.map_err(flacenc::error::SourceError::from_io_error)? as i32);
        }
        dest.fill_interleaved(&self.buffer)?;
        Ok(self.buffer.len())
    }
}

pub fn flac_bytes(wav: &std::path::Path) -> Result<Vec<u8>> {
    let reader = open_call_wav(wav)?;
    encode_flac(WavSource { reader, buffer: Vec::with_capacity(4096) })
}

pub fn flac_from_pcm(pcm: &[f32]) -> Result<Vec<u8>> {
    let samples: Vec<i32> = pcm.iter().map(|sample| (sample.clamp(-1.0, 1.0) * 32767.0) as i32).collect();
    encode_flac(flacenc::source::MemSource::from_samples(&samples, 1, 16, SAMPLE_RATE as usize))
}

fn encode_flac(source: impl flacenc::source::Source) -> Result<Vec<u8>> {
    use flacenc::component::BitRepr;
    use flacenc::error::Verify;
    let config = flacenc::config::Encoder::default().into_verified().map_err(|(_, error)| anyhow!("{error:?}"))?;
    let block_size = config.block_size;
    let stream = flacenc::encode_with_fixed_block_size(&config, source, block_size).map_err(|error| anyhow!("{error}"))?;
    let mut sink = flacenc::bitsink::ByteSink::new();
    stream.write(&mut sink).map_err(|error| anyhow!("{error:?}"))?;
    Ok(sink.as_slice().to_vec())
}

pub const FLAC_LONGEST_MS: u64 = 97 * 60 * 1000;
pub const FLAC_MIME: &str = "audio/flac";
pub const OPUS_MIME: &str = "audio/ogg; codecs=opus";
const OPUS_FRAME_SAMPLES: usize = 320;
const OPUS_GRANULE_PER_SAMPLE: u64 = 48_000 / SAMPLE_RATE as u64;
const OPUS_MAX_BITRATE: i32 = 32_000;
const OPUS_MIN_BITRATE: i32 = 12_000;
const OPUS_MAX_PACKET: usize = 4000;
const OPUS_STREAM_SERIAL: u32 = 0x4156_4549;
const OPUS_SIZE_MARGIN: f64 = 0.9;

pub struct CallFile {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
}

fn open_call_wav(wav: &std::path::Path) -> Result<hound::WavReader<std::io::BufReader<std::fs::File>>> {
    let reader = hound::WavReader::open(wav)?;
    let spec = reader.spec();
    if spec.channels != 1 || spec.sample_rate != SAMPLE_RATE || spec.bits_per_sample != 16 {
        return Err(anyhow!("formato de áudio inesperado"));
    }
    Ok(reader)
}

pub fn call_audio_file(wav: &std::path::Path, max_bytes: u64) -> Result<CallFile> {
    let duration_ms = open_call_wav(wav)?.len() as u64 * 1000 / SAMPLE_RATE as u64;
    if duration_ms <= FLAC_LONGEST_MS {
        let flac = flac_bytes(wav)?;
        if flac.len() as u64 <= max_bytes {
            return Ok(CallFile { bytes: flac, mime: FLAC_MIME });
        }
    }
    Ok(CallFile { bytes: opus_bytes(wav, opus_bitrate(duration_ms, max_bytes))?, mime: OPUS_MIME })
}

pub fn opus_bitrate(duration_ms: u64, max_bytes: u64) -> i32 {
    let seconds = duration_ms.max(1000) as f64 / 1000.0;
    let fitting = max_bytes as f64 * 8.0 * OPUS_SIZE_MARGIN / seconds;
    (fitting as i32).clamp(OPUS_MIN_BITRATE, OPUS_MAX_BITRATE)
}

fn opus_head(pre_skip: u16, channels: u8) -> Vec<u8> {
    let mut head = b"OpusHead".to_vec();
    head.extend_from_slice(&[1, channels]);
    head.extend_from_slice(&pre_skip.to_le_bytes());
    head.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    head.extend_from_slice(&0i16.to_le_bytes());
    head.push(0);
    head
}

fn opus_tags() -> Vec<u8> {
    let vendor = b"aveia";
    let mut tags = b"OpusTags".to_vec();
    tags.extend_from_slice(&(vendor.len() as u32).to_le_bytes());
    tags.extend_from_slice(vendor);
    tags.extend_from_slice(&0u32.to_le_bytes());
    tags
}

pub fn opus_bytes(wav: &std::path::Path, bitrate: i32) -> Result<Vec<u8>> {
    use ogg::writing::PacketWriteEndInfo;
    let mut reader = open_call_wav(wav)?;
    let total = reader.len() as u64;
    let mut encoder = opus::Encoder::new(SAMPLE_RATE, opus::Channels::Mono, opus::Application::Voip)?;
    encoder.set_bitrate(opus::Bitrate::Bits(bitrate))?;
    encoder.set_vbr_constraint(true)?;
    encoder.set_signal(opus::Signal::Voice)?;
    let lookahead = encoder.get_lookahead()?.max(0) as u64;
    let pre_skip = lookahead * OPUS_GRANULE_PER_SAMPLE;
    let frames = (total + lookahead).div_ceil(OPUS_FRAME_SAMPLES as u64);
    let mut writer = ogg::PacketWriter::new(Vec::new());
    writer.write_packet(opus_head(pre_skip as u16, 1), OPUS_STREAM_SERIAL, PacketWriteEndInfo::EndPage, 0)?;
    writer.write_packet(opus_tags(), OPUS_STREAM_SERIAL, PacketWriteEndInfo::EndPage, 0)?;
    let mut samples = reader.samples::<i16>();
    let mut frame = vec![0i16; OPUS_FRAME_SAMPLES];
    let mut packet = vec![0u8; OPUS_MAX_PACKET];
    for index in 0..frames {
        for slot in frame.iter_mut() {
            *slot = samples.next().transpose()?.unwrap_or(0);
        }
        let size = encoder.encode(&frame, &mut packet)?;
        let last = index + 1 == frames;
        let (end, granule) = if last {
            (PacketWriteEndInfo::EndStream, pre_skip + total * OPUS_GRANULE_PER_SAMPLE)
        } else {
            (PacketWriteEndInfo::NormalPacket, (index + 1) * OPUS_FRAME_SAMPLES as u64 * OPUS_GRANULE_PER_SAMPLE)
        };
        writer.write_packet(packet[..size].to_vec(), OPUS_STREAM_SERIAL, end, granule)?;
    }
    Ok(writer.into_inner())
}

pub const MEETING_OPUS_MIME: &str = "audio/ogg";
const MEETING_OPUS_MIN_BITRATE: i32 = 16_000;
const MEETING_OPUS_MAX_BITRATE: i32 = 48_000;

struct Track {
    samples: hound::WavIntoSamples<std::io::BufReader<std::fs::File>, i16>,
    starts_at: u64,
    ends_at: u64,
}

impl Track {
    fn open(wav: &std::path::Path, at: i64, first_at: i64) -> Result<Self> {
        let reader = open_call_wav(wav)?;
        let starts_at = ((at - first_at).max(0) as u64) * SAMPLE_RATE as u64 / 1000;
        let ends_at = starts_at + reader.len() as u64;
        Ok(Self { samples: reader.into_samples(), starts_at, ends_at })
    }

    fn sample(&mut self, position: u64) -> Result<i16> {
        if position < self.starts_at || position >= self.ends_at {
            return Ok(0);
        }
        Ok(self.samples.next().transpose()?.unwrap_or(0))
    }
}

pub fn meeting_opus(mic: Option<(&std::path::Path, i64)>, call: Option<(&std::path::Path, i64)>, max_bytes: u64) -> Result<Vec<u8>> {
    use ogg::writing::PacketWriteEndInfo;
    let Some(first_at) = [mic, call].iter().flatten().map(|(_, at)| *at).min() else {
        return Err(anyhow!("no audio to join"));
    };
    let mut left = mic.map(|(path, at)| Track::open(path, at, first_at)).transpose()?;
    let mut right = call.map(|(path, at)| Track::open(path, at, first_at)).transpose()?;
    let total = [left.as_ref(), right.as_ref()].iter().flatten().map(|track| track.ends_at).max().unwrap_or(0);
    if total == 0 {
        return Err(anyhow!("no audio to join"));
    }
    let seconds = (total as f64 / SAMPLE_RATE as f64).max(1.0);
    let bitrate = ((max_bytes as f64 * 8.0 * OPUS_SIZE_MARGIN / seconds) as i32).clamp(MEETING_OPUS_MIN_BITRATE, MEETING_OPUS_MAX_BITRATE);
    let mut encoder = opus::Encoder::new(SAMPLE_RATE, opus::Channels::Stereo, opus::Application::Voip)?;
    encoder.set_bitrate(opus::Bitrate::Bits(bitrate))?;
    encoder.set_vbr_constraint(true)?;
    encoder.set_signal(opus::Signal::Voice)?;
    let lookahead = encoder.get_lookahead()?.max(0) as u64;
    let pre_skip = lookahead * OPUS_GRANULE_PER_SAMPLE;
    let frames = (total + lookahead).div_ceil(OPUS_FRAME_SAMPLES as u64);
    let mut writer = ogg::PacketWriter::new(Vec::new());
    writer.write_packet(opus_head(pre_skip as u16, 2), OPUS_STREAM_SERIAL, PacketWriteEndInfo::EndPage, 0)?;
    writer.write_packet(opus_tags(), OPUS_STREAM_SERIAL, PacketWriteEndInfo::EndPage, 0)?;
    let mut frame = vec![0i16; OPUS_FRAME_SAMPLES * 2];
    let mut packet = vec![0u8; OPUS_MAX_PACKET];
    let mut position = 0u64;
    for index in 0..frames {
        for pair in frame.as_chunks_mut::<2>().0 {
            pair[0] = match left.as_mut() {
                Some(track) => track.sample(position)?,
                None => 0,
            };
            pair[1] = match right.as_mut() {
                Some(track) => track.sample(position)?,
                None => 0,
            };
            position += 1;
        }
        let size = encoder.encode(&frame, &mut packet)?;
        let last = index + 1 == frames;
        let (end, granule) = if last {
            (PacketWriteEndInfo::EndStream, pre_skip + total * OPUS_GRANULE_PER_SAMPLE)
        } else {
            (PacketWriteEndInfo::NormalPacket, (index + 1) * OPUS_FRAME_SAMPLES as u64 * OPUS_GRANULE_PER_SAMPLE)
        };
        writer.write_packet(packet[..size].to_vec(), OPUS_STREAM_SERIAL, end, granule)?;
    }
    let bytes = writer.into_inner();
    if bytes.len() as u64 > max_bytes {
        return Err(anyhow!("the joined audio is too large"));
    }
    Ok(bytes)
}

pub fn duration_ms(pcm: &[f32]) -> i64 {
    (pcm.len() as i64) * 1000 / SAMPLE_RATE as i64
}

pub fn store_segment(folder: &std::path::Path, segment: &Segment) -> Result<std::path::PathBuf> {
    std::fs::create_dir_all(folder)?;
    let path = folder.join(format!("{}-{}.wav", ChunkKind::of(segment.source).key(), segment.started_at));
    let temporary = path.with_extension("wav.tmp");
    std::fs::write(&temporary, wav_bytes(&segment.pcm)?)?;
    std::fs::rename(&temporary, &path)?;
    Ok(path)
}

pub struct Block {
    pub source: Source,
    pub samples: Vec<f32>,
    pub at: i64,
}

pub struct Segment {
    pub source: Source,
    pub pcm: Vec<f32>,
    pub started_at: i64,
}

const CALL_AUDIO_GAP_MS: i64 = 500;
const WHOLE_AUDIO_FLUSH_SAMPLES: u64 = SAMPLE_RATE as u64 * 5;

pub struct WholeAudio {
    writer: hound::WavWriter<std::io::BufWriter<std::fs::File>>,
    path: std::path::PathBuf,
    started_at: Option<i64>,
    samples: u64,
    flushed: u64,
}

pub fn whole_audio_path(session: &str, kind: ChunkKind) -> Result<std::path::PathBuf> {
    let name = match kind {
        ChunkKind::Tab => format!("{session}.wav"),
        ChunkKind::Mic => format!("{session}-mic.wav"),
    };
    Ok(crate::settings::data_dir()?.join("recordings").join(name))
}

impl WholeAudio {
    pub fn create(session: &str, kind: ChunkKind) -> Result<Self> {
        Self::create_at(whole_audio_path(session, kind)?)
    }

    pub fn create_at(path: std::path::PathBuf) -> Result<Self> {
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        Ok(Self { writer: hound::WavWriter::create(&path, wav_spec())?, path, started_at: None, samples: 0, flushed: 0 })
    }

    pub fn push(&mut self, samples: &[f32], at: i64) {
        let started_at = *self.started_at.get_or_insert(at);
        let written_ms = (self.samples * 1000 / SAMPLE_RATE as u64) as i64;
        let gap_ms = at - started_at - written_ms;
        if gap_ms > CALL_AUDIO_GAP_MS {
            for _ in 0..(gap_ms as u64 * SAMPLE_RATE as u64 / 1000) {
                let _ = self.writer.write_sample(0i16);
            }
            self.samples += gap_ms as u64 * SAMPLE_RATE as u64 / 1000;
        }
        for sample in samples {
            let _ = self.writer.write_sample((sample.clamp(-1.0, 1.0) * 32767.0) as i16);
        }
        self.samples += samples.len() as u64;
        if self.samples - self.flushed >= WHOLE_AUDIO_FLUSH_SAMPLES && self.writer.flush().is_ok() {
            self.flushed = self.samples;
        }
    }

    pub fn finish(self) -> Option<(std::path::PathBuf, i64)> {
        let started_at = self.started_at?;
        self.writer.finalize().ok()?;
        Some((self.path, started_at))
    }
}

pub fn voiced_frames(path: &std::path::Path, frame_ms: i64) -> Result<Vec<bool>> {
    let mut reader = open_call_wav(path)?;
    let size = (SAMPLE_RATE as i64 * frame_ms / 1000) as usize;
    let mut frame = Vec::with_capacity(size);
    let mut voiced = Vec::new();
    for sample in reader.samples::<i16>() {
        frame.push(sample? as f32 / 32768.0);
        if frame.len() == size {
            voiced.push(rms(&frame) >= SILENCE_RMS);
            frame.clear();
        }
    }
    Ok(voiced)
}

pub fn length_ms(path: &std::path::Path) -> Result<i64> {
    Ok(open_call_wav(path)?.duration() as i64 * 1000 / SAMPLE_RATE as i64)
}

pub fn cut_wav(path: &std::path::Path, from_ms: i64, to_ms: i64) -> Result<Vec<u8>> {
    let mut reader = open_call_wav(path)?;
    let sample_at = |ms: i64| (ms.max(0) as u64 * SAMPLE_RATE as u64 / 1000).min(reader.duration() as u64) as u32;
    let (from, to) = (sample_at(from_ms), sample_at(to_ms));
    reader.seek(from)?;
    let pcm: Vec<f32> = reader.samples::<i16>().take(to.saturating_sub(from) as usize).map(|sample| sample.map(|value| value as f32 / 32767.0)).collect::<std::result::Result<_, _>>()?;
    wav_bytes(&pcm)
}

pub fn repair_wav(path: &std::path::Path) -> Result<()> {
    use std::io::{Read, Seek, SeekFrom, Write};
    let mut file = std::fs::OpenOptions::new().read(true).write(true).open(path)?;
    let length = file.metadata()?.len();
    let mut header = [0u8; 12];
    file.read_exact(&mut header)?;
    if &header[..4] != b"RIFF" || &header[8..12] != b"WAVE" {
        anyhow::bail!("o áudio guardado não é um WAV");
    }
    let mut at = 12u64;
    while at + 8 <= length {
        file.seek(SeekFrom::Start(at))?;
        let mut chunk = [0u8; 8];
        file.read_exact(&mut chunk)?;
        let size = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]) as u64;
        if &chunk[..4] == b"data" {
            let data = (length - at - 8) & !1;
            if data != size {
                file.seek(SeekFrom::Start(at + 4))?;
                file.write_all(&(data as u32).to_le_bytes())?;
                file.seek(SeekFrom::Start(4))?;
                file.write_all(&((at + data) as u32).to_le_bytes())?;
            }
            return Ok(());
        }
        at += 8 + size + (size & 1);
    }
    anyhow::bail!("o áudio guardado não tem a parte de dados")
}

pub struct Chunker {
    source: Source,
    buffer: Vec<f32>,
    started_at: i64,
    last_speech_ms: i64,
    heard_speech: bool,
    peak: f32,
}

impl Chunker {
    pub fn new(source: Source) -> Self {
        Self { source, buffer: Vec::new(), started_at: 0, last_speech_ms: 0, heard_speech: false, peak: 0.0 }
    }

    fn elapsed_ms(&self) -> i64 {
        (self.buffer.len() as i64) * 1000 / SAMPLE_RATE as i64
    }

    pub fn push(&mut self, samples: &[f32], at: i64) -> Option<Segment> {
        let rms = rms(samples);
        let peak = samples.iter().fold(0.0f32, |acc, value| acc.max(value.abs()));
        let loud = rms > SILENCE_RMS || peak > SPEECH_PEAK;
        if self.buffer.is_empty() {
            if !loud {
                return None;
            }
            self.started_at = at;
            self.heard_speech = false;
            self.peak = 0.0;
            self.last_speech_ms = 0;
        }
        self.buffer.extend_from_slice(samples);
        self.peak = self.peak.max(peak);
        let elapsed = self.elapsed_ms();
        if loud {
            self.heard_speech = true;
            self.last_speech_ms = elapsed;
        }
        let quiet_for = elapsed - self.last_speech_ms;
        let closes = (self.heard_speech && quiet_for >= SILENCE_CLOSES_MS && elapsed >= MIN_SEGMENT_MS) || elapsed >= MAX_SEGMENT_MS;
        if !closes {
            if !self.heard_speech && elapsed > LEADING_SILENCE_KEEP_MS + SILENCE_CLOSES_MS {
                self.buffer.clear();
            }
            return None;
        }
        self.take()
    }

    pub fn take(&mut self) -> Option<Segment> {
        if self.buffer.is_empty() {
            return None;
        }
        let pcm = std::mem::take(&mut self.buffer);
        let heard = self.heard_speech && self.peak > SPEECH_PEAK;
        let duration_ms = (pcm.len() as i64) * 1000 / SAMPLE_RATE as i64;
        let started_at = self.started_at;
        self.heard_speech = false;
        self.peak = 0.0;
        if !heard || duration_ms < 600 {
            return None;
        }
        Some(Segment { source: self.source, pcm, started_at })
    }
}

pub fn is_sound_level(rms: f32) -> bool {
    rms > SILENCE_RMS
}

pub(crate) fn downmix(data: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return data.to_vec();
    }
    data.chunks(channels).map(|frame| frame.iter().sum::<f32>() / channels as f32).collect()
}

pub fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|value| value * value).sum::<f32>() / samples.len() as f32).sqrt()
}

pub(crate) struct Resampler {
    step: f64,
    position: f64,
    last: f32,
}

impl Resampler {
    pub(crate) fn new(from: u32, to: u32) -> Self {
        Self { step: from as f64 / to as f64, position: 0.0, last: 0.0 }
    }

    pub(crate) fn process(&mut self, input: &[f32]) -> Vec<f32> {
        if self.step == 1.0 || input.is_empty() {
            return input.to_vec();
        }
        let length = input.len() as f64;
        let mut out = Vec::with_capacity((length / self.step) as usize + 1);
        while self.position < length - 1.0 {
            let left_index = self.position.floor();
            let weight = (self.position - left_index) as f32;
            let left = if left_index < 0.0 { self.last } else { input[left_index as usize] };
            let right = input[(left_index + 1.0) as usize];
            out.push(left * (1.0 - weight) + right * weight);
            self.position += self.step;
        }
        self.position -= length;
        self.last = input[input.len() - 1];
        out
    }
}

pub fn start_mic(tx: mpsc::Sender<Block>, wanted: Option<microphone::Microphone>, notify: microphone::Notify, stop: Arc<AtomicBool>) -> Result<microphone::MicHandle> {
    let inside = stop.clone();
    let sink: microphone::Sink = Arc::new(move |samples: Vec<f32>| {
        if inside.load(Ordering::Relaxed) {
            return;
        }
        let _ = tx.try_send(Block { source: Source::Mic, samples, at: crate::api::now_millis() });
    });
    microphone::start(wanted, sink, notify, stop)
}

pub mod echo;
pub mod microphone;
pub mod permission;
pub mod system;

static DEVICE_CALLS: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn with_devices<T>(work: impl FnOnce() -> T) -> T {
    let _turn = DEVICE_CALLS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    work()
}

pub fn device_label(device: &cpal::Device) -> Option<String> {
    use cpal::traits::DeviceTrait;
    device.description().ok().map(|description| description.name().to_string())
}

pub fn warm_up() {
    use cpal::traits::HostTrait;
    with_devices(|| {
        let host = cpal::default_host();
        let _ = host.default_input_device();
        let _ = host.default_output_device();
    });
}

pub use system::start_system;

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) fn pcm16_to_f32(bytes: &[u8]) -> Vec<f32> {
    bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| i16::from_le_bytes(*pair) as f32 / 32768.0)
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_cut_of_the_kept_audio_has_only_the_asked_time() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("call.wav");
        let second = SAMPLE_RATE as usize;
        let pcm: Vec<f32> = [vec![0.0; second], vec![0.5; second], vec![0.0; second]].concat();
        std::fs::write(&path, wav_bytes(&pcm).unwrap()).unwrap();
        let voiced = voiced_frames(&path, 100).unwrap();
        assert_eq!((voiced.len(), voiced.iter().filter(|heard| **heard).count()), (30, 10));
        let cut = folder.path().join("cut.wav");
        std::fs::write(&cut, cut_wav(&path, 1_000, 2_000).unwrap()).unwrap();
        assert_eq!(voiced_frames(&cut, 100).unwrap(), vec![true; 10]);
        assert_eq!((length_ms(&path).unwrap(), length_ms(&cut).unwrap()), (3_000, 1_000));
        std::fs::write(&cut, cut_wav(&path, -500, 9_000).unwrap()).unwrap();
        assert_eq!(voiced_frames(&cut, 100).unwrap().len(), 30);
    }

    #[test]
    fn device_calls_never_overlap() {
        let inside = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let overlapped = std::sync::Arc::new(AtomicBool::new(false));
        let workers: Vec<_> = (0..8)
            .map(|_| {
                let inside = inside.clone();
                let overlapped = overlapped.clone();
                std::thread::spawn(move || {
                    for _ in 0..50 {
                        with_devices(|| {
                            if inside.fetch_add(1, Ordering::SeqCst) != 0 {
                                overlapped.store(true, Ordering::SeqCst);
                            }
                            std::thread::yield_now();
                            inside.fetch_sub(1, Ordering::SeqCst);
                        });
                    }
                })
            })
            .collect();
        for worker in workers {
            worker.join().unwrap();
        }
        assert!(!overlapped.load(Ordering::SeqCst));
    }

    use super::*;

    fn tone(samples: usize, amplitude: f32) -> Vec<f32> {
        (0..samples).map(|index| amplitude * ((index as f32) * 0.3).sin()).collect()
    }

    #[test]
    fn a_segment_closes_after_speech_followed_by_silence() {
        let mut chunker = Chunker::new(Source::Mic);
        let mut out = None;
        let mut at = 1_000;
        for _ in 0..15 {
            out = chunker.push(&tone(BLOCK_SAMPLES, 0.3), at);
            at += 100;
        }
        assert!(out.is_none(), "still speaking");
        for _ in 0..10 {
            if out.is_none() {
                out = chunker.push(&vec![0.0; BLOCK_SAMPLES], at);
            }
            at += 100;
        }
        let segment = out.expect("silence after speech closes the segment");
        assert_eq!(segment.started_at, 1_000);
        assert!(segment.pcm.len() >= 15 * BLOCK_SAMPLES);
    }

    #[test]
    fn silence_alone_never_becomes_a_segment() {
        let mut chunker = Chunker::new(Source::System);
        for step in 0..40 {
            assert!(chunker.push(&vec![0.0; BLOCK_SAMPLES], step * 100).is_none());
        }
        assert!(chunker.take().is_none());
    }

    #[test]
    fn a_long_speech_is_cut_at_twenty_seconds() {
        let mut chunker = Chunker::new(Source::Mic);
        let mut cuts = 0;
        for step in 0..450 {
            if chunker.push(&tone(BLOCK_SAMPLES, 0.3), step * 100).is_some() {
                cuts += 1;
            }
        }
        assert_eq!(cuts, 2);
    }

    #[test]
    fn a_stored_segment_is_a_wav_file_named_by_source_and_instant() {
        let folder = tempfile::tempdir().unwrap();
        let segment = Segment { source: Source::System, pcm: tone(16_000, 0.3), started_at: 42 };
        let path = store_segment(folder.path(), &segment).unwrap();
        assert_eq!(path.file_name().unwrap(), "tab-42.wav");
        let reader = hound::WavReader::open(&path).unwrap();
        assert_eq!(reader.spec().sample_rate, SAMPLE_RATE);
        assert_eq!(reader.len(), 16_000);
        assert_eq!(duration_ms(&segment.pcm), 1_000);
        assert_eq!(ChunkKind::from_key(ChunkKind::of(Source::Mic).key()), Some(ChunkKind::Mic));
    }

    #[test]
    fn the_whole_recording_keeps_its_timeline_across_a_pause() {
        let folder = tempfile::tempdir().unwrap();
        let mut whole = WholeAudio::create_at(folder.path().join("sessao-mic.wav")).unwrap();
        whole.push(&tone(BLOCK_SAMPLES, 0.3), 1_000);
        whole.push(&tone(BLOCK_SAMPLES, 0.3), 1_100);
        whole.push(&tone(BLOCK_SAMPLES, 0.3), 3_200);
        let (path, started_at) = whole.finish().unwrap();
        assert_eq!(started_at, 1_000);
        assert_eq!(hound::WavReader::open(&path).unwrap().len() as usize, 3 * BLOCK_SAMPLES + 2 * SAMPLE_RATE as usize);
    }

    #[test]
    fn audio_cut_off_by_a_crash_is_readable_up_to_the_last_flush() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("sessao-mic.wav");
        let mut whole = WholeAudio::create_at(path.clone()).unwrap();
        for index in 0..60 {
            whole.push(&tone(BLOCK_SAMPLES, 0.3), 1_000 + index * 100);
        }
        std::mem::forget(whole);
        let flushed = hound::WavReader::open(&path).unwrap().len() as u64;
        assert!(flushed >= WHOLE_AUDIO_FLUSH_SAMPLES);
        let mut bytes = std::fs::read(&path).unwrap();
        bytes[40..44].copy_from_slice(&0u32.to_le_bytes());
        bytes.extend(std::iter::repeat_n(0u8, 3_200));
        std::fs::write(&path, &bytes).unwrap();
        repair_wav(&path).unwrap();
        assert_eq!(hound::WavReader::open(&path).unwrap().len() as u64, (bytes.len() as u64 - 44) / 2);
    }

    #[test]
    fn the_call_audio_becomes_a_smaller_flac_with_the_same_samples() {
        let folder = tempfile::tempdir().unwrap();
        let wav = folder.path().join("call.wav");
        let pcm: Vec<f32> = (0..48_000).map(|index| 0.2 * ((index as f32) * 0.05).sin() * ((index as f32) * 0.0007).sin()).collect();
        std::fs::write(&wav, wav_bytes(&pcm).unwrap()).unwrap();
        let flac = flac_bytes(&wav).unwrap();
        assert_eq!(&flac[..4], b"fLaC");
        assert!(flac.len() < std::fs::metadata(&wav).unwrap().len() as usize / 2);
        let total = u64::from_be_bytes([0, 0, 0, flac[21] & 0x0f, flac[22], flac[23], flac[24], flac[25]]);
        assert_eq!(total, 48_000);
    }

    fn noise(samples: usize) -> Vec<f32> {
        let mut state: u32 = 0x1234_5678;
        (0..samples)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                (state as f32 / u32::MAX as f32 - 0.5) * 0.6
            })
            .collect()
    }

    fn decoded_samples(ogg_bytes: &[u8]) -> (Vec<Vec<u8>>, u64, usize) {
        let mut reader = ogg::PacketReader::new(std::io::Cursor::new(ogg_bytes.to_vec()));
        let mut packets = Vec::new();
        let mut last_granule = 0;
        while let Some(packet) = reader.read_packet().unwrap() {
            last_granule = packet.absgp_page();
            packets.push(packet.data);
        }
        let mut decoder = opus::Decoder::new(SAMPLE_RATE, opus::Channels::Mono).unwrap();
        let mut output = vec![0i16; 5760];
        let decoded = packets[2..].iter().map(|packet| decoder.decode(packet, &mut output, false).unwrap()).sum();
        (packets, last_granule, decoded)
    }

    #[test]
    fn the_call_audio_becomes_an_ogg_opus_stream_with_the_same_duration() {
        let folder = tempfile::tempdir().unwrap();
        let wav = folder.path().join("call.wav");
        let total = 5 * SAMPLE_RATE as usize + 123;
        std::fs::write(&wav, wav_bytes(&tone(total, 0.3)).unwrap()).unwrap();
        let bytes = opus_bytes(&wav, 32_000).unwrap();
        assert_eq!(&bytes[..4], b"OggS");
        let (packets, last_granule, decoded) = decoded_samples(&bytes);
        assert_eq!(&packets[0][..8], b"OpusHead");
        assert_eq!(&packets[1][..8], b"OpusTags");
        let pre_skip = u16::from_le_bytes([packets[0][10], packets[0][11]]) as u64;
        assert_eq!(last_granule, pre_skip + total as u64 * OPUS_GRANULE_PER_SAMPLE);
        assert!(decoded >= total + (pre_skip / OPUS_GRANULE_PER_SAMPLE) as usize);
    }

    #[test]
    fn a_call_audio_that_fits_as_flac_stays_flac() {
        let folder = tempfile::tempdir().unwrap();
        let wav = folder.path().join("call.wav");
        std::fs::write(&wav, wav_bytes(&tone(3 * SAMPLE_RATE as usize, 0.3)).unwrap()).unwrap();
        let file = call_audio_file(&wav, 96 * 1024 * 1024).unwrap();
        assert_eq!(file.mime, FLAC_MIME);
        assert_eq!(&file.bytes[..4], b"fLaC");
    }

    #[test]
    fn a_call_audio_over_the_ceiling_as_flac_goes_as_opus_and_fits() {
        let folder = tempfile::tempdir().unwrap();
        let wav = folder.path().join("call.wav");
        std::fs::write(&wav, wav_bytes(&noise(10 * SAMPLE_RATE as usize)).unwrap()).unwrap();
        let flac = flac_bytes(&wav).unwrap();
        let ceiling = flac.len() as u64 / 3;
        let file = call_audio_file(&wav, ceiling).unwrap();
        assert_eq!(file.mime, OPUS_MIME);
        assert_eq!(&file.bytes[..4], b"OggS");
        assert!((file.bytes.len() as u64) < ceiling);
    }

    #[test]
    fn eight_hours_of_call_fit_the_ceiling_as_opus() {
        let ceiling = 96 * 1024 * 1024;
        let eight_hours_ms = 8 * 60 * 60 * 1000;
        assert_eq!(opus_bitrate(FLAC_LONGEST_MS * 2, ceiling), OPUS_MAX_BITRATE);
        let bitrate = opus_bitrate(eight_hours_ms, ceiling);
        assert!(bitrate >= 24_000);
        let folder = tempfile::tempdir().unwrap();
        let wav = folder.path().join("call.wav");
        let seconds = 30;
        std::fs::write(&wav, wav_bytes(&noise(seconds * SAMPLE_RATE as usize)).unwrap()).unwrap();
        let bytes = opus_bytes(&wav, bitrate).unwrap().len() as u64;
        assert!(bytes * (eight_hours_ms / 1000) / seconds as u64 <= ceiling);
    }

    #[test]
    fn a_dictation_in_memory_becomes_flac_with_every_sample() {
        let pcm = tone(24_000, 0.2);
        let flac = flac_from_pcm(&pcm).unwrap();
        assert_eq!(&flac[..4], b"fLaC");
        let total = u64::from_be_bytes([0, 0, 0, flac[21] & 0x0f, flac[22], flac[23], flac[24], flac[25]]);
        assert_eq!(total, 24_000);
    }

    #[test]
    fn resampling_keeps_the_duration() {
        let input = tone(48_000, 0.5);
        let output = Resampler::new(48_000, SAMPLE_RATE).process(&input);
        assert_eq!(output.len(), 16_000);
    }

    #[test]
    fn resampling_in_callbacks_keeps_every_sample() {
        for (rate, callback) in [(48_000, 512), (44_100, 512), (48_000, 441), (96_000, 1024)] {
            let input = tone(rate as usize * 10, 0.5);
            let mut resampler = Resampler::new(rate, SAMPLE_RATE);
            let total: usize = input.chunks(callback).map(|piece| resampler.process(piece).len()).sum();
            assert!(total.abs_diff(SAMPLE_RATE as usize * 10) <= 1, "{rate} Hz in callbacks of {callback}: {total}");
        }
    }

    #[test]
    fn resampling_in_callbacks_matches_a_single_pass() {
        let input = tone(48_000, 0.5);
        let whole = Resampler::new(44_100, SAMPLE_RATE).process(&input);
        let mut resampler = Resampler::new(44_100, SAMPLE_RATE);
        let pieces: Vec<f32> = input.chunks(512).flat_map(|piece| resampler.process(piece)).collect();
        assert_eq!(whole.len(), pieces.len());
        assert!(whole.iter().zip(&pieces).all(|(left, right)| (left - right).abs() < 1e-5));
    }
}
