//! Read-only validation of the Node v1 receipt. Its digest is not a signature.
//! The signed v2 trusted-receipt protocol is Node-only for now (docs/RECEIPT_TRUST.md).
use crate::{baseline_edit::safe_root, config::Config, normalize, relative, Options};
use serde_json::{Map, Value};
use slop_core::{cmp_js_strings, sha256, Finding, Severity};
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[cfg(not(any(unix, windows)))]
use std::io::Read;

const SKIP: &[&str] = &[
    "node_modules",
    "dist",
    "venv",
    ".venv",
    "build",
    ".next",
    ".dart_tool",
    "site-packages",
    "target",
    "out",
    ".gradle",
    "Pods",
    "__pycache__",
    ".idea",
    ".codegraph",
    "coverage",
    ".git",
    ".stop-ai-slop",
];
const MAX_FILE: u64 = 4 * 1024 * 1024;
const MAX_TOTAL: u64 = 256 * 1024 * 1024;
const MAX_ENTRIES: usize = 10_000;
const MAX_DEPTH: usize = 64;
const MAX_RECEIPT: u64 = 1024 * 1024;

fn walk(
    root: &Path,
    dir: &Path,
    config: &Config,
    files: &mut Vec<(String, PathBuf)>,
    depth: usize,
    count: &mut usize,
) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Err("workspace exceeds receipt depth limit (64)".into());
    }
    #[cfg(unix)]
    slop_core::stable_file::require_existing_path(dir)?;
    for item in fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let item = item.map_err(|e| e.to_string())?;
        *count += 1;
        if *count > MAX_ENTRIES {
            return Err("workspace exceeds receipt entry limit (10000)".into());
        }
        let name = item.file_name();
        let name = name.to_str().ok_or("non-UTF-8 path in workspace")?;
        let path = item.path();
        let rel = path
            .strip_prefix(root)
            .map_err(|e| e.to_string())?
            .components()
            .map(|part| {
                part.as_os_str()
                    .to_str()
                    .ok_or("non-UTF-8 path in workspace")
            })
            .collect::<Result<Vec<_>, _>>()?
            .join("/");
        if config.excluded(&rel) {
            continue;
        }
        let ty = item.file_type().map_err(|e| format!("{rel}: {e}"))?;
        if ty.is_dir() {
            if !SKIP.contains(&name) {
                walk(root, &path, config, files, depth + 1, count)?;
            }
        } else if ty.is_file() {
            files.push((rel, path));
        } else {
            return Err(format!("unsupported receipt workspace entry: {rel:?}"));
        }
    }
    Ok(())
}

pub(crate) fn tree(root: &Path, config: &Config) -> Result<(String, usize), String> {
    let mut files = Vec::new();
    let mut count = 0;
    walk(root, root, config, &mut files, 0, &mut count)?;
    files.sort_by(|a, b| cmp_js_strings(&a.0, &b.0));
    let mut data = Vec::new();
    let mut total = 0_u64;
    for (rel, path) in &files {
        let bytes = read_stable_bounded(path, rel, MAX_FILE, "4 MiB", Some(MAX_TOTAL - total))?;
        total += bytes.len() as u64;
        data.extend_from_slice(rel.as_bytes());
        data.push(0);
        data.extend_from_slice(sha256::hex(&sha256::digest(&bytes)).as_bytes());
        data.push(b'\n');
    }
    Ok((sha256::hex(&sha256::digest(&data)), files.len()))
}

// Best-effort detection of path replacement and changes during a read; not a snapshot lock.
// detbench still uses this on non-Unix targets; the receipt walk itself uses stable_file there.
#[cfg(any(test, not(unix)))]
pub(crate) fn same_version(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    if !a.is_file() || !b.is_file() || a.len() != b.len() || a.modified().ok() != b.modified().ok()
    {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if a.dev() != b.dev()
            || a.ino() != b.ino()
            || a.ctime() != b.ctime()
            || a.ctime_nsec() != b.ctime_nsec()
        {
            return false;
        }
    }
    true
}

pub(crate) fn read_stable(path: &Path, rel: &str) -> Result<Vec<u8>, String> {
    read_stable_bounded(path, rel, MAX_FILE, "4 MiB", None)
}

fn read_stable_bounded(
    path: &Path,
    rel: &str,
    limit: u64,
    limit_label: &str,
    remaining: Option<u64>,
) -> Result<Vec<u8>, String> {
    let before = fs::symlink_metadata(path).map_err(|e| format!("{rel}: {e}"))?;
    if !before.is_file() || before.len() > limit {
        return Err(format!(
            "{rel}: changed type or exceeds {limit_label}; native receipt check refused"
        ));
    }
    #[cfg(any(unix, windows))]
    {
        let snapshot = slop_core::stable_file::read_shared_with_limit(path, limit)
            .map_err(|e| format!("{rel}: {e}"))?
            .ok_or_else(|| format!("{rel}: file disappeared"))?;
        if remaining.is_some_and(|max| snapshot.bytes.len() as u64 > max) {
            return Err("workspace exceeds 256 MiB receipt size limit".into());
        }
        Ok(snapshot.bytes)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let file = fs::File::open(path).map_err(|e| format!("{rel}: {e}"))?;
        let opened = file.metadata().map_err(|e| format!("{rel}: {e}"))?;
        if !same_version(&before, &opened) {
            return Err(format!("{rel}: changed before receipt read"));
        }
        if remaining.is_some_and(|remaining| opened.len() > remaining) {
            return Err("workspace exceeds 256 MiB receipt size limit".into());
        }
        let mut bytes = Vec::new();
        (&file)
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| format!("{rel}: {e}"))?;
        if bytes.len() as u64 > limit {
            return Err(format!(
                "{rel}: exceeds {limit_label}; native receipt check refused"
            ));
        }
        let after = file.metadata().map_err(|e| format!("{rel}: {e}"))?;
        let current = fs::symlink_metadata(path).map_err(|e| format!("{rel}: {e}"))?;
        if !same_version(&opened, &after)
            || !same_version(&after, &current)
            || bytes.len() as u64 != after.len()
        {
            return Err(format!("{rel}: changed during receipt read"));
        }
        if remaining.is_some_and(|remaining| bytes.len() as u64 > remaining) {
            return Err("workspace exceeds 256 MiB receipt size limit".into());
        }
        Ok(bytes)
    }
}

// Strictly parse the ISO timestamp written by Date.toISOString().
fn timestamp_ms(value: &str) -> Option<i64> {
    let b = value.as_bytes();
    if b.len() != 24
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
        || b[19] != b'.'
        || b[23] != b'Z'
    {
        return None;
    }
    let num = |start: usize, end: usize| -> Option<i64> {
        b[start..end].iter().try_fold(0_i64, |n, c| {
            if c.is_ascii_digit() {
                Some(n * 10 + i64::from(c - b'0'))
            } else {
                None
            }
        })
    };
    let (y, m, d, h, min, sec, ms) = (
        num(0, 4)?,
        num(5, 7)?,
        num(8, 10)?,
        num(11, 13)?,
        num(14, 16)?,
        num(17, 19)?,
        num(20, 23)?,
    );
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    let mdays = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if !(1..=12).contains(&m)
        || d < 1
        || d > mdays[(m - 1) as usize]
        || h > 23
        || min > 59
        || sec > 59
    {
        return None;
    }
    let y = y - i64::from(m <= 2);
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = m + if m > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let days = era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
    Some((((days * 24 + h) * 60 + min) * 60 + sec) * 1000 + ms)
}

pub(crate) fn digest(obj: &Map<String, Value>) -> Result<String, String> {
    let keys = [
        "version",
        "cmd",
        "exitCode",
        "treeHash",
        "fileCount",
        "createdAt",
        "durationMs",
        "outputTail",
    ];
    let mut canonical = Map::new();
    for key in keys {
        canonical.insert(
            key.to_owned(),
            obj.get(key).ok_or("missing receipt field")?.clone(),
        );
    }
    let mut bytes = b"stop-ai-slop-receipt-v1\0".to_vec();
    bytes.extend_from_slice(
        serde_json::to_string(&Value::Object(canonical))
            .map_err(|e| e.to_string())?
            .as_bytes(),
    );
    Ok(sha256::hex(&sha256::digest(&bytes)))
}

fn invalid(rel: &str, reason: &str) -> Finding {
    let mut f = Finding::new(
        rel,
        "verify/receipt-invalid",
        Severity::Error,
        1,
        vec![rel.to_owned()],
    );
    f.reason = Some(reason.to_owned());
    f
}

fn check_inner(
    root: &Path,
    config: &Config,
    path: &Path,
    max_age: Option<u64>,
) -> Result<Vec<Finding>, String> {
    let rel = relative(root, path);
    let meta = match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(vec![invalid(
                &rel,
                "verification receipt missing; run --verify with Node",
            )])
        }
        Err(e) => return Err(format!("{}: {e}", path.display())),
        Ok(m) => m,
    };
    if !meta.is_file() || meta.len() > MAX_RECEIPT {
        return Err("receipt is not a regular file or exceeds 1 MiB".into());
    }
    let bytes = read_stable_bounded(path, &rel, MAX_RECEIPT, "1 MiB", None)?;
    let parsed: Value = match std::str::from_utf8(&bytes)
        .map_err(|e| e.to_string())
        .and_then(slop_hook::strict_json::parse_value)
    {
        Ok(v) => v,
        Err(_) => {
            return Ok(vec![invalid(
                &rel,
                "verification receipt is not valid JSON",
            )])
        }
    };
    let Some(obj) = parsed.as_object() else {
        return Ok(vec![invalid(&rel, "invalid receipt structure")]);
    };
    const SAFE_INTEGER: u64 = 9_007_199_254_740_991;
    let valid = obj.get("version").and_then(Value::as_u64) == Some(1)
        && obj.get("cmd").and_then(Value::as_str).is_some()
        && obj
            .get("exitCode")
            .and_then(Value::as_i64)
            .is_some_and(|n| n.unsigned_abs() <= SAFE_INTEGER)
        && obj
            .get("treeHash")
            .and_then(Value::as_str)
            .is_some_and(|s| {
                s.len() == 64
                    && s.bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            })
        && obj
            .get("fileCount")
            .and_then(Value::as_u64)
            .is_some_and(|n| n <= SAFE_INTEGER)
        && obj
            .get("createdAt")
            .and_then(Value::as_str)
            .and_then(timestamp_ms)
            .is_some()
        && obj
            .get("durationMs")
            .and_then(Value::as_u64)
            .is_some_and(|n| n <= SAFE_INTEGER)
        && obj
            .get("outputTail")
            .and_then(Value::as_array)
            .is_some_and(|a| a.iter().all(Value::is_string));
    if !valid {
        return Ok(vec![invalid(&rel, "invalid receipt structure")]);
    }
    if obj.get("receiptHash").and_then(Value::as_str) != Some(digest(obj)?.as_str()) {
        return Ok(vec![invalid(
            &rel,
            "receipt SHA-256 integrity digest mismatch",
        )]);
    }
    let mut findings = Vec::new();
    if obj["exitCode"].as_i64() != Some(0) {
        findings.push(invalid(&rel, "verified command failed"));
    }
    if let Some(max_age) = max_age {
        let created = timestamp_ms(obj["createdAt"].as_str().unwrap()).unwrap();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_millis();
        let now = i128::try_from(now).map_err(|e| e.to_string())?;
        let age = now - i128::from(created);
        if age < 0 {
            findings.push(invalid(&rel, "receipt timestamp is in the future"));
        } else if age > i128::from(max_age) * 1000 {
            findings.push(invalid(&rel, "receipt expired"));
        }
    }
    let (hash, count) = tree(root, config)?;
    if obj["treeHash"].as_str() != Some(&hash) || obj["fileCount"].as_u64() != Some(count as u64) {
        findings.push(invalid(
            &rel,
            "workspace files changed after receipt was recorded (stale receipt)",
        ));
    }
    Ok(findings)
}

// Stop may use only an unambiguously valid receipt; all other outcomes replay to Node.
pub(crate) fn valid_for_stop(root: &Path, config: &Config) -> bool {
    let Ok(safe) = safe_root() else {
        return false;
    };
    let Ok(canonical) = fs::canonicalize(root) else {
        return false;
    };
    if safe != canonical {
        return false;
    }
    check_inner(
        &safe,
        config,
        &safe.join(".stop-ai-slop/receipt.json"),
        None,
    )
    .is_ok_and(|findings| findings.is_empty())
}

pub fn check(options: &Options) -> Result<Vec<Finding>, String> {
    let root = safe_root()?;
    let config = Config::load(&root)?;
    let path = normalize(
        &root.join(
            options
                .receipt_path
                .as_deref()
                .unwrap_or(".stop-ai-slop/receipt.json"),
        ),
    );
    // Do not allow the receipt check itself to suppress an integrity error via rule config.
    check_inner(&root, &config, &path, options.max_age)
}

#[cfg(test)]
mod tests {
    use super::{same_version, timestamp_ms};
    use std::{
        fs,
        time::{SystemTime, UNIX_EPOCH},
    };
    #[test]
    fn detects_changed_file_version() {
        let path = std::fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!(
                "slop-receipt-version-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
        fs::write(&path, b"first").unwrap();
        let first = fs::symlink_metadata(&path).unwrap();
        assert!(same_version(&first, &fs::symlink_metadata(&path).unwrap()));
        #[cfg(unix)]
        {
            let replacement = path.with_extension("replacement");
            fs::write(&replacement, b"first").unwrap();
            fs::rename(&replacement, &path).unwrap();
            assert!(!same_version(&first, &fs::symlink_metadata(&path).unwrap()));
        }
        fs::write(&path, b"second").unwrap();
        assert!(!same_version(&first, &fs::symlink_metadata(&path).unwrap()));
        fs::remove_file(path).unwrap();
    }
    #[test]
    fn utc_dates() {
        assert_eq!(timestamp_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(timestamp_ms("2000-02-29T12:34:56.789Z"), Some(951827696789));
        assert_eq!(timestamp_ms("2023-02-29T12:34:56.789Z"), None);
        assert_eq!(timestamp_ms("2024-13-01T00:00:00.000Z"), None);
        assert_eq!(timestamp_ms("2024-01-01T00:00:60.000Z"), None);
        assert_eq!(timestamp_ms("2024-01-01"), None);
    }
}
