//! Snapshot I/O is bounded and restricted to the working root; it is not race-free.
use crate::{baseline_edit::safe_root, config::Config, normalize, relative, Options};
use serde_json::{json, Map, Value};
use slop_core::{diskio::read_scannable, profiles::is_code_path};
use std::{
    collections::BTreeSet,
    fs::{self, OpenOptions},
    io::Write,
    path::{Component, Path, PathBuf},
};
const MAX_SNAPSHOT: usize = 8 * 1024 * 1024;

fn within(root: &Path, input: &str) -> Result<PathBuf, String> {
    let path = Path::new(input);
    if path.is_absolute()
        || path.components().any(|p| {
            matches!(
                p,
                Component::ParentDir | Component::Prefix(_) | Component::RootDir
            )
        })
    {
        return Err("native UI snapshot path must stay inside the project".into());
    }
    let path = normalize(&root.join(path));
    if path == root || !path.starts_with(root) {
        return Err("invalid UI snapshot path".into());
    }
    Ok(path)
}
fn real_parents(root: &Path, path: &Path) -> Result<(), String> {
    let parent = path.parent().ok_or("snapshot path has no parent")?;
    let mut current = root.to_path_buf();
    for part in parent
        .strip_prefix(root)
        .map_err(|_| "snapshot path outside project")?
        .components()
    {
        current.push(part);
        if !fs::symlink_metadata(&current)
            .map_err(|e| e.to_string())?
            .is_dir()
        {
            return Err("snapshot parent must be a real directory".into());
        }
    }
    Ok(())
}
fn collect(
    root: &Path,
    path: &Path,
    config: &Config,
    files: &mut BTreeSet<PathBuf>,
) -> Result<(), String> {
    if path.to_str().is_none() {
        return Err("non-UTF-8 UI snapshot path is unsupported".into());
    }
    let rel = relative(root, path);
    if config.excluded(&rel) {
        return Ok(());
    }
    let meta = fs::symlink_metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if meta.file_type().is_symlink() {
        return Err(format!("UI snapshot refuses symlink: {}", path.display()));
    }
    if meta.is_dir() {
        for entry in fs::read_dir(path).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            if path.to_str().is_none() {
                return Err("non-UTF-8 UI snapshot path is unsupported".into());
            }
            let rel = relative(root, &path);
            if config.excluded(&rel) {
                continue;
            }
            let typ = entry.file_type().map_err(|e| e.to_string())?;
            if typ.is_symlink() {
                if is_code_path(&format!("{rel}/placeholder.ts"), true) {
                    return Err(format!("UI snapshot refuses symlink: {}", path.display()));
                }
            } else if typ.is_dir() {
                if is_code_path(&format!("{rel}/placeholder.ts"), true) {
                    collect(root, &path, config, files)?;
                }
            } else if slop_ui::checks::is_ui_file(&rel) {
                collect(root, &path, config, files)?;
            }
        }
    } else if meta.is_file() && slop_ui::checks::is_ui_file(&rel) {
        files.insert(path.to_path_buf());
    }
    Ok(())
}
fn capture(root: &Path, options: &Options, config: &Config) -> Result<Value, String> {
    let mut files = BTreeSet::new();
    for path in &options.paths {
        let input = Path::new(path);
        let full = normalize(&root.join(input));
        if !full.starts_with(root) {
            return Err("UI snapshot scope outside project".into());
        }
        if full != root {
            real_parents(root, &full)?;
        }
        collect(root, &full, config, &mut files)?;
    }
    let mut sorted: Vec<_> = files.into_iter().collect();
    sorted.sort_by(|a, b| slop_core::cmp_js_strings(&relative(root, a), &relative(root, b)));
    if sorted.len() > 20_000 {
        return Err("UI snapshot exceeds 20000 files".into());
    }
    let mut entries = Map::new();
    let mut total = 0u64;
    for path in sorted {
        let rel = relative(root, &path);
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
        if ["css", "scss", "svg"]
            .iter()
            .any(|e| ext.eq_ignore_ascii_case(e))
        {
            continue;
        }
        let size = fs::metadata(&path).map_err(|e| e.to_string())?.len();
        total = total
            .checked_add(size)
            .ok_or("UI snapshot input too large")?;
        if size > 8 * 1024 * 1024 || total > 32 * 1024 * 1024 {
            return Err("UI snapshot input size limit exceeded".into());
        }
        if let Some(text) = read_scannable(&path).map_err(|e| e.to_string())? {
            entries.insert(rel.clone(), slop_ui::snapshot::extract(&rel, &text));
        }
    }
    Ok(json!({"version": 1, "files": entries}))
}
pub fn load_and_capture(
    root: &Path,
    name: &str,
    options: &Options,
    config: &Config,
) -> Result<(Value, Value), String> {
    let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let path = within(&root, name)?;
    real_parents(&root, &path)?;
    let metadata = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.len() > MAX_SNAPSHOT as u64 {
        return Err("UI snapshot must be a regular file of at most 8 MiB".into());
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_SNAPSHOT {
        return Err("UI snapshot exceeds 8 MiB".into());
    }
    let before: Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("invalid UI snapshot: {e}"))?;
    Ok((before, capture(&root, options, config)?))
}
fn execute(options: &Options, name: &str) -> Result<(), String> {
    let root = safe_root()?;
    let path = within(&root, name)?;
    real_parents(&root, &path)?;
    let config = Config::load(&root)?;
    let snap = capture(&root, options, &config)?;
    let mut bytes = serde_json::to_vec_pretty(&snap).map_err(|e| e.to_string())?;
    bytes.push(b'\n');
    if bytes.len() > MAX_SNAPSHOT {
        return Err("UI snapshot exceeds 8 MiB".into());
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    if let Err(error) = file.write_all(&bytes) {
        drop(file);
        let _ = fs::remove_file(&path);
        return Err(error.to_string());
    }
    println!(
        "slop-gate: ui snapshot written -> {name} ({} files)",
        snap["files"].as_object().unwrap().len()
    );
    Ok(())
}
pub fn write(options: &Options, name: &str) -> u8 {
    match execute(options, name) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("slop-gate: {e}");
            2
        }
    }
}
