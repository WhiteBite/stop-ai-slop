//! Native MCP stdio server. It does not switch engines after a session begins.
use crate::{
    arch_scan, clone_scan, config::Config, default_options, drift_scan, integrity_scan, mcp_tool,
    normalize, scan_in,
};
use serde_json::{json, Value};
use slop_cli::mcp_protocol::Protocol;
use slop_core::baseline::js_trim;
use slop_format::{findings_to_text, to_agent, to_rdjson, AgentOptions, Language};
use std::{
    env, fs,
    io::{self, BufRead, Write},
    path::PathBuf,
    process::{Command, Stdio},
};

const MAX_LINE: usize = 8 * 1024 * 1024;

fn path_and_root(args: Option<&Value>) -> Result<(String, PathBuf), String> {
    let path = match args.and_then(|v| v.get("path")) {
        None | Some(Value::Null) => ".",
        Some(Value::String(path)) if path.is_empty() => ".",
        Some(Value::String(path)) => path,
        _ => return Err("path must be a string".into()),
    };
    let abs = normalize(&env::current_dir().map_err(|e| e.to_string())?.join(path));
    let meta = fs::metadata(&abs).map_err(|e| format!("{}: {e}", abs.display()))?;
    let start = if meta.is_file() {
        abs.parent().ok_or("file has no parent")?
    } else if meta.is_dir() {
        &abs
    } else {
        return Err("path is not a file or directory".into());
    };
    let root = match Command::new("git")
        .args(["rev-parse", "--show-toplevel"])
        .current_dir(start)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    {
        Ok(output) if output.status.success() => PathBuf::from(js_trim(
            std::str::from_utf8(&output.stdout).map_err(|_| "non-UTF-8 git root")?,
        )),
        _ => start.to_path_buf(),
    };
    Ok((abs.to_str().ok_or("non-UTF-8 path")?.to_owned(), root))
}

fn scanned(args: Option<&Value>, harness: bool, lang: Language) -> Result<String, String> {
    let (path, root) = path_and_root(args)?;
    let mut options = default_options();
    options.paths = vec![path];
    options.language = lang;
    if !harness {
        let findings = scan_in(&root, &options)?.ok_or("scan unavailable")?;
        return Ok(findings_to_text(&findings, false, lang));
    }
    let layer = match args.and_then(|v| v.get("layer")) {
        None | Some(Value::Null) => "all",
        Some(Value::String(value)) => value,
        _ => return Err("layer must be a string".into()),
    };
    let format = match args.and_then(|v| v.get("format")) {
        None | Some(Value::Null) => "agent",
        Some(Value::String(value)) => value,
        _ => return Err("format must be a string".into()),
    };
    if !["all", "integrity", "arch", "drift", "clones"].contains(&layer) {
        return Err(format!("unsupported layer: {layer}"));
    }
    if !["agent", "text", "json"].contains(&format) {
        return Err(format!("unsupported format: {format}"));
    }
    let config = Config::load(&root)?;
    let mut findings = Vec::new();
    if layer == "all" || layer == "integrity" {
        findings.extend(integrity_scan(&root, &options, &config)?.ok_or("integrity unavailable")?);
    }
    if layer == "all" || layer == "arch" {
        findings.extend(arch_scan(&root, &options, &config)?.ok_or("arch unavailable")?);
    }
    if layer == "all" || layer == "drift" {
        findings.extend(drift_scan(&root, &options, &config)?.ok_or("drift unavailable")?);
    }
    if layer == "all" || layer == "clones" {
        findings.extend(clone_scan(&root, &options, &config)?.ok_or("clones unavailable")?);
    }
    Ok(match format {
        "json" => to_rdjson(&findings),
        "text" => findings_to_text(&findings, false, lang),
        _ => to_agent(
            &findings,
            AgentOptions {
                language: lang,
                ..Default::default()
            },
        ),
    })
}

fn call_tool(
    name: Option<&Value>,
    args: Option<&Value>,
    protocol: Option<&str>,
    lang: Language,
) -> Result<Value, String> {
    if args.is_some_and(|v| !v.is_null() && !v.is_object()) {
        return Err("tool arguments must be an object".into());
    }
    let name = name
        .and_then(Value::as_str)
        .ok_or("tool name must be a string")?;
    match name {
        "slop_explain" | "slop_baseline" => mcp_tool::evaluate(
            &json!({"name":name,"arguments":args,"protocolVersion":protocol}),
            lang,
        )
        .ok_or_else(|| "unsupported tool arguments or baseline I/O".into()),
        "slop_scan" | "slop_harness" => scanned(args, name == "slop_harness", lang)
            .map(|text| Protocol::tool_result(&text, false, protocol)),
        _ => Err(format!("unknown tool: {name}")),
    }
}

// Bound input memory and discard the rest of an oversized line before resuming.
fn read_line<R: BufRead>(reader: &mut R, line: &mut Vec<u8>) -> io::Result<Option<bool>> {
    line.clear();
    let mut overflow = false;
    let mut received = false;
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            return Ok(if received { Some(overflow) } else { None });
        }
        received = true;
        let end = buf
            .iter()
            .position(|b| *b == b'\n')
            .map(|p| p + 1)
            .unwrap_or(buf.len());
        let finished = buf[end - 1] == b'\n';
        if line.len().saturating_add(end) > MAX_LINE {
            overflow = true;
        }
        if !overflow {
            line.extend_from_slice(&buf[..end]);
        }
        reader.consume(end);
        if finished {
            return Ok(Some(overflow));
        }
    }
}

fn serve<R: BufRead, W: Write>(mut input: R, mut output: W, lang: Language) -> io::Result<()> {
    let mut protocol = Protocol::new(env!("CARGO_PKG_VERSION"));
    let mut line = Vec::new();
    while let Some(overflow) = read_line(&mut input, &mut line)? {
        let response = if overflow {
            Some(
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Input line too large"}}),
            )
        } else {
            let parsed = std::str::from_utf8(&line).map(js_trim);
            match parsed {
                Ok("") => None,
                Ok(text) => match serde_json::from_str::<Value>(text) {
                    Ok(msg) => protocol.handle(&msg, |name, args, version| {
                        call_tool(name, args, version, lang)
                    }),
                    Err(_) => Some(
                        json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
                    ),
                },
                Err(_) => Some(
                    json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
                ),
            }
        };
        if let Some(response) = response {
            serde_json::to_writer(&mut output, &response)?;
            writeln!(output)?;
            output.flush()?;
        }
    }
    Ok(())
}

pub fn run(lang: Language) -> u8 {
    match serve(io::stdin().lock(), io::stdout().lock(), lang) {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("native MCP I/O error: {error}");
            2
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn recovers_after_invalid_and_oversized_input() {
        let mut bytes = vec![0xff, b'\n'];
        bytes.extend(vec![b'x'; MAX_LINE + 2]);
        bytes.extend_from_slice(b"\n{\"id\":7,\"method\":\"ping\"}\n");
        let mut output = Vec::new();
        serve(Cursor::new(bytes), &mut output, Language::En).unwrap();
        let messages: Vec<Value> = std::str::from_utf8(&output)
            .unwrap()
            .lines()
            .map(|s| serde_json::from_str(s).unwrap())
            .collect();
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[0]["error"]["code"], -32700);
        assert_eq!(messages[1]["error"]["code"], -32600);
        assert_eq!(messages[2]["id"], 7);
        assert_eq!(messages[2]["result"], json!({}));
    }

    #[test]
    fn tool_validation_and_negotiation_are_explicit() {
        let mut output = Vec::new();
        let input = concat!(
            "{\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2026-07-28\"}}\n",
            "{\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"slop_explain\",\"arguments\":{\"ruleId\":\"multi-line-comment\"}}}\n",
            "{\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"slop_scan\",\"arguments\":[]}}\n"
        );
        serve(Cursor::new(input), &mut output, Language::En).unwrap();
        let messages: Vec<Value> = std::str::from_utf8(&output)
            .unwrap()
            .lines()
            .map(|s| serde_json::from_str(s).unwrap())
            .collect();
        assert_eq!(messages[0]["result"]["protocolVersion"], "2026-07-28");
        assert_eq!(messages[1]["result"]["resultType"], "complete");
        assert!(messages[1]["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("multi-line-comment"));
        assert_eq!(messages[2]["result"]["isError"], true);
    }
}
