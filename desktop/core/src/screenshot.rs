use anyhow::{anyhow, Result};
use std::path::{Path, PathBuf};

pub fn folder(session: &str) -> Result<PathBuf> {
    Ok(crate::settings::data_dir()?.join("screenshots").join(session))
}

pub fn mime_of(path: &Path) -> &'static str {
    match path.extension().and_then(|extension| extension.to_str()) {
        Some("png") => "image/png",
        _ => "image/jpeg",
    }
}

pub const LONGEST_SIDE: u32 = 1920;
pub const CONTEXT_MAX_CHARS: usize = 200;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Context {
    pub app: Option<String>,
    pub window: Option<String>,
}

impl Context {
    pub fn new(app: Option<String>, window: Option<String>) -> Self {
        let clean = |text: Option<String>| text.map(|text| text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(CONTEXT_MAX_CHARS).collect::<String>()).filter(|text| !text.is_empty());
        let app = clean(app);
        let window = clean(window).filter(|window| Some(window) != app.as_ref());
        Self { app, window }
    }
}

pub fn file_name(at: i64) -> String {
    format!("{at}.{}", if cfg!(any(target_os = "macos", target_os = "windows")) { "jpg" } else { "png" })
}

pub async fn capture(target: &Path) -> Result<Context> {
    if let Some(parent) = target.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let context = run(target).await?;
    let written = tokio::fs::metadata(target).await.map(|meta| meta.len()).unwrap_or(0);
    if written == 0 {
        let _ = tokio::fs::remove_file(target).await;
        return Err(anyhow!("A print saiu vazia. Veja se o ZumZum tem permissão de gravar a tela."));
    }
    Ok(context)
}

#[cfg(target_os = "macos")]
async fn run(target: &Path) -> Result<Context> {
    let (app, window) = crate::screenshot_mac::front_window();
    let mut command = tokio::process::Command::new("/usr/sbin/screencapture");
    command.arg("-x");
    match crate::screenshot_mac::display_under_pointer() {
        Some(display) => command.arg("-D").arg(display.to_string()),
        None => command.arg("-m"),
    };
    let status = command.arg("-t").arg("jpg").arg(target).status().await?;
    if !status.success() {
        return Err(anyhow!("Não consegui tirar a print. Veja se o ZumZum tem permissão de gravar a tela."));
    }
    let _ = tokio::process::Command::new("/usr/bin/sips")
        .arg("-Z")
        .arg(LONGEST_SIDE.to_string())
        .arg("-s")
        .arg("formatOptions")
        .arg("80")
        .arg(target)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .await;
    Ok(Context::new(app, window))
}

#[cfg(target_os = "windows")]
const WINDOWS_SCRIPT: &str = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class AveiaPrint {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    public static string Front(uint skip) {
        IntPtr window = GetForegroundWindow();
        for (int step = 0; step < 500 && window != IntPtr.Zero; step++) {
            uint process;
            GetWindowThreadProcessId(window, out process);
            StringBuilder title = new StringBuilder(512);
            GetWindowText(window, title, 512);
            if (process != skip && IsWindowVisible(window) && title.Length > 0) {
                string name = "";
                try {
                    Process owner = Process.GetProcessById((int)process);
                    try { name = owner.MainModule.FileVersionInfo.FileDescription; } catch { }
                    if (String.IsNullOrEmpty(name)) { name = owner.ProcessName; }
                } catch { }
                return name.Replace("\t", " ") + "\t" + title.ToString().Replace("\t", " ");
            }
            window = GetWindow(window, 2);
        }
        return "";
    }
}
'@
[AveiaPrint]::SetProcessDPIAware() | Out-Null
$front = [AveiaPrint]::Front([uint32]$env:AVEIA_PID)
$bounds = [System.Windows.Forms.Screen]::FromPoint([System.Windows.Forms.Cursor]::Position).Bounds
$full = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$graphics = [System.Drawing.Graphics]::FromImage($full)
$graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $full.Size)
$graphics.Dispose()
$longest = [int]$env:AVEIA_PRINT_SIDE
$ratio = [Math]::Min(1.0, $longest / [Math]::Max($bounds.Width, $bounds.Height))
$picture = if ($ratio -lt 1.0) { New-Object System.Drawing.Bitmap $full, ([int]($bounds.Width * $ratio)), ([int]($bounds.Height * $ratio)) } else { $full }
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$options = New-Object System.Drawing.Imaging.EncoderParameters 1
$options.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality, [long]82)
$picture.Save($env:AVEIA_PRINT, $codec, $options)
Write-Output $front
"#;

#[cfg(target_os = "windows")]
async fn run(target: &Path) -> Result<Context> {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = tokio::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WINDOWS_SCRIPT])
        .env("AVEIA_PRINT", target)
        .env("AVEIA_PRINT_SIDE", LONGEST_SIDE.to_string())
        .env("AVEIA_PID", std::process::id().to_string())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .await?;
    if !output.status.success() {
        return Err(anyhow!("Não consegui tirar a print."));
    }
    Ok(context_from_line(&String::from_utf8_lossy(&output.stdout)))
}

pub fn context_from_line(line: &str) -> Context {
    let line = line.trim_start_matches('\u{feff}').lines().rev().find(|line| !line.trim().is_empty()).unwrap_or_default();
    let mut parts = line.splitn(2, '\t');
    Context::new(parts.next().map(str::to_string), parts.next().map(str::to_string))
}

#[cfg(all(unix, not(target_os = "macos")))]
async fn run(target: &Path) -> Result<Context> {
    let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
    let tools: &[(&str, &[&str])] = if wayland {
        &[("grim", &[]), ("gnome-screenshot", &["-f"]), ("spectacle", &["-b", "-n", "-f", "-o"])]
    } else {
        &[("gnome-screenshot", &["-f"]), ("import", &["-window", "root"]), ("spectacle", &["-b", "-n", "-f", "-o"])]
    };
    for (tool, flags) in tools {
        let ran = tokio::process::Command::new(tool).args(*flags).arg(target).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status().await;
        if matches!(ran, Ok(status) if status.success()) && tokio::fs::metadata(target).await.map(|meta| meta.len() > 0).unwrap_or(false) {
            return Ok(Context::default());
        }
    }
    Err(anyhow!("Não achei como tirar a print neste sistema. Instale o grim, o gnome-screenshot ou o ImageMagick."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_file_says_which_kind_of_image_it_is() {
        assert_eq!(mime_of(Path::new("/tmp/1.png")), "image/png");
        assert_eq!(mime_of(Path::new("/tmp/1.jpg")), "image/jpeg");
        assert!(file_name(42).starts_with("42."));
    }

    #[test]
    fn the_window_says_which_app_and_title_it_was() {
        assert_eq!(context_from_line("\u{feff}Google Chrome\tPainel de vendas  -  Google Chrome\r\n"), Context { app: Some("Google Chrome".into()), window: Some("Painel de vendas - Google Chrome".into()) });
        assert_eq!(context_from_line("Figma\tFigma"), Context { app: Some("Figma".into()), window: None });
        assert_eq!(context_from_line(""), Context::default());
        assert_eq!(Context::new(Some("x".repeat(500)), None).app.map(|app| app.chars().count()), Some(CONTEXT_MAX_CHARS));
    }

    #[tokio::test]
    #[ignore = "tira uma print de verdade; roda no CI com tela"]
    async fn a_real_print_comes_out_of_this_machine() {
        let folder = tempfile::tempdir().unwrap();
        let target = folder.path().join(file_name(1));
        let context = capture(&target).await.unwrap();
        println!("app da frente: {:?} · janela: {:?}", context.app, context.window);
        let image = std::fs::read(&target).unwrap();
        let jpeg = image.starts_with(&[0xff, 0xd8, 0xff]);
        let png = image.starts_with(&[0x89, b'P', b'N', b'G']);
        assert!(jpeg || png, "a print não é JPEG nem PNG");
        assert_eq!(mime_of(&target), if jpeg { "image/jpeg" } else { "image/png" });
        assert!(image.len() <= crate::api::SCREENSHOT_MAX_BYTES, "a print passou de 8 MB: {} bytes", image.len());
    }
}
