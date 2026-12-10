//! Explicit baseline writes use a same-directory temporary file.
use crate::{config::Config, scan_l1_unmasked, Options};
use slop_core::{
    baseline::{fingerprint, js_trim, Baseline},
    cmp_js_strings,
};
use slop_format::Language;
use std::{env, fs, path::PathBuf};

pub(crate) fn safe_root() -> Result<PathBuf, String> {
    let cwd = env::current_dir().map_err(|e| e.to_string())?;
    let git = crate::git_process::run(&["rev-parse", "--show-toplevel"], &cwd, 65536)?;
    if let Some(output) = git {
        if output.success {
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
        return Err("git root resolution failed; refusing operation".into());
    }
    for ancestor in cwd.ancestors() {
        match fs::symlink_metadata(ancestor.join(".git")) {
            Ok(_) => return Err("git root resolution failed; refusing operation".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(cwd)
}

// Node baselinePairsFromBody: pairs a `rel:line` key with the `fp:` line after it.
fn baseline_pairs_from_body(body: &str) -> Vec<(String, String)> {
    let lines: Vec<&str> = body.split('\n').collect();
    let mut pairs = Vec::new();
    for (i, raw) in lines.iter().enumerate() {
        let key = js_trim(raw);
        let legacy_key = key.rsplit_once(':').is_some_and(|(rel, number)| {
            !rel.is_empty() && !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit())
        });
        if !legacy_key {
            continue;
        }
        let fp = lines
            .get(i + 1)
            .map(|next| js_trim(next))
            .and_then(|next| next.strip_prefix("fp:"))
            .unwrap_or("");
        if !fp.is_empty() {
            pairs.push((key.to_owned(), fp.to_owned()));
        }
    }
    pairs
}

// Node relInScope: a scope of "."/"" covers everything, otherwise exact or prefix-with-slash.
fn rel_in_scope(rel: &str, scope_paths: &[String]) -> bool {
    scope_paths.iter().any(|scope| {
        let stripped = scope.strip_prefix("./").unwrap_or(scope);
        let normalized = stripped.trim_end_matches('/');
        normalized.is_empty()
            || normalized == "."
            || rel == normalized
            || rel.starts_with(&format!("{normalized}/"))
    })
}

fn render_baseline_pairs(pairs: &[(String, String)]) -> String {
    let mut sorted: Vec<_> = pairs.to_vec();
    sorted.sort_by(|a, b| cmp_js_strings(&a.0, &b.0).then_with(|| cmp_js_strings(&a.1, &b.1)));
    let mut text = String::from("# slop-gate baseline v2: relpath:line + fp:<hash>\n");
    for (key, fp) in sorted {
        text.push_str(&key);
        text.push_str("\nfp:");
        text.push_str(&fp);
        text.push('\n');
    }
    text
}

fn pairs_from_findings(findings: &[slop_core::Finding]) -> Vec<(String, String)> {
    let mut seen = std::collections::HashSet::new();
    let mut pairs = Vec::new();
    for f in findings {
        let key = format!("{}:{}", f.rel, f.line_no);
        let fp = fingerprint(f);
        if seen.insert(format!("{key} {fp}")) {
            pairs.push((key, fp));
        }
    }
    pairs
}

// Node renderMergedBaselineFile: out-of-scope existing entries survive; in-scope entries are rewritten.
fn render_merged_baseline(
    existing_body: &str,
    findings: &[slop_core::Finding],
    scope_paths: &[String],
) -> (String, usize) {
    let selected = pairs_from_findings(findings);
    let mut merged: std::collections::HashMap<String, (String, String)> =
        std::collections::HashMap::new();
    for (key, fp) in baseline_pairs_from_body(existing_body) {
        let rel = key.rsplit_once(':').map(|(rel, _)| rel).unwrap_or(&key);
        if !rel_in_scope(rel, scope_paths) {
            merged.insert(format!("{key} {fp}"), (key, fp));
        }
    }
    for pair in selected {
        merged.insert(format!("{} {}", pair.0, pair.1), pair);
    }
    let pairs: Vec<_> = merged.into_values().collect();
    let count = pairs.len();
    (render_baseline_pairs(&pairs), count)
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
    if !prune && previous.is_some() && !options.baseline_force && !options.dry_run {
        let entries = if baseline.fingerprints.is_empty() {
            baseline.legacy.len()
        } else {
            baseline.fingerprints.len()
        };
        return Err(match options.language {
            Language::En => format!(
                "slop-gate: baseline already exists ({entries} entries); use --force to overwrite or --dry-run to preview"
            ),
            Language::Ru => format!(
                "slop-gate: baseline уже существует ({entries} записей); используйте --force для перезаписи или --dry-run для предпросмотра"
            ),
        });
    }
    let config = Config::load(&root)?;
    let findings = scan_l1_unmasked(&root, options, &config)?;
    let (text, count) = if !prune {
        let existing_text = previous
            .as_ref()
            .and_then(|snapshot| std::str::from_utf8(&snapshot.bytes).ok())
            .unwrap_or("");
        if options.baseline_merge && !options.baseline_reset && previous.is_some() {
            let (text, count) = render_merged_baseline(existing_text, &findings, &options.paths);
            (text, count as isize)
        } else {
            let pairs = pairs_from_findings(&findings);
            let count = pairs.len();
            (render_baseline_pairs(&pairs), count as isize)
        }
    } else if !baseline.fingerprints.is_empty() {
        let kept: Vec<_> = findings
            .into_iter()
            .filter(|f| baseline.fingerprints.contains(&fingerprint(f)))
            .collect();
        let pairs = pairs_from_findings(&kept);
        let count = pairs.len();
        (
            render_baseline_pairs(&pairs),
            baseline.fingerprints.len() as isize - count as isize,
        )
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
    if !prune && options.dry_run {
        let message = match options.language {
            Language::En => {
                format!("slop-gate: baseline dry-run: would write {count} entries; file unchanged")
            }
            Language::Ru => {
                format!("slop-gate: baseline dry-run: write {count} записей; файл не изменён")
            }
        };
        println!("{message}");
        return Ok(());
    }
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
            if error.starts_with("slop-gate:") {
                eprintln!("{error}");
            } else {
                eprintln!("slop-gate: {error}");
            }
            2
        }
    }
}
