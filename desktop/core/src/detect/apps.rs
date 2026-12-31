#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppKind {
    CallApp,
    Browser,
}

#[derive(Debug, PartialEq, Eq)]
pub struct CallApp {
    pub key: &'static str,
    pub label: &'static str,
    pub kind: AppKind,
    binaries: &'static [&'static str],
    names: &'static [&'static str],
    bundle_prefixes: &'static [&'static str],
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProcessIdentity {
    pub pid: Option<u32>,
    pub binary: Option<String>,
    pub name: Option<String>,
    pub bundle_id: Option<String>,
}

impl ProcessIdentity {
    pub fn from_binary(binary: &str) -> Self {
        Self { binary: Some(binary.to_string()), ..Self::default() }
    }

    pub fn from_bundle(bundle_id: &str) -> Self {
        Self { bundle_id: Some(bundle_id.to_string()), ..Self::default() }
    }
}

pub const APPS: &[CallApp] = &[
    CallApp {
        key: "zoom",
        label: "Zoom",
        kind: AppKind::CallApp,
        binaries: &["zoom", "zoom.real", "zoomlauncher", "cpthost", "zoomwebviewhost"],
        names: &["zoom", "zoom meetings", "zoom workplace"],
        bundle_prefixes: &["us.zoom."],
    },
    CallApp {
        key: "teams",
        label: "Microsoft Teams",
        kind: AppKind::CallApp,
        binaries: &["ms-teams", "teams", "msteams", "teams-for-linux"],
        names: &["microsoft teams", "teams-for-linux", "teams"],
        bundle_prefixes: &["com.microsoft.teams"],
    },
    CallApp {
        key: "slack",
        label: "Slack",
        kind: AppKind::CallApp,
        binaries: &["slack"],
        names: &["slack"],
        bundle_prefixes: &["com.tinyspeck.slackmacgap"],
    },
    CallApp {
        key: "discord",
        label: "Discord",
        kind: AppKind::CallApp,
        binaries: &["discord", "discordcanary", "discordptb", "vesktop"],
        names: &["discord", "vesktop"],
        bundle_prefixes: &["com.hnc.discord"],
    },
    CallApp {
        key: "whatsapp",
        label: "WhatsApp",
        kind: AppKind::CallApp,
        binaries: &["whatsapp", "whatsapp.root"],
        names: &["whatsapp"],
        bundle_prefixes: &["net.whatsapp.whatsapp", "desktop.whatsapp"],
    },
    CallApp {
        key: "facetime",
        label: "FaceTime",
        kind: AppKind::CallApp,
        binaries: &["facetime", "avconferenced"],
        names: &["facetime"],
        bundle_prefixes: &["com.apple.facetime", "com.apple.avconferenced"],
    },
    CallApp {
        key: "webex",
        label: "Webex",
        kind: AppKind::CallApp,
        binaries: &["webex", "ciscocollabhost", "atmgr", "webexmta", "ciscowebexstart"],
        names: &["webex", "cisco webex meetings"],
        bundle_prefixes: &["cisco-systems.spark", "com.cisco.webexmeetingsapp", "com.webex."],
    },
    CallApp {
        key: "chrome",
        label: "Google Chrome",
        kind: AppKind::Browser,
        binaries: &["chrome", "google-chrome", "google-chrome-stable", "google-chrome-beta", "chromium", "chromium-browser"],
        names: &["google chrome", "chromium", "chrome"],
        bundle_prefixes: &["com.google.chrome", "org.chromium.chromium"],
    },
    CallApp {
        key: "edge",
        label: "Microsoft Edge",
        kind: AppKind::Browser,
        binaries: &["msedge", "microsoft-edge", "microsoft-edge-stable"],
        names: &["microsoft edge", "microsoft-edge"],
        bundle_prefixes: &["com.microsoft.edgemac"],
    },
    CallApp {
        key: "firefox",
        label: "Firefox",
        kind: AppKind::Browser,
        binaries: &["firefox", "firefox-bin", "firefox-esr"],
        names: &["firefox", "mozilla firefox"],
        bundle_prefixes: &["org.mozilla.firefox", "org.mozilla.nightly"],
    },
    CallApp {
        key: "brave",
        label: "Brave",
        kind: AppKind::Browser,
        binaries: &["brave", "brave-browser"],
        names: &["brave", "brave browser"],
        bundle_prefixes: &["com.brave.browser"],
    },
    CallApp {
        key: "arc",
        label: "Arc",
        kind: AppKind::Browser,
        binaries: &["arc"],
        names: &["arc"],
        bundle_prefixes: &["company.thebrowser.browser"],
    },
    CallApp {
        key: "safari",
        label: "Safari",
        kind: AppKind::Browser,
        binaries: &["safari"],
        names: &["safari"],
        bundle_prefixes: &["com.apple.safari", "com.apple.webkit.gpu"],
    },
    CallApp {
        key: "zen",
        label: "Zen",
        kind: AppKind::Browser,
        binaries: &["zen", "zen-bin", "zen-browser"],
        names: &["zen", "zen browser"],
        bundle_prefixes: &["app.zen-browser.zen", "app.zen_browser.zen"],
    },
    CallApp {
        key: "vivaldi",
        label: "Vivaldi",
        kind: AppKind::Browser,
        binaries: &["vivaldi", "vivaldi-bin", "vivaldi-stable"],
        names: &["vivaldi"],
        bundle_prefixes: &["com.vivaldi.vivaldi"],
    },
    CallApp {
        key: "helium",
        label: "Helium",
        kind: AppKind::Browser,
        binaries: &["helium"],
        names: &["helium"],
        bundle_prefixes: &["net.imput.helium"],
    },
    CallApp {
        key: "opera",
        label: "Opera",
        kind: AppKind::Browser,
        binaries: &["opera", "opera_gx", "launcher"],
        names: &["opera"],
        bundle_prefixes: &["com.operasoftware.opera"],
    },
];

pub const fn unattributed_app() -> CallApp {
    CallApp { key: "microphone", label: "Microfone", kind: AppKind::Browser, binaries: &[], names: &[], bundle_prefixes: &[] }
}

pub fn by_key(key: &str) -> Option<&'static CallApp> {
    APPS.iter().find(|app| app.key == key)
}

fn normalize_binary(raw: &str) -> String {
    let file = raw.rsplit(['/', '\\']).next().unwrap_or(raw).to_lowercase();
    file.strip_suffix(".exe").map(str::to_string).unwrap_or(file)
}

pub fn identify(identity: &ProcessIdentity) -> Option<&'static CallApp> {
    if let Some(bundle) = identity.bundle_id.as_deref() {
        let bundle = bundle.to_lowercase();
        if let Some(app) = APPS.iter().find(|app| app.bundle_prefixes.iter().any(|prefix| bundle.starts_with(prefix))) {
            return Some(app);
        }
    }
    if let Some(binary) = identity.binary.as_deref() {
        let binary = normalize_binary(binary);
        if binary == "launcher" && !identity.name.as_deref().is_some_and(|name| name.to_lowercase().contains("opera")) {
            return None;
        }
        if let Some(app) = APPS.iter().find(|app| app.binaries.contains(&binary.as_str())) {
            return Some(app);
        }
    }
    if let Some(name) = identity.name.as_deref() {
        let name = name.to_lowercase();
        if let Some(app) = APPS.iter().find(|app| app.names.contains(&name.as_str())) {
            return Some(app);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key_of(identity: ProcessIdentity) -> Option<&'static str> {
        identify(&identity).map(|app| app.key)
    }

    #[test]
    fn keys_are_unique() {
        let mut keys: Vec<_> = APPS.iter().map(|app| app.key).collect();
        keys.sort();
        keys.dedup();
        assert_eq!(keys.len(), APPS.len());
    }

    #[test]
    fn linux_binaries_are_recognized() {
        assert_eq!(key_of(ProcessIdentity::from_binary("chrome")), Some("chrome"));
        assert_eq!(key_of(ProcessIdentity::from_binary("/opt/zoom/zoom")), Some("zoom"));
        assert_eq!(key_of(ProcessIdentity::from_binary("firefox-bin")), Some("firefox"));
        assert_eq!(key_of(ProcessIdentity::from_binary("teams-for-linux")), Some("teams"));
        assert_eq!(key_of(ProcessIdentity::from_binary("zen-bin")), Some("zen"));
        assert_eq!(key_of(ProcessIdentity::from_binary("/opt/helium/helium")), Some("helium"));
    }

    #[test]
    fn windows_executables_are_recognized() {
        assert_eq!(key_of(ProcessIdentity::from_binary(r"C:\Program Files\Google\Chrome\Application\chrome.exe")), Some("chrome"));
        assert_eq!(key_of(ProcessIdentity::from_binary("ms-teams.exe")), Some("teams"));
        assert_eq!(key_of(ProcessIdentity::from_binary("Zoom.exe")), Some("zoom"));
        assert_eq!(key_of(ProcessIdentity::from_binary("msedge.exe")), Some("edge"));
        assert_eq!(key_of(ProcessIdentity::from_binary("Discord.exe")), Some("discord"));
    }

    #[test]
    fn mac_helper_bundles_map_to_their_app() {
        assert_eq!(key_of(ProcessIdentity::from_bundle("com.google.Chrome.helper")), Some("chrome"));
        assert_eq!(key_of(ProcessIdentity::from_bundle("us.zoom.xos")), Some("zoom"));
        assert_eq!(key_of(ProcessIdentity::from_bundle("com.apple.WebKit.GPU")), Some("safari"));
        assert_eq!(key_of(ProcessIdentity::from_bundle("com.microsoft.teams2")), Some("teams"));
        assert_eq!(key_of(ProcessIdentity::from_bundle("com.tinyspeck.slackmacgap.helper")), Some("slack"));
        assert_eq!(key_of(ProcessIdentity::from_bundle("net.imput.helium.helper")), Some("helium"));
    }

    #[test]
    fn the_application_name_is_a_fallback() {
        let identity = ProcessIdentity { binary: Some("electron".into()), name: Some("Slack".into()), ..ProcessIdentity::default() };
        assert_eq!(key_of(identity), Some("slack"));
    }

    #[test]
    fn unrelated_apps_are_ignored() {
        assert_eq!(key_of(ProcessIdentity::from_binary("gnome-shell")), None);
        assert_eq!(key_of(ProcessIdentity::from_binary("parakeet")), None);
        assert_eq!(key_of(ProcessIdentity::from_binary("aveia-desktop")), None);
        assert_eq!(key_of(ProcessIdentity::from_binary("launcher")), None);
        assert_eq!(key_of(ProcessIdentity::from_bundle("com.apple.Music")), None);
    }
}
