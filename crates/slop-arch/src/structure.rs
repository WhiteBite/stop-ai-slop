//! File-size and directory-width architecture checks on collected source records.
use crate::analysis::Record;
use slop_core::{
    baseline::js_trim,
    classify::{LineClassifier, LineKind},
    cmp_js_strings,
    profiles::{by_name, profile_for},
    Finding, Severity,
};
use std::collections::{HashMap, HashSet};

pub struct StructureOptions<'a> {
    pub max_file_lines: usize,
    pub max_dir_entries: usize,
    /// Root-relative normalized requested paths, using "." for the repository root.
    pub scope_prefixes: &'a [String],
    pub changed_files: Option<&'a HashSet<String>>,
}
fn dirname(s: &str) -> &str {
    s.rsplit_once('/')
        .map_or(".", |(dir, _)| if dir.is_empty() { "/" } else { dir })
}
fn basename(s: &str) -> &str {
    s.rsplit('/').next().unwrap_or(s)
}
pub fn count_sloc(text: &str, rel: &str) -> usize {
    let profile = profile_for(rel).unwrap_or_else(|| by_name("legacy").expect("legacy profile"));
    let mut classify = LineClassifier::new(profile);
    text.replace("\r\n", "\n")
        .split('\n')
        .filter(|line| classify.classify(line) == LineKind::Code && !js_trim(line).is_empty())
        .count()
}
fn bar(label: &str, value: usize, limit: usize) -> String {
    let max = limit.max(value).max(1) as f64;
    let scale = if max > 40.0 { 40.0 / max } else { 1.0 };
    let limit_col = ((limit as f64 * scale).round() as usize).clamp(1, 40);
    let filled = ((value as f64 * scale).round() as usize).max(1);
    let clipped = filled.min(40);
    let units: Vec<_> = label.encode_utf16().collect();
    let width = units.len().clamp(6, 28);
    let label = if units.len() > width {
        format!(
            "…{}",
            String::from_utf16_lossy(&units[units.len() - (width - 1)..])
        )
    } else {
        format!("{}{}", label, " ".repeat(width - units.len()))
    };
    let before = "█".repeat(clipped.min(limit_col));
    let after = "█".repeat(clipped.saturating_sub(limit_col));
    let pad = " ".repeat(limit_col.saturating_sub(clipped));
    let overflow = if filled > 40 { "⋯" } else { "" };
    let bar = if value > limit {
        format!("{before}│{after}{overflow}")
    } else {
        format!("{before}{pad}│")
    };
    format!("  {label} {bar} {value}/{limit}")
}
pub fn analyze_structure(records: &[Record<'_>], opts: &StructureOptions<'_>) -> Vec<Finding> {
    let mut findings = Vec::new();
    let mut long = Vec::new();
    for record in records {
        if opts.changed_files.is_some_and(|s| !s.contains(record.rel)) {
            continue;
        }
        let sloc = count_sloc(record.text, record.rel);
        if sloc > opts.max_file_lines {
            long.push((record.rel, sloc));
        }
    }
    long.sort_by_key(|entry| std::cmp::Reverse(entry.1));
    for (rel, sloc) in long {
        let mut f = Finding::new(rel, "arch/long-file", Severity::Warning, 1, vec![])
            .with_reason(format!("{sloc} SLOC (limit {})", opts.max_file_lines));
        f.fix_hint = Some(format!(
            "split {rel} ({sloc} SLOC) into cohesive modules under {} SLOC",
            opts.max_file_lines
        ));
        f.picture = Some(bar(basename(rel), sloc, opts.max_file_lines));
        findings.push(f);
    }
    let mut dirs: HashMap<&str, HashSet<&str>> = HashMap::new();
    let mut subs: HashMap<&str, HashSet<&str>> = HashMap::new();
    for record in records {
        let dir = dirname(record.rel);
        dirs.entry(dir).or_default().insert(basename(record.rel));
        let mut cur = dir;
        while cur != "." && !cur.is_empty() {
            let parent = dirname(cur);
            subs.entry(parent).or_default().insert(basename(cur));
            if parent == cur {
                break;
            }
            cur = parent;
        }
    }
    let changed_dirs: Option<HashSet<&str>> = opts
        .changed_files
        .map(|s| s.iter().map(|f| dirname(f)).collect());
    let mut all: Vec<_> = dirs
        .keys()
        .chain(subs.keys())
        .copied()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    all.sort_by(|a, b| cmp_js_strings(a, b));
    for dir in all {
        if !opts.scope_prefixes.iter().any(|p| {
            p == "."
                || dir == p
                || dir
                    .strip_prefix(p.as_str())
                    .is_some_and(|s| s.starts_with('/'))
        }) {
            continue;
        }
        if changed_dirs.as_ref().is_some_and(|s| !s.contains(dir)) {
            continue;
        }
        let files = dirs.get(dir).map_or(0, HashSet::len);
        let subdirs = subs.get(dir).map_or(0, HashSet::len);
        let total = files + subdirs;
        if total <= opts.max_dir_entries {
            continue;
        }
        let limit = opts.max_dir_entries;
        let mut f = Finding::new(dir, "arch/wide-directory", Severity::Warning, 1, vec![])
            .with_reason(format!(
                "{total} entries ({files} source files, {subdirs} subdirs; limit {limit})"
            ));
        f.fix_hint = Some(format!(
            "group related files in {dir} into domain subdirectories (<= {limit} entries)"
        ));
        f.picture = Some(bar(if dir == "." { "./" } else { dir }, total, limit));
        findings.push(f);
    }
    findings
}
