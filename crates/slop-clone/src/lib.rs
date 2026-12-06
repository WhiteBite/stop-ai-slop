//! Node-compatible token-normalized clone detection and clone metrics.
mod data;
use regress::Regex;
use slop_core::{
    baseline::{js_trim, js_whitespace},
    classify::{LineClassifier, LineKind},
    cmp_js_strings,
    profiles::Profile,
    sha256::{digest, hex},
    Finding, RelatedLocation, Severity,
};
use std::{
    collections::{HashMap, HashSet},
    sync::OnceLock,
};

#[derive(Clone, Debug)]
struct Token {
    val: String,
    identifier: bool,
}
#[derive(Clone, Debug)]
struct Sloc {
    line: usize,
    norm: String,
    tokens: Vec<Token>,
}
#[derive(Clone, Debug)]
struct Record {
    rel: String,
    sloc: Vec<Sloc>,
}
#[derive(Clone, Debug)]
struct Origin {
    rel: String,
    start: usize,
    line: usize,
    end: usize,
}
#[derive(Debug)]
struct CloneWindow {
    rel: String,
    start: usize,
    line: usize,
    end: usize,
    orig: Origin,
}
#[derive(Debug)]
struct Merged {
    rel: String,
    line: usize,
    end: usize,
    last: usize,
    span: usize,
    orig: Origin,
}
#[derive(Clone)]
struct Near {
    rel: String,
    start: usize,
    line: usize,
    key: String,
    normalized: Vec<String>,
}

/// File input is expected to have already passed discovery, test and generated filters.
pub struct Source<'a> {
    pub rel: &'a str,
    pub text: &'a str,
    pub profile: &'a Profile,
}
#[derive(Default)]
pub struct Metrics {
    pub findings: Vec<Finding>,
    pub near_findings: Vec<Finding>,
    pub total_sloc: usize,
    pub duplicated_sloc: usize,
    pub clone_density_pct: f64,
}

pub fn eligible_profile(profile: &Profile) -> bool {
    !matches!(
        profile.name,
        "markup" | "mdxblock" | "rst" | "adoc" | "yaml" | "ini" | "properties" | "gherkin"
    )
}
fn tokenize(raw: &str) -> Vec<Token> {
    let units: Vec<u16> = raw.encode_utf16().collect();
    let (mut tokens, mut i) = (Vec::new(), 0);
    while i < units.len() {
        let c = units[i];
        if char::from_u32(c as u32).is_some_and(js_whitespace) {
            i += 1;
            continue;
        }
        if matches!(c, 34 | 39 | 96) {
            i += 1;
            while i < units.len() {
                if units[i] == 92 {
                    i += 2;
                } else if units[i] == c {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
            tokens.push(Token {
                val: "$S".into(),
                identifier: false,
            });
        } else if (48..=57).contains(&c) {
            while i < units.len()
                && ((48..=57).contains(&units[i])
                    || matches!(units[i], 46 | 95 | 120 | 88 | 65..=70 | 97..=102))
            {
                i += 1;
            }
            tokens.push(Token {
                val: "$N".into(),
                identifier: false,
            });
        } else if matches!(c, 65..=90 | 97..=122 | 95 | 36) {
            let start = i;
            while i < units.len() && matches!(units[i], 65..=90 | 97..=122 | 48..=57 | 95 | 36) {
                i += 1;
            }
            let word = String::from_utf16_lossy(&units[start..i]);
            let identifier = !data::KEYWORDS.contains(&word.as_str());
            tokens.push(Token {
                val: word,
                identifier,
            });
        } else {
            tokens.push(Token {
                val: String::from_utf16_lossy(&units[i..i + 1]),
                identifier: false,
            });
            i += 1;
        }
    }
    tokens
}
fn normalize_line(raw: &str) -> String {
    let mut out = String::new();
    let mut space = false;
    for c in js_trim(raw).chars() {
        if js_whitespace(c) {
            space = true;
        } else {
            if space {
                out.push(' ');
                space = false;
            }
            out.push(c);
        }
    }
    out
}
fn extract(text: &str, profile: &Profile) -> Vec<Sloc> {
    let normalized = text.replace("\r\n", "\n");
    let mut classifier = LineClassifier::new(profile);
    normalized
        .split('\n')
        .enumerate()
        .filter_map(|(i, raw)| {
            if classifier.classify(raw) != LineKind::Code {
                return None;
            }
            let norm = normalize_line(raw);
            let tokens = tokenize(&norm);
            (!tokens.is_empty()).then_some(Sloc {
                line: i + 1,
                norm,
                tokens,
            })
        })
        .collect()
}
fn normalize_window(slice: &[Sloc]) -> Vec<String> {
    let mut slots = HashMap::new();
    slice
        .iter()
        .map(|line| {
            line.tokens
                .iter()
                .map(|token| {
                    if token.identifier {
                        let next = slots.len();
                        format!("${}", slots.entry(&token.val).or_insert(next))
                    } else {
                        token.val.clone()
                    }
                })
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect()
}
fn fingerprint(lines: &[String], n: usize) -> String {
    hex(&digest(lines.join("\n").as_bytes()))[..n].to_owned()
}
fn boilerplate(s: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re =
        RE.get_or_init(|| Regex::with_flags(data::BOILERPLATE.0, data::BOILERPLATE.1).unwrap());
    re.find_from_ucs2(&s.encode_utf16().collect::<Vec<_>>(), 0)
        .next()
        .is_some()
}
fn trivial(slice: &[Sloc]) -> bool {
    let meaningful = slice
        .iter()
        .filter(|s| !boilerplate(&s.norm) && s.tokens.len() >= 3)
        .count();
    let distinct = slice.iter().map(|s| &s.norm).collect::<HashSet<_>>().len();
    let token_count: usize = slice.iter().map(|s| s.tokens.len()).sum();
    let logic = slice
        .iter()
        .filter(|s| {
            s.tokens.iter().any(|t| {
                [
                    "if", "for", "while", "switch", "match", "try", "catch", "return", "throw",
                    "raise", "=>", "?", "&&", "||",
                ]
                .contains(&t.val.as_str())
            })
        })
        .count();
    meaningful < (slice.len() * 65).div_ceil(100)
        || distinct < (slice.len() * 60).div_ceil(100)
        || token_count < slice.len() * 4
        || logic < 2
}
fn copy_drift(
    records: &[Record],
    min: usize,
    exact: &HashSet<String>,
    changed: Option<&HashSet<String>>,
) -> Vec<Finding> {
    let half = 3.max(min / 2);
    let mut by_half: HashMap<String, Vec<Near>> = HashMap::new();
    let mut findings = Vec::new();
    let mut reported = HashSet::new();
    for rec in records {
        for i in 0..=rec.sloc.len() - min {
            let slice = &rec.sloc[i..i + min];
            if trivial(slice) {
                continue;
            }
            let normalized = normalize_window(slice);
            let key = fingerprint(&normalized, 16);
            if exact.contains(&key) {
                continue;
            }
            let anchors = [
                fingerprint(&normalized[..half], 12),
                fingerprint(&normalized[min - half..], 12),
            ];
            let cur = Near {
                rel: rec.rel.clone(),
                start: i,
                line: slice[0].line,
                key,
                normalized,
            };
            for anchor in anchors {
                let bucket = by_half.entry(anchor).or_default();
                for prev in bucket.iter() {
                    if prev.key == cur.key
                        || (prev.rel == cur.rel && prev.start.abs_diff(cur.start) < min)
                    {
                        continue;
                    }
                    let diff: Vec<_> = prev
                        .normalized
                        .iter()
                        .zip(&cur.normalized)
                        .enumerate()
                        .filter_map(|(j, (a, b))| (a != b).then_some(j))
                        .take(3)
                        .collect();
                    if diff.is_empty()
                        || diff.len() > 2
                        || changed
                            .is_some_and(|set| !set.contains(&cur.rel) && !set.contains(&prev.rel))
                    {
                        continue;
                    }
                    let drift_line = slice[diff[0]].line;
                    let pair = format!("{}|{}|{drift_line}", prev.rel, cur.rel);
                    if !reported.insert(pair) {
                        continue;
                    }
                    let n = diff.len();
                    let mut finding = Finding::new(
                        &cur.rel,
                        "arch/copy-paste-drift",
                        Severity::Warning,
                        drift_line,
                        vec![slice[diff[0]].norm.clone()],
                    )
                    .with_reason(format!(
                        "{min}-SLOC near-duplicate of {}:{} with {n} drifted line(s)",
                        prev.rel, prev.line
                    ));
                    finding.fix_hint = Some(format!("check whether the {n}-line difference vs {}:{} is a missed fix, then extract a shared helper",prev.rel,prev.line));
                    finding.related.push(RelatedLocation {
                        rel: prev.rel.clone(),
                        line_no: prev.line,
                        message: format!("near-twin ({n} drifted line(s))"),
                    });
                    findings.push(finding);
                }
                if bucket.len() < 6 {
                    bucket.push(cur.clone());
                }
            }
        }
    }
    findings
}

pub fn compute(
    sources: &[Source<'_>],
    min_lines: usize,
    changed: Option<&HashSet<String>>,
    detect_drift: bool,
) -> Metrics {
    let min = min_lines.max(4);
    let mut records = Vec::new();
    let mut total = 0;
    for source in sources {
        if !eligible_profile(source.profile) {
            continue;
        }
        let sloc = extract(source.text, source.profile);
        total += sloc.len();
        if sloc.len() >= min {
            records.push(Record {
                rel: source.rel.into(),
                sloc,
            });
        }
    }
    records.sort_by(|a, b| cmp_js_strings(&a.rel, &b.rel));
    let mut seen: HashMap<String, Origin> = HashMap::new();
    let mut exact = HashSet::new();
    let mut raw = Vec::new();
    for rec in &records {
        for i in 0..=rec.sloc.len() - min {
            let slice = &rec.sloc[i..i + min];
            if trivial(slice) {
                continue;
            }
            let key = fingerprint(&normalize_window(slice), 16);
            if let Some(first) = seen.get(&key) {
                if first.rel == rec.rel && i < first.start + min {
                    continue;
                }
                exact.insert(key);
                raw.push(CloneWindow {
                    rel: rec.rel.clone(),
                    start: i,
                    line: slice[0].line,
                    end: slice[min - 1].line,
                    orig: first.clone(),
                });
            } else {
                seen.insert(
                    key,
                    Origin {
                        rel: rec.rel.clone(),
                        start: i,
                        line: slice[0].line,
                        end: slice[min - 1].line,
                    },
                );
            }
        }
    }
    let mut merged: Vec<Merged> = Vec::new();
    for c in raw {
        if let Some(prev) = merged.last_mut().filter(|prev| {
            prev.rel == c.rel && prev.orig.rel == c.orig.rel && c.start <= prev.last + 1
        }) {
            prev.last = c.start;
            prev.end = c.end;
            prev.span += 1;
        } else {
            merged.push(Merged {
                rel: c.rel,
                line: c.line,
                end: c.end,
                last: c.start,
                span: min,
                orig: c.orig,
            });
        }
    }
    let duplicated_sloc = merged.iter().map(|m| m.span).sum();
    let mut findings = Vec::new();
    for m in merged {
        if changed.is_some_and(|set| !set.contains(&m.rel) && !set.contains(&m.orig.rel)) {
            continue;
        }
        let original_target = changed.is_some_and(|set| !set.contains(&m.rel));
        let (target, other, target_line, other_line, target_end) = if original_target {
            (&m.orig.rel, &m.rel, m.orig.line, m.line, m.orig.end)
        } else {
            (&m.rel, &m.orig.rel, m.line, m.orig.line, m.end)
        };
        let count = (target_end - target_line + 1).min(m.span);
        let mut finding = Finding::new(
            target,
            "clone/block-dup",
            Severity::Warning,
            target_line,
            vec![String::new(); count],
        )
        .with_reason(format!("{}-SLOC duplicate of {other}:{other_line}", m.span));
        finding.fix_hint = Some(format!("reuse or extract shared helper with {other}:{other_line} instead of duplicating {} SLOC", m.span));
        finding.related.push(RelatedLocation {
            rel: other.clone(),
            line_no: other_line,
            message: format!("existing copy ({} SLOC)", m.span),
        });
        findings.push(finding);
    }
    let near_findings = if detect_drift {
        copy_drift(&records, min, &exact, changed)
    } else {
        vec![]
    };
    Metrics {
        findings,
        near_findings,
        total_sloc: total,
        duplicated_sloc,
        clone_density_pct: if total > 0 {
            (duplicated_sloc as f64 / total as f64 * 100.0).min(100.0)
        } else {
            0.0
        },
    }
}
