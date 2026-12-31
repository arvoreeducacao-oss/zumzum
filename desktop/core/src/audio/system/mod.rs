use super::Block;
use anyhow::Result;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tokio::sync::mpsc;

#[cfg(target_os = "linux")]
pub(crate) mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "linux")]
pub async fn start_system(tx: mpsc::Sender<Block>, stop: Arc<AtomicBool>) -> Result<()> {
    linux::start(tx, stop).await
}

#[cfg(target_os = "macos")]
pub async fn start_system(tx: mpsc::Sender<Block>, stop: Arc<AtomicBool>) -> Result<()> {
    macos::start(tx, stop).await
}

#[cfg(target_os = "windows")]
pub async fn start_system(tx: mpsc::Sender<Block>, stop: Arc<AtomicBool>) -> Result<()> {
    windows::start(tx, stop).await
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
pub async fn start_system(_tx: mpsc::Sender<Block>, _stop: Arc<AtomicBool>) -> Result<()> {
    Err(anyhow::anyhow!("captura do som do sistema não existe neste sistema"))
}
