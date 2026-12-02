//! Test-only line driver with a stub tool. This is NOT an MCP implementation.
use serde_json::{json, Value};
use slop_cli::mcp_protocol;
use std::io::{self, BufRead, Write};

fn main() -> io::Result<()> {
    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    let mut protocol = mcp_protocol::Protocol::new("test-version");
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let response = match serde_json::from_str::<Value>(&line) {
            Ok(msg) => protocol.handle(&msg, |name, args, version| {
                if name.and_then(Value::as_str) == Some("throw") {
                    return Err("stub failure".into());
                }
                Ok(mcp_protocol::Protocol::tool_result(
                    &json!({"name":name,"args":args,"protocolVersion":version}).to_string(),
                    name.and_then(Value::as_str) == Some("error"),
                    version,
                ))
            }),
            Err(_) => Some(
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
            ),
        };
        if let Some(response) = response {
            serde_json::to_writer(&mut stdout, &response)?;
            writeln!(stdout)?;
            stdout.flush()?;
        }
    }
    Ok(())
}
