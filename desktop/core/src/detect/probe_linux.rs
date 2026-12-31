use super::apps::ProcessIdentity;
use super::MicUsers;
use crate::audio::system::linux::{pactl_available, pw_dump};
use anyhow::{anyhow, Context, Result};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, Once};
use std::time::{Duration, Instant};

const RECHECK_ANYWAY: Duration = Duration::from_secs(30);
const SUBSCRIBE_SETTLE: Duration = Duration::from_secs(1);
const RESUBSCRIBE_WAIT: Duration = Duration::from_secs(5);

#[derive(Debug, Default, PartialEq, Eq)]
struct SourceOutput {
    source: Option<u32>,
    corked: bool,
    properties: HashMap<String, String>,
}

struct MicWatch {
    changed: AtomicBool,
    trusted_from: Mutex<Option<Instant>>,
    last: Mutex<Option<(Instant, MicUsers)>>,
}

static WATCH: MicWatch = MicWatch::new();
static SUBSCRIBE: Once = Once::new();

impl MicWatch {
    const fn new() -> Self {
        Self { changed: AtomicBool::new(true), trusted_from: Mutex::new(None), last: Mutex::new(None) }
    }

    fn unchanged(&self) -> Option<MicUsers> {
        if self.changed.load(Ordering::SeqCst) {
            return None;
        }
        let trusted_from = (*self.trusted_from.lock().ok()?)?;
        let last = self.last.lock().ok()?;
        let (probed_at, users) = last.as_ref()?;
        still_valid(*probed_at, trusted_from, Instant::now()).then(|| users.clone())
    }

    fn remember(&self, probed_at: Instant, users: &MicUsers) {
        if let Ok(mut last) = self.last.lock() {
            *last = Some((probed_at, users.clone()));
        }
    }

    fn trust_from(&self, from: Option<Instant>) {
        if let Ok(mut trusted_from) = self.trusted_from.lock() {
            *trusted_from = from;
        }
        self.changed.store(true, Ordering::SeqCst);
    }

    fn follow(&self) {
        loop {
            self.follow_once();
            self.trust_from(None);
            std::thread::sleep(RESUBSCRIBE_WAIT);
        }
    }

    fn follow_once(&self) {
        let mut command = Command::new("pactl");
        command.arg("subscribe").env("LC_ALL", "C").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        unsafe {
            command.pre_exec(|| {
                libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
                Ok(())
            });
        }
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                log::debug!("detecção de reunião: pactl subscribe não abriu: {error}");
                return;
            }
        };
        self.trust_from(Some(Instant::now() + SUBSCRIBE_SETTLE));
        if let Some(stdout) = child.stdout.take() {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if is_mic_event(&line) {
                    self.changed.store(true, Ordering::SeqCst);
                }
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        log::debug!("detecção de reunião: pactl subscribe fechou, voltando a olhar o microfone a cada segundo até reabrir");
    }
}

fn still_valid(probed_at: Instant, trusted_from: Instant, now: Instant) -> bool {
    probed_at >= trusted_from && now.saturating_duration_since(probed_at) < RECHECK_ANYWAY
}

fn is_mic_event(line: &str) -> bool {
    line.contains(" on source-output #") || line.contains(" on source #")
}

fn follow_mic_changes() {
    SUBSCRIBE.call_once(|| {
        if let Err(error) = std::thread::Builder::new().name("aveia-mic-watch".into()).spawn(|| WATCH.follow()) {
            log::warn!("detecção de reunião: sem aviso de mudanças no microfone, olhando a cada segundo: {error}");
        }
    });
}

pub fn mic_users() -> Result<MicUsers> {
    if let Some(users) = WATCH.unchanged() {
        return Ok(users);
    }
    WATCH.changed.store(false, Ordering::SeqCst);
    let probed_at = Instant::now();
    match probe() {
        Ok(users) => {
            WATCH.remember(probed_at, &users);
            Ok(users)
        }
        Err(error) => {
            WATCH.changed.store(true, Ordering::SeqCst);
            Err(error)
        }
    }
}

fn probe() -> Result<MicUsers> {
    if pactl_available() {
        follow_mic_changes();
        return from_pactl();
    }
    match pw_dump() {
        Ok(dump) => Ok(MicUsers { processes: from_pw_dump(&dump), unattributed: false }),
        Err(_) => Err(anyhow!("não encontrei o PulseAudio nem o PipeWire para saber quem usa o microfone")),
    }
}

fn pactl(args: &[&str]) -> Result<String> {
    let output = Command::new("pactl").args(args).env("LC_ALL", "C").output().context("pactl não encontrado")?;
    if !output.status.success() {
        return Err(anyhow!("pactl {} falhou", args.join(" ")));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn from_pactl() -> Result<MicUsers> {
    let monitors = monitor_sources(&pactl(&["list", "short", "sources"])?);
    let outputs = parse_source_outputs(&pactl(&["list", "source-outputs"])?);
    Ok(MicUsers { processes: outputs.into_iter().filter(|output| is_mic_capture(output, &monitors)).map(identity_of).collect(), unattributed: false })
}

fn is_mic_capture(output: &SourceOutput, monitors: &[u32]) -> bool {
    if output.corked {
        return false;
    }
    if output.properties.get("stream.capture.sink").is_some_and(|value| value == "true") {
        return false;
    }
    if output.properties.get("target.object").is_some_and(|value| value.ends_with(".monitor")) {
        return false;
    }
    !output.source.is_some_and(|source| monitors.contains(&source))
}

fn identity_of(output: SourceOutput) -> ProcessIdentity {
    let mut properties = output.properties;
    ProcessIdentity {
        pid: properties.get("application.process.id").and_then(|value| value.parse().ok()),
        binary: properties.remove("application.process.binary"),
        name: properties.remove("application.name"),
        bundle_id: properties.remove("pipewire.access.portal.app_id").or_else(|| properties.remove("application.id")),
    }
}

fn monitor_sources(short: &str) -> Vec<u32> {
    short
        .lines()
        .filter_map(|line| {
            let mut columns = line.split('\t');
            let index = columns.next()?.trim().parse().ok()?;
            let name = columns.next()?;
            name.ends_with(".monitor").then_some(index)
        })
        .collect()
}

fn unquote(raw: &str) -> String {
    let trimmed = raw.trim();
    trimmed.strip_prefix('"').and_then(|rest| rest.strip_suffix('"')).unwrap_or(trimmed).to_string()
}

fn parse_source_outputs(text: &str) -> Vec<SourceOutput> {
    let mut outputs = Vec::new();
    let mut current: Option<SourceOutput> = None;
    let mut in_properties = false;
    for line in text.lines() {
        if line.starts_with("Source Output #") {
            outputs.extend(current.take());
            current = Some(SourceOutput::default());
            in_properties = false;
            continue;
        }
        let Some(output) = current.as_mut() else { continue };
        let trimmed = line.trim();
        if trimmed == "Properties:" {
            in_properties = true;
            continue;
        }
        if in_properties && line.starts_with("\t\t") {
            if let Some((key, value)) = trimmed.split_once(" = ") {
                output.properties.insert(key.trim().to_string(), unquote(value));
            }
            continue;
        }
        in_properties = false;
        if let Some(value) = trimmed.strip_prefix("Source:") {
            output.source = value.trim().parse().ok();
        } else if let Some(value) = trimmed.strip_prefix("Corked:") {
            output.corked = value.trim() == "yes";
        }
    }
    outputs.extend(current);
    outputs
}

fn from_pw_dump(dump: &serde_json::Value) -> Vec<ProcessIdentity> {
    let Some(objects) = dump.as_array() else { return Vec::new() };
    objects
        .iter()
        .filter(|object| object["type"] == "PipeWire:Interface:Node")
        .filter_map(|object| {
            let info = &object["info"];
            let props = &info["props"];
            if props["media.class"] != "Stream/Input/Audio" {
                return None;
            }
            if props["stream.capture.sink"] == true || props["stream.capture.sink"] == "true" {
                return None;
            }
            if info["state"] != "running" {
                return None;
            }
            let text = |key: &str| props[key].as_str().map(str::to_string);
            Some(ProcessIdentity {
                pid: props["application.process.id"].as_u64().map(|pid| pid as u32).or_else(|| text("application.process.id").and_then(|pid| pid.parse().ok())),
                binary: text("application.process.binary"),
                name: text("application.name"),
                bundle_id: text("pipewire.access.portal.app_id"),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::apps::identify;
    use super::*;

    const PACTL: &str = "Source Output #97
\tDriver: PipeWire
\tOwner Module: n/a
\tClient: 96
\tSource: 88
\tSample Specification: s16le 1ch 44100Hz
\tCorked: no
\tMute: no
\tProperties:
\t\tapplication.name = \"gnome-shell\"
\t\tapplication.process.id = \"5422\"
\t\tapplication.process.binary = \"gnome-shell\"
\t\ttarget.object = \"alsa_output.pci-0000_08_00.1.hdmi-stereo\"
\t\tstream.capture.sink = \"true\"

Source Output #695
\tDriver: PipeWire
\tSource: 60
\tCorked: no
\tProperties:
\t\tapplication.name = \"Google Chrome\"
\t\tapplication.process.id = \"8123\"
\t\tapplication.process.binary = \"chrome\"
\t\tmedia.name = \"RecordStream\"

Source Output #700
\tDriver: PipeWire
\tSource: 60
\tCorked: yes
\tProperties:
\t\tapplication.name = \"Firefox\"
\t\tapplication.process.binary = \"firefox\"

Source Output #701
\tDriver: PipeWire
\tSource: 88
\tCorked: no
\tProperties:
\t\tapplication.process.binary = \"zoom\"
";

    const SHORT_SOURCES: &str = "60\talsa_input.usb-mic.mono-fallback\tPipeWire\ts16le 1ch 48000Hz\tRUNNING\n88\talsa_output.pci-0000_08_00.1.hdmi-stereo.monitor\tPipeWire\ts32le 2ch 48000Hz\tRUNNING\n";

    #[test]
    fn pactl_output_is_parsed() {
        let outputs = parse_source_outputs(PACTL);
        assert_eq!(outputs.len(), 4);
        assert_eq!(outputs[1].source, Some(60));
        assert_eq!(outputs[1].properties["application.process.binary"], "chrome");
        assert!(outputs[2].corked);
    }

    #[test]
    fn only_live_microphone_captures_count() {
        let monitors = monitor_sources(SHORT_SOURCES);
        assert_eq!(monitors, vec![88]);
        let users: Vec<_> = parse_source_outputs(PACTL).into_iter().filter(|output| is_mic_capture(output, &monitors)).map(identity_of).collect();
        assert_eq!(users.len(), 1);
        assert_eq!(users[0].pid, Some(8123));
        assert_eq!(identify(&users[0]).map(|app| app.key), Some("chrome"));
    }

    #[test]
    fn only_microphone_events_ask_for_a_new_reading() {
        assert!(is_mic_event("Event 'new' on source-output #812"));
        assert!(is_mic_event("Event 'change' on source-output #812"));
        assert!(is_mic_event("Event 'remove' on source #60"));
        assert!(!is_mic_event("Event 'new' on client #1286"));
        assert!(!is_mic_event("Event 'remove' on sink #67"));
        assert!(!is_mic_event("Event 'change' on sink-input #90"));
        assert!(!is_mic_event("Event 'change' on server #4294967295"));
    }

    #[test]
    fn a_reading_counts_only_after_the_subscribe_connected_and_for_a_while() {
        let start = Instant::now();
        let trusted_from = start + SUBSCRIBE_SETTLE;
        assert!(!still_valid(start, trusted_from, start + Duration::from_secs(2)), "read before the subscribe could hear changes");
        let probed_at = trusted_from + Duration::from_millis(10);
        assert!(still_valid(probed_at, trusted_from, probed_at + Duration::from_secs(5)));
        assert!(!still_valid(probed_at, trusted_from, probed_at + RECHECK_ANYWAY));
    }

    #[test]
    fn the_last_reading_is_reused_until_the_microphone_changes() {
        let watch = MicWatch::new();
        let users = MicUsers { processes: vec![ProcessIdentity::from_binary("zoom")], unattributed: false };
        let probed_at = Instant::now();
        watch.remember(probed_at, &users);
        watch.changed.store(false, Ordering::SeqCst);
        assert_eq!(watch.unchanged(), None, "without a subscribe every tick reads again");
        watch.trust_from(Some(probed_at - Duration::from_secs(1)));
        assert_eq!(watch.unchanged(), None, "a fresh subscribe asks for one more reading");
        watch.changed.store(false, Ordering::SeqCst);
        assert_eq!(watch.unchanged(), Some(users));
        watch.changed.store(true, Ordering::SeqCst);
        assert_eq!(watch.unchanged(), None, "a microphone event asks for a new reading");
        watch.trust_from(None);
        watch.changed.store(false, Ordering::SeqCst);
        assert_eq!(watch.unchanged(), None, "the subscribe closed, so back to reading every tick");
    }

    #[test]
    fn pw_dump_nodes_are_read() {
        let dump = serde_json::json!([
            {"id": 80, "type": "PipeWire:Interface:Node", "info": {"state": "running", "props": {"media.class": "Stream/Input/Audio", "application.process.binary": "gnome-shell", "stream.capture.sink": true}}},
            {"id": 127, "type": "PipeWire:Interface:Node", "info": {"state": "running", "props": {"media.class": "Stream/Input/Audio", "application.process.binary": "firefox", "application.name": "Firefox", "application.process.id": 4411}}},
            {"id": 128, "type": "PipeWire:Interface:Node", "info": {"state": "suspended", "props": {"media.class": "Stream/Input/Audio", "application.process.binary": "zoom"}}},
            {"id": 129, "type": "PipeWire:Interface:Node", "info": {"state": "running", "props": {"media.class": "Stream/Output/Audio", "application.process.binary": "zoom"}}}
        ]);
        let users = from_pw_dump(&dump);
        assert_eq!(users.len(), 1);
        assert_eq!(users[0].pid, Some(4411));
        assert_eq!(identify(&users[0]).map(|app| app.key), Some("firefox"));
    }
}
