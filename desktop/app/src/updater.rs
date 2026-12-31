use anyhow::{anyhow, Context, Result};
use aveia_core::build_identity::{RELEASES_REPOSITORY, UPDATER_PUBLIC_KEY};
use serde::Deserialize;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const VERSION: &str = env!("ZUMZUM_APP_VERSION");
pub const FIRST_CHECK_SECS: u64 = 20;
pub const CHECK_EVERY_SECS: u64 = 60 * 60;

#[derive(Clone, Debug, Deserialize)]
pub struct PlatformEntry {
    pub signature: String,
    pub url: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Manifest {
    pub version: String,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub platforms: HashMap<String, PlatformEntry>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InstallKind {
    MacApp,
    AppImage,
    Deb,
    Rpm,
    WindowsSetup,
}

#[derive(Clone, Debug)]
pub struct Found {
    pub version: String,
    pub notes: String,
    pub entry: PlatformEntry,
    pub kind: InstallKind,
}

fn arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else {
        "x86_64"
    }
}

fn os() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

const DPKG_LISTS: [&str; 2] = ["/var/lib/dpkg/info/zumzum.list", "/var/lib/dpkg/info/aveia.list"];

pub fn install_kind() -> Option<InstallKind> {
    if UPDATER_PUBLIC_KEY.is_empty() {
        return None;
    }
    if cfg!(target_os = "macos") {
        return Some(InstallKind::MacApp);
    }
    if cfg!(target_os = "windows") {
        return Some(InstallKind::WindowsSetup);
    }
    if std::env::var_os("APPIMAGE").is_some() {
        return Some(InstallKind::AppImage);
    }
    let executable = std::env::current_exe().ok()?;
    if !executable.starts_with("/usr") {
        return None;
    }
    if DPKG_LISTS.iter().any(|list| Path::new(list).exists()) {
        return Some(InstallKind::Deb);
    }
    if Path::new("/usr/bin/rpm").exists() {
        return Some(InstallKind::Rpm);
    }
    None
}

pub fn platform_keys(kind: InstallKind) -> Vec<String> {
    let base = format!("{}-{}", os(), arch());
    match kind {
        InstallKind::Deb => vec![format!("{base}-deb")],
        InstallKind::Rpm => vec![format!("{base}-rpm")],
        InstallKind::AppImage => vec![format!("{base}-appimage"), base],
        InstallKind::WindowsSetup => vec![format!("{base}-nsis"), base],
        InstallKind::MacApp => vec![format!("{base}-app"), base],
    }
}

pub fn server_target(kind: InstallKind) -> &'static str {
    match kind {
        InstallKind::MacApp => "darwin",
        InstallKind::AppImage => "linux-appimage",
        InstallKind::Deb => "linux-deb",
        InstallKind::Rpm => "linux-rpm",
        InstallKind::WindowsSetup => "windows",
    }
}

fn split_version(value: &str) -> (Vec<u64>, Vec<&str>) {
    let clean = value.trim_start_matches('v');
    let (core, suffix) = clean.split_once('-').unwrap_or((clean, ""));
    (core.split('.').map(|part| part.parse().unwrap_or(0)).collect(), suffix.split('.').filter(|part| !part.is_empty()).collect())
}

fn compare_suffixes(left: &[&str], right: &[&str]) -> Ordering {
    if left.is_empty() || right.is_empty() {
        return right.len().min(1).cmp(&left.len().min(1));
    }
    for (a, b) in left.iter().zip(right) {
        let order = match (a.parse::<u64>(), b.parse::<u64>()) {
            (Ok(a), Ok(b)) => a.cmp(&b),
            (Ok(_), Err(_)) => Ordering::Less,
            (Err(_), Ok(_)) => Ordering::Greater,
            (Err(_), Err(_)) => a.cmp(b),
        };
        if order != Ordering::Equal {
            return order;
        }
    }
    left.len().cmp(&right.len())
}

pub fn newer(candidate: &str, current: &str) -> bool {
    let ((a, left), (b, right)) = (split_version(candidate), split_version(current));
    for index in 0..a.len().max(b.len()) {
        let order = a.get(index).copied().unwrap_or(0).cmp(&b.get(index).copied().unwrap_or(0));
        if order != Ordering::Equal {
            return order == Ordering::Greater;
        }
    }
    compare_suffixes(&left, &right) == Ordering::Greater
}

pub fn pick(manifest: &Manifest, kind: InstallKind, current: &str) -> Option<Found> {
    if !newer(&manifest.version, current) {
        return None;
    }
    platform_keys(kind).into_iter().find_map(|key| manifest.platforms.get(&key).cloned()).map(|entry| Found { version: manifest.version.trim_start_matches('v').to_string(), notes: manifest.notes.clone().unwrap_or_default(), entry, kind })
}

pub fn verify(bytes: &[u8], signature_base64: &str) -> Result<()> {
    verify_with(&decoded_key(UPDATER_PUBLIC_KEY)?, bytes, signature_base64)
}

fn decoded_key(base64_text: &str) -> Result<String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(base64_text.trim()).context("chave pública ilegível")?;
    String::from_utf8(bytes).context("chave pública ilegível")
}

fn verify_with(public_key: &str, bytes: &[u8], signature_base64: &str) -> Result<()> {
    use base64::Engine;
    let key = minisign_verify::PublicKey::decode(public_key).map_err(|error| anyhow!("chave pública inválida: {error}"))?;
    let decoded = base64::engine::general_purpose::STANDARD.decode(signature_base64.trim()).context("assinatura da atualização ilegível")?;
    let text = String::from_utf8(decoded).context("assinatura da atualização ilegível")?;
    let signature = minisign_verify::Signature::decode(&text).map_err(|error| anyhow!("assinatura da atualização inválida: {error}"))?;
    key.verify(bytes, &signature, false).map_err(|_| anyhow!("a assinatura da atualização não confere"))
}

fn http() -> Result<reqwest::blocking::Client> {
    Ok(reqwest::blocking::Client::builder().user_agent(format!("aveia-desktop/{}", env!("CARGO_PKG_VERSION"))).timeout(std::time::Duration::from_secs(600)).build()?)
}

fn same_origin(url: &str, server: &str) -> bool {
    match (reqwest::Url::parse(url), reqwest::Url::parse(server)) {
        (Ok(url), Ok(server)) => url.origin() == server.origin(),
        _ => false,
    }
}

fn request(client: &reqwest::blocking::Client, url: &str, server: &str, token: Option<&str>) -> reqwest::blocking::RequestBuilder {
    let request = client.get(url);
    match token {
        Some(token) if same_origin(url, server) => request.bearer_auth(token),
        _ => request,
    }
}

pub fn check(server: &str) -> Result<Option<Found>> {
    let Some(kind) = install_kind() else { return Ok(None) };
    let client = http()?;
    let token = aveia_core::settings::device_token();
    let mut sources = Vec::new();
    if !server.is_empty() {
        sources.push(format!("{}/api/app/update/{}/{}/{}", server.trim_end_matches('/'), server_target(kind), arch(), VERSION));
    }
    if !RELEASES_REPOSITORY.is_empty() {
        sources.push(format!("https://github.com/{RELEASES_REPOSITORY}/releases/latest/download/latest.json"));
    }
    let mut last_error = None;
    for source in sources {
        match request(&client, &source, server, token.as_deref()).send() {
            Ok(response) if response.status().as_u16() == 204 => return Ok(None),
            Ok(response) if response.status().is_success() => match response.json::<Manifest>() {
                Ok(manifest) => {
                    if let Some(found) = pick(&manifest, kind, VERSION) {
                        return Ok(Some(found));
                    }
                    if !newer(&manifest.version, VERSION) {
                        return Ok(None);
                    }
                }
                Err(error) => last_error = Some(anyhow!("resposta de atualização inválida: {error}")),
            },
            Ok(response) => last_error = Some(anyhow!("o servidor de atualização respondeu {}", response.status())),
            Err(error) => last_error = Some(anyhow!("não consegui procurar atualização: {error}")),
        }
    }
    match last_error {
        Some(error) => Err(error),
        None => Ok(None),
    }
}

pub fn fetch(found: &Found, server: &str) -> Result<Vec<u8>> {
    let token = aveia_core::settings::device_token();
    let response = request(&http()?, &found.entry.url, server, token.as_deref()).send().context("não consegui baixar a atualização")?;
    if !response.status().is_success() {
        return Err(anyhow!("o download da atualização respondeu {}", response.status()));
    }
    Ok(response.bytes().context("o download da atualização falhou")?.to_vec())
}

fn download(found: &Found, server: &str) -> Result<Vec<u8>> {
    let bytes = fetch(found, server)?;
    verify(&bytes, &found.entry.signature)?;
    Ok(bytes)
}

fn current_bundle() -> Result<PathBuf> {
    let executable = std::env::current_exe()?;
    executable.ancestors().find(|path| path.extension().is_some_and(|extension| extension == "app")).map(Path::to_path_buf).ok_or_else(|| anyhow!("o app não está dentro de um .app"))
}

#[cfg(unix)]
fn unpack_tar_gz(bytes: &[u8], into: &Path) -> Result<()> {
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(std::io::Cursor::new(bytes)));
    for entry in archive.entries()? {
        let mut entry = entry?;
        let inside: PathBuf = entry.path()?.iter().skip(1).collect();
        if inside.as_os_str().is_empty() || inside.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
            continue;
        }
        let target = into.join(&inside);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        entry.unpack(&target)?;
    }
    Ok(())
}

const PACKAGED_BINARY: &str = "/usr/bin/aveia-desktop";

#[derive(Debug)]
struct NoPasswordWindow;

impl std::fmt::Display for NoPasswordWindow {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("o sistema não abriu a janela de senha")
    }
}

impl std::error::Error for NoPasswordWindow {}

#[derive(Debug)]
struct WrongPassword;

impl std::fmt::Display for WrongPassword {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("senha incorreta, tente de novo")
    }
}

impl std::error::Error for WrongPassword {}

struct Pending {
    found: Found,
    file: PathBuf,
}

static PENDING: std::sync::Mutex<Option<Pending>> = std::sync::Mutex::new(None);

fn pending() -> std::sync::MutexGuard<'static, Option<Pending>> {
    PENDING.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn forget_pending() {
    if let Some(stale) = pending().take() {
        let _ = std::fs::remove_file(stale.file);
    }
}

fn package_command(kind: InstallKind) -> &'static [&'static str] {
    if kind == InstallKind::Deb {
        &["dpkg", "-i"]
    } else {
        &["rpm", "-U", "--replacepkgs"]
    }
}

fn package_file(found: &Found) -> Result<PathBuf> {
    let folder = dirs::cache_dir().context("não achei a pasta de cache do sistema")?.join("aveia-desktop");
    std::fs::create_dir_all(&folder)?;
    Ok(folder.join(format!("ZumZum-{}.{}", found.version, if found.kind == InstallKind::Deb { "deb" } else { "rpm" })))
}

fn last_line(stderr: &str) -> Option<&str> {
    stderr.lines().map(str::trim).rfind(|line| !line.is_empty())
}

fn install_failure(stderr: &str) -> anyhow::Error {
    match last_line(stderr) {
        Some(line) => anyhow!("a instalação falhou: {line}"),
        None => anyhow!("a instalação falhou"),
    }
}

fn pkexec_failure(code: Option<i32>, stderr: &str) -> anyhow::Error {
    if code == Some(126) {
        return anyhow!("você cancelou a instalação");
    }
    if stderr.contains("authentication agent") {
        return NoPasswordWindow.into();
    }
    install_failure(stderr)
}

fn sudo_failure(stderr: &str) -> anyhow::Error {
    if stderr.contains("incorrect password") || stderr.contains("Sorry, try again") {
        return WrongPassword.into();
    }
    if stderr.contains("not in the sudoers") || stderr.contains("is not allowed to") || stderr.contains("may not run sudo") {
        return anyhow!("o seu usuário não pode instalar programas neste computador");
    }
    install_failure(stderr)
}

fn install_package(found: &Found, bytes: &[u8]) -> Result<PathBuf> {
    let file = package_file(found)?;
    std::fs::write(&file, bytes)?;
    let outcome = match std::process::Command::new("pkexec").env("LC_ALL", "C").args(package_command(found.kind)).arg(&file).stdin(std::process::Stdio::null()).output() {
        Ok(output) if output.status.success() => Ok(PathBuf::from(PACKAGED_BINARY)),
        Ok(output) => Err(pkexec_failure(output.status.code(), &String::from_utf8_lossy(&output.stderr))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Err(NoPasswordWindow.into()),
        Err(error) => Err(error.into()),
    };
    if outcome.as_ref().is_err_and(|error| error.is::<NoPasswordWindow>()) {
        *pending() = Some(Pending { found: found.clone(), file });
    } else {
        let _ = std::fs::remove_file(&file);
    }
    outcome
}

fn install_package_as_admin(found: &Found, file: &Path, password: &str) -> Result<PathBuf> {
    use std::io::Write;
    use std::process::Stdio;
    let mut child = std::process::Command::new("sudo").env("LC_ALL", "C").args(["-S", "-k", "-p", "", "--"]).args(package_command(found.kind)).arg(file).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().context("sudo não encontrado")?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = writeln!(stdin, "{password}");
    }
    let output = child.wait_with_output()?;
    if output.status.success() {
        return Ok(PathBuf::from(PACKAGED_BINARY));
    }
    Err(sudo_failure(&String::from_utf8_lossy(&output.stderr)))
}

fn windows_installer_args(silent: bool) -> &'static [&'static str] {
    if silent {
        &["/S", "/NS", "/R"]
    } else {
        &["/P", "/R"]
    }
}

pub fn install(found: &Found, bytes: &[u8], silent: bool) -> Result<PathBuf> {
    match found.kind {
        #[cfg(unix)]
        InstallKind::MacApp => {
            if crate::placement::misplaced() {
                return Err(anyhow!("Mova o ZumZum para Aplicativos para atualizar."));
            }
            let bundle = current_bundle()?;
            let parent = bundle.parent().context("pasta do app")?;
            let fresh = parent.join(".Aveia-atualizacao.app");
            let old = parent.join(".Aveia-anterior.app");
            let _ = std::fs::remove_dir_all(&fresh);
            let _ = std::fs::remove_dir_all(&old);
            unpack_tar_gz(bytes, &fresh)?;
            std::fs::rename(&bundle, &old).context("sem permissão para trocar o app; arraste o novo para Aplicativos")?;
            if let Err(error) = std::fs::rename(&fresh, &bundle) {
                let _ = std::fs::rename(&old, &bundle);
                return Err(error.into());
            }
            let _ = std::fs::remove_dir_all(&old);
            Ok(bundle)
        }
        #[cfg(unix)]
        InstallKind::AppImage => {
            use std::os::unix::fs::PermissionsExt;
            let target = PathBuf::from(std::env::var("APPIMAGE")?);
            let temporary = target.with_extension("atualizacao");
            std::fs::write(&temporary, bytes)?;
            std::fs::set_permissions(&temporary, std::fs::Permissions::from_mode(0o755))?;
            std::fs::rename(&temporary, &target)?;
            Ok(target)
        }
        InstallKind::Deb | InstallKind::Rpm => install_package(found, bytes),
        InstallKind::WindowsSetup => {
            let file = std::env::temp_dir().join(format!("ZumZum-{}-setup.exe", found.version));
            std::fs::write(&file, bytes)?;
            std::process::Command::new(&file).args(windows_installer_args(silent)).spawn().context("não consegui abrir o instalador")?;
            Ok(file)
        }
        #[allow(unreachable_patterns)]
        _ => Err(anyhow!("este tipo de instalação não se atualiza sozinho")),
    }
}

fn relaunch_command(path: &Path, kind: InstallKind, takes_focus: bool) -> Option<std::process::Command> {
    match kind {
        InstallKind::MacApp => {
            let mut command = std::process::Command::new("open");
            command.arg(if takes_focus { "-n" } else { "-ng" }).arg(path).args(["--args", crate::single::AFTER_UPDATE_FLAG]);
            Some(command)
        }
        InstallKind::WindowsSetup => None,
        _ => {
            let mut command = std::process::Command::new(path);
            command.arg(crate::single::AFTER_UPDATE_FLAG);
            #[cfg(target_os = "linux")]
            crate::appimage::leave_the_old_one(&mut command);
            Some(command)
        }
    }
}

pub fn relaunch(path: &Path, kind: InstallKind, takes_focus: bool) {
    let Some(mut command) = relaunch_command(path, kind, takes_focus) else { return };
    if let Err(error) = command.spawn() {
        log::error!("the new version did not open: {error}");
    }
}

fn server_of_ui() -> String {
    crate::core_settings_origin().unwrap_or_default()
}

pub fn restart(ui: &crate::Ui, found: &Found, path: &Path, takes_focus: bool) {
    ui.main.set_update_message(format!("Versão {} instalada. Reiniciando", found.version).into());
    relaunch(path, found.kind, takes_focus);
    ui.quit_now();
}

fn recording(ui: &crate::Ui) -> bool {
    let memory = ui.memory.borrow();
    memory.status.recording || memory.status.stopping
}

fn settled(ui: &crate::Ui) -> bool {
    !ui.main.get_update_busy() && !ui.main.get_update_needs_password() && !ui.main.get_update_failed()
}

pub fn offer(ui: &crate::Ui, found: &Found) -> bool {
    let fresh = ui.main.get_update_version() != found.version.as_str();
    ui.main.set_update_available(true);
    ui.main.set_update_version(found.version.as_str().into());
    fresh
}

fn ask_for_password(ui: &crate::Ui) {
    let version = pending().as_ref().map(|waiting| waiting.found.version.clone()).unwrap_or_default();
    ui.main.set_update_failed(true);
    ui.main.set_update_needs_password(true);
    ui.main.set_update_message(format!("O sistema não abriu a janela de senha. Digite a senha de administrador deste computador para instalar a versão {version}.").into());
}

pub fn install_with_password(password: String) {
    let Some(waiting) = pending().take() else { return };
    crate::on_ui(|ui| {
        ui.main.set_update_busy(true);
        ui.main.set_update_message("Instalando".into());
    });
    std::thread::spawn(move || {
        let outcome = install_package_as_admin(&waiting.found, &waiting.file, &password);
        drop(password);
        let wrong_password = outcome.as_ref().is_err_and(|error| error.is::<WrongPassword>());
        let found = waiting.found.clone();
        if wrong_password {
            *pending() = Some(waiting);
        } else {
            let _ = std::fs::remove_file(&waiting.file);
        }
        crate::on_ui(move |ui| {
            ui.main.set_update_busy(false);
            ui.main.set_update_needs_password(wrong_password);
            ui.main.set_update_failed(outcome.is_err());
            match outcome {
                Ok(path) => restart(ui, &found, &path, true),
                Err(error) => ui.main.set_update_message(error.to_string().into()),
            }
        });
    });
}

pub fn install_confirmed() {
    crate::on_ui(|ui| start_check(ui, true));
}

pub fn check_from_ui(install_now: bool) {
    crate::on_ui(move |ui| {
        if install_now && recording(ui) {
            ui.main.set_update_message("Termine a gravação para atualizar. O ZumZum reinicia para instalar a versão nova.".into());
            return;
        }
        if install_now && ui.ask_before_leaving(crate::Exit::Update) {
            return;
        }
        start_check(ui, install_now);
    });
}

fn start_check(ui: &crate::Ui, install_now: bool) {
    let server = server_of_ui();
    forget_pending();
    ui.main.set_update_busy(true);
    ui.main.set_update_failed(false);
    ui.main.set_update_needs_password(false);
    ui.main.set_update_password(Default::default());
    ui.main.set_update_message(if install_now { "Baixando a atualização".into() } else { "Procurando".into() });
    std::thread::spawn(move || {
        let outcome = check(&server).and_then(|found| match (found, install_now) {
            (Some(found), true) => {
                let bytes = download(&found, &server)?;
                let path = install(&found, &bytes, false)?;
                Ok((Some(found), Some(path)))
            }
            (found, _) => Ok((found, None)),
        });
        crate::on_ui(move |ui| {
            ui.main.set_update_busy(false);
            match outcome {
                Ok((Some(found), Some(path))) => restart(ui, &found, &path, true),
                Ok((Some(found), None)) => {
                    offer(ui, &found);
                    ui.main.set_update_message(if found.notes.trim().is_empty() { format!("Versão {} disponível.", found.version) } else { format!("Versão {} disponível: {}", found.version, found.notes.trim()) }.into());
                }
                Ok((None, _)) => {
                    ui.main.set_update_available(false);
                    ui.main.set_update_version(Default::default());
                    ui.main.set_update_message(if install_kind().is_some() { "Você está na versão mais nova.".into() } else { "Esta instalação não se atualiza sozinha. Baixe a versão nova pelo site, em Conexões.".into() });
                }
                Err(error) if error.is::<NoPasswordWindow>() => ask_for_password(ui),
                Err(error) => {
                    ui.main.set_update_failed(install_now);
                    ui.main.set_update_message(error.to_string().into());
                    if install_now {
                        crate::placement::ask(ui);
                    }
                }
            }
        });
    });
}

pub fn verify_files(args: &[String]) -> Option<i32> {
    let position = args.iter().position(|arg| arg == "--verificar-assinatura")?;
    let (Some(file), Some(signature)) = (args.get(position + 1), args.get(position + 2)) else {
        eprintln!("uso: aveia-desktop --verificar-assinatura <arquivo> <arquivo.sig> [--chave <chave pública em base64>]");
        return Some(2);
    };
    let other_key = args.iter().position(|arg| arg == "--chave").and_then(|index| args.get(index + 1));
    let outcome = std::fs::read(file).map_err(anyhow::Error::from).and_then(|bytes| {
        let signature = std::fs::read_to_string(signature)?;
        match other_key {
            Some(encoded) => verify_with(&decoded_key(encoded)?, &bytes, &signature),
            None => verify(&bytes, &signature),
        }
    });
    match outcome {
        Ok(()) => {
            println!("assinatura confere: {file}");
            Some(0)
        }
        Err(error) => {
            eprintln!("assinatura não confere em {file}: {error}");
            Some(1)
        }
    }
}

pub fn check_version(args: &[String]) -> Option<i32> {
    let position = args.iter().position(|arg| arg == "--check-version")?;
    let wanted = args.get(position + 1).map(String::as_str).unwrap_or_default();
    if wanted == VERSION {
        println!("version {VERSION}");
        return Some(0);
    }
    eprintln!("this app is {VERSION}, not {wanted}");
    Some(1)
}

pub fn check_quietly() {
    crate::on_ui(|ui| {
        if !settled(ui) {
            return;
        }
        let server = server_of_ui();
        std::thread::spawn(move || match check(&server) {
            Ok(Some(found)) => crate::on_ui(move |ui| {
                if settled(ui) {
                    crate::auto_update::arrived(ui, found, server);
                }
            }),
            Ok(None) => {}
            Err(error) => log::warn!("{error}"),
        });
    });
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub const PACKAGE: &[u8] = b"conteudo do pacote";

    pub fn verify_with_the_test_key(bytes: &[u8]) -> Result<()> {
        verify_with(&decoded_key(TEST_PUBLIC_KEY)?, bytes, TEST_SIGNATURE)
    }

    #[test]
    fn the_new_version_opens_by_itself_after_the_install() {
        let words = |command: std::process::Command| std::iter::once(command.get_program()).chain(command.get_args()).map(|word| word.to_string_lossy().to_string()).collect::<Vec<_>>();
        let app = Path::new("/home/lia/Aveia.AppImage");
        assert_eq!(words(relaunch_command(app, InstallKind::AppImage, true).unwrap()), vec!["/home/lia/Aveia.AppImage", crate::single::AFTER_UPDATE_FLAG]);
        let mac = Path::new("/Applications/Aveia.app");
        assert_eq!(words(relaunch_command(mac, InstallKind::MacApp, true).unwrap()), vec!["open", "-n", "/Applications/Aveia.app", "--args", crate::single::AFTER_UPDATE_FLAG]);
        assert_eq!(words(relaunch_command(mac, InstallKind::MacApp, false).unwrap()), vec!["open", "-ng", "/Applications/Aveia.app", "--args", crate::single::AFTER_UPDATE_FLAG]);
        assert!(relaunch_command(app, InstallKind::WindowsSetup, true).is_none());
        assert!(windows_installer_args(true).contains(&"/R") && windows_installer_args(false).contains(&"/R"));
        assert!(windows_installer_args(true).contains(&"/S") && !windows_installer_args(false).contains(&"/S"));
    }

    #[test]
    fn versions_compare_by_number() {
        assert!(newer("0.2.0", "0.1.9"));
        assert!(newer("v1.0.0", "0.9.9"));
        assert!(!newer("0.2.0", "0.2.0"));
        assert!(!newer("0.1.10", "0.2.0"));
        assert!(newer("0.1.10", "0.1.9"));
    }

    #[test]
    fn a_suffix_comes_before_the_release_it_prepares() {
        let order = ["0.4.51", "0.4.52-e2e", "0.4.52-e2e.8", "0.4.52-e2e.9", "0.4.52-e2e.10", "0.4.52-rc.1", "0.4.52", "0.4.53-e2e.1"];
        for pair in order.windows(2) {
            assert!(newer(pair[1], pair[0]), "{} should be newer than {}", pair[1], pair[0]);
            assert!(!newer(pair[0], pair[1]), "{} should be older than {}", pair[0], pair[1]);
        }
        assert!(!newer("0.4.52-e2e.9", "v0.4.52-e2e.9"));
    }

    #[test]
    fn the_embedded_version_starts_with_the_package_version() {
        assert_eq!(VERSION.split('-').next(), Some(env!("CARGO_PKG_VERSION")));
        let args = |version: &str| vec!["aveia-desktop".to_string(), "--check-version".to_string(), version.to_string()];
        assert_eq!(check_version(&args(VERSION)), Some(0));
        assert_eq!(check_version(&args("0.0.1")), Some(1));
        assert_eq!(check_version(&["aveia-desktop".to_string()]), None);
    }

    #[test]
    fn the_account_token_only_goes_to_the_server_of_the_account() {
        let client = reqwest::blocking::Client::new();
        let sent = |url: &str| request(&client, url, "https://zumzum.exemplo.com", Some("token-of-the-app")).build().unwrap().headers().get("authorization").map(|value| value.to_str().unwrap().to_string());
        assert_eq!(sent("https://zumzum.exemplo.com/api/app/asset/0.4.52-e2e.9/Aveia.AppImage").as_deref(), Some("Bearer token-of-the-app"));
        assert_eq!(sent("https://github.com/x/y/latest.json"), None);
        assert_eq!(sent("http://zumzum.exemplo.com/x"), None);
        assert_eq!(sent("https://zumzum.exemplo.com.example.org/x"), None);
        assert!(request(&client, "https://zumzum.exemplo.com/x", "https://zumzum.exemplo.com", None).build().unwrap().headers().get("authorization").is_none());
    }

    #[test]
    fn each_installation_reads_its_own_platform() {
        let manifest: Manifest = serde_json::from_str(&format!(
            r#"{{"version":"0.3.0","platforms":{{"{os}-{arch}":{{"signature":"a","url":"https://x/padrao"}},"{os}-{arch}-deb":{{"signature":"b","url":"https://x/pacote.deb"}}}}}}"#,
            os = os(),
            arch = arch()
        ))
        .unwrap();
        assert_eq!(pick(&manifest, InstallKind::Deb, "0.2.0").unwrap().entry.url, "https://x/pacote.deb");
        assert_eq!(pick(&manifest, InstallKind::AppImage, "0.2.0").unwrap().entry.url, "https://x/padrao");
        assert!(pick(&manifest, InstallKind::Rpm, "0.2.0").is_none());
        assert!(pick(&manifest, InstallKind::AppImage, "0.3.0").is_none());
    }

    #[test]
    fn pkexec_without_a_password_window_asks_for_the_password_in_the_app() {
        let no_agent = pkexec_failure(Some(127), "Error creating textual authentication agent: Error opening current controlling terminal for the process (`/dev/tty'): No such device or address\n");
        assert!(no_agent.is::<NoPasswordWindow>());
        assert_eq!(pkexec_failure(Some(126), "").to_string(), "você cancelou a instalação");
        let rpm_error = pkexec_failure(Some(1), "error: Failed dependencies:\n\tfoo is needed by aveia-0.3.3-1.x86_64\n");
        assert!(!rpm_error.is::<NoPasswordWindow>());
        assert_eq!(rpm_error.to_string(), "a instalação falhou: foo is needed by aveia-0.3.3-1.x86_64");
    }

    #[test]
    fn sudo_tells_a_wrong_password_from_a_user_without_permission() {
        assert!(sudo_failure("Sorry, try again.\nsudo: no password was provided\nsudo: 1 incorrect password attempt\n").is::<WrongPassword>());
        let not_allowed = sudo_failure("rick is not in the sudoers file.\n");
        assert!(!not_allowed.is::<WrongPassword>());
        assert_eq!(not_allowed.to_string(), "o seu usuário não pode instalar programas neste computador");
        assert_eq!(sudo_failure("").to_string(), "a instalação falhou");
    }

    const TEST_PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEQwQUYzMEE1OUVFRDY0MkQKUldRdFpPMmVwVEN2MEZaSWdXUElGNHo3N21PNDZKUFc1ZU5XVXNqUXhTSS9VSG1kL1lsZmlQdXMK";
    const TEST_SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRdFpPMmVwVEN2MEFhV0xNWTZLZVlwcDBXbG5mU1g1Q0c5ZWpuMi9sWmhYNURFcDVFeEJVTWE3NHFUcy9qdTlnTk5yZlgwZnNaOWJmSWE5UjZzaWpQUENZcndTeUgzK1E4PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkyNTkyMTkwCWZpbGU6cGFjb3RlLmJpbgpjZW9XSWtLNjV2ekVhaE12WlBmTmFVZHdneVJZNVNiK25UZWJwRXp2SnVLc0xBL0hWQ21Ub1BxelU0ZFdQc1Rnb05WNEYyb28xR1lHRzVpdVlBeUxCdz09Cg==";

    #[test]
    fn a_signature_made_by_the_tauri_signer_is_accepted() {
        let key = decoded_key(TEST_PUBLIC_KEY).unwrap();
        assert!(verify_with(&key, b"conteudo do pacote", TEST_SIGNATURE).is_ok());
        assert!(verify_with(&key, b"conteudo trocado", TEST_SIGNATURE).is_err());
    }

    #[test]
    fn a_build_without_its_own_key_never_updates_itself() {
        if UPDATER_PUBLIC_KEY.is_empty() {
            assert_eq!(install_kind(), None);
            assert!(check("https://zumzum.example").unwrap().is_none());
        }
        assert!(verify(b"conteudo do pacote", TEST_SIGNATURE).is_err());
    }

    #[test]
    fn a_forged_signature_is_refused() {
        use base64::Engine;
        let fake = "untrusted comment: assinatura\nRUQtZO2epTCv0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\ntrusted comment: x\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==\n";
        let encoded = base64::engine::general_purpose::STANDARD.encode(fake);
        let key = decoded_key(TEST_PUBLIC_KEY).unwrap();
        assert!(verify_with(&key, b"conteudo", &encoded).is_err());
        assert!(verify_with(&key, b"conteudo", "nao-e-base64!!").is_err());
    }
}
