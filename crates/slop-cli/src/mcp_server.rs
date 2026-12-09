//! Native MCP stdio server. It does not switch engines after a session begins.
use crate::{config::Config, default_options, harness, mcp_tool, normalize, scan_in};
use serde_json::{json, Value};
use slop_cli::mcp_protocol::{Protocol, MAX_RESPONSE_BYTES};
use slop_core::baseline::js_trim;
use slop_format::{findings_to_text, to_agent, to_rdjson, AgentOptions, Language};
use std::{
    env, fs,
    io::{self, BufRead, Write},
    path::PathBuf,
};

const MAX_LINE: usize = 4 * 1024 * 1024;

fn path_and_root(args: Option<&Value>) -> Result<(String, PathBuf), String> {
    let path = match args.and_then(|v| v.get("path")) {
        None | Some(Value::Null) => ".",
        Some(Value::String(path)) if path.is_empty() => ".",
        Some(Value::String(path)) => path,
        _ => return Err("path must be a string".into()),
    };
    let abs = normalize(&env::current_dir().map_err(|e| e.to_string())?.join(path));
    let meta = match fs::metadata(&abs) {
        Ok(meta) => meta,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(format!("path does not exist: {}", abs.display()));
        }
        Err(error) => return Err(format!("{}: {error}", abs.display())),
    };
    let start = if meta.is_file() {
        abs.parent().ok_or("file has no parent")?
    } else if meta.is_dir() {
        &abs
    } else {
        return Err("path is not a file or directory".into());
    };
    let root = match crate::git_process::run(&["rev-parse", "--show-toplevel"], start, 65536)? {
        Some(output) if output.success => PathBuf::from(js_trim(
            std::str::from_utf8(&output.stdout).map_err(|_| "non-UTF-8 git root")?,
        )),
        Some(_) => start.to_path_buf(),
        None => return Err("git unavailable".into()),
    };
    if !root.is_absolute() {
        return Err("git returned a non-absolute root".into());
    }
    #[cfg(windows)]
    let (abs, root) = {
        slop_core::stable_file::require_existing_path(&abs)?;
        slop_core::stable_file::require_existing_path(&root)?;
        (
            fs::canonicalize(&abs).map_err(|e| e.to_string())?,
            fs::canonicalize(&root).map_err(|e| e.to_string())?,
        )
    };
    Ok((abs.to_str().ok_or("non-UTF-8 path")?.to_owned(), root))
}

fn scanned(args: Option<&Value>, harness: bool, lang: Language) -> Result<String, String> {
    let (path, root) = path_and_root(args)?;
    let mut options = default_options();
    options.paths = vec![path];
    options.language = lang;
    if !harness {
        let findings = match scan_in(&root, &options) {
            Ok(findings) => findings.ok_or("scan unavailable")?,
            Err(error) => {
                // Node prefixes only config-load failures; scan_in loads the config itself.
                if let Err(config_error) = Config::load(&root) {
                    return Err(format!("ошибка конфига: {config_error}"));
                }
                return Err(error);
            }
        };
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
    let config = Config::load(&root).map_err(|e| format!("ошибка конфига: {e}"))?;
    let findings =
        harness::scan(&root, &options, &config, layer, false)?.ok_or("harness unavailable")?;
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
    let name = name
        .and_then(Value::as_str)
        .ok_or("tool name must be a string")?;
    mcp_tool::validate_args(name, args).map_err(str::to_owned)?;
    match name {
        "slop_explain" | "slop_baseline" => mcp_tool::evaluate_server(
            &json!({"name":name,"arguments":args.unwrap_or(&json!({})),"protocolVersion":protocol}),
            lang,
        )
        .ok_or_else(|| "unsupported tool arguments".into()),
        "slop_scan" | "slop_harness" => scanned(args, name == "slop_harness", lang)
            .map(|text| Protocol::tool_result(&text, false, protocol)),
        "slop_mcp_lint" => Ok(match crate::mcp_lint::call(args, lang) {
            Ok(text) => Protocol::tool_result(&text, false, protocol),
            Err(message) => Protocol::tool_result(&message, true, protocol),
        }),
        _ => Err(match lang {
            Language::Ru => format!("неизвестный инструмент {name}"),
            Language::En => format!("unknown tool {name}"),
        }),
    }
}

// Bound input memory and discard the rest of an oversized line before resuming.
fn read_line<R: BufRead>(
    reader: &mut R,
    line: &mut Vec<u8>,
    discarding: &mut bool,
) -> io::Result<Option<bool>> {
    line.clear();
    let mut received = false;
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            return Ok(if received { Some(false) } else { None });
        }
        let end = buf
            .iter()
            .position(|b| *b == b'\n')
            .map(|p| p + 1)
            .unwrap_or(buf.len());
        let finished = buf[end - 1] == b'\n';
        if *discarding {
            reader.consume(end);
            if finished {
                *discarding = false;
            }
            continue;
        }
        received = true;
        let payload = end - usize::from(finished);
        if line.len().saturating_add(payload) > MAX_LINE {
            reader.consume(end);
            *discarding = !finished;
            line.clear();
            return Ok(Some(true));
        }
        line.extend_from_slice(&buf[..payload]);
        reader.consume(end);
        if finished {
            return Ok(Some(false));
        }
    }
}

fn serve<R: BufRead, W: Write>(mut input: R, mut output: W, lang: Language) -> io::Result<()> {
    let mut protocol = Protocol::new(env!("CARGO_PKG_VERSION"));
    let mut line = Vec::new();
    let mut discarding = false;
    while let Some(overflow) = read_line(&mut input, &mut line, &mut discarding)? {
        let response = if overflow {
            Some(
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"MCP message exceeds 4 MiB"}}),
            )
        } else {
            let parsed = std::str::from_utf8(&line).map(js_trim);
            match parsed {
                Ok("") => None,
                Ok(text) => match slop_hook::strict_json::parse_value(text) {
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
            let mut bytes = serde_json::to_vec(&response)?;
            if bytes.len().saturating_add(1) > MAX_RESPONSE_BYTES {
                let id = response.get("id").cloned().unwrap_or(Value::Null);
                bytes = serde_json::to_vec(
                    &json!({"jsonrpc":"2.0","id":id,"error":{"code":-32603,"message":"MCP response exceeds 8 MiB"}}),
                )?;
            }
            output.write_all(&bytes)?;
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
        bytes.extend_from_slice(b"\n{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"ping\"}\n");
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
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2026-07-28\"}}\n",
            "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"slop_explain\",\"arguments\":{\"ruleId\":\"multi-line-comment\"}}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"slop_scan\",\"arguments\":[]}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/call\",\"params\":{\"name\":\"no_such_tool\",\"arguments\":{}}}\n"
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
        assert_eq!(messages[2]["error"]["code"], -32602);
        assert_eq!(messages[3]["error"]["code"], -32602);
    }

    #[test]
    fn modern_discovery_and_stateless_requests_do_not_need_initialize() {
        let meta = json!({"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}});
        let requests = [
            json!({"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":meta.clone()}}),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{"_meta":meta}}),
            json!({"jsonrpc":"2.0","id":3,"method":"no/such-method"}),
        ];
        let input = requests
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        let mut output = Vec::new();
        serve(Cursor::new(input), &mut output, Language::En).unwrap();
        let messages: Vec<Value> = std::str::from_utf8(&output)
            .unwrap()
            .lines()
            .map(|s| serde_json::from_str(s).unwrap())
            .collect();
        assert_eq!(messages[0]["result"]["resultType"], "complete");
        assert_eq!(messages[0]["result"]["ttlMs"], 3_600_000);
        assert_eq!(messages[0]["result"]["cacheScope"], "public");
        assert_eq!(messages[1]["result"]["resultType"], "complete");
        assert_eq!(messages[1]["result"]["ttlMs"], 3_600_000);
        assert_eq!(messages[2]["error"]["code"], -32601);
    }
}
