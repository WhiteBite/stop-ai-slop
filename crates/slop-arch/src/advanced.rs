//! Configurable forbidden-capability checks.
use crate::analysis::{glob_regex, Record};
use regress::Regex;
use slop_core::{
    baseline::js_trim,
    classify::{LineClassifier, LineKind},
    profiles::{by_name, profile_for},
    slop_classify::SlopClassifier,
    suppression::{collect_suppressions, LineClass},
    Finding, Severity,
};
use std::collections::HashSet;

const CAPABILITY_RULE_ID: &str = "arch/forbidden-capability";

#[derive(Debug, Clone)]
pub struct CapabilityRule {
    pub name: String,
    pub patterns: Vec<String>,
    pub forbid: Vec<String>,
}
struct CompiledRule<'a> {
    source: &'a CapabilityRule,
    patterns: Vec<Regex>,
    forbid: Vec<Regex>,
}
fn capability_regex(cap: &str) -> Regex {
    let key = js_trim(cap);
    let (pattern,flags)=match key {
        "process.env" => (r"\b(?:process\.env|Deno\.env|os\.environ|os\.getenv)\b".to_owned(),""),
        "fs" => (r#"(?:["'](?:node:)?fs(?:/promises)?["']|\b(?:readFileSync|writeFileSync|rmSync|mkdirSync|fs\.)\b|\bopen\s*\([^)]*["'][wa])"#.to_owned(),""),
        "fetch" => (r#"(?:\bfetch\s*\(|["'](?:axios|got|node-fetch|undici|requests|httpx)["'])"#.to_owned(),""),
        "sql" => (r#"(?:["'](?:pg|mysql2?|sqlite3|better-sqlite3|@prisma/client|drizzle-orm|psycopg2?|sqlalchemy)["']|\b(?:SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b)"#.to_owned(),"i"),
        "child_process" => (r#"(?:["'](?:node:)?child_process["']|\b(?:execSync|spawnSync|execFileSync|subprocess\.(?:run|Popen|call))\s*\()"#.to_owned(),""),
        "eval" => (r"(?:\beval\s*\(|\bnew\s+Function\s*\()".to_owned(),""),
        _ => {
            let mut escaped=String::new();
            for c in key.chars() {if ".*+?^${}()|[]\\".contains(c) {escaped.push('\\');} escaped.push(c);}
            (format!(r"\b{escaped}\b"),"")
        }
    };
    Regex::with_flags(&pattern, flags).expect("escaped capability")
}
fn matches(regex: &Regex, text: &str) -> bool {
    regex
        .find_from_ucs2(&text.encode_utf16().collect::<Vec<_>>(), 0)
        .next()
        .is_some()
}
pub fn check_forbidden_capabilities(
    records: &[Record<'_>],
    rules: &[CapabilityRule],
    changed: Option<&HashSet<String>>,
) -> Vec<Finding> {
    let compiled: Vec<_> = rules
        .iter()
        .filter(|r| !r.forbid.is_empty())
        .map(|r| CompiledRule {
            source: r,
            patterns: r.patterns.iter().map(|p| glob_regex(p)).collect(),
            forbid: r.forbid.iter().map(|cap| capability_regex(cap)).collect(),
        })
        .collect();
    let mut findings = Vec::new();
    for rec in records {
        if changed.is_some_and(|s| !s.contains(rec.rel)) {
            continue;
        }
        let matching: Vec<_> = compiled
            .iter()
            .filter(|rule| rule.patterns.iter().any(|p| matches(p, rec.rel)))
            .collect();
        if matching.is_empty() {
            continue;
        }
        let mut classifier = profile_for(rec.rel).map(LineClassifier::new);
        let text = rec.text.replace("\r\n", "\n");
        let lines: Vec<&str> = text.split('\n').collect();
        let directive_profile =
            profile_for(rec.rel).unwrap_or_else(|| by_name("legacy").expect("legacy profile"));
        let mut slop_classifier = SlopClassifier::new(directive_profile);
        let supp_classes: Vec<LineClass> = lines
            .iter()
            .map(|line| {
                let c = slop_classifier.classify(line);
                LineClass {
                    doc: c.doc,
                    literal: c.literal,
                }
            })
            .collect();
        let suppression = collect_suppressions(&lines, &supp_classes, directive_profile, false);
        let suppressed = |line_no: usize| {
            suppression
                .file_scoped
                .as_ref()
                .is_some_and(|ids| ids.contains(CAPABILITY_RULE_ID))
                || suppression.per_line.get(&line_no).is_some_and(|ids| {
                    ids.as_ref()
                        .is_some_and(|set| set.contains(CAPABILITY_RULE_ID))
                })
        };
        for (i, raw) in lines.iter().enumerate() {
            if classifier
                .as_mut()
                .is_some_and(|c| c.classify(raw) != LineKind::Code)
            {
                continue;
            }
            if suppressed(i + 1) {
                continue;
            }
            for rule in &matching {
                for (index, re) in rule.forbid.iter().enumerate() {
                    if matches(re, raw) {
                        let cap = &rule.source.forbid[index];
                        findings.push(
                            Finding::new(
                                rec.rel,
                                "arch/forbidden-capability",
                                Severity::Error,
                                i + 1,
                                vec![js_trim(raw).into()],
                            )
                            .with_reason(format!(
                                "forbidden capability \"{cap}\" in restricted zone \"{}\"",
                                rule.source.name
                            )),
                        );
                        break;
                    }
                }
            }
        }
    }
    findings
}

/// Nesting uses JS UTF-16 indentation width and the shared line classifier.
pub fn measure_nesting_depth(text: &str, profile: Option<&slop_core::profiles::Profile>) -> usize {
    let mut classifier = profile.map(LineClassifier::new);
    let mut brace_depth: usize = 0;
    let mut max_depth: usize = 0;
    let text = text.replace("\r\n", "\n");
    for raw in text.split('\n') {
        if classifier
            .as_mut()
            .is_some_and(|c| c.classify(raw) != LineKind::Code)
        {
            continue;
        }
        let trimmed = js_trim(raw);
        if trimmed.is_empty() {
            continue;
        }
        let indent = raw
            .chars()
            .take_while(|c| slop_core::baseline::js_whitespace(*c))
            .map(char::len_utf16)
            .sum::<usize>()
            / 4;
        for ch in trimmed.chars() {
            if ch == '{' {
                brace_depth += 1;
            } else if ch == '}' {
                brace_depth = brace_depth.saturating_sub(1);
            }
            max_depth = max_depth.max(brace_depth);
        }
        max_depth = max_depth.max(brace_depth.max(indent));
    }
    max_depth
}

/// Format nonnegative finite percentages using the exact rounding of JS Number.toFixed(1).
fn fixed_one(value: f64) -> String {
    debug_assert!(value.is_finite() && (0.0..=100.0).contains(&value));
    let bits = value.to_bits();
    let exponent = ((bits >> 52) & 0x7ff) as i32;
    let mantissa = if exponent == 0 {
        bits & ((1 << 52) - 1)
    } else {
        (bits & ((1 << 52) - 1)) | (1 << 52)
    };
    let shift = if exponent == 0 { 1074 } else { 1075 - exponent };
    let scaled = u128::from(mantissa) * 10;
    let rounded = if shift >= 128 {
        0
    } else if shift <= 0 {
        scaled << (-shift as usize)
    } else {
        let n = shift as usize;
        (scaled >> n) + u128::from((scaled & ((1_u128 << n) - 1)) >= (1_u128 << (n - 1)))
    };
    format!("{}.{:01}", rounded / 10, rounded % 10)
}

pub struct HotspotOptions<'a> {
    pub churn: &'a std::collections::HashMap<String, usize>,
    pub min_churn: usize,
    pub min_sloc: usize,
    pub min_depth: usize,
    pub clone_density_pct: Option<f64>,
}
pub fn check_hotspot_rot(records: &[Record<'_>], opts: &HotspotOptions<'_>) -> Vec<Finding> {
    let mut findings = Vec::new();
    for record in records {
        let churn = opts.churn.get(record.rel).copied().unwrap_or(0);
        if churn < opts.min_churn {
            continue;
        }
        let Some(profile) = profile_for(record.rel) else {
            continue;
        };
        let sloc = crate::structure::count_sloc(record.text, record.rel);
        let depth = measure_nesting_depth(record.text, Some(profile));
        if sloc >= opts.min_sloc || depth >= opts.min_depth {
            let density = opts
                .clone_density_pct
                .map(|d| format!(", repo clone-density={}%", fixed_one(d)))
                .unwrap_or_default();
            findings.push(Finding::new(record.rel,"arch/hotspot-rot",Severity::Warning,1,vec![format!("{} (churn={churn}, sloc={sloc}, depth={depth})",record.rel)]).with_reason(format!("high-churn hotspot: {churn} commits, {sloc} SLOC, max nesting {depth}{density}")));
        }
    }
    findings
}
/// Mirrors `git log --name-only` including Git's configured path quoting.
pub fn collect_git_churn(root: &std::path::Path) -> std::collections::HashMap<String, usize> {
    let mut counts = std::collections::HashMap::new();
    let output = std::process::Command::new("git")
        .args(["log", "-n", "200", "--name-only", "--format="])
        .current_dir(root)
        .stderr(std::process::Stdio::null())
        .output();
    if let Some(out) = output
        .ok()
        .filter(|o| o.status.success() && o.stdout.len() <= 8 * 1024 * 1024)
    {
        for line in String::from_utf8_lossy(&out.stdout).split('\n') {
            let rel = js_trim(line).replace('\\', "/");
            if !rel.is_empty() {
                *counts.entry(rel).or_insert(0) += 1;
            }
        }
    }
    counts
}
