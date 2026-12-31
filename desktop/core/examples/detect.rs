use aveia_core::audio::{rms, start_system, Block};
use aveia_core::detect::rules::{MeetingRules, RulesConfig, Signal};
use aveia_core::detect::{call_apps_on_mic, mic_users, POLL_INTERVAL};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tokio::sync::mpsc;

#[tokio::main]
async fn main() {
    let (tx, mut rx) = mpsc::channel::<Block>(64);
    match start_system(tx, Arc::new(AtomicBool::new(false))).await {
        Ok(()) => println!("{} som do sistema: capturando", aveia_core::api::now_millis()),
        Err(error) => println!("{} som do sistema: {error}", aveia_core::api::now_millis()),
    }
    tokio::spawn(async move {
        let mut loudest = 0.0f32;
        let mut count = 0;
        while let Some(block) = rx.recv().await {
            loudest = loudest.max(rms(&block.samples));
            count += 1;
            if count % 50 == 0 {
                println!("{} som do sistema: {count} blocos, maior RMS {loudest:.4}", aveia_core::api::now_millis());
                loudest = 0.0;
            }
        }
    });
    let mut rules = MeetingRules::new();
    let config = RulesConfig::default();
    let mut interval = tokio::time::interval(POLL_INTERVAL);
    loop {
        interval.tick().await;
        let active = match tokio::task::spawn_blocking(mic_users).await.unwrap() {
            Ok(users) => call_apps_on_mic(&users),
            Err(error) => {
                println!("detecção: {error}");
                Vec::new()
            }
        };
        for signal in rules.observe(aveia_core::api::now_millis(), &active, false, &config) {
            match signal {
                Signal::Detected(app) => println!("{} reunião detectada: {} ({})", aveia_core::api::now_millis(), app.label, app.key),
                Signal::Ended(app) => println!("{} reunião acabou: {} ({})", aveia_core::api::now_millis(), app.label, app.key),
            }
        }
    }
}
