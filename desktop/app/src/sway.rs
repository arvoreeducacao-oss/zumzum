use serde_json::Value;
use std::process::{Command, Stdio};
use std::time::Duration;

const MOVE_TRIES: u32 = 40;
const MOVE_WAIT: Duration = Duration::from_millis(25);

pub struct Output {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

pub fn running() -> bool {
    std::env::var_os("SWAYSOCK").is_some()
}

fn ask(kind: &str, payload: Option<&str>) -> Option<Value> {
    let output = Command::new("swaymsg").args(["-r", "-t", kind]).args(payload).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    serde_json::from_slice(&output.stdout).ok()
}

fn run(command: &str) -> bool {
    ask("command", Some(command)).and_then(|reply| reply.as_array().map(|results| !results.is_empty() && results.iter().all(|result| result["success"] == true))).unwrap_or(false)
}

fn criteria(title: &str) -> String {
    format!("[pid={} title=\"^{}$\"]", std::process::id(), title)
}

pub fn float_without_focus(titles: &[&str]) {
    let windows = criteria(&format!("({})", titles.join("|")));
    let rules = ["floating enable", "sticky enable", "border none"].map(|command| format!("for_window {windows} {command}"));
    if !run(&format!("{}; no_focus {windows}", rules.join("; "))) {
        log::warn!("sway: não consegui deixar as janelas flutuantes do ZumZum sem foco");
    }
}

pub fn focused_output() -> Option<Output> {
    let outputs = ask("get_outputs", None)?;
    let rect = &outputs.as_array()?.iter().find(|output| output["focused"] == true)?["rect"];
    let number = |field: &str| rect[field].as_i64();
    Some(Output { x: number("x")? as i32, y: number("y")? as i32, width: number("width")? as u32, height: number("height")? as u32 })
}

pub fn move_to(title: &str, x: i32, y: i32) {
    let command = format!("{} move absolute position {x} {y}", criteria(title));
    let _ = std::thread::Builder::new().name("aveia-sway".into()).spawn(move || {
        for _ in 0..MOVE_TRIES {
            if run(&command) {
                return;
            }
            std::thread::sleep(MOVE_WAIT);
        }
    });
}

pub fn focused_app() -> Option<String> {
    find_focused(&ask("get_tree", None)?)
}

fn find_focused(node: &Value) -> Option<String> {
    if node["focused"] == true {
        return node["app_id"].as_str().or_else(|| node["window_properties"]["class"].as_str()).map(str::to_string);
    }
    node["nodes"].as_array().into_iter().chain(node["floating_nodes"].as_array()).flatten().find_map(find_focused)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_focused_app_is_found_among_floating_windows() {
        let tree = serde_json::json!({
            "focused": false,
            "nodes": [{
                "focused": false,
                "nodes": [{ "focused": false, "app_id": "Slack", "nodes": [] }],
                "floating_nodes": [{ "focused": true, "app_id": "kitty", "nodes": [] }]
            }]
        });
        assert_eq!(find_focused(&tree).as_deref(), Some("kitty"));
    }

    #[test]
    fn an_xwayland_window_answers_with_its_class() {
        let tree = serde_json::json!({ "nodes": [{ "focused": true, "app_id": null, "window_properties": { "class": "Code" } }] });
        assert_eq!(find_focused(&tree).as_deref(), Some("Code"));
    }

    #[test]
    fn the_rules_only_reach_this_process() {
        assert_eq!(criteria("ZumZum · ditado"), format!("[pid={} title=\"^ZumZum · ditado$\"]", std::process::id()));
    }
}
