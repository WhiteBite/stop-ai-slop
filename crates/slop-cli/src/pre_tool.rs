//! Experimental native pre-tool protocol; `None` delegates to Node.
use crate::{default_language, normalize, relative, root_dir, root_dir_at};
use slop_core::{
    cmp_js_strings,
    diskio::decode_text,
    generated::{is_generated_file, parse_gitattributes, GeneratedOptions},
    profiles::is_code_path,
    sha256, stable_file,
};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    env, fs,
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

#[cfg(windows)]
fn physical_path(path: &Path) -> PathBuf {
    let mut missing = Vec::new();
    let mut current = path.to_path_buf();
    loop {
        match fs::canonicalize(&current) {
            Ok(mut canonical) => {
                for part in missing.iter().rev() {
                    canonical.push(part);
                }
                return canonical;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let Some(part) = current.file_name() else {
                    return path.to_path_buf();
                };
                missing.push(part.to_os_string());
                if !current.pop() {
                    return path.to_path_buf();
                }
            }
            Err(_) => return path.to_path_buf(),
        }
    }
}

#[cfg(not(windows))]
fn physical_path(path: &Path) -> PathBuf {
    path.to_path_buf()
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

// Mirrors protectedPathHit in gate.mjs: `.git/` at any depth, the verification receipt, the gate config.
fn protected_path_hit(file_path: &str) -> bool {
    if file_path.is_empty() {
        return false;
    }
    let unified = file_path.replace('\\', "/").to_lowercase();
    if unified.starts_with(".git/") || unified.contains("/.git/") {
        return true;
    }
    if unified == ".stop-ai-slop/receipt.json"
        || unified == ".stop-ai-slop.yaml"
        || unified == ".stop-ai-slop.yml"
    {
        return true;
    }
    [
        "/.stop-ai-slop/receipt.json",
        "/.stop-ai-slop.yaml",
        "/.stop-ai-slop.yml",
    ]
    .iter()
    .any(|suffix| unified.ends_with(suffix))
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

fn iso_timestamp_now() -> Option<String> {
    let ms = i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis(),
    )
    .ok()?;
    let seconds = ms / 1000;
    let days = seconds / 86400;
    let rem = seconds % 86400;
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let y = y + i64::from(m <= 2);
    if !(0..=9999).contains(&y) {
        return None;
    }
    Some(format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3600,
        rem / 60 % 60,
        rem % 60,
        ms % 1000
    ))
}

#[allow(deprecated)]
fn home_dir() -> Option<PathBuf> {
    env::home_dir()
}

fn audit_log_path() -> Option<PathBuf> {
    if let Some(path) = env::var_os("STOP_AI_SLOP_LOG") {
        return Some(path.into());
    }
    Some(
        home_dir()?
            .join(".config")
            .join("opencode")
            .join("logs")
            .join("comment-gate.jsonl"),
    )
}

fn link_like(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

fn has_link_component(path: &Path) -> io::Result<bool> {
    let mut current = PathBuf::new();
    for part in path.components() {
        current.push(part.as_os_str());
        match fs::symlink_metadata(&current) {
            Ok(meta) if link_like(&meta) => return Ok(true),
            Ok(_) => (),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error),
        }
    }
    Ok(false)
}

fn valid_audit_file(meta: &fs::Metadata) -> bool {
    if !meta.is_file() || link_like(meta) {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        meta.nlink() == 1
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn append_unevaluated(tool: &str) {
    let _ = try_append_unevaluated(tool, None);
}

fn append_unevaluated_file(tool: &str, file_path: &str) {
    let _ = try_append_unevaluated(tool, Some(file_path));
}

fn try_append_unevaluated(tool: &str, file_path: Option<&str>) -> io::Result<()> {
    let Some(path) = audit_log_path() else {
        return Ok(());
    };
    let Some(ts) = iso_timestamp_now() else {
        return Ok(());
    };
    if has_link_component(&path)? {
        return Ok(());
    }
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
        if has_link_component(parent)? {
            return Ok(());
        }
    }
    if let Ok(meta) = fs::symlink_metadata(&path) {
        if !valid_audit_file(&meta) {
            return Ok(());
        }
    }
    let ts_json = serde_json::to_string(&ts).map_err(io::Error::other)?;
    let tool_json = serde_json::to_string(tool).map_err(io::Error::other)?;
    let file_json = match file_path {
        Some(file_path) => serde_json::to_string(file_path).map_err(io::Error::other)?,
        None => "null".to_owned(),
    };
    let line = format!(
        "{{\"ts\":{ts_json},\"verdict\":\"unevaluated\",\"tool\":{tool_json},\"filePath\":{file_json}}}\n"
    );
    let existing = match fs::symlink_metadata(&path) {
        Ok(meta) => {
            if !valid_audit_file(&meta) {
                return Ok(());
            }
            // Corrupt or unreadable logs are never overwritten, matching audit.mjs.
            let bytes = fs::read(&path)?;
            let text = String::from_utf8(bytes).map_err(io::Error::other)?;
            if !valid_audit_text(&text) {
                return Ok(());
            }
            Some(text)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(error),
    };
    let rotate_at = 512 * 1024;
    let keep = 256 * 1024;
    // Rotation is the lone read-modify-write path; plain appends stay concurrency-safe.
    if existing
        .as_ref()
        .is_some_and(|text| text.len() >= rotate_at)
    {
        let text = existing.unwrap_or_default();
        let bytes = text.as_bytes();
        let start = bytes.len().saturating_sub(keep);
        let cut = bytes[start..]
            .iter()
            .position(|b| *b == b'\n')
            .map_or(bytes.len(), |index| start + index + 1);
        let mut rotated = String::with_capacity(bytes.len() - cut + line.len());
        rotated.push_str(&text[cut..]);
        rotated.push_str(&line);
        let snapshot = stable_file::read_optional(&path).map_err(io::Error::other)?;
        return stable_file::replace(&path, snapshot, rotated.as_bytes()).map_err(io::Error::other);
    }
    let mut options = fs::OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(line.as_bytes())
}

fn valid_audit_text(text: &str) -> bool {
    if text.contains('\0') || (!text.is_empty() && !text.ends_with('\n')) {
        return false;
    }
    text.lines()
        .filter(|line| !line.trim().is_empty())
        .all(|line| {
            let Ok(serde_json::Value::Object(record)) =
                serde_json::from_str::<serde_json::Value>(line)
            else {
                return false;
            };
            record.get("ts").is_some_and(serde_json::Value::is_string)
                && (record
                    .get("verdict")
                    .is_some_and(serde_json::Value::is_string)
                    || record
                        .get("event")
                        .is_some_and(serde_json::Value::is_string))
        })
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
    // TMPDIR is verbatim on macOS (/var is a symlink), and stable_file rejects symlink components.
    let temp = env::temp_dir();
    let temp = fs::canonicalize(&temp).unwrap_or(temp);
    Some(temp.join(format!("stop-ai-slop-breaker-{}.json", &hash[..12])))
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
    let file_base = envelope
        .cwd
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(|| cwd.clone());
    let shaped = slop_hook::shape_tool(&envelope.tool_name, &envelope.tool_input);
    // shell payloads must not pass unscanned; the deny bytes are exact only in Node, so a hit delegates.
    if shaped != Some("apply_patch") {
        if let Some(command) = envelope
            .tool_input
            .get("command")
            .and_then(serde_json::Value::as_str)
        {
            match crate::stop_guard::shell_tamper_tag(command) {
                Ok(Some(_)) | Err(_) => return None,
                Ok(None) => (),
            }
        }
    }
    // Writes to the enforcement surface are denied only by Node; delegate before any state change.
    for key in ["file_path", "filePath"] {
        if let Some(file) = envelope
            .tool_input
            .get(key)
            .and_then(serde_json::Value::as_str)
        {
            if protected_path_hit(file) {
                return None;
            }
        }
    }
    let operation_base = if shaped == Some("apply_patch") {
        root.clone()
    } else {
        file_base
    };
    let relation_root = physical_path(&root);
    let rel_for = |file: &str| {
        let abs = normalize(&operation_base.join(file));
        relative(&relation_root, &physical_path(&abs))
    };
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
        let result = disk_text(&normalize(&operation_base.join(file)));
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
            append_unevaluated(&name);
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
    if extracted.is_empty()
        && matches!(
            facts["shape"].as_str(),
            Some("write" | "edit" | "multiedit")
        )
    {
        let file = envelope
            .tool_input
            .get("file_path")
            .or_else(|| envelope.tool_input.get("filePath"))
            .and_then(serde_json::Value::as_str)
            .filter(|file| !file.is_empty());
        if let Some(file) = file {
            if is_code_path(file, false) || slop_integrity::is_supply_chain_target(file) {
                let full = hook_js_string(&envelope.tool_name);
                let tool = js_prefix_80(&full);
                append_unevaluated_file(&tool, file);
                let _ = io::stderr().write_all(
                    format!(
                        "{warning}slop-gate: could not evaluate {tool} payload, failing open\n"
                    )
                    .as_bytes(),
                );
                return Some(0);
            }
        }
    }
    let mut nested_seen = HashSet::new();
    let mut nested_bytes = 0usize;
    for entry in extracted {
        if let Some(file) = entry.get("filePath").and_then(serde_json::Value::as_str) {
            // Patch payloads can name protected paths that never appear in file_path fields.
            if protected_path_hit(file) {
                return None;
            }
            // UI floor findings need post-edit document context; delta-only native extraction delegates them.
            if slop_ui::checks::is_ui_file(file) {
                return None;
            }
            let rel = rel_for(file);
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
                        true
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
                append_unevaluated("apply_patch");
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
            let rel = rel_for(file);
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
            let rel = rel_for(file);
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
        let normalized = normalize(&operation_base.join(&group.file_path));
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
