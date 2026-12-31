use super::super::{pcm16_to_f32, Block, Source, BLOCK_SAMPLES};
use anyhow::{anyhow, Context, Result};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

const HELPER: &str = "aveia-sysaudio";

fn helper_path() -> Result<PathBuf> {
    if let Ok(path) = std::env::var("AVEIA_SYSAUDIO") {
        return Ok(PathBuf::from(path));
    }
    let executable = std::env::current_exe().context("não achei o executável do app")?;
    let folder = executable.parent().context("não achei a pasta do app")?;
    let triple = if cfg!(target_arch = "aarch64") { "aarch64-apple-darwin" } else { "x86_64-apple-darwin" };
    [folder.join(HELPER), folder.join(format!("{HELPER}-{triple}"))]
        .into_iter()
        .find(|candidate| candidate.exists())
        .ok_or_else(|| anyhow!("auxiliar de som do sistema não encontrado"))
}

pub async fn start(tx: mpsc::Sender<Block>, stop: Arc<AtomicBool>) -> Result<()> {
    let mut child = tokio::process::Command::new(helper_path()?)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .context("não consegui iniciar a captura do som do sistema")?;
    let mut stdin = child.stdin.take().context("auxiliar sem entrada")?;
    let mut stdout = child.stdout.take().context("auxiliar sem saída")?;
    let stderr = child.stderr.take().context("auxiliar sem saída de erro")?;
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel::<Result<()>>();
    let ready = Arc::new(std::sync::Mutex::new(Some(ready_tx)));
    let complaints = Arc::new(std::sync::Mutex::new(String::new()));

    let stderr_ready = ready.clone();
    let stderr_complaints = complaints.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if line.trim() == "ready" {
                if let Some(sender) = stderr_ready.lock().ok().and_then(|mut slot| slot.take()) {
                    let _ = sender.send(Ok(()));
                }
            } else if let Ok(mut text) = stderr_complaints.lock() {
                text.push_str(&line);
                text.push('\n');
            }
        }
    });

    tokio::spawn(async move {
        let mut pending: Vec<f32> = Vec::new();
        let mut carry: Vec<u8> = Vec::new();
        let mut bytes = vec![0u8; 4096];
        loop {
            if stop.load(Ordering::Relaxed) {
                let _ = stdin.write_all(b"stop\n").await;
                let _ = tokio::time::timeout(std::time::Duration::from_secs(2), child.wait()).await;
                let _ = child.kill().await;
                break;
            }
            let read = tokio::time::timeout(std::time::Duration::from_millis(250), stdout.read(&mut bytes)).await;
            match read {
                Err(_) => continue,
                Ok(Ok(0)) | Ok(Err(_)) => {
                    if let Some(sender) = ready.lock().ok().and_then(|mut slot| slot.take()) {
                        let detail = complaints.lock().map(|text| text.trim().to_string()).unwrap_or_default();
                        let detail = if detail.is_empty() { "o auxiliar de som do sistema fechou".to_string() } else { detail };
                        let _ = sender.send(Err(anyhow!(detail)));
                    }
                    break;
                }
                Ok(Ok(count)) => {
                    if let Some(sender) = ready.lock().ok().and_then(|mut slot| slot.take()) {
                        let _ = sender.send(Ok(()));
                    }
                    carry.extend_from_slice(&bytes[..count]);
                    let even = carry.len() - carry.len() % 2;
                    pending.extend(pcm16_to_f32(&carry[..even]));
                    carry.drain(..even);
                    while pending.len() >= BLOCK_SAMPLES {
                        let block: Vec<f32> = pending.drain(..BLOCK_SAMPLES).collect();
                        let _ = tx.try_send(Block { source: Source::System, samples: block, at: crate::api::now_millis() });
                    }
                }
            }
        }
    });

    match tokio::time::timeout(std::time::Duration::from_secs(8), ready_rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(anyhow!("a captura do som do sistema não respondeu")),
        Err(_) => Err(anyhow!("a captura do som do sistema demorou demais. Confira em Privacidade e Segurança a permissão de gravar o som do sistema (ou a de gravação de tela, no macOS 13).")),
    }
}
