//! Experimental one-shot MCP tool evaluator; it is not an MCP transport.
use serde_json::Value;
use slop_cli::mcp_protocol::Protocol;
use slop_core::baseline::{entries_in_node_order, js_trim};
use slop_format::{explain_rule, Language};
use std::{
    env,
    io::{self, Read, Write},
    path::PathBuf,
};

#[cfg(not(any(unix, windows)))]
use std::fs;

fn baseline_result() -> Result<String, String> {
    let cwd = env::current_dir().map_err(|e| e.to_string())?;
    let root = match crate::git_process::run(&["rev-parse", "--show-toplevel"], &cwd, 65536)
        .map_err(|e| e.to_string())?
    {
        Some(output) if output.success => {
            let path =
                std::str::from_utf8(&output.stdout).map_err(|_| "non-UTF-8 git root".to_owned())?;
            let root = PathBuf::from(js_trim(path));
            if !root.is_absolute() {
                return Err("git returned a non-absolute root".into());
            }
            root
        }
        Some(_) => cwd,
        None => return Err("git unavailable".into()),
    };
    let path = root.join("stop-ai-slop.baseline.txt");
    #[cfg(any(unix, windows))]
    let bytes = match slop_core::stable_file::read_optional(&path)
        .map_err(|e| format!("{}: {e}", path.display()))?
    {
        Some(snapshot) => snapshot.bytes,
        None => return Ok("baseline пуст".into()),
    };
    #[cfg(not(any(unix, windows)))]
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok("baseline пуст".into()),
        Err(error) => return Err(format!("{}: {error}", path.display())),
    };
    if bytes.contains(&0) {
        return Err("baseline contains NUL".into());
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| "baseline is not UTF-8".to_owned())?;
    validate_baseline_text(text)?;
    let entries = entries_in_node_order(text);
    Ok(if entries.is_empty() {
        "baseline пуст".into()
    } else {
        entries.join("\n")
    })
}

fn validate_baseline_text(text: &str) -> Result<(), String> {
    for (index, raw) in text.split('\n').enumerate() {
        let line = js_trim(raw);
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let valid = if let Some(fp) = line.strip_prefix("fp:") {
            !fp.is_empty()
        } else if let Some((path, number)) = line.rsplit_once(':') {
            !path.is_empty()
                && !path.contains(['\r', '\n', '\u{2028}', '\u{2029}'])
                && !number.is_empty()
                && number.bytes().all(|b| b.is_ascii_digit())
        } else {
            false
        };
        if !valid {
            return Err(format!(
                "slop-gate: stop-ai-slop.baseline.txt:{}: malformed baseline line",
                index + 1
            ));
        }
    }
    Ok(())
}

pub(crate) fn validate_args(name: &str, args: Option<&Value>) -> Result<(), &'static str> {
    let obj = match args {
        None => None,
        Some(Value::Object(obj)) => Some(obj),
        Some(_) => return Err("tool arguments must be an object"),
    };
    let allowed: Option<&[&str]> = match name {
        "slop_scan" => Some(&["path"]),
        "slop_explain" => Some(&["ruleId"]),
        "slop_baseline" => Some(&[]),
        "slop_harness" => Some(&["path", "layer", "format"]),
        _ => None,
    };
    if let (Some(obj), Some(allowed)) = (obj, allowed) {
        if obj.keys().any(|key| !allowed.contains(&key.as_str())) {
            return Err("unknown tool argument");
        }
    }
    let get = |key: &str| obj.and_then(|value| value.get(key));
    if matches!(name, "slop_scan" | "slop_harness")
        && get("path").is_some_and(|value| !value.is_string())
    {
        return Err("path must be a string");
    }
    if name == "slop_explain"
        && get("ruleId")
            .and_then(Value::as_str)
            .is_none_or(str::is_empty)
    {
        return Err("ruleId must be a non-empty string");
    }
    if name == "slop_harness" {
        if get("layer").is_some_and(|value| {
            value
                .as_str()
                .is_none_or(|s| !["all", "integrity", "arch", "drift", "clones"].contains(&s))
        }) {
            return Err("unsupported layer");
        }
        if get("format").is_some_and(|value| {
            value
                .as_str()
                .is_none_or(|s| !["agent", "text", "json"].contains(&s))
        }) {
            return Err("unsupported format");
        }
    }
    Ok(())
}

pub(crate) fn evaluate(request: &Value, lang: Language) -> Option<Value> {
    evaluate_mode(request, lang, false)
}

// The stdio server reports baseline I/O failures; the one-shot evaluator returns None for Node fallback.
pub(crate) fn evaluate_server(request: &Value, lang: Language) -> Option<Value> {
    evaluate_mode(request, lang, true)
}

fn evaluate_mode(request: &Value, lang: Language, server: bool) -> Option<Value> {
    let obj = request.as_object()?;
    let protocol = obj.get("protocolVersion").and_then(Value::as_str);
    let name = obj.get("name")?.as_str()?;
    if let Err(error) = validate_args(name, obj.get("arguments")) {
        return Some(Protocol::tool_result(error, true, protocol));
    }
    let (text, error) = match name {
        "slop_explain" => {
            let id = obj.get("arguments").and_then(|args| args.get("ruleId"));
            let id = match id {
                None | Some(Value::Null) => "",
                Some(Value::String(id)) => id.as_str(),
                _ => return None,
            };
            if id.is_empty() {
                return Some(Protocol::tool_result(
                    "ruleId must be a non-empty string",
                    true,
                    protocol,
                ));
            }
            match explain_rule(id, lang) {
                Some(text) => (text, false),
                None => ("правило не найдено".into(), true),
            }
        }
        "slop_baseline" => match baseline_result() {
            Ok(text) => (text, false),
            Err(error) => {
                if !server && !error.contains("malformed baseline line") {
                    return None;
                }
                return Some(Protocol::tool_result(
                    &format!("baseline read failed: {error}"),
                    true,
                    protocol,
                ));
            }
        },
        _ => return None,
    };
    Some(Protocol::tool_result(&text, error, protocol))
}

pub fn run(lang: Language) -> Option<u8> {
    let mut bytes = Vec::new();
    io::stdin().read_to_end(&mut bytes).ok()?;
    let request: Value = serde_json::from_slice(&bytes).ok()?;
    let result = evaluate(&request, lang)?;
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &result).ok()?;
    writeln!(out).ok()?;
    Some(0)
}
