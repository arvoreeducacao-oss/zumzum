use super::super::{pcm16_to_f32, Block, Source, BLOCK_SAMPLES};
use anyhow::{anyhow, Context, Result};
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

const DEVICE_CHECK_INTERVAL: Duration = Duration::from_secs(2);

pub const MISSING_SOUND_SERVER: &str =
    "Para gravar o som do sistema, o ZumZum precisa do PipeWire (com pipewire-pulse) ou do PulseAudio. Instale o pacote pipewire-pulse ou pulseaudio-utils e abra o ZumZum de novo.";
const MISSING_PW_RECORD: &str = "O PipeWire está rodando, mas falta o pw-record. Instale o pacote pipewire-bin (ou pipewire-utils) ou o pipewire-pulse.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Backend {
    Pulse,
    PipeWire,
}

pub fn pactl_available() -> bool {
    Command::new("pactl").arg("info").env("LC_ALL", "C").stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|status| status.success())
}

pub fn pw_dump() -> Result<serde_json::Value> {
    let output = Command::new("pw-dump").stderr(Stdio::null()).output().context("pw-dump não encontrado")?;
    if !output.status.success() {
        return Err(anyhow!("pw-dump falhou: o PipeWire não está rodando"));
    }
    Ok(serde_json::from_slice(&output.stdout)?)
}

fn has_command(name: &str) -> bool {
    Command::new(name).arg("--version").stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok()
}

fn backend() -> Result<Backend> {
    if pactl_available() && has_command("parec") {
        return Ok(Backend::Pulse);
    }
    if pw_dump().is_ok() {
        if !has_command("pw-record") {
            return Err(anyhow!(MISSING_PW_RECORD));
        }
        return Ok(Backend::PipeWire);
    }
    Err(anyhow!(MISSING_SOUND_SERVER))
}

pub fn default_sink_from_dump(dump: &serde_json::Value) -> Option<String> {
    dump.as_array()?
        .iter()
        .filter(|object| object["type"] == "PipeWire:Interface:Metadata" && object["props"]["metadata.name"] == "default")
        .flat_map(|object| object["metadata"].as_array().cloned().unwrap_or_default())
        .find(|entry| entry["key"] == "default.audio.sink")
        .and_then(|entry| entry["value"]["name"].as_str().map(str::to_string))
}

fn default_sink(backend: Backend) -> Result<String> {
    if let Some(sink) = crate::settings::profile_override("AVEIA_SINK") {
        return Ok(sink);
    }
    match backend {
        Backend::Pulse => {
            let output = Command::new("pactl").arg("get-default-sink").env("LC_ALL", "C").output().context("pactl não encontrado")?;
            let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !output.status.success() || name.is_empty() {
                return Err(anyhow!("não encontrei a saída de som padrão"));
            }
            Ok(name)
        }
        Backend::PipeWire => default_sink_from_dump(&pw_dump()?).context("não encontrei a saída de som padrão no PipeWire"),
    }
}

fn spawn_recorder(backend: Backend, sink: &str) -> Result<Child> {
    let mut command = match backend {
        Backend::Pulse => {
            let mut command = Command::new("parec");
            command.args(["--format=s16le", "--rate=16000", "--channels=1", "--latency-msec=100", "--device"]).arg(format!("{sink}.monitor"));
            command
        }
        Backend::PipeWire => {
            let mut command = Command::new("pw-record");
            command.args(["--rate", "16000", "--channels", "1", "--format", "s16", "--latency", "100ms", "-P", "{ stream.capture.sink = true node.name = aveia-sysaudio }", "--target", sink, "-"]);
            command
        }
    };
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().context("não consegui iniciar a captura do som do sistema")
}

fn pump(mut child: Child, tx: mpsc::Sender<Block>) -> Result<Child> {
    let mut stdout = child.stdout.take().context("captura sem saída")?;
    std::thread::Builder::new().name("aveia-sysaudio-read".into()).spawn(move || {
        let mut bytes = vec![0u8; BLOCK_SAMPLES * 2];
        while stdout.read_exact(&mut bytes).is_ok() {
            let _ = tx.try_send(Block { source: Source::System, samples: pcm16_to_f32(&bytes), at: crate::api::now_millis() });
        }
    })?;
    Ok(child)
}

fn stop_child(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

pub async fn start(tx: mpsc::Sender<Block>, stop: Arc<AtomicBool>) -> Result<()> {
    tokio::task::spawn_blocking(move || start_blocking(tx, stop)).await?
}

fn start_blocking(tx: mpsc::Sender<Block>, stop: Arc<AtomicBool>) -> Result<()> {
    let backend = backend()?;
    let mut current = default_sink(backend)?;
    let mut child = pump(spawn_recorder(backend, &current)?, tx.clone())?;
    std::thread::sleep(Duration::from_millis(150));
    if let Ok(Some(status)) = child.try_wait() {
        return Err(anyhow!("a captura do som do sistema fechou logo ao abrir ({status})"));
    }
    std::thread::Builder::new().name("aveia-sysaudio-linux".into()).spawn(move || {
        let mut checked_at = Instant::now();
        let mut restarts = 0u32;
        while !stop.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(200));
            let exited = matches!(child.try_wait(), Ok(Some(_)));
            if !exited && checked_at.elapsed() < DEVICE_CHECK_INTERVAL {
                continue;
            }
            checked_at = Instant::now();
            let latest = default_sink(backend).unwrap_or_else(|_| current.clone());
            if !exited && latest == current {
                restarts = 0;
                continue;
            }
            if exited {
                restarts += 1;
                if restarts > 5 {
                    log::warn!("som do sistema: a captura caiu várias vezes seguidas, desisti");
                    break;
                }
            } else {
                log::info!("som do sistema: saída padrão mudou de {current} para {latest}");
            }
            stop_child(&mut child);
            current = latest;
            match spawn_recorder(backend, &current).and_then(|fresh| pump(fresh, tx.clone())) {
                Ok(fresh) => child = fresh,
                Err(error) => {
                    log::warn!("som do sistema: {error}");
                    break;
                }
            }
        }
        stop_child(&mut child);
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_sink_is_read_from_pw_dump() {
        let dump = serde_json::json!([
            {"id": 30, "type": "PipeWire:Interface:Metadata", "props": {"metadata.name": "settings"}, "metadata": []},
            {"id": 31, "type": "PipeWire:Interface:Metadata", "props": {"metadata.name": "default"}, "metadata": [
                {"subject": 0, "key": "default.configured.audio.sink", "value": {"name": "old"}},
                {"subject": 0, "key": "default.audio.sink", "value": {"name": "bluez_output.headset"}}
            ]}
        ]);
        assert_eq!(default_sink_from_dump(&dump).as_deref(), Some("bluez_output.headset"));
        assert_eq!(default_sink_from_dump(&serde_json::json!([])), None);
    }
}
