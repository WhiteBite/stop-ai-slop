//! File-local integrity rules; diff-wide rules are handled separately.

use crate::{
    captures, check_rules_backdoor, file_patterns as patterns, is_supply_chain_target,
    js_whitespace, regex_match,
    reward::{check_reward_and_chat, strip_quoted_literals},
    type_discipline::check_type_discipline,
};
use regress::Regex;
use slop_core::{
    classify::{LineClassifier, LineKind},
    profiles::{by_name, profile_for, Profile},
    Finding, Severity,
};
use std::{collections::HashSet, sync::OnceLock};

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
pattern!(test_file, TEST_FILE_RE);
pattern!(ignore_directive, IGNORE_DIRECTIVE_RE);
pattern!(promise_catch, PROMISE_EMPTY_CATCH_RE);
pattern!(ts_ext, TS_EXT_RE);
pattern!(py_ext, PY_EXT_RE);
pattern!(go_ext, GO_EXT_RE);
patterns!(test_skip, TEST_SKIP_RES);
patterns!(lint_comment, LINT_SUPPRESS_COMMENT_RES);
patterns!(lint_code, LINT_SUPPRESS_CODE_RES);
patterns!(stub_code, STUB_CODE_RES);
patterns!(stub_throw, STUB_THROW_RES);

macro_rules! local_pattern {
    ($name:ident, $source:literal) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| Regex::new($source).expect("invalid local regex"))
        }
    };
}
local_pattern!(
    py_except_pass,
    r"^\s*except\b[^:]*:\s*(?:pass|\.\.\.)\s*(?:#.*)?$"
);
local_pattern!(py_except, r"^\s*except\b[^:]*:\s*(?:#.*)?$");
local_pattern!(py_pass, r"^\s*(?:pass|\.\.\.)\s*(?:#.*)?$");
local_pattern!(go_empty, r"\bif\s+err\s*!=\s*nil\s*\{\s*\}");
local_pattern!(go_open, r"\bif\s+err\s*!=\s*nil\s*\{\s*$");
local_pattern!(go_close, r"^\s*\}\s*$");
local_pattern!(catch_empty, r"\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}");
local_pattern!(catch_open, r"\bcatch\s*(?:\([^)]*\))?\s*\{\s*$");
local_pattern!(catch_close, r"^\s*\}\s*(?:finally\b.*)?$");
local_pattern!(as_any, r"\bas\s+any\b");
local_pattern!(throw_or_panic, r"\b(?:throw|panic)\b");

fn trim(s: &str) -> &str {
    s.trim_matches(js_whitespace)
}
fn snippet(s: &str) -> String {
    String::from_utf16_lossy(&trim(s).encode_utf16().take(80).collect::<Vec<_>>())
}
fn indent(s: &str) -> usize {
    s.chars()
        .take_while(|c| js_whitespace(*c))
        .map(char::len_utf16)
        .sum()
}
fn next_line(lines: &[&str], from: usize) -> Option<usize> {
    (from..lines.len()).find(|&i| !trim(lines[i]).is_empty())
}
fn any(re: &[Regex], text: &str) -> bool {
    re.iter().any(|re| regex_match(re, text))
}

pub fn is_test_file(rel: &str) -> bool {
    regex_match(test_file(), &rel.replace('\\', "/"))
}

fn directive_matches(raw: &str, rule: &str) -> bool {
    let Some(groups) = captures(ignore_directive(), raw) else {
        return false;
    };
    let list = trim(&groups[0]);
    list.is_empty()
        || list
            .split(|c: char| js_whitespace(c) || c == ',')
            .any(|id| id == rule)
}
fn is_suppressed(lines: &[&str], index: usize, rule: &str) -> bool {
    lines.iter().take(25).any(|line| {
        line.to_ascii_lowercase()
            .contains("stop-ai-slop-ignore-file")
            && directive_matches(line, rule)
    }) || directive_matches(lines[index], rule)
        || (index > 0
            && lines[index - 1]
                .to_ascii_lowercase()
                .contains("stop-ai-slop-ignore-next-line")
            && directive_matches(lines[index - 1], rule))
}

fn inline_comment<'a>(line: &'a str, profile: &Profile) -> &'a str {
    let mut quote = None;
    let mut escaped = false;
    for (i, ch) in line.char_indices() {
        if let Some(q) = quote {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == q {
                quote = None;
            }
            continue;
        }
        if matches!(ch, '"' | '\'' | '`') {
            quote = Some(ch);
            continue;
        }
        let tail = &line[i..];
        if (tail.starts_with("//") && profile.prefixes.contains(&"//"))
            || tail.starts_with("/*")
            || (ch == '#' && profile.prefixes.contains(&"#"))
        {
            return tail;
        }
    }
    ""
}

fn empty_catch(lines: &[&str], index: usize, code: &str, python: bool, go: bool) -> Option<String> {
    let raw = lines[index];
    if python {
        if regex_match(py_except_pass(), raw) {
            return Some(trim(raw).to_owned());
        }
        if regex_match(py_except(), raw) {
            let j = next_line(lines, index + 1)?;
            if indent(lines[j]) > indent(raw)
                && regex_match(py_pass(), lines[j])
                && next_line(lines, j + 1).is_none_or(|k| indent(lines[k]) <= indent(raw))
            {
                return Some("except: pass".into());
            }
        }
    } else if go {
        if regex_match(go_empty(), code) {
            return Some("if err != nil {}".into());
        }
        if regex_match(go_open(), code)
            && next_line(lines, index + 1).is_some_and(|j| regex_match(go_close(), lines[j]))
        {
            return Some("empty if err != nil block".into());
        }
    } else {
        if regex_match(catch_empty(), code) {
            return Some("catch {}".into());
        }
        if regex_match(promise_catch(), code) {
            return Some(".catch(() => {})".into());
        }
        if regex_match(catch_open(), code)
            && next_line(lines, index + 1).is_some_and(|j| regex_match(catch_close(), lines[j]))
        {
            return Some("empty catch block".into());
        }
    }
    None
}

#[derive(Default)]
pub struct FileOptions<'a> {
    pub only_lines: Option<&'a HashSet<usize>>,
    pub ignore_directives: bool,
}

/// Checks a single file. Repository traversal and diff-wide checks are not included.
pub fn check_integrity_file(rel: &str, lines: &[&str], options: &FileOptions<'_>) -> Vec<Finding> {
    let rel = rel.replace('\\', "/");
    let profile = profile_for(&rel).unwrap_or_else(|| by_name("legacy").expect("legacy profile"));
    let is_test = is_test_file(&rel);
    let python = regex_match(py_ext(), &rel);
    let go = regex_match(go_ext(), &rel);
    let typescript = regex_match(ts_ext(), &rel);
    let mut findings = check_rules_backdoor(&rel, lines, options.only_lines);
    if is_supply_chain_target(&rel) && profile_for(&rel).is_none() {
        return findings;
    }
    let suppressed =
        |i: usize, rule: &str| !options.ignore_directives && is_suppressed(lines, i, rule);
    for finding in check_type_discipline(&rel, lines, options.only_lines) {
        if !suppressed(finding.line_no - 1, &finding.rule) {
            findings.push(finding);
        }
    }
    let mut classifier = LineClassifier::new(profile);
    let kinds: Vec<_> = lines.iter().map(|line| classifier.classify(line)).collect();
    for (i, raw) in lines.iter().enumerate() {
        if options
            .only_lines
            .is_some_and(|set| !set.contains(&(i + 1)))
        {
            continue;
        }
        let code_line = kinds[i] == LineKind::Code;
        let code = if code_line {
            strip_quoted_literals(raw)
        } else {
            String::new()
        };
        let mut add = |rule: &str, severity: Severity, reason: String| {
            if !suppressed(i, rule) {
                findings.push(
                    Finding::new(&rel, rule, severity, i + 1, vec![(*raw).to_owned()])
                        .with_reason(reason),
                );
            }
        };
        if is_test && code_line && any(test_skip(), &code) {
            add("integrity/test-skip", Severity::Error, snippet(raw));
        }
        if code_line {
            if let Some(reason) = empty_catch(lines, i, &code, python, go) {
                add("integrity/empty-catch", Severity::Error, reason);
            }
        }
        if !is_test {
            let comment = if code_line {
                inline_comment(raw, profile)
            } else {
                raw
            };
            let hit = if !comment.is_empty() && any(lint_comment(), comment) {
                Some(snippet(comment))
            } else if code_line && any(lint_code(), &code) {
                Some(snippet(raw))
            } else if code_line && typescript && regex_match(as_any(), &code) {
                Some("as any".into())
            } else {
                None
            };
            if let Some(reason) = hit {
                add("integrity/lint-suppress", Severity::Warning, reason);
            }
            if code_line
                && (any(stub_code(), &code)
                    || (regex_match(throw_or_panic(), &code) && any(stub_throw(), raw)))
            {
                add("integrity/stub-todo", Severity::Error, snippet(raw));
            }
        }
    }
    findings.extend(check_reward_and_chat(
        &rel,
        lines,
        profile,
        &kinds,
        is_test,
        options.only_lines,
        &suppressed,
    ));
    findings
}
