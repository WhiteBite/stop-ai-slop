//! Experimental one-shot MCP tool evaluator; it is not an MCP transport.
use serde_json::Value;
use slop_cli::mcp_protocol::Protocol;
use slop_core::baseline::{entries_in_node_order, js_trim};
use slop_format::{explain_rule, Language};
use std::{
    env,
    io::{self, Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
};

#[cfg(not(unix))]
use std::fs;

fn baseline() -> Option<String> {
    let cwd = env::current_dir().ok()?;
    let root = match Command::new("git")
        .args(["rev-parse", "--show-toplevel"])
        .current_dir(&cwd)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    {
        Ok(output) if output.status.success() => {
            let path = std::str::from_utf8(&output.stdout).ok()?;
            PathBuf::from(js_trim(path))
        }
        _ => cwd,
    };
    let path = root.join("stop-ai-slop.baseline.txt");
    #[cfg(unix)]
    let bytes = match slop_core::stable_file::read_optional(&path).ok()? {
        Some(snapshot) => snapshot.bytes,
        None => return Some("baseline пуст".into()),
    };
    #[cfg(not(unix))]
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

pub(crate) fn evaluate(request: &Value, lang: Language) -> Option<Value> {
    let obj = request.as_object()?;
    let protocol = obj.get("protocolVersion").and_then(Value::as_str);
    let name = obj.get("name")?.as_str()?;
    let (text, error) = match name {
        "slop_explain" => {
            let id = obj.get("arguments").and_then(|args| args.get("ruleId"));
            let id = match id {
                None | Some(Value::Null) => "",
                Some(Value::String(id)) => id.as_str(),
                _ => return None,
            };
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
