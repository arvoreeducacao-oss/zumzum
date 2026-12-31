const fn chosen(value: Option<&'static str>, fallback: &'static str) -> &'static str {
    match value {
        Some(text) if !text.is_empty() => text,
        _ => fallback,
    }
}

pub const APP_ID: &str = chosen(option_env!("AVEIA_APP_ID"), "app.zumzum.desktop");
pub const RELEASES_REPOSITORY: &str = chosen(option_env!("AVEIA_APP_RELEASES"), "");
pub const UPDATER_PUBLIC_KEY: &str = chosen(option_env!("AVEIA_UPDATER_PUBLIC_KEY"), "");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unset_or_empty_variable_keeps_the_fallback() {
        assert_eq!(chosen(None, "app.zumzum.desktop"), "app.zumzum.desktop");
        assert_eq!(chosen(Some(""), "app.zumzum.desktop"), "app.zumzum.desktop");
        assert_eq!(chosen(Some("example.northwind.notes"), "app.zumzum.desktop"), "example.northwind.notes");
    }
}
