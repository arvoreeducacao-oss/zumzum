use super::{downmix, Resampler, BLOCK_SAMPLES, SAMPLE_RATE};
use anyhow::{anyhow, Context, Result};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

const PRESENCE_CHECK_INTERVAL: Duration = Duration::from_secs(2);
const LOOP_TICK: Duration = Duration::from_millis(100);

#[derive(Clone, Copy)]
struct Patience {
    tick: Duration,
    presence: Duration,
    stalled: Duration,
    between_tries: Duration,
    opening: Duration,
}

impl Default for Patience {
    fn default() -> Self {
        Self { tick: LOOP_TICK, presence: PRESENCE_CHECK_INTERVAL, stalled: Duration::from_secs(10), between_tries: Duration::from_secs(5), opening: Duration::from_secs(4) }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Microphone {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Microphones {
    pub default_label: Option<String>,
    pub devices: Vec<Microphone>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pick {
    Default,
    Chosen(Microphone),
    Missing(Microphone),
}

pub fn pick(saved: Option<&Microphone>, available: &[Microphone]) -> Pick {
    let Some(saved) = saved else { return Pick::Default };
    available
        .iter()
        .find(|device| device.id == saved.id)
        .or_else(|| available.iter().find(|device| device.label == saved.label))
        .map(|device| Pick::Chosen(device.clone()))
        .unwrap_or_else(|| Pick::Missing(saved.clone()))
}

pub fn is_monitor(device: &Microphone) -> bool {
    let label = device.label.to_lowercase();
    device.id.ends_with(".monitor") || label.starts_with("monitor of ") || label.starts_with("monitor de ") || label.starts_with("monitor do ") || label.starts_with("monitor da ")
}

pub fn only_microphones(devices: Vec<Microphone>) -> Vec<Microphone> {
    let mut kept: Vec<Microphone> = Vec::new();
    for device in devices {
        if device.id.is_empty() || is_monitor(&device) || kept.iter().any(|known| known.id == device.id) {
            continue;
        }
        kept.push(device);
    }
    kept
}

#[cfg(any(target_os = "linux", test))]
pub fn parse_pactl_sources(text: &str) -> Vec<Microphone> {
    let mut found = Vec::new();
    let mut current: Option<(String, String, bool)> = None;
    let close = |entry: Option<(String, String, bool)>, found: &mut Vec<Microphone>| {
        if let Some((id, label, monitor)) = entry {
            if !monitor && !id.is_empty() {
                let label = if label.is_empty() { id.clone() } else { label };
                found.push(Microphone { id, label });
            }
        }
    };
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("Source #") {
            close(current.take(), &mut found);
            current = Some((String::new(), String::new(), false));
            continue;
        }
        let Some(entry) = current.as_mut() else { continue };
        if let Some(value) = trimmed.strip_prefix("Name: ") {
            entry.0 = value.trim().to_string();
        } else if let Some(value) = trimmed.strip_prefix("Description: ") {
            entry.1 = value.trim().to_string();
        } else if let Some(value) = trimmed.strip_prefix("Monitor of Sink: ") {
            entry.2 = value.trim() != "n/a";
        } else if trimmed == "device.class = \"monitor\"" {
            entry.2 = true;
        }
    }
    close(current.take(), &mut found);
    only_microphones(found)
}

#[cfg(target_os = "linux")]
mod pulse {
    use super::Microphone;
    use std::process::{Command, Stdio};

    fn pactl(args: &[&str]) -> Option<String> {
        let output = Command::new("pactl").args(args).env("LC_ALL", "C").stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
        output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    }

    pub fn sources() -> Option<Vec<Microphone>> {
        pactl(&["list", "sources"]).map(|text| super::parse_pactl_sources(&text))
    }

    pub fn default_source() -> Option<String> {
        pactl(&["get-default-source"]).map(|text| text.trim().to_string()).filter(|name| !name.is_empty())
    }
}

#[cfg(not(target_os = "linux"))]
fn cpal_devices() -> Vec<Microphone> {
    let host = cpal::default_host();
    let Ok(devices) = host.input_devices() else { return Vec::new() };
    devices.filter_map(|device| super::device_label(&device)).map(|name| Microphone { id: name.clone(), label: name }).collect()
}

#[cfg(not(target_os = "linux"))]
fn cpal_default_label() -> Option<String> {
    cpal::default_host().default_input_device().and_then(|device| super::device_label(&device))
}

#[cfg(target_os = "linux")]
fn platform_list() -> Microphones {
    let Some(devices) = pulse::sources() else { return Microphones::default() };
    let default_label = pulse::default_source().and_then(|name| devices.iter().find(|device| device.id == name).map(|device| device.label.clone()));
    Microphones { default_label, devices }
}

#[cfg(not(target_os = "linux"))]
fn platform_list() -> Microphones {
    super::with_devices(|| Microphones { default_label: cpal_default_label(), devices: cpal_devices() })
}

pub fn list() -> Microphones {
    let listed = platform_list();
    Microphones { default_label: listed.default_label, devices: only_microphones(listed.devices) }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Notice {
    Missing(Microphone),
    Failed { device: Microphone, reason: String },
    Back(Microphone),
    Using(Option<Microphone>),
}

pub type Sink = Arc<dyn Fn(Vec<f32>) + Send + Sync>;
pub type Notify = Box<dyn Fn(Notice) + Send>;

enum Input {
    Stream(cpal::Stream),
    #[cfg(test)]
    Fake,
    #[cfg(target_os = "linux")]
    Process(std::process::Child),
}

impl Input {
    fn close(self) {
        match self {
            Input::Stream(stream) => drop(stream),
            #[cfg(test)]
            Input::Fake => {}
            #[cfg(target_os = "linux")]
            Input::Process(mut child) => {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    #[cfg(target_os = "linux")]
    fn exited(&mut self) -> bool {
        match self {
            Input::Stream(_) => false,
            #[cfg(test)]
            Input::Fake => false,
            Input::Process(child) => matches!(child.try_wait(), Ok(Some(_))),
        }
    }

    #[cfg(not(target_os = "linux"))]
    fn exited(&mut self) -> bool {
        false
    }
}

fn chunked(sink: Sink, channels: usize, rate: u32) -> impl FnMut(&[f32]) {
    let mut pending: Vec<f32> = Vec::new();
    let mut resampler = Resampler::new(rate, SAMPLE_RATE);
    move |data: &[f32]| {
        let mono = downmix(data, channels);
        pending.extend(resampler.process(&mono));
        while pending.len() >= BLOCK_SAMPLES {
            sink(pending.drain(..BLOCK_SAMPLES).collect());
        }
    }
}

fn open_cpal(device: &cpal::Device, sink: Sink, failed: Arc<AtomicBool>) -> Result<Input> {
    let config = device.default_input_config().context("o microfone não informou o formato")?;
    let channels = config.channels() as usize;
    let rate = config.sample_rate();
    let stream_config: cpal::StreamConfig = config.clone().into();
    let on_error = move |error: cpal::StreamError| {
        log::warn!("microfone: {error}");
        if matches!(error, cpal::StreamError::DeviceNotAvailable) {
            failed.store(true, Ordering::Relaxed);
        }
    };
    let stream = match config.sample_format() {
        cpal::SampleFormat::F32 => {
            let mut feed = chunked(sink, channels, rate);
            device.build_input_stream(&stream_config, move |data: &[f32], _: &cpal::InputCallbackInfo| feed(data), on_error, None)
        }
        cpal::SampleFormat::I16 => {
            let mut feed = chunked(sink, channels, rate);
            device.build_input_stream(
                &stream_config,
                move |data: &[i16], _: &cpal::InputCallbackInfo| feed(&data.iter().map(|sample| *sample as f32 / 32768.0).collect::<Vec<f32>>()),
                on_error,
                None,
            )
        }
        other => return Err(anyhow!("formato de microfone não suportado: {other:?}")),
    }
    .map_err(|error| anyhow!("não consegui abrir o microfone: {error}"))?;
    stream.play().map_err(|error| anyhow!("não consegui ligar o microfone: {error}"))?;
    Ok(Input::Stream(stream))
}

fn open_default(sink: Sink, failed: Arc<AtomicBool>) -> Result<Input> {
    super::with_devices(|| {
        let device = cpal::default_host().default_input_device().context("nenhum microfone encontrado")?;
        open_cpal(&device, sink, failed)
    })
}

#[cfg(target_os = "linux")]
fn open_chosen(device: &Microphone, sink: Sink, _failed: Arc<AtomicBool>) -> Result<Input> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    let mut child = Command::new("parec")
        .args(["--format=s16le", "--rate=16000", "--channels=1", "--latency-msec=100", "--device"])
        .arg(&device.id)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("não achei o parec para abrir o microfone escolhido")?;
    let mut stdout = child.stdout.take().context("captura sem saída")?;
    std::thread::Builder::new().name("aveia-mic-read".into()).spawn(move || {
        let mut bytes = vec![0u8; BLOCK_SAMPLES * 2];
        while stdout.read_exact(&mut bytes).is_ok() {
            sink(super::pcm16_to_f32(&bytes));
        }
    })?;
    std::thread::sleep(Duration::from_millis(150));
    if let Ok(Some(status)) = child.try_wait() {
        return Err(anyhow!("o microfone fechou logo ao abrir ({status})"));
    }
    Ok(Input::Process(child))
}

#[cfg(not(target_os = "linux"))]
fn open_chosen(device: &Microphone, sink: Sink, failed: Arc<AtomicBool>) -> Result<Input> {
    super::with_devices(|| {
        let host = cpal::default_host();
        let found = host
            .input_devices()
            .context("não consegui listar os microfones")?
            .find(|candidate| super::device_label(candidate).as_deref() == Some(device.id.as_str()))
            .context("o microfone escolhido não está conectado")?;
        open_cpal(&found, sink, failed)
    })
}

trait Devices: Send {
    fn available(&self) -> Vec<Microphone>;
    fn open(&self, device: Option<&Microphone>, sink: Sink, failed: Arc<AtomicBool>) -> Result<Input>;
}

struct SystemDevices;

impl Devices for SystemDevices {
    fn available(&self) -> Vec<Microphone> {
        list().devices
    }

    fn open(&self, device: Option<&Microphone>, sink: Sink, failed: Arc<AtomicBool>) -> Result<Input> {
        match device {
            Some(device) => open_chosen(device, sink, failed),
            None => open_default(sink, failed),
        }
    }
}

#[derive(Clone)]
pub struct MicHandle {
    commands: mpsc::Sender<Command>,
    using: Arc<Mutex<Option<Microphone>>>,
}

enum Command {
    Use(Option<Microphone>),
    OpenAgain,
}

#[cfg(test)]
impl MicHandle {
    pub fn unplugged() -> Self {
        Self { commands: mpsc::channel().0, using: Arc::default() }
    }
}

impl MicHandle {
    pub fn switch(&self, wanted: Option<Microphone>) {
        let _ = self.commands.send(Command::Use(wanted));
    }

    pub fn open_again(&self) {
        let _ = self.commands.send(Command::OpenAgain);
    }

    pub fn label(&self) -> Option<String> {
        let chosen = self.using.lock().ok().and_then(|using| using.clone());
        chosen.map(|device| device.label).or_else(|| list().default_label)
    }
}

struct Engine {
    devices: Box<dyn Devices>,
    patience: Patience,
    wanted: Option<Microphone>,
    active: Option<Microphone>,
    using: Arc<Mutex<Option<Microphone>>>,
    refused: Option<String>,
    input: Option<Input>,
    failed: Arc<AtomicBool>,
    sink: Sink,
    notify: Notify,
    delivered: Arc<AtomicU64>,
    silent_tries: u32,
}

impl Engine {
    fn install(&mut self, input: Input, active: Option<Microphone>, failed: Arc<AtomicBool>) {
        if let Some(old) = self.input.replace(input) {
            old.close();
        }
        self.failed = failed;
        if let Ok(mut using) = self.using.lock() {
            *using = active.clone();
        }
        self.active = active;
    }

    fn open_default(&mut self) -> Result<()> {
        if let Some(old) = self.input.take() {
            old.close();
        }
        self.active = None;
        let failed = Arc::new(AtomicBool::new(false));
        let input = self.devices.open(None, self.sink.clone(), failed.clone())?;
        self.install(input, None, failed);
        Ok(())
    }

    fn open_wanted(&mut self) -> Result<()> {
        self.refused = None;
        let wanted = self.wanted.clone();
        match pick(wanted.as_ref(), &self.devices.available()) {
            Pick::Chosen(device) => {
                let failed = Arc::new(AtomicBool::new(false));
                match self.devices.open(Some(&device), self.sink.clone(), failed.clone()) {
                    Ok(input) => {
                        self.install(input, Some(device.clone()), failed);
                        (self.notify)(Notice::Using(Some(device)));
                    }
                    Err(error) => {
                        self.open_default()?;
                        self.refused = Some(device.id.clone());
                        (self.notify)(Notice::Failed { device, reason: error.to_string() });
                    }
                }
            }
            Pick::Missing(device) => {
                self.open_default()?;
                (self.notify)(Notice::Missing(device));
            }
            Pick::Default => {
                self.open_default()?;
                (self.notify)(Notice::Using(None));
            }
        }
        Ok(())
    }

    fn lost(&mut self) -> bool {
        self.failed.load(Ordering::Relaxed) || self.input.as_mut().is_some_and(Input::exited)
    }

    fn fall_back(&mut self, gone: Microphone) {
        match self.open_default() {
            Ok(()) => (self.notify)(Notice::Missing(gone)),
            Err(error) => log::warn!("microfone padrão: {error}"),
        }
    }

    fn open_again(&mut self) {
        match self.active.clone() {
            Some(gone) if self.lost() => self.fall_back(gone),
            _ => {
                if let Err(error) = self.open_wanted() {
                    log::warn!("microfone: {error}");
                }
            }
        }
    }

    fn open_after_silence(&mut self) {
        self.silent_tries += 1;
        log::warn!("the microphone is open but sends no audio, opening it again (try {})", self.silent_tries);
        match self.active.clone() {
            Some(device) if self.silent_tries > 1 => match self.open_default() {
                Ok(()) => {
                    self.refused = Some(device.id.clone());
                    (self.notify)(Notice::Failed { device, reason: "ele não manda som".to_string() });
                }
                Err(error) => log::warn!("microfone padrão: {error}"),
            },
            _ => self.open_again(),
        }
    }

    fn check(&mut self) {
        let Some(wanted) = self.wanted.clone() else { return };
        let found = match pick(Some(&wanted), &self.devices.available()) {
            Pick::Chosen(device) => Some(device),
            _ => None,
        };
        match (self.active.clone(), found) {
            (Some(active), None) => self.fall_back(active),
            (None, Some(device)) if self.refused.as_deref() != Some(device.id.as_str()) => {
                if self.open_wanted().is_ok() && self.active.is_some() {
                    (self.notify)(Notice::Back(device));
                }
            }
            (None, None) => self.refused = None,
            _ => {}
        }
    }

    fn run(&mut self, commands: mpsc::Receiver<Command>, stop: Arc<AtomicBool>) {
        let mut checked_at = Instant::now();
        let mut last_try: Option<Instant> = None;
        let mut waiting_since = Instant::now();
        let mut seen = self.delivered.load(Ordering::Relaxed);
        while !stop.load(Ordering::Relaxed) {
            match commands.recv_timeout(self.patience.tick) {
                Ok(command) => {
                    if let Command::Use(wanted) = command {
                        self.wanted = wanted;
                    }
                    if let Err(error) = self.open_wanted() {
                        log::warn!("microfone: {error}");
                    }
                    checked_at = Instant::now();
                    waiting_since = Instant::now();
                    self.silent_tries = 0;
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            let delivered = self.delivered.load(Ordering::Relaxed);
            if delivered != seen {
                seen = delivered;
                waiting_since = Instant::now();
                self.silent_tries = 0;
            }
            if self.input.is_none() || self.lost() {
                if last_try.is_none_or(|at| at.elapsed() >= self.patience.between_tries) {
                    self.open_again();
                    last_try = Some(Instant::now());
                    waiting_since = Instant::now();
                }
                checked_at = Instant::now();
                continue;
            }
            if waiting_since.elapsed() >= self.patience.stalled {
                self.open_after_silence();
                waiting_since = Instant::now();
                checked_at = Instant::now();
                continue;
            }
            if checked_at.elapsed() >= self.patience.presence {
                checked_at = Instant::now();
                self.check();
            }
        }
        if let Some(input) = self.input.take() {
            input.close();
        }
    }
}

pub fn start(wanted: Option<Microphone>, sink: Sink, notify: Notify, stop: Arc<AtomicBool>) -> Result<MicHandle> {
    start_with(Box::new(SystemDevices), Patience::default(), wanted, sink, notify, stop)
}

fn start_with(devices: Box<dyn Devices>, patience: Patience, wanted: Option<Microphone>, sink: Sink, notify: Notify, stop: Arc<AtomicBool>) -> Result<MicHandle> {
    let delivered = Arc::new(AtomicU64::new(0));
    let counted = delivered.clone();
    let sink: Sink = Arc::new(move |samples| {
        counted.fetch_add(1, Ordering::Relaxed);
        sink(samples);
    });
    let (commands_tx, commands_rx) = mpsc::channel::<Command>();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<()>>();
    let gave_up = Arc::new(Mutex::new(false));
    let engine_gave_up = gave_up.clone();
    let using = Arc::new(Mutex::new(None));
    let engine_using = using.clone();
    std::thread::Builder::new().name("aveia-mic".into()).spawn(move || {
        let mut engine = Engine { devices, patience, wanted, active: None, using: engine_using, refused: None, input: None, failed: Arc::new(AtomicBool::new(false)), sink, notify, delivered, silent_tries: 0 };
        let opened = engine.open_wanted();
        let failure = opened.as_ref().err().map(|error| error.to_string());
        let in_time = !*engine_gave_up.lock().unwrap_or_else(PoisonError::into_inner) && ready_tx.send(opened).is_ok();
        if let Some(failure) = failure {
            if in_time {
                return;
            }
            log::warn!("microfone: {failure}");
        }
        engine.run(commands_rx, stop);
    })?;
    let opened = match ready_rx.recv_timeout(patience.opening) {
        Ok(opened) => Some(opened),
        Err(mpsc::RecvTimeoutError::Timeout) => {
            let mut gave_up = gave_up.lock().unwrap_or_else(PoisonError::into_inner);
            *gave_up = true;
            ready_rx.try_recv().ok()
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => return Err(anyhow!("o microfone não respondeu")),
    };
    match opened {
        Some(opened) => opened?,
        None => log::warn!("the microphone is still opening, the recording goes on without it for now"),
    }
    Ok(MicHandle { commands: commands_tx, using })
}

pub struct LevelProbe {
    stop: Arc<AtomicBool>,
    handle: MicHandle,
}

impl LevelProbe {
    pub fn start(wanted: Option<Microphone>, on_level: impl Fn(f32) + Send + Sync + 'static) -> Result<Self> {
        let stop = Arc::new(AtomicBool::new(false));
        let last = Mutex::new(Instant::now());
        let sink: Sink = Arc::new(move |samples: Vec<f32>| {
            let Ok(mut last) = last.lock() else { return };
            if last.elapsed() >= Duration::from_millis(100) {
                *last = Instant::now();
                on_level(super::rms(&samples));
            }
        });
        let handle = start(wanted, sink, Box::new(|_| {}), stop.clone())?;
        Ok(Self { stop, handle })
    }

    pub fn switch(&self, wanted: Option<Microphone>) {
        self.handle.switch(wanted);
    }
}

impl Drop for LevelProbe {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

pub fn notice_text(notice: &Notice) -> Option<String> {
    match notice {
        Notice::Missing(device) => Some(format!("O microfone \u{201c}{}\u{201d} saiu. A gravação continua pelo padrão do sistema e volta para ele quando reconectar.", device.label)),
        Notice::Failed { device, reason } => Some(format!("Não consegui abrir o microfone \u{201c}{}\u{201d} ({reason}). A gravação continua pelo padrão do sistema.", device.label)),
        Notice::Back(_) | Notice::Using(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mic(id: &str, label: &str) -> Microphone {
        Microphone { id: id.to_string(), label: label.to_string() }
    }

    #[derive(Clone, Default)]
    struct FakeDevices {
        opens: Arc<std::sync::atomic::AtomicUsize>,
        refuses: Arc<AtomicBool>,
        delivers_from: usize,
        first_open_takes: Duration,
        holds_first_open: Arc<AtomicBool>,
        last_failed: Arc<Mutex<Option<Arc<AtomicBool>>>>,
        alive: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl FakeDevices {
        fn opened(&self) -> usize {
            self.opens.load(Ordering::Relaxed)
        }

        fn unplug(&self) {
            self.refuses.store(true, Ordering::Relaxed);
            self.alive.store(0, Ordering::Relaxed);
            self.last_failed.lock().unwrap().as_ref().unwrap().store(true, Ordering::Relaxed);
        }
    }

    impl Devices for FakeDevices {
        fn available(&self) -> Vec<Microphone> {
            vec![mic("builtin", "Interno")]
        }

        fn open(&self, _device: Option<&Microphone>, sink: Sink, failed: Arc<AtomicBool>) -> Result<Input> {
            let number = self.opens.fetch_add(1, Ordering::Relaxed) + 1;
            if number == 1 {
                std::thread::sleep(self.first_open_takes);
                while self.holds_first_open.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(1));
                }
            }
            if self.refuses.load(Ordering::Relaxed) {
                return Err(anyhow!("ocupado"));
            }
            *self.last_failed.lock().unwrap() = Some(failed);
            self.alive.store(number, Ordering::Relaxed);
            if number >= self.delivers_from {
                let alive = self.alive.clone();
                std::thread::spawn(move || {
                    while alive.load(Ordering::Relaxed) == number {
                        sink(vec![0.0; BLOCK_SAMPLES]);
                        std::thread::sleep(Duration::from_millis(5));
                    }
                });
            }
            Ok(Input::Fake)
        }
    }

    struct Running {
        devices: FakeDevices,
        notices: Arc<Mutex<Vec<Notice>>>,
        blocks: Arc<std::sync::atomic::AtomicUsize>,
        stop: Arc<AtomicBool>,
        _commands: MicHandle,
    }

    impl Drop for Running {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            self.devices.holds_first_open.store(false, Ordering::Relaxed);
            self.devices.alive.store(0, Ordering::Relaxed);
        }
    }

    impl Running {
        fn start(devices: FakeDevices) -> Self {
            Self::start_choosing(devices, None)
        }

        fn start_choosing(devices: FakeDevices, wanted: Option<Microphone>) -> Self {
            let notices = Arc::new(Mutex::new(Vec::new()));
            let blocks = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let stop = Arc::new(AtomicBool::new(false));
            let (seen, counted) = (notices.clone(), blocks.clone());
            let sink: Sink = Arc::new(move |_| {
                counted.fetch_add(1, Ordering::Relaxed);
            });
            let patience = Patience { tick: Duration::from_millis(5), presence: Duration::from_millis(20), stalled: Duration::from_millis(150), between_tries: Duration::from_millis(50), opening: Duration::from_millis(100) };
            let commands = start_with(Box::new(devices.clone()), patience, wanted, sink, Box::new(move |notice| seen.lock().unwrap().push(notice)), stop.clone()).unwrap();
            Self { devices, notices, blocks, stop, _commands: commands }
        }

        fn until(&self, what: &str, done: impl Fn(&Self) -> bool) {
            let started = Instant::now();
            while !done(self) {
                assert!(started.elapsed() < Duration::from_secs(3), "never happened: {what}");
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    }

    #[test]
    fn a_microphone_that_goes_quiet_without_an_error_is_opened_again() {
        let running = Running::start(FakeDevices { delivers_from: 2, ..FakeDevices::default() });
        running.until("second open", |it| it.devices.opened() == 2);
        running.until("blocks", |it| it.blocks.load(Ordering::Relaxed) > 0);
    }

    #[test]
    fn a_chosen_microphone_that_stays_mute_gives_way_to_the_default_one() {
        let running = Running::start_choosing(FakeDevices { delivers_from: 3, ..FakeDevices::default() }, Some(mic("builtin", "Interno")));
        running.until("blocks", |it| it.blocks.load(Ordering::Relaxed) > 0);
        running.until("fallback notice", |it| matches!(it.notices.lock().unwrap().last(), Some(Notice::Failed { device, .. }) if device.id == "builtin"));
    }

    #[test]
    fn a_microphone_that_waits_for_the_permission_does_not_hold_the_recording() {
        let started = Instant::now();
        let running = Running::start(FakeDevices { first_open_takes: Duration::from_millis(400), ..FakeDevices::default() });
        assert!(started.elapsed() < Duration::from_millis(350));
        running.until("blocks", |it| it.blocks.load(Ordering::Relaxed) > 0);
    }

    #[test]
    fn a_microphone_that_fails_after_a_long_wait_is_tried_again() {
        let running = Running::start(FakeDevices { holds_first_open: Arc::new(AtomicBool::new(true)), refuses: Arc::new(AtomicBool::new(true)), ..FakeDevices::default() });
        running.devices.holds_first_open.store(false, Ordering::Relaxed);
        running.until("another try", |it| it.devices.opened() >= 2);
        running.devices.refuses.store(false, Ordering::Relaxed);
        running.until("blocks", |it| it.blocks.load(Ordering::Relaxed) > 0);
    }

    #[test]
    fn a_microphone_that_sends_silence_is_left_alone() {
        let running = Running::start(FakeDevices::default());
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(running.devices.opened(), 1);
    }

    #[test]
    fn a_microphone_that_refuses_to_open_is_tried_until_it_comes_back() {
        let running = Running::start(FakeDevices::default());
        running.until("first blocks", |it| it.blocks.load(Ordering::Relaxed) > 0);
        running.devices.unplug();
        running.until("more than five tries", |it| it.devices.opened() > 7);
        running.devices.refuses.store(false, Ordering::Relaxed);
        let before = running.blocks.load(Ordering::Relaxed);
        running.until("blocks again", |it| it.blocks.load(Ordering::Relaxed) > before);
    }

    #[test]
    fn without_a_choice_the_system_default_is_used() {
        assert_eq!(pick(None, &[mic("usb", "Headset USB")]), Pick::Default);
    }

    #[test]
    fn a_connected_choice_is_used() {
        let headset = mic("usb", "Headset USB");
        assert_eq!(pick(Some(&headset), &[mic("builtin", "Interno"), headset.clone()]), Pick::Chosen(headset));
    }

    #[test]
    fn a_choice_that_left_falls_back_and_comes_back_when_it_returns() {
        let headset = mic("usb", "Headset USB");
        assert_eq!(pick(Some(&headset), &[mic("builtin", "Interno")]), Pick::Missing(headset.clone()));
        assert_eq!(pick(Some(&headset), &[mic("builtin", "Interno"), headset.clone()]), Pick::Chosen(headset));
    }

    #[test]
    fn a_device_with_a_new_id_is_found_by_its_name() {
        let saved = mic("usb-1", "Headset USB");
        let renumbered = mic("usb-2", "Headset USB");
        assert_eq!(pick(Some(&saved), std::slice::from_ref(&renumbered)), Pick::Chosen(renumbered));
    }

    #[test]
    fn monitors_and_repeats_are_not_microphones() {
        let kept = only_microphones(vec![
            mic("alsa_output.pci.analog-stereo.monitor", "Monitor of Built-in Audio"),
            mic("alsa_input.pci.analog-stereo", "Built-in Audio"),
            mic("alsa_input.pci.analog-stereo", "Built-in Audio"),
            mic("x", "Monitor de Fone"),
            mic("", "Sem nome"),
        ]);
        assert_eq!(kept, vec![mic("alsa_input.pci.analog-stereo", "Built-in Audio")]);
    }

    #[test]
    fn pactl_sources_become_microphones_without_the_monitors() {
        let text = "Source #55\n\tState: SUSPENDED\n\tName: alsa_output.pci-0000_00_1f.3.analog-stereo.monitor\n\tDescription: Monitor of Built-in Audio Analog Stereo\n\tMonitor of Sink: alsa_output.pci-0000_00_1f.3.analog-stereo\n\nSource #56\n\tState: RUNNING\n\tName: alsa_input.usb-Logitech_C920-02.analog-stereo\n\tDescription: HD Pro Webcam C920 Analog Stereo\n\tMonitor of Sink: n/a\n\tProperties:\n\t\tdevice.class = \"sound\"\n\nSource #57\n\tName: virtual_mic\n\tDescription: \n\tMonitor of Sink: n/a\n";
        assert_eq!(
            parse_pactl_sources(text),
            vec![mic("alsa_input.usb-Logitech_C920-02.analog-stereo", "HD Pro Webcam C920 Analog Stereo"), mic("virtual_mic", "virtual_mic")]
        );
    }

    #[test]
    fn only_a_lost_or_broken_microphone_warns_the_screen() {
        assert!(notice_text(&Notice::Missing(mic("usb", "Headset"))).unwrap().contains("Headset"));
        assert!(notice_text(&Notice::Failed { device: mic("usb", "Headset"), reason: "ocupado".into() }).unwrap().contains("ocupado"));
        assert_eq!(notice_text(&Notice::Back(mic("usb", "Headset"))), None);
        assert_eq!(notice_text(&Notice::Using(None)), None);
    }
}
