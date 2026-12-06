//! Run the shared detection corpus against the native engine.
#[cfg(any(test, not(unix)))]
use crate::receipt::same_version;
use crate::root_dir;
use serde_json::Value;
use slop_core::{
    cmp_js_strings, find_core_rule,
    marker_scan::{detect_selected, MarkerOptions},
    profiles::profile_for,
};
use slop_format::sanitize_snippet;
use std::{
    collections::HashMap,
    env,
    path::{Path, PathBuf},
};

#[cfg(any(test, not(unix)))]
use std::{fs, io::Read};

const MAX_CORPUS_BYTES: u64 = 8 * 1024 * 1024;
const MAX_ENTRIES: usize = 20_000;

fn read_corpus(path: &Path) -> Result<Vec<u8>, String> {
    let display = sanitize_snippet(&path.to_string_lossy(), 180);
    #[cfg(unix)]
    {
        slop_core::stable_file::read_optional_with_limit(path, MAX_CORPUS_BYTES)
            .map_err(|e| format!("{display}: {e}"))?
            .map(|snapshot| snapshot.bytes)
            .ok_or_else(|| format!("{display}: corpus missing"))
    }
    #[cfg(not(unix))]
    {
        let before = fs::metadata(path).map_err(|e| format!("{display}: {e}"))?;
        if !before.is_file() || before.len() > MAX_CORPUS_BYTES {
            return Err("detbench corpus must be a regular file of at most 8 MiB".into());
        }
        let file = fs::File::open(path).map_err(|e| format!("{display}: {e}"))?;
        read_open_corpus(path, &before, &file)
    }
}

#[cfg(any(test, not(unix)))]
fn read_open_corpus(
    path: &Path,
    before: &fs::Metadata,
    file: &fs::File,
) -> Result<Vec<u8>, String> {
    let display = sanitize_snippet(&path.to_string_lossy(), 180);
    let opened = file.metadata().map_err(|e| format!("{display}: {e}"))?;
    if !same_version(before, &opened) || opened.len() > MAX_CORPUS_BYTES {
        return Err("detbench corpus changed before reading".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_CORPUS_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("{display}: {e}"))?;
    if bytes.len() as u64 > MAX_CORPUS_BYTES {
        return Err("detbench corpus exceeds 8 MiB".into());
    }
    let after = file.metadata().map_err(|e| format!("{display}: {e}"))?;
    let current = fs::metadata(path).map_err(|e| format!("{display}: {e}"))?;
    if !same_version(&opened, &after)
        || !same_version(&after, &current)
        || bytes.len() as u64 != after.len()
    {
        return Err("detbench corpus changed during reading".into());
    }
    Ok(bytes)
}

fn execute() -> Result<u8, String> {
    let root = root_dir().map_err(|e| e.to_string())?;
    let path = env::var_os("STOP_AI_SLOP_DETBENCH")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("detbench-corpus.json"));
    let bytes = read_corpus(&path)?;
    let corpus: Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("invalid corpus: {e}"))?;
    let entries = corpus
        .as_array()
        .ok_or("detbench corpus must be an array")?;
    if entries.is_empty() || entries.len() > MAX_ENTRIES {
        return Err("detbench corpus must have 1..=20000 entries".into());
    }
    let mut stats: HashMap<&str, (usize, usize)> = HashMap::new();
    let mut misses = Vec::new();
    for (i, entry) in entries.iter().enumerate() {
        let file = entry
            .get("file")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("entry {i} has no string file"))?;
        let rule = entry
            .get("rule")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("entry {i} has no string rule"))?;
        if find_core_rule(rule).is_none() {
            return Err(format!("entry {i} has unknown L1 rule"));
        }
        let profile =
            profile_for(file).ok_or_else(|| format!("entry {i} has unsupported file profile"))?;
        let lines = entry
            .get("lines")
            .and_then(Value::as_array)
            .ok_or_else(|| format!("entry {i} has no lines array"))?;
        let lines: Vec<&str> = lines
            .iter()
            .map(|line| {
                line.as_str()
                    .ok_or_else(|| format!("entry {i} has a non-string line"))
            })
            .collect::<Result<_, _>>()?;
        let hit = detect_selected(file, &lines, profile, &MarkerOptions::default())
            .iter()
            .any(|finding| finding.rule == rule);
        let stat = stats.entry(rule).or_default();
        stat.1 += 1;
        if hit {
            stat.0 += 1;
        } else {
            misses.push((rule, file));
        }
    }
    for (rule, file) in &misses {
        eprintln!("detbench miss: {rule} ({})", sanitize_snippet(file, 180));
    }
    let mut rules: Vec<_> = stats.into_iter().collect();
    rules.sort_by(|a, b| cmp_js_strings(a.0, b.0));
    for (rule, (hit, total)) in rules {
        println!("{rule}: {hit}/{total}");
    }
    println!(
        "slop-gate: detbench: {}/{} cases passed",
        entries.len() - misses.len(),
        entries.len()
    );
    Ok(u8::from(!misses.is_empty()))
}

pub fn run() -> u8 {
    match execute() {
        Ok(code) => code,
        Err(error) => {
            eprintln!("slop-gate: detbench: {error}");
            2
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{read_corpus, read_open_corpus};
    use std::{
        fs,
        time::{SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn refuses_changed_corpus_after_preflight() {
        let dir = fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!(
                "slop-detbench-version-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("corpus.json");
        fs::write(&path, b"[1]").unwrap();
        assert_eq!(read_corpus(&path).unwrap(), b"[1]");
        let before = fs::metadata(&path).unwrap();
        let file = fs::File::open(&path).unwrap();
        fs::write(&path, b"[12]").unwrap();
        assert!(read_open_corpus(&path, &before, &file).is_err());
        drop(file);
        fs::remove_dir_all(dir).unwrap();
    }
}
