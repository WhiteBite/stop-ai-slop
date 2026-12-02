//! Explicit baseline writes use a same-directory temporary file.
use crate::{config::Config, scan_l1_unmasked, Options};
use slop_core::{
    baseline::{fingerprint, Baseline},
    cmp_js_strings,
};
use slop_format::Language;
use std::{
    env, fs,
    path::PathBuf,
    process::{Command, Stdio},
};

pub(crate) fn safe_root() -> Result<PathBuf, String> {
    let cwd = env::current_dir().map_err(|e| e.to_string())?;
    let git = Command::new("git")
        .args(["rev-parse", "--show-toplevel"])
        .current_dir(&cwd)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output();
    if let Ok(output) = git {
        if output.status.success() {
            let path = std::str::from_utf8(&output.stdout).map_err(|_| "git root is not UTF-8")?;
            let root = PathBuf::from(slop_core::baseline::js_trim(path));
            if !root.is_absolute() {
                return Err("git returned a non-absolute root".into());
            }
            let canonical_root = fs::canonicalize(&root).map_err(|e| e.to_string())?;
            let canonical_cwd = fs::canonicalize(&cwd).map_err(|e| e.to_string())?;
            if !canonical_cwd.starts_with(&canonical_root) {
                return Err("git root does not contain working directory".into());
            }
            return Ok(canonical_root);
        }
    }
    if env::var_os("GIT_DIR").is_some() {
        return Err("git root resolution failed; refusing to replace baseline".into());
    }
    for ancestor in cwd.ancestors() {
        match fs::symlink_metadata(ancestor.join(".git")) {
            Ok(_) => return Err("git root resolution failed; refusing to replace baseline".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(cwd)
}

fn execute(options: &Options, prune: bool) -> Result<(), String> {
    let root = safe_root()?;
    let path = root.join("stop-ai-slop.baseline.txt");
    let previous = crate::safe_write::snapshot(&path)?;
    let baseline = match &previous {
        Some(snapshot) => Baseline::parse(
            std::str::from_utf8(&snapshot.bytes).map_err(|_| "baseline is not UTF-8")?,
        ),
        None => Baseline::default(),
    };
    let config = Config::load(&root)?;
    let findings = scan_l1_unmasked(&root, options, &config)?;
    let (text, count) = if !prune {
        let text = Baseline::serialize_findings(&findings);
        let count = (text.lines().count() - 1) / 2;
        (text, count as isize)
    } else if !baseline.fingerprints.is_empty() {
        let kept: Vec<_> = findings
            .into_iter()
            .filter(|f| baseline.fingerprints.contains(&fingerprint(f)))
            .collect();
        let text = Baseline::serialize_findings(&kept);
        let count = (text.lines().count() - 1) / 2;
        (text, baseline.fingerprints.len() as isize - count as isize)
    } else {
        let keys: std::collections::HashSet<_> = findings
            .iter()
            .map(|f| format!("{}:{}", f.rel, f.line_no))
            .collect();
        let mut kept: Vec<_> = baseline
            .legacy
            .iter()
            .filter(|key| keys.contains(*key))
            .cloned()
            .collect();
        kept.sort_by(|a, b| cmp_js_strings(a, b));
        let count = baseline.legacy.len() - kept.len();
        let mut text = String::from("# slop-gate baseline: relpath:line\n");
        for key in kept {
            text.push_str(&key);
            text.push('\n');
        }
        (text, count as isize)
    };
    crate::safe_write::replace(&path, text.as_bytes(), previous)?;
    let message = match (options.language, prune) {
        (Language::En, false) => {
            format!("slop-gate: baseline written ({count} entries) -> stop-ai-slop.baseline.txt")
        }
        (Language::Ru, false) => {
            format!("slop-gate: baseline записан ({count} записей) -> stop-ai-slop.baseline.txt")
        }
        (Language::En, true) => format!("slop-gate: baseline pruned ({count} entries removed)"),
        (Language::Ru, true) => format!("slop-gate: baseline прорежен ({count} записей удалено)"),
    };
    println!("{message}");
    Ok(())
}

pub fn run(options: &Options, prune: bool) -> u8 {
    match execute(options, prune) {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("slop-gate: {error}");
            2
        }
    }
}
