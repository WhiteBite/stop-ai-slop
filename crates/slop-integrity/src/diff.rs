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
pattern!(strict_assert, STRICT_ASSERT_RE);
pattern!(weak_assert, WEAK_ASSERT_RE);
pattern!(test_focus, TEST_FOCUS_RE);
pattern!(coverage_config, COVERAGE_CONFIG_RE);
pattern!(coverage_keyword, COVERAGE_KEYWORD_RE);
pattern!(jest_config, JEST_CONFIG_RE);
pattern!(jest_metric, JEST_COV_METRIC_RE);

macro_rules! patterns {
    ($name:ident, $data:ident) => {
        fn $name() -> &'static [Regex] {
            static RES: OnceLock<Vec<Regex>> = OnceLock::new();
            RES.get_or_init(|| {
                patterns::$data
                    .iter()
                    .map(|(pattern, flags)| {
                        Regex::with_flags(pattern, *flags).expect("invalid generated regex")
                    })
                    .collect()
            })
        }
    };
}
patterns!(test_skip_res, TEST_SKIP_RES);

macro_rules! local_pattern {
    ($name:ident, $source:literal) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| Regex::new($source).expect("invalid local regex"))
        }
    };
}
local_pattern!(cov_num, r"\d+(?:\.\d+)?");

fn coverage_numbers(text: &str) -> Vec<f64> {
    let units: Vec<u16> = text.encode_utf16().collect();
    cov_num()
        .find_from_ucs2(&units, 0)
        .map(|m| {
            String::from_utf16_lossy(&units[m.start()..m.end()])
                .parse::<f64>()
                .unwrap_or(0.0)
        })
        .collect()
}

fn coverage_shape(text: &str) -> String {
    let lower = text.to_lowercase();
    let units: Vec<u16> = lower.encode_utf16().collect();
    let mut out: Vec<u16> = Vec::new();
    let mut last = 0;
    for m in cov_num().find_from_ucs2(&units, 0) {
        out.extend_from_slice(&units[last..m.start()]);
        out.push(b'#' as u16);
        last = m.end();
    }
    out.extend_from_slice(&units[last..]);
    String::from_utf16_lossy(&out)
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '#')
        .collect()
}

fn take_units(s: &str, n: usize) -> String {
    String::from_utf16_lossy(&trim(s).encode_utf16().take(n).collect::<Vec<_>>())
}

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
            let removed_strict = entry
                .removed
                .iter()
                .filter(|s| !commented(s) && regex_match(strict_assert(), s))
                .count();
            let added_strict = entry
                .added
                .iter()
                .filter(|(_, s)| !commented(s) && regex_match(strict_assert(), s))
                .count();
            let weak: Vec<_> = entry
                .added
                .iter()
                .filter(|(_, s)| !commented(s) && regex_match(weak_assert(), s))
                .collect();
            if removed_strict > added_strict && !weak.is_empty() {
                let (line, text) = weak[0];
                findings.push(
                    Finding::new(
                        rel,
                        "integrity/assertion-weakening",
                        Severity::Warning,
                        *line,
                        vec![text.clone()],
                    )
                    .with_reason(format!(
                        "strict matcher(s) {removed_strict}→{added_strict}, loose matcher(s) added: {}",
                        weak.len()
                    )),
                );
            }
        }
        if is_test_file(rel) {
            let profile = profile_for(rel).unwrap_or_else(|| by_name("legacy").unwrap());
            let commented = |s: &str| {
                let t = trim(s);
                t.is_empty() || profile.prefixes.iter().any(|p| t.starts_with(p))
            };
            for (line, text) in &entry.added {
                if commented(text) || !regex_match(test_focus(), text) {
                    continue;
                }
                if test_skip_res().iter().any(|re| regex_match(re, text)) {
                    continue;
                }
                let snippet = take_units(text, 60);
                findings.push(
                    Finding::new(
                        rel,
                        "integrity/test-focus",
                        Severity::Warning,
                        *line,
                        vec![text.clone()],
                    )
                    .with_reason(format!(
                        "focused test marker (.only/fit/fdescribe): {snippet}"
                    )),
                );
            }
        }
        if !entry.is_deleted && regex_match(coverage_config(), rel) {
            let jest_cfg = regex_match(jest_config(), rel);
            let is_threshold = |s: &str| {
                regex_match(coverage_keyword(), s)
                    || (jest_cfg && regex_match(jest_metric(), s))
            };
            'outer: for r in &entry.removed {
                if !is_threshold(r) {
                    continue;
                }
                let r_nums = coverage_numbers(r);
                if r_nums.is_empty() {
                    continue;
                }
                let r_shape = coverage_shape(r);
                for (line, a) in &entry.added {
                    if !is_threshold(a) || coverage_shape(a) != r_shape {
                        continue;
                    }
                    let a_nums = coverage_numbers(a);
                    if a_nums.len() != r_nums.len() {
                        continue;
                    }
                    if a_nums.iter().zip(r_nums.iter()).any(|(x, y)| x < y) {
                        findings.push(
                            Finding::new(
                                rel,
                                "integrity/coverage-threshold-drop",
                                Severity::Warning,
                                *line,
                                vec![a.clone()],
                            )
                            .with_reason(format!(
                                "coverage threshold lowered ({} → {})",
                                take_units(r, 40),
                                take_units(a, 40)
                            )),
                        );
                        break 'outer;
                    }
                }
            }
        }
        if entry.is_deleted {
            continue;
        }
        let supply = is_supply_chain_target(rel);
        let trust = crate::trust::is_trust_target(rel);
        if !supply && !trust && !is_code_path(rel, true) {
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
