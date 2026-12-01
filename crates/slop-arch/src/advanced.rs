//! Configurable forbidden-capability checks.
use crate::analysis::{glob_regex, Record};
use regress::Regex;
use slop_core::{
    baseline::js_trim,
    classify::{LineClassifier, LineKind},
    profiles::profile_for,
    Finding, Severity,
};
use std::collections::HashSet;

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
        for (i, raw) in text.split('\n').enumerate() {
            if classifier
                .as_mut()
                .is_some_and(|c| c.classify(raw) != LineKind::Code)
            {
                continue;
            }
            if raw
                .to_ascii_lowercase()
                .contains("stop-ai-slop-ignore-line")
            {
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
