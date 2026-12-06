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

fn baseline() -> Option<String> {
    let cwd = env::current_dir().ok()?;
    let root = match crate::git_process::run(&["rev-parse", "--show-toplevel"], &cwd, 65536).ok()? {
        Some(output) if output.success => {
            let path = std::str::from_utf8(&output.stdout).ok()?;
            let root = PathBuf::from(js_trim(path));
            if !root.is_absolute() {
                return None;
            }
            root
        }
        Some(_) => cwd,
        None => return None,
    };
    let path = root.join("stop-ai-slop.baseline.txt");
    #[cfg(any(unix, windows))]
    let bytes = match slop_core::stable_file::read_optional(&path).ok()? {
        Some(snapshot) => snapshot.bytes,
        None => return Some("baseline пуст".into()),
    };
    #[cfg(not(any(unix, windows)))]
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Some("baseline пуст".into())
        }
        Err(_) => return None,
    };
    if bytes.contains(&0) {
        return None;
    }
    let text = std::str::from_utf8(&bytes).ok()?;
    let entries = entries_in_node_order(text);
    Some(if entries.is_empty() {
        "baseline пуст".into()
    } else {
        entries.join("\n")
    })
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
        "slop_baseline" => (baseline()?, false),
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
