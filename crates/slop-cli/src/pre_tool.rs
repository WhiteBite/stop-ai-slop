//! Experimental native pre-tool protocol; `None` delegates to Node.
use crate::{default_language, normalize, relative, root_dir, root_dir_at};
use slop_core::{
    cmp_js_strings,
    diskio::decode_text,
    generated::{is_generated_file, parse_gitattributes, GeneratedOptions},
    sha256, stable_file,
};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    env,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

// Node compares resolve() output: separator-normalized, trailing separators stripped.
fn node_resolved(path: &str) -> String {
    #[cfg(windows)]
    {
        let unified: String = path.replace('/', "\\");
        let stripped = unified.trim_end_matches('\\');
        if stripped.len() <= 2 && unified.len() > stripped.len() {
            return unified;
        }
        stripped.to_owned()
    }
    #[cfg(not(windows))]
    {
        let stripped = path.trim_end_matches('/');
        if stripped.is_empty() {
            return "/".to_owned();
        }
        stripped.to_owned()
    }
}

// Mirrors the cli.mjs path-base note printed before any hook dispatch.
fn path_base_warning(cwd: &Path, lang: slop_format::Language) -> Option<String> {
    let base = env::var("STOP_AI_SLOP_PATH_BASE").ok().unwrap_or_default();
    if !base.is_empty() && base != "cwd" {
        return None;
    }
    let cwd_text = cwd.to_str()?.to_owned();
    let root_text = match crate::git_process::run(&["rev-parse", "--show-toplevel"], cwd, 65536) {
        Ok(Some(out)) if out.success => {
            let text = String::from_utf8_lossy(&out.stdout).trim().to_owned();
            if Path::new(&text).is_absolute() {
                text
            } else {
                cwd_text.clone()
            }
        }
        _ => cwd_text.clone(),
    };
    if node_resolved(&cwd_text) == node_resolved(&root_text) {
        return None;
    }
    Some(match lang {
        slop_format::Language::En => {
            format!("slop-gate: path base=cwd: CLI paths resolve from {cwd_text}; repository root: {root_text}\n")
        }
        slop_format::Language::Ru => {
            format!("slop-gate: path base=cwd: пути CLI разрешаются от {cwd_text}; корень репозитория: {root_text}\n")
        }
    })
}

fn hook_js_string(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Null => String::new(),
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Bool(v) => v.to_string(),
        serde_json::Value::Number(v) => v.to_string(),
        serde_json::Value::Object(_) => "[object Object]".to_owned(),
        serde_json::Value::Array(items) => items
            .iter()
            .map(hook_js_string)
            .collect::<Vec<_>>()
            .join(","),
    }
}

fn read_only_tool_name(name: &str) -> bool {
    if name.is_empty() {
        return true;
    }
    let lower = name.to_lowercase();
    [
        "read", "view", "grep", "search", "glob", "list", "ls", "bash", "shell", "exec", "run",
        "fetch", "web", "think", "todo", "plan",
    ]
    .iter()
    .any(|part| lower.contains(part))
}

// JS slice(0, 80) counts UTF-16 code units, not scalar values.
fn js_prefix_80(text: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().take(80).collect();
    String::from_utf16_lossy(&units)
}

fn disk_text(path: &Path) -> Result<Option<String>, ()> {
    let Some(input) = stable_file::read_optional(path).map_err(|_| ())? else {
        return Ok(None);
    };
    let bytes = input.bytes;
    // JS strings can retain unpaired UTF-16 code units, which Rust strings cannot.
    if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
        let little = bytes[0] == 0xff;
        let units: Vec<_> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| {
                if little {
                    u16::from_le_bytes([c[0], c[1]])
                } else {
                    u16::from_be_bytes([c[0], c[1]])
                }
            })
            .collect();
        if char::decode_utf16(units).any(|c| c.is_err()) {
            return Err(());
        }
    }
    Ok(Some(decode_text(&bytes)))
}

fn state_path(root: &Path) -> Option<PathBuf> {
    if let Some(state) = env::var_os("STOP_AI_SLOP_STATE").filter(|s| !s.is_empty()) {
        return Some(state.into());
    }
    // Node hashes resolve(root) and uses os.tmpdir(); std::env::temp_dir matches both halves.
    let root = root.to_str()?;
    let hash = sha256::hex(&sha256::digest(node_resolved(root).as_bytes()));
    Some(env::temp_dir().join(format!("stop-ai-slop-breaker-{}.json", &hash[..12])))
}

fn safe_path_pattern(value: &str, wildcards: bool) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_/.".contains(&c) || (wildcards && c == b'*'))
}

fn safe_rule_entry(value: &str) -> bool {
    let Some((id, severity)) = value.split_once(": ") else {
        return false;
    };
    !id.is_empty()
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"-_/".contains(&c))
        && ["off", "warning", "error", "advisory"].contains(&severity)
}

// Restrict the native parser to an audited subset; delegate other config to Node.
pub(crate) fn hook_config(root: &Path) -> Option<crate::config::Config> {
    let path = root.join(".stop-ai-slop.yaml");
    let Some(input) = stable_file::read_optional(&path).ok()? else {
        return Some(Default::default());
    };
    if input.bytes.contains(&0) {
        return None;
    }
    let text = String::from_utf8(input.bytes).ok()?;
    // Node strips a leading BOM before parsing the hook config subset.
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let mut section = "";
    let mut sub = "";
    for raw in text.split('\n') {
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        if raw.trim().is_empty() || raw.trim_start().starts_with('#') {
            continue;
        }
        if raw.starts_with(' ') {
            if section == "overrides" {
                if let Some(path) = raw.strip_prefix("  - paths:") {
                    if !path.is_empty()
                        && (!path.starts_with(' ') || !safe_path_pattern(&path[1..], true))
                    {
                        return None;
                    }
                    sub = "paths";
                } else if raw == "    rules:" && !sub.is_empty() {
                    sub = "rules";
                } else if let Some(path) = raw.strip_prefix("    - ") {
                    if sub != "paths" || !safe_path_pattern(path, true) {
                        return None;
                    }
                } else {
                    let entry = raw.strip_prefix("      ")?;
                    if sub != "rules" || !safe_rule_entry(entry) {
                        return None;
                    }
                }
            } else {
                let body = raw.strip_prefix("  ")?;
                match section {
                    "rules" | "harnessRules" if safe_rule_entry(body) => (),
                    "generatedPaths" | "excludePaths"
                        if body
                            .strip_prefix("- ")
                            .is_some_and(|p| safe_path_pattern(p, false)) => {}
                    _ => return None,
                }
            }
        } else {
            section = "";
            sub = "";
            if let Some(name) = raw.strip_suffix(':') {
                if [
                    "rules",
                    "harnessRules",
                    "generatedPaths",
                    "excludePaths",
                    "overrides",
                ]
                .contains(&name)
                {
                    section = name;
                } else {
                    return None;
                }
            } else if matches!(raw, "scanGenerated: true" | "scanGenerated: false") {
            } else if let Some(n) = raw.strip_prefix("maxCommentLength: ") {
                if n.is_empty()
                    || !n.bytes().all(|c| c.is_ascii_digit())
                    || n.parse::<usize>()
                        .ok()
                        .filter(|n| *n > 0 && *n <= 1_000_000)
                        .is_none()
                {
                    return None;
                }
            } else {
                let pattern = raw.strip_prefix("ticketPattern: ")?;
                let pattern = if (pattern.starts_with('\'') && pattern.ends_with('\''))
                    || (pattern.starts_with('"') && pattern.ends_with('"'))
                {
                    pattern.get(1..pattern.len().checked_sub(1)?)?
                } else {
                    pattern
                };
                if pattern.is_empty()
                    || pattern.len() > 128
                    || !pattern
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"-_[]{}+*?".contains(&c))
                {
                    return None;
                }
            }
        }
    }
    crate::config::Config::parse(root, text).ok()
}

// Validate nested metadata before changing hook state; unsafe inputs delegate to Node.
fn preflight_nested_attributes(
    root: &Path,
    rel: &str,
    seen: &mut HashSet<PathBuf>,
    total: &mut usize,
) -> Option<()> {
    if Path::new(rel).is_absolute()
        || rel
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == "..")
    {
        return Some(()); // no root exemption can apply to this path
    }
    let parts: Vec<_> = rel.split('/').collect();
    if parts.len() > 129 || (cfg!(windows) && rel.contains('\\')) {
        return None;
    }
    let mut dir = root.to_path_buf();
    for part in &parts[..parts.len().saturating_sub(1)] {
        dir.push(part);
        let path = dir.join(".gitattributes");
        if !seen.insert(path.clone()) {
            continue;
        }
        if seen.len() > 10_000 {
            return None;
        }
        if let Some(snapshot) = stable_file::read_optional(&path).ok()? {
            *total = total.checked_add(snapshot.bytes.len())?;
            if *total > 16 * 1024 * 1024
                || snapshot.bytes.contains(&0)
                || std::str::from_utf8(&snapshot.bytes).is_err()
            {
                return None;
            }
        }
    }
    Some(())
}

pub fn run() -> Option<u8> {
    let mut payload = Vec::new();
    io::stdin()
        .take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut payload)
        .ok()?;
    if payload.len() > 4 * 1024 * 1024 || payload.contains(&0) {
        return None;
    }
    // Delegate unsupported JSON rather than treating it as a safe edit.
    let payload = std::str::from_utf8(&payload).ok()?;
    let parsed = slop_hook::strict_json::parse_object(payload).ok()?;
    let envelope = slop_hook::normalize_hook_envelope(&parsed);
    let cwd = env::current_dir().ok()?;
    cwd.to_str()?;
    let warning = path_base_warning(&cwd, default_language()).unwrap_or_default();
    let root = match &envelope.cwd {
        Some(dir) => root_dir_at(Path::new(dir)).ok()?,
        None => root_dir().ok()?,
    };
    root.to_str()?;
    // Invalid or unsupported configurations delegate before any state change.
    let config = hook_config(&root)?;
    let attrs = match stable_file::read_optional(&root.join(".gitattributes")).ok()? {
        None => Vec::new(),
        Some(input) => {
            if input.bytes.contains(&0) {
                return None;
            }
            let text = std::str::from_utf8(&input.bytes)
                .ok()?
                .trim_start_matches('\u{feff}');
            let patterns = parse_gitattributes(text);
            if patterns.len() > 1024
                || patterns
                    .iter()
                    .any(|p| p.pattern.encode_utf16().count() > 512)
            {
                return None;
            }
            patterns
        }
    };
    let generated = GeneratedOptions {
        git_attributes: &attrs,
        root: Some(&root),
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
        ..Default::default()
    };
    let disk = RefCell::new(HashMap::<String, Option<String>>::new());
    let failed = RefCell::new(false);
    let read = |file: &str| {
        if let Some(text) = disk.borrow().get(file) {
            return text.clone();
        }
        let result = disk_text(&normalize(&cwd.join(file)));
        if result.is_err() {
            *failed.borrow_mut() = true;
        }
        let text = result.ok().flatten();
        disk.borrow_mut().insert(file.to_owned(), text.clone());
        text
    };
    // Prime reads before generated checks so I/O failures cannot authorize edits.
    let facts = slop_hook::extract(payload, read).ok()?;
    if *failed.borrow() {
        return None;
    }
    // An unshaped, non-read-only tool is a loud pass, never a silent one.
    if facts["shape"].is_null() {
        let full = hook_js_string(&envelope.tool_name);
        let name = js_prefix_80(&full);
        if !read_only_tool_name(&full.to_lowercase()) {
            let _ = io::stderr().write_all(
                format!("{warning}slop-gate: unknown tool \"{name}\" cannot be evaluated, failing open\n")
                    .as_bytes(),
            );
        } else if !warning.is_empty() {
            let _ = io::stderr().write_all(warning.as_bytes());
        }
        return Some(0);
    }
    let disabled = env::var("STOP_AI_SLOP_NO_BREAKER").ok().as_deref() == Some("1");
    let extracted: Vec<&serde_json::Value> = match &facts["extracted"] {
        serde_json::Value::Array(items) => items.iter().collect(),
        serde_json::Value::Object(_) => vec![&facts["extracted"]],
        _ => Vec::new(),
    };
    let mut nested_seen = HashSet::new();
    let mut nested_bytes = 0usize;
    for entry in extracted {
        if let Some(file) = entry.get("filePath").and_then(serde_json::Value::as_str) {
            let rel = relative(&root, &normalize(&cwd.join(file)));
            let len = rel.encode_utf16().count().saturating_add(1);
            let cost = attrs.iter().fold(0usize, |sum, p| {
                sum.saturating_add(
                    (p.pattern.encode_utf16().count().saturating_add(3)).saturating_mul(len),
                )
            });
            if cost > 4 * 1024 * 1024 {
                return None;
            }
            if !attrs.is_empty() {
                preflight_nested_attributes(&root, &rel, &mut nested_seen, &mut nested_bytes)?;
            }
        }
    }
    // With breaker enabled, replaying after partial state writes is unsafe.
    // A patch payload the parser cannot read is a loud pass, matching patchParseFailed.
    if facts["shape"] == "apply_patch" {
        let empty = match &facts["extracted"] {
            serde_json::Value::Array(items) => items.is_empty(),
            _ => true,
        };
        if empty {
            let text = ["command", "input", "patch", "text"]
                .iter()
                .find_map(|key| envelope.tool_input.get(*key)?.as_str());
            let parse_failed = match text {
                None => true,
                Some(text) => {
                    if !text.contains("*** Begin Patch") {
                        false
                    } else {
                        let mut directive = false;
                        let mut content = false;
                        let mut end = false;
                        for line in text.split('\n') {
                            let line = line.strip_suffix('\r').unwrap_or(line);
                            if line.starts_with("*** Add File: ")
                                || line.starts_with("*** Update File: ")
                                || line.starts_with("*** Delete File: ")
                            {
                                directive = true;
                            } else if line.starts_with("*** End Patch") {
                                end = true;
                            } else if line.starts_with('+') {
                                content = true;
                            }
                        }
                        !directive || (!content && !end)
                    }
                }
            };
            if parse_failed {
                let _ = io::stderr().write_all(
                    format!("{warning}slop-gate: could not evaluate patch payload, failing open\n")
                        .as_bytes(),
                );
            } else if !warning.is_empty() {
                let _ = io::stderr().write_all(warning.as_bytes());
            }
            return Some(0);
        }
    }
    if !disabled && facts["shape"] == "apply_patch" && facts["extracted"].as_array()?.len() > 1 {
        return None;
    }
    let groups = slop_hook::evaluate_with(
        payload,
        read,
        |file, lines| {
            let abs = normalize(&cwd.join(file));
            let rel = relative(&root, &abs);
            let text = read(file);
            let fallback = lines.join("\n");
            match is_generated_file(&rel, text.as_deref().unwrap_or(&fallback), &generated) {
                Ok(value) => value,
                Err(_) => {
                    *failed.borrow_mut() = true;
                    false
                }
            }
        },
        env::var("STOP_AI_SLOP_INTEGRITY").ok().as_deref() == Some("1"),
        &slop_core::marker_scan::MarkerOptions {
            max_length: config.max_length,
            ticket_pattern: config.ticket_pattern.as_ref(),
            ..Default::default()
        },
        |file, mut findings| {
            let rel = relative(&root, &normalize(&cwd.join(file)));
            for finding in &mut findings {
                finding.rel = rel.clone();
            }
            config.apply(findings)
        },
    )
    .ok()?;
    if *failed.borrow() {
        return None;
    }
    // Enforce the no-delegation-after-write invariant even if extraction gains
    // a new multi-file shape. Later per-group reads can still delegate.
    if !disabled && groups.len() > 1 {
        return None;
    }
    let mut stderr = String::new();
    let mut blocked = false;
    for group in groups {
        let normalized = normalize(&cwd.join(&group.file_path));
        let normalized = normalized.to_str()?;
        let now = i64::try_from(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .ok()?
                .as_millis(),
        )
        .ok()?;
        let path = state_path(&root)?;
        if group.findings.is_empty() {
            let result =
                slop_hook::breaker::record_pass_at(&path, normalized, now, disabled).ok()?;
            if result.is_err() {
                let _ = io::stderr().write_all(
                    format!("{warning}slop-gate: native breaker state write failed; blocking\n")
                        .as_bytes(),
                );
                return Some(2);
            }
        } else {
            let mut rules: Vec<_> = group.findings.iter().map(|f| f.rule.clone()).collect();
            rules.sort_by(|a, b| cmp_js_strings(a, b));
            rules.dedup();
            let record =
                slop_hook::breaker::record_block_at(&path, normalized, &rules, now, disabled)
                    .ok()?;
            let msg = slop_hook::format_hook_findings(
                &group.file_path,
                &group.findings,
                group.patch,
                "slop-gate",
                default_language(),
            );
            stderr.push_str(&msg);
            if record.write_result.is_err() {
                stderr.push_str("\nslop-gate: native breaker state write failed; blocking\n");
                let _ = io::stderr().write_all(warning.as_bytes());
                let _ = io::stderr().write_all(stderr.as_bytes());
                return Some(2);
            }
            if record.tripped {
                stderr.push('\n');
                stderr.push_str(&slop_hook::format_loop_banner(
                    &group.file_path,
                    &rules,
                    record.count,
                    default_language(),
                ));
            }
            stderr.push('\n');
            blocked = true;
        }
    }
    let _ = io::stderr().write_all(warning.as_bytes());
    let _ = io::stderr().write_all(stderr.as_bytes());
    if blocked && envelope.copilot_native {
        // Copilot native merges a stdout deny-JSON with the exit-2 deny.
        let reason = stderr.strip_suffix('\n').unwrap_or(&stderr);
        let deny =
            serde_json::json!({"permissionDecision":"deny","permissionDecisionReason":reason});
        let _ = io::stdout().write_all(deny.to_string().as_bytes());
        let _ = io::stdout().write_all(b"\n");
    }
    Some(if blocked { 2 } else { 0 })
}
