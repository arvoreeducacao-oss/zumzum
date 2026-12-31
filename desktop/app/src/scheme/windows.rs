use anyhow::Result;
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

pub fn register() -> Result<()> {
    let executable = std::env::current_exe()?;
    let command = format!("\"{}\" \"%1\"", executable.to_string_lossy());
    let root = RegKey::predef(HKEY_CURRENT_USER);
    let (scheme, _) = root.create_subkey("Software\\Classes\\aveia")?;
    scheme.set_value("", &"URL:ZumZum")?;
    scheme.set_value("URL Protocol", &"")?;
    let (open, _) = scheme.create_subkey("shell\\open\\command")?;
    let current: Result<String, _> = open.get_value("");
    if current.ok().as_deref() != Some(command.as_str()) {
        open.set_value("", &command)?;
    }
    Ok(())
}
