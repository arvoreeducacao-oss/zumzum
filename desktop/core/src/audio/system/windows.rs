use super::super::{downmix, Block, Resampler, Source, BLOCK_SAMPLES, SAMPLE_RATE};
use anyhow::{anyhow, Context, Result};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SizedSample};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

const DEVICE_CHECK_INTERVAL: Duration = Duration::from_secs(2);

struct Loopback {
    _stream: cpal::Stream,
    device_name: String,
    failed: Arc<AtomicBool>,
}

fn build_stream<T>(device: &cpal::Device, config: &cpal::StreamConfig, tx: mpsc::Sender<Block>, stop: Arc<AtomicBool>, failed: Arc<AtomicBool>) -> Result<cpal::Stream>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let channels = config.channels as usize;
    let rate = config.sample_rate;
    let mut pending: Vec<f32> = Vec::new();
    let mut resampler = Resampler::new(rate, SAMPLE_RATE);
    let stream = device.build_input_stream(
        config,
        move |data: &[T], _: &cpal::InputCallbackInfo| {
            if stop.load(Ordering::Relaxed) {
                return;
            }
            let floats: Vec<f32> = data.iter().map(|sample| f32::from_sample(*sample)).collect();
            pending.extend(resampler.process(&downmix(&floats, channels)));
            while pending.len() >= BLOCK_SAMPLES {
                let samples: Vec<f32> = pending.drain(..BLOCK_SAMPLES).collect();
                let _ = tx.try_send(Block { source: Source::System, samples, at: crate::api::now_millis() });
            }
        },
        move |error| {
            log::warn!("som do sistema: {error}");
            failed.store(true, Ordering::Relaxed);
        },
        None,
    )?;
    Ok(stream)
}

fn open_loopback(tx: mpsc::Sender<Block>, stop: Arc<AtomicBool>) -> Result<Loopback> {
    crate::audio::with_devices(|| open_loopback_now(tx, stop))
}

fn open_loopback_now(tx: mpsc::Sender<Block>, stop: Arc<AtomicBool>) -> Result<Loopback> {
    let device = cpal::default_host().default_output_device().context("nenhuma saída de som encontrada")?;
    let device_name = crate::audio::device_label(&device).unwrap_or_default();
    let supported = device.default_output_config().context("a saída de som não informou o formato")?;
    let config: cpal::StreamConfig = supported.clone().into();
    let failed = Arc::new(AtomicBool::new(false));
    let stream = match supported.sample_format() {
        cpal::SampleFormat::F32 => build_stream::<f32>(&device, &config, tx, stop, failed.clone()),
        cpal::SampleFormat::I16 => build_stream::<i16>(&device, &config, tx, stop, failed.clone()),
        cpal::SampleFormat::I32 => build_stream::<i32>(&device, &config, tx, stop, failed.clone()),
        cpal::SampleFormat::U16 => build_stream::<u16>(&device, &config, tx, stop, failed.clone()),
        other => Err(anyhow!("formato da saída de som não suportado: {other:?}")),
    }
    .context("não consegui abrir a captura do som do sistema")?;
    stream.play().context("não consegui ligar a captura do som do sistema")?;
    Ok(Loopback { _stream: stream, device_name, failed })
}

fn default_output_name() -> Option<String> {
    crate::audio::with_devices(|| cpal::default_host().default_output_device().and_then(|device| crate::audio::device_label(&device)))
}

fn supervise(tx: mpsc::Sender<Block>, stop: Arc<AtomicBool>, ready: std::sync::mpsc::Sender<Result<()>>) {
    let mut loopback = match open_loopback(tx.clone(), stop.clone()) {
        Ok(loopback) => {
            let _ = ready.send(Ok(()));
            Some(loopback)
        }
        Err(error) => {
            let _ = ready.send(Err(error));
            return;
        }
    };
    let mut checked_at = Instant::now();
    while !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(200));
        let failed = loopback.as_ref().is_some_and(|current| current.failed.load(Ordering::Relaxed));
        if !failed && checked_at.elapsed() < DEVICE_CHECK_INTERVAL {
            continue;
        }
        checked_at = Instant::now();
        let latest = default_output_name();
        let moved = loopback.as_ref().is_some_and(|current| latest.as_deref().is_some_and(|name| name != current.device_name));
        if !failed && !moved && loopback.is_some() {
            continue;
        }
        if moved {
            log::info!("som do sistema: saída padrão mudou para {}", latest.unwrap_or_default());
        }
        loopback = None;
        match open_loopback(tx.clone(), stop.clone()) {
            Ok(fresh) => loopback = Some(fresh),
            Err(error) => log::warn!("som do sistema: {error}"),
        }
    }
}

pub async fn start(tx: mpsc::Sender<Block>, stop: Arc<AtomicBool>) -> Result<()> {
    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<()>>();
    std::thread::Builder::new().name("aveia-sysaudio-windows".into()).spawn(move || supervise(tx, stop, ready_tx))?;
    tokio::task::spawn_blocking(move || ready_rx.recv().context("a captura do som do sistema não respondeu")?).await?
}
