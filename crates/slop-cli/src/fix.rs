//! Conservative native comment fixer; unsupported findings are left visible.
use crate::{
    baseline_edit::safe_root, collect_with_policy, config::Config, relative, safe_write, Options,
};
use slop_core::{
    baseline::{js_whitespace, Baseline},
    diskio::is_scannable,
    generated::{is_generated_file, load_gitattributes, GeneratedOptions},
    marker_scan::{detect_selected, MarkerOptions},
    profiles::{profile_for, Profile},
    Finding,
};
use slop_format::{fails_gate, findings_to_text};
use std::{
    collections::BTreeSet,
    fs,
    path::{Component, Path, PathBuf},
};

struct Plan {
    path: PathBuf,
    rel: String,
    original: safe_write::Snapshot,
    replacement: Vec<u8>,
    lines: Vec<usize>,
}

pub(crate) fn no_symlinks(root: &Path, path: &Path) -> Result<(), String> {
    let rel = path
        .strip_prefix(root)
        .map_err(|_| "fix path must stay inside the scan root")?;
    let mut current = root.to_path_buf();
    for component in rel.components() {
        if !matches!(component, Component::Normal(_)) {
            return Err("invalid fix path".into());
        }
        current.push(component);
        let meta = fs::symlink_metadata(&current).map_err(|e| e.to_string())?;
        if meta.file_type().is_symlink() {
            return Err(format!("symlink in fix path: {}", current.display()));
        }
    }
    Ok(())
}

fn safe_comment(line: &str, profile: &Profile, index: usize) -> bool {
    let trimmed = line.trim_start_matches(js_whitespace);
    if index == 0 && trimmed.starts_with("#!") {
        return false;
    }
    !line.contains("stop-ai-slop-ignore-")
        && profile
            .prefixes
            .iter()
            .any(|p| ["//", "#", "--", ";", "%", "!"].contains(p) && trimmed.starts_with(p))
}

fn detect(
    rel: &str,
    text: &str,
    profile: &Profile,
    config: &Config,
    generated: &GeneratedOptions<'_>,
) -> Result<Vec<Finding>, String> {
    let normalized = text.replace("\r\n", "\n");
    let lines: Vec<_> = normalized.split('\n').collect();
    let mut findings = detect_selected(
        rel,
        &lines,
        profile,
        &MarkerOptions {
            max_length: config.max_length,
            ticket_pattern: config.ticket_pattern.as_ref(),
            ..Default::default()
        },
    );
    if is_generated_file(rel, text, generated)? {
        findings.retain(|f| slop_core::is_security_rule(&f.rule));
    }
    Ok(config.apply(findings))
}

fn execute(options: &Options) -> Result<u8, String> {
    let root = safe_root()?;
    let config = Config::load(&root)?;
    let files = collect_with_policy(&root, &options.paths, true)?;
    let attributes = load_gitattributes(&root).map_err(|e| e.to_string())?;
    let generated = GeneratedOptions {
        git_attributes: &attributes,
        root: Some(&root),
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
        ..Default::default()
    };
    let mut plans = Vec::new();
    let mut remaining = Vec::new();
    let mut total_bytes = 0usize;
    for path in files {
        let rel = relative(&root, &path);
        if config.excluded(&rel) {
            continue;
        }
        no_symlinks(&root, &path)?;
        let original = safe_write::snapshot(&path)?.ok_or("source file disappeared")?;
        total_bytes = total_bytes
            .checked_add(original.bytes.len())
            .ok_or("fix size overflow")?;
        if total_bytes > 256 * 1024 * 1024 {
            return Err("fix scope exceeds 256 MiB".into());
        }
        let text = std::str::from_utf8(&original.bytes)
            .map_err(|_| format!("{rel}: fixing non-UTF-8 files is unsupported"))?;
        if !is_scannable(text) {
            return Err(format!("{rel}: fixing binary files is unsupported"));
        }
        let normalized = text.replace("\r\n", "\n");
        let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
        if normalized.contains('\r')
            || eol == "\r\n" && normalized.matches('\n').count() != text.matches("\r\n").count()
        {
            return Err(format!("{rel}: mixed or unsupported line endings"));
        }
        let lines: Vec<_> = normalized.split('\n').collect();
        let profile = profile_for(&rel).ok_or("unsupported file profile")?;
        let findings = detect(&rel, text, profile, &config, &generated)?;
        let mut removed = BTreeSet::new();
        for finding in &findings {
            if !["multi-line-comment", "vend/file-summary-header"].contains(&finding.rule.as_str())
            {
                continue;
            }
            let start = finding.line_no.saturating_sub(1);
            let end = start.saturating_add(finding.lines.len());
            if start >= end
                || end > lines.len()
                || start > 0 && lines[start - 1].contains("stop-ai-slop-ignore-next-line")
                || !(start..end).all(|i| safe_comment(lines[i], profile, i))
            {
                continue;
            }
            removed.extend(start..end);
        }
        if removed.is_empty() {
            remaining.extend(findings);
            continue;
        }
        if !options.dry_run && original.permissions.readonly() {
            return Err(format!("{rel}: target is read-only"));
        }
        let new_text = lines
            .iter()
            .enumerate()
            .filter_map(|(i, line)| (!removed.contains(&i)).then_some(*line))
            .collect::<Vec<_>>()
            .join(eol);
        remaining.extend(detect(&rel, &new_text, profile, &config, &generated)?);
        plans.push(Plan {
            path,
            rel,
            original,
            replacement: new_text.into_bytes(),
            lines: removed.into_iter().map(|i| i + 1).collect(),
        });
    }
    let baseline = Baseline::load(&root).map_err(|e| e.to_string())?;
    let remaining = baseline.mask(remaining);
    let changes: usize = plans.iter().map(|plan| plan.lines.len()).sum();
    if options.dry_run {
        for plan in &plans {
            println!(
                "{}: remove lines {}",
                plan.rel,
                plan.lines
                    .iter()
                    .map(usize::to_string)
                    .collect::<Vec<_>>()
                    .join(",")
            );
        }
        println!(
            "slop-gate: dry run: {changes} line(s) in {} file(s); {} finding(s) remain",
            plans.len(),
            remaining.len()
        );
        return Ok(0);
    }
    let count = plans.len();
    for plan in plans {
        no_symlinks(&root, &plan.path)?;
        safe_write::replace(&plan.path, &plan.replacement, Some(plan.original))?;
    }
    println!(
        "{}",
        findings_to_text(&remaining, options.strict, options.language)
    );
    println!("slop-gate: removed {changes} comment line(s) in {count} file(s)");
    Ok(u8::from(fails_gate(&remaining, options.strict)))
}

pub fn run(options: &Options) -> u8 {
    match execute(options) {
        Ok(code) => code,
        Err(error) => {
            eprintln!("slop-gate: {error}");
            2
        }
    }
}
