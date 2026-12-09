//! Infrastructure error taxonomy mirrored from the Node CLI (skill/scripts/src/runtime/i18n.mjs).

pub const GIT_MISSING: &str = "SLOP-E-GIT-MISSING";
pub const GIT_TIMEOUT: &str = "SLOP-E-GIT-TIMEOUT";
pub const CONFIG_INVALID: &str = "SLOP-E-CONFIG-INVALID";
pub const CONFIG_KEY_UNKNOWN: &str = "SLOP-E-CONFIG-KEY-UNKNOWN";
pub const SCAN_SCOPE_EXCEEDED: &str = "SLOP-E-SCAN-SCOPE-EXCEEDED";
pub const BASELINE_INVALID: &str = "SLOP-E-BASELINE-INVALID";
pub const BASELINE_UNREADABLE: &str = "SLOP-E-BASELINE-UNREADABLE";
pub const RECEIPT_INVALID: &str = "SLOP-E-RECEIPT-INVALID";
pub const HOOK_PAYLOAD_MALFORMED: &str = "SLOP-E-HOOK-PAYLOAD-MALFORMED";
pub const INPUT_FILE_UNREADABLE: &str = "SLOP-E-INPUT-FILE-UNREADABLE";
pub const OUTPUT_UNWRITABLE: &str = "SLOP-E-OUTPUT-UNWRITABLE";

pub fn remediation(code: &str) -> Option<&'static str> {
    Some(match code {
        GIT_MISSING => "git executable not found on PATH. Install git (https://git-scm.com/downloads) or add it to PATH and re-run; without git, --staged, --diff and repository file collection are unavailable",
        GIT_TIMEOUT => "a git command exceeded its time or output budget. Check for a hung git (fsmonitor, antivirus, large binaries) and retry; if it persists, narrow the scan scope",
        CONFIG_INVALID => "fix the value at the reported file and line; valid keys and shapes are in schema/stop-ai-slop.schema.json",
        CONFIG_KEY_UNKNOWN => "remove or rename the key at the reported line; the full list of valid keys is in schema/stop-ai-slop.schema.json and --help output",
        SCAN_SCOPE_EXCEEDED => "narrow the scan scope: add directories to excludePaths in .stop-ai-slop.yaml, or scan a subdirectory by passing it as a positional path",
        BASELINE_INVALID => "the baseline file is corrupt or written by another version; regenerate it with scan --baseline-write --force --reset",
        BASELINE_UNREADABLE => "stop-ai-slop.baseline.txt could not be read; check file permissions or recreate it with scan --baseline-write --force --reset",
        RECEIPT_INVALID => "the receipt is corrupt or fails trust verification; issue a fresh receipt by re-running --verify and validate it with --check-receipt",
        HOOK_PAYLOAD_MALFORMED => "hook stdin does not match the documented JSON protocol; reinstall hooks or check the harness against docs/HARNESS_SUPPORT.md",
        INPUT_FILE_UNREADABLE => "the input file cannot be read; check that the path exists, is a file (not a directory) and the process has read permission",
        OUTPUT_UNWRITABLE => "the output file could not be written; check directory permissions, free disk space and that the file is not open in another program",
        _ => return None,
    })
}

pub fn is_known_code(code: &str) -> bool {
    remediation(code).is_some()
}

/// `slop-gate: {message} [{code}]`; emit_error appends the remediation line.
pub fn tagged(code: &str, message: &str) -> String {
    format!("slop-gate: {message} [{code}]")
}

pub fn extract_code(message: &str) -> Option<&str> {
    let start = message.find("[SLOP-E-")? + 1;
    let end = message[start..].find(']')? + start;
    let code = &message[start..end];
    if is_known_code(code) {
        Some(code)
    } else {
        None
    }
}

pub fn error_json(code: &str, message: &str) -> String {
    let rem = remediation(code).unwrap_or("");
    format!(
        "{{\"error\":{{\"code\":{},\"message\":{},\"remediation\":{}}}}}",
        json_escape(code),
        json_escape(message),
        json_escape(rem)
    )
}

fn json_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// stderr always carries the human line; machine formats additionally get one
/// structured error object on stdout (infra errors abort before findings output).
pub fn emit_error(message: &str, format: &str) {
    if message.starts_with("slop-gate:") {
        eprintln!("{message}");
    } else {
        eprintln!("slop-gate: {message}");
    }
    if let Some(code) = extract_code(message) {
        if let Some(rem) = remediation(code) {
            eprintln!("slop-gate: remediation: {rem}");
        }
        if matches!(format, "json" | "sarif" | "agent") {
            println!("{}", error_json(code, message));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_code_extraction() {
        let msg = tagged(SCAN_SCOPE_EXCEEDED, "scan scope exceeds 256 MiB");
        assert_eq!(extract_code(&msg), Some(SCAN_SCOPE_EXCEEDED));
        assert!(msg.starts_with("slop-gate: scan scope exceeds 256 MiB ["));
        assert!(extract_code("plain error").is_none());
        assert!(extract_code("[SLOP-E-BOGUS] x").is_none());
    }

    #[test]
    fn json_shape() {
        let out = error_json(GIT_MISSING, "spawn git ENOENT \"quoted\"");
        assert!(out.starts_with("{\"error\":{\"code\":\"SLOP-E-GIT-MISSING\""));
        assert!(out.contains("\\\"quoted\\\""));
    }
}
