//! Read-only post-write hook for a path supplied in a JSON payload.
use crate::{default_options, normalize, scan_in};
use serde_json::Value;
use slop_core::profiles::profile_for;
use slop_format::{fails_gate, findings_to_text, Language};
use std::{
    env, fs,
    io::{self, Read, Write},
};

fn execute(lang: Language, fix_suggestions: bool) -> Result<u8, String> {
    let mut bytes = Vec::new();
    io::stdin()
        .take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > 4 * 1024 * 1024 || bytes.contains(&0) {
        return Err("invalid or oversized hook payload".into());
    }
    let text = std::str::from_utf8(&bytes).map_err(|e| e.to_string())?;
    let payload = slop_hook::strict_json::parse_object(text)
        .map_err(|e| format!("invalid hook payload: {e}"))?;
    let args = payload.get("tool_input");
    let path = args
        .and_then(|v| v.get("file_path"))
        .filter(|v| !v.is_null())
        .or_else(|| args.and_then(|v| v.get("filePath")));
    let Some(path) = path.and_then(Value::as_str).filter(|p| !p.is_empty()) else {
        return Ok(0);
    };
    if profile_for(path).is_none() {
        return Ok(0);
    }
    let payload_cwd = payload
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|cwd| !cwd.is_empty());
    let file_base = match payload_cwd {
        Some(cwd) => std::path::PathBuf::from(cwd),
        None => env::current_dir().map_err(|e| e.to_string())?,
    };
    let abs = normalize(&file_base.join(path));
    match fs::symlink_metadata(&abs) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            eprintln!("slop-gate: nothing scanned for {path}: file vanished before the scan");
            return Ok(0);
        }
        Err(error) => return Err(format!("hook path: {error}")),
        Ok(meta) if meta.is_file() => (),
        Ok(_) => return Err("hook path is not a regular file".into()),
    }
    slop_core::stable_file::require_existing_path(&abs)?;
    // Mirror readScannable: an existing but unreadable, oversize or binary file is a loud skip.
    match slop_core::stable_file::read_optional(&abs) {
        Err(_) | Ok(None) => {
            eprintln!(
                "slop-gate: nothing scanned for {path}: file is unreadable, oversize, or binary"
            );
            return Ok(0);
        }
        Ok(Some(input)) => {
            if input.bytes.len() > 4 * 1024 * 1024
                || input.bytes[..input.bytes.len().min(8192)].contains(&0)
            {
                eprintln!(
                    "slop-gate: nothing scanned for {path}: file is unreadable, oversize, or binary"
                );
                return Ok(0);
            }
        }
    }
    let root = crate::root_dir_at(&file_base).map_err(|e| e.to_string())?;
    let mut options = default_options();
    options.baseline_file_scope = true;
    options.paths = vec![abs.to_str().ok_or("non-UTF-8 path")?.into()];
    let findings = scan_in(&root, &options)?.ok_or("scan unavailable")?;
    if fix_suggestions {
        crate::fix::print_fix_suggestions(&root, &findings, "text");
    }
    let result = findings_to_text(&findings, false, lang);
    let blocked = fails_gate(&findings, false);
    if blocked {
        writeln!(io::stderr().lock(), "{result}").map_err(|e| e.to_string())?;
    } else {
        writeln!(io::stdout().lock(), "{result}").map_err(|e| e.to_string())?;
    }
    Ok(if blocked { 2 } else { 0 })
}

pub fn run(lang: Language, fix_suggestions: bool) -> u8 {
    match execute(lang, fix_suggestions) {
        Ok(code) => code,
        Err(error) => {
            eprintln!("slop-gate: {error}");
            2
        }
    }
}
