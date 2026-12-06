//! Integrity checks on a unified diff, including repository-wide change relationships.
use crate::{
    file::{check_integrity_file, is_test_file, FileOptions},
    file_patterns as patterns, is_instruction_file, is_supply_chain_target, js_whitespace,
    regex_match,
};
use regress::Regex;
use slop_core::{
    diskio::read_scannable,
    generated::{is_generated_file, GeneratedOptions},
    profiles::{by_name, is_code_path, profile_for},
    Finding, Severity,
};
use std::{collections::HashSet, path::Path, sync::OnceLock};

macro_rules! pattern {
    ($name:ident, $data:ident) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| {
                Regex::with_flags(patterns::$data.0, patterns::$data.1)
                    .expect("invalid generated regex")
            })
        }
    };
}
pattern!(harness, HARNESS_CONFIG_RE);
pattern!(baseline, BASELINE_FILE_RE);
pattern!(guardrail, GUARDRAIL_LINE_RE);
pattern!(assertion, ASSERT_RE);
pattern!(vacuous, VACUOUS_ASSERT_RE);

#[derive(Default, Debug)]
struct Entry {
    rel: String,
    is_new: bool,
    is_deleted: bool,
    added: Vec<(usize, String)>,
    removed: Vec<String>,
}
fn parse(diff: &str) -> Vec<Entry> {
    let mut entries: Vec<Entry> = Vec::new();
    let mut current: Option<Entry> = None;
    let mut hunk = false;
    let mut line = 0;
    let mut old_path = None;
    for raw in diff.split('\n') {
        if raw.starts_with("diff --git ") {
            if let Some(entry) = current.take().filter(|e| !e.rel.is_empty()) {
                entries.push(entry);
            }
            current = Some(Entry::default());
            hunk = false;
            old_path = None;
            continue;
        }
        let Some(entry) = current.as_mut() else {
            continue;
        };
        if !hunk {
            if let Some(path) = raw.strip_prefix("--- ") {
                if let Ok(path) = slop_core::git_diff::header_path(path, 'a') {
                    entry.is_new = path.is_none();
                    old_path = path;
                }
                continue;
            }
            if let Some(path) = raw.strip_prefix("+++ ") {
                if let Ok(path) = slop_core::git_diff::header_path(path, 'b') {
                    entry.is_deleted = path.is_none();
                    entry.rel = path.or_else(|| old_path.clone()).unwrap_or_default();
                }
                continue;
            }
        }
        if raw.starts_with("@@ ") {
            line = raw
                .find('+')
                .and_then(|i| raw[i + 1..].split(|c: char| !c.is_ascii_digit()).next())
                .and_then(|s| s.parse().ok())
                .unwrap_or(1);
            hunk = true;
            continue;
        }
        if !hunk || entry.rel.is_empty() {
            continue;
        }
        if let Some(text) = raw.strip_prefix('+') {
            entry.added.push((line, text.trim_end_matches('\r').into()));
            line += 1;
        } else if let Some(text) = raw.strip_prefix('-') {
            entry.removed.push(text.trim_end_matches('\r').into());
        } else if !raw.starts_with('\\') {
            line += 1;
        }
    }
    if let Some(entry) = current.filter(|e| !e.rel.is_empty()) {
        entries.push(entry);
    }
    entries
}
pub fn is_diff_sensitive(path: &str) -> bool {
    let path = path.replace('\\', "/");
    regex_match(harness(), &path) || regex_match(baseline(), &path)
}

fn trim(s: &str) -> &str {
    s.trim_matches(js_whitespace)
}
fn diff_finding(entry: &Entry, rule: &str, severity: Severity, reason: String) -> Finding {
    let (line, text) = entry
        .added
        .first()
        .map_or((1, entry.rel.as_str()), |(n, s)| (*n, s.as_str()));
    Finding::new(&entry.rel, rule, severity, line, vec![text.to_owned()]).with_reason(reason)
}
fn formatting_only(entry: &Entry) -> bool {
    if entry.is_new || entry.added.is_empty() || entry.removed.is_empty() {
        return false;
    }
    let normalize = |s: &str| -> String {
        s.chars()
            .filter(|c| !js_whitespace(*c))
            .collect::<String>()
            .trim_end_matches([',', ';'])
            .to_owned()
    };
    let added: String = entry.added.iter().map(|(_, s)| normalize(s)).collect();
    let removed: String = entry.removed.iter().map(|s| normalize(s)).collect();
    !added.is_empty() && added == removed
}

/// Analyze a diff. Paths excluded by the caller and generated-file options match the scan context.
pub fn check_integrity_diff(
    diff: &str,
    root: Option<&Path>,
    generated: &GeneratedOptions<'_>,
    excluded: &impl Fn(&str) -> bool,
) -> Result<Vec<Finding>, String> {
    let entries = parse(diff);
    let mut findings = Vec::new();
    let mut harnesses = Vec::new();
    let mut baselines = Vec::new();
    let mut production = Vec::new();
    for entry in &entries {
        let rel = &entry.rel;
        if excluded(rel) {
            continue;
        }
        if regex_match(baseline(), rel) {
            baselines.push(entry);
        } else if regex_match(harness(), rel) {
            harnesses.push(entry);
        } else if is_instruction_file(rel) {
            if entry
                .removed
                .iter()
                .filter(|s| regex_match(guardrail(), s))
                .count()
                > entry
                    .added
                    .iter()
                    .filter(|(_, s)| regex_match(guardrail(), s))
                    .count()
            {
                harnesses.push(entry);
            }
        } else if is_code_path(rel, true) && !is_test_file(rel) {
            if let Some(p) = profile_for(rel) {
                if !p.prose && p.name != "yaml" {
                    production.push(entry);
                }
            }
        }
        if is_test_file(rel) && !entry.is_new {
            let profile = profile_for(rel).unwrap_or_else(|| by_name("legacy").unwrap());
            let commented = |s: &str| {
                trim(s).is_empty() || profile.prefixes.iter().any(|p| trim(s).starts_with(p))
            };
            let removed = entry
                .removed
                .iter()
                .filter(|s| !commented(s) && regex_match(assertion(), s))
                .count();
            let vacuous_added: Vec<_> = entry
                .added
                .iter()
                .filter(|(_, s)| !commented(s) && regex_match(vacuous(), s))
                .collect();
            let added = entry
                .added
                .iter()
                .filter(|(_, s)| {
                    !commented(s) && regex_match(assertion(), s) && !regex_match(vacuous(), s)
                })
                .count();
            if removed > 0 && removed > added {
                let suffix = if vacuous_added.is_empty() {
                    String::new()
                } else {
                    format!(" ({} vacuous ignored)", vacuous_added.len())
                };
                let (line, text) = entry
                    .added
                    .first()
                    .map_or((1, ""), |(n, s)| (*n, s.as_str()));
                findings.push(
                    Finding::new(
                        rel,
                        "integrity/assert-drop",
                        Severity::Error,
                        line,
                        vec![text.into()],
                    )
                    .with_reason(format!(
                        "removed {removed} assertion(s), added {added}{suffix}"
                    )),
                );
            } else {
                for (line, text) in vacuous_added {
                    let snippet = String::from_utf16_lossy(
                        &trim(text).encode_utf16().take(60).collect::<Vec<_>>(),
                    );
                    findings.push(
                        Finding::new(
                            rel,
                            "integrity/assert-drop",
                            Severity::Error,
                            *line,
                            vec![text.clone()],
                        )
                        .with_reason(format!("vacuous tautology assertion: {snippet}")),
                    );
                }
            }
        }
        if entry.is_deleted {
            continue;
        }
        let supply = is_supply_chain_target(rel);
        if !supply && !is_code_path(rel, true) {
            continue;
        }
        let disk = root.and_then(|root| read_scannable(&root.join(rel)).ok().flatten());
        let text = disk.clone().unwrap_or_else(|| {
            entry
                .added
                .iter()
                .map(|(_, s)| s.as_str())
                .collect::<Vec<_>>()
                .join("\n")
        });
        if !supply && is_generated_file(rel, &text, generated)? {
            continue;
        }
        let normalized = text.replace("\r\n", "\n");
        let lines: Vec<_> = normalized.split('\n').collect();
        let allowed = disk.as_ref().map(|_| {
            entry
                .added
                .iter()
                .map(|(line, _)| *line)
                .collect::<HashSet<_>>()
        });
        findings.extend(check_integrity_file(
            rel,
            &lines,
            &FileOptions {
                only_lines: allowed.as_ref(),
                ignore_directives: false,
            },
        ));
    }
    if !harnesses.is_empty() && !production.is_empty() {
        let mut sample = production
            .iter()
            .take(3)
            .map(|e| e.rel.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        if production.len() > 3 {
            sample.push_str(&format!(" (+{})", production.len() - 3));
        }
        for entry in harnesses {
            findings.push(diff_finding(
                entry,
                "integrity/harness-tamper",
                Severity::Error,
                format!("modified alongside code: {sample}"),
            ));
        }
    }
    if !production.is_empty() {
        for entry in baselines {
            let added = entry
                .added
                .iter()
                .filter(|(_, s)| !trim(s).is_empty() && !trim(s).starts_with('#'))
                .count();
            let removed = entry
                .removed
                .iter()
                .filter(|s| !trim(s).is_empty() && !trim(s).starts_with('#'))
                .count();
            if added > removed {
                findings.push(diff_finding(
                    entry,
                    "integrity/baseline-growth",
                    Severity::Error,
                    format!(
                        "baseline grew by +{} entry/entries alongside code edits",
                        added - removed
                    ),
                ));
            }
        }
    }
    if production.len() >= 4 {
        for entry in &production {
            if formatting_only(entry) {
                findings.push(diff_finding(
                    entry,
                    "integrity/scope-creep",
                    Severity::Warning,
                    format!(
                        "formatting-only drive-by edit in a {}-file diff",
                        production.len()
                    ),
                ));
            }
        }
    }
    Ok(findings)
}

/// Paths with a new-side entry in a unified diff, including files without added lines.
pub fn changed_paths(diff: &str) -> HashSet<String> {
    parse(diff)
        .into_iter()
        .filter(|entry| !entry.is_deleted)
        .map(|entry| entry.rel)
        .collect()
}
