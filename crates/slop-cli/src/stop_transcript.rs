//! Conservative transcript subset for the Stop hook; unknown input replays to Node.
use serde_json::Value;
use slop_core::baseline::js_trim;
use std::path::Path;

pub fn read(path: &str) -> Result<(String, Vec<String>), ()> {
    let path = Path::new(path);
    let bytes = slop_core::stable_file::read_optional(path)
        .map_err(|_| ())?
        .ok_or(())?
        .bytes;
    if bytes.contains(&0) {
        return Err(());
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| ())?;
    let mut message = String::new();
    let mut commands = Vec::new();
    for line in text.split('\n') {
        let line = js_trim(line);
        if line.is_empty() {
            continue;
        }
        let event = slop_hook::strict_json::parse_object(line).map_err(|_| ())?;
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
        // Real transcripts nest message.content[] blocks; commands scan on any turn, text only on assistant turns.
        if let Some(blocks) = event
            .get("message")
            .filter(|v| v.is_object())
            .and_then(|m| m.get("content"))
            .and_then(Value::as_array)
        {
            let assistant_turn = event.get("type").and_then(Value::as_str) == Some("assistant")
                || event
                    .get("message")
                    .and_then(|m| m.get("role"))
                    .and_then(Value::as_str)
                    == Some("assistant");
            let mut texts = Vec::new();
            for block in blocks {
                let Some(kind) = block.get("type").and_then(Value::as_str) else {
                    continue;
                };
                if kind == "text" {
                    if let Some(text) = block.get("text").and_then(Value::as_str) {
                        texts.push(text);
                    }
                }
                if kind == "tool_use" || kind == "tool_use_block" {
                    if let Some(command) = block
                        .get("input")
                        .filter(|v| v.is_object())
                        .and_then(|input| input.get("command"))
                        .and_then(Value::as_str)
                    {
                        let shellish = match block.get("name").and_then(Value::as_str) {
                            None => true,
                            Some(name) => {
                                let lower = name.to_lowercase();
                                ["bash", "shell", "exec", "run"]
                                    .iter()
                                    .any(|part| lower.contains(part))
                            }
                        };
                        if shellish {
                            commands.push(command.to_owned());
                        }
                    }
                }
            }
            if assistant_turn && !texts.is_empty() {
                message = texts.join("\n");
            }
        }
    }
    Ok((message, commands))
}
