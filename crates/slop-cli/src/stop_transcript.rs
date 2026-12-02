//! Conservative transcript subset for the Stop hook; unknown input replays to Node.
use serde_json::Value;
use slop_core::baseline::js_trim;
use std::{fs, path::Path};

const MAX_TRANSCRIPT: u64 = 8 * 1024 * 1024;

pub fn read(path: &str) -> Result<(String, Vec<String>), ()> {
    let path = Path::new(path);
    let meta = fs::symlink_metadata(path).map_err(|_| ())?;
    if !meta.is_file() || meta.len() > MAX_TRANSCRIPT {
        return Err(());
    }
    let bytes = fs::read(path).map_err(|_| ())?;
    if bytes.len() as u64 > MAX_TRANSCRIPT {
        return Err(());
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| ())?;
    let mut message = String::new();
    let mut commands = Vec::new();
    for line in text.split('\n') {
        let line = js_trim(line);
        if !line.starts_with('{') {
            continue;
        }
        let event: Value = serde_json::from_str(line).map_err(|_| ())?;
        if event.get("role").and_then(Value::as_str) == Some("assistant") {
            if let Some(content) = event.get("content").and_then(Value::as_str) {
                message = content.to_owned();
            }
        }
        if let Some(content) = event.get("last_assistant_message").and_then(Value::as_str) {
            message = content.to_owned();
        }
        if event.get("tool_name").and_then(Value::as_str) == Some("Bash") {
            if let Some(command) = event
                .get("tool_input")
                .and_then(|v| v.get("command"))
                .and_then(Value::as_str)
            {
                commands.push(command.to_owned());
            }
        }
        if let Some(command) = event.get("command").and_then(Value::as_str) {
            commands.push(command.to_owned());
        }
    }
    Ok((message, commands))
}
