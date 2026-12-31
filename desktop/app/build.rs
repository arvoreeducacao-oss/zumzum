const WINDOWS_ICON: &str = "packaging/icons/icon.ico";

fn target_os() -> String {
    std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default()
}

fn style_for_target() -> &'static str {
    match target_os().as_str() {
        "macos" => "cupertino",
        "windows" => "fluent",
        _ => "cosmic",
    }
}

fn embed_windows_icon() {
    if target_os() != "windows" {
        return;
    }
    println!("cargo:rerun-if-changed={WINDOWS_ICON}");
    let mut resource = winresource::WindowsResource::new();
    resource.set_icon(WINDOWS_ICON).set("ProductName", "ZumZum").set("FileDescription", "ZumZum");
    resource.compile().expect("failed to embed the Windows icon into the executable");
}

fn embed_version() {
    println!("cargo:rerun-if-env-changed=AVEIA_APP_VERSION");
    let package = std::env::var("CARGO_PKG_VERSION").expect("cargo always sets the package version");
    let full = std::env::var("AVEIA_APP_VERSION").ok().filter(|version| !version.is_empty()).unwrap_or_else(|| package.clone());
    assert_eq!(full.split('-').next(), Some(package.as_str()), "AVEIA_APP_VERSION has to be the package version plus an optional suffix");
    println!("cargo:rustc-env=ZUMZUM_APP_VERSION={full}");
}

fn main() {
    embed_version();
    embed_windows_icon();
    let config = slint_build::CompilerConfiguration::new().with_style(style_for_target().into());
    slint_build::compile_with_config("ui/app.slint", config).expect("a interface do ZumZum não compilou");
}
