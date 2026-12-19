//! Chat-artifact and reward-hacking checks for a classified source file.

use crate::{js_whitespace, regex_match, reward_patterns as patterns};
use regress::Regex;
use slop_core::{classify::LineKind, profiles::Profile, Finding, Severity};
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
pattern!(elision, ELISION_COMMENT_RE);
pattern!(preamble, CHAT_PREAMBLE_RE);
pattern!(fence, STRAY_FENCE_RE);
pattern!(placeholder_path, PLACEHOLDER_SKIP_PATH_RE);
pattern!(placeholder_value, PLACEHOLDER_VALUE_RE);
pattern!(always_equal, ALWAYS_EQUAL_INLINE_RE);
pattern!(py_eq, PY_EQ_DEF_RE);
pattern!(brace_eq, BRACE_EQ_DEF_RE);
pattern!(env_strict, ENV_SNIFF_STRICT_RE);
pattern!(env_test, ENV_SNIFF_NODE_ENV_RE);
pattern!(config_path, CONFIG_FILE_RE);
pattern!(exit, PREMATURE_EXIT_RE);
pattern!(guard, PLATFORM_GUARD_RE);
pattern!(framework, FRAMEWORK_PATCH_RE);
pattern!(clock, PROD_CLOCK_PATCH_RE);
pattern!(mock_decl, MOCK_DECL_RE);
pattern!(mock_assert, MOCK_ASSERT_RE);
pattern!(value_assert, VALUE_ASSERT_RE);

macro_rules! local_pattern {
    ($name:ident, $source:literal) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| Regex::new($source).expect("invalid local regex"))
        }
    };
}
local_pattern!(py_return, r"^\s*return\s+True\s*(?:#.*)?$");
local_pattern!(brace_return, r"^\s*(?:return\s+)?true\s*;?\s*$");
local_pattern!(brace_close, r"^\s*\}\s*$");
local_pattern!(
    env_code,
    r"\b(?:sys\.modules|os\.environ|process\.env|import\.meta|globalThis|typeof|flag\.Lookup)\b"
);
local_pattern!(node_env_code, r"\bprocess\.env\.NODE_ENV\b");
local_pattern!(guard_opener, r"^\s*(?:else\s+)?(?:if|elif)\b");

// platform-guarded exit(0) is the correct cross-platform pattern: enclosing if mentions platform/os
fn platform_guarded_exit(lines: &[&str], kinds: &[LineKind], i: usize, code: &str) -> bool {
    if regex_match(guard(), code) {
        return true;
    }
    for back in 1..=3usize {
        let Some(j) = i.checked_sub(back) else {
            return false;
        };
        match kinds[j] {
            LineKind::Blank | LineKind::Comment | LineKind::Doc => continue,
            LineKind::Code => {}
            _ => return false,
        }
        let stripped = strip_quoted_literals(lines[j]);
        let cut = stripped
            .find("//")
            .into_iter()
            .chain(stripped.find('#'))
            .min()
            .unwrap_or(stripped.len());
        let opener = stripped[..cut].trim_end_matches(js_whitespace);
        return regex_match(guard_opener(), opener)
            && regex_match(guard(), opener)
            && (opener.ends_with('{') || opener.ends_with(':'));
    }
    false
}

fn trim(s: &str) -> &str {
    s.trim_matches(js_whitespace)
}
fn normalize_typography(s: &str) -> String {
    s.chars()
        .map(|ch| match ch {
            '‘' | '’' | 'ʼ' | '＇' => '\'',
            '“' | '”' | '„' | '‟' => '"',
            '‒' | '―' => '—',
            _ => ch,
        })
        .collect()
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

/// Removes quoted contents in the same way as the Node integrity classifier.
pub fn strip_quoted_literals(line: &str) -> String {
    let mut out = String::new();
    let mut quote = None;
    let mut escaped = false;
    for ch in line.chars() {
        if let Some(q) = quote {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == q {
                quote = None;
                out.push(' ');
            }
        } else if matches!(ch, '"' | '\'' | '`') {
            quote = Some(ch);
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    out
}

fn top_level_strings(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut quote = None;
    let mut escaped = false;
    let mut buf = String::new();
    for ch in line.chars() {
        if let Some(q) = quote {
            if escaped {
                buf.push(ch);
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == q {
                out.push(std::mem::take(&mut buf));
                quote = None;
            } else {
                buf.push(ch);
            }
        } else if matches!(ch, '"' | '\'' | '`') {
            quote = Some(ch);
            buf.clear();
        }
    }
    out
}

fn advance_template(line: &str, mut state: bool) -> bool {
    let mut chars = line.chars().peekable();
    let mut quote = None;
    let mut escaped = false;
    while let Some(ch) = chars.next() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if state {
            if ch == '`' {
                state = false;
            }
            continue;
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
            continue;
        }
        if ch == '/' && chars.peek() == Some(&'/') {
            break;
        }
        if matches!(ch, '"' | '\'') {
            quote = Some(ch);
        } else if ch == '`' {
            state = true;
        }
    }
    state
}

fn py_unconditional(lines: &[&str], i: usize) -> bool {
    let Some(j) = next_line(lines, i + 1) else {
        return false;
    };
    if indent(lines[j]) <= indent(lines[i]) || !regex_match(py_return(), lines[j]) {
        return false;
    }
    next_line(lines, j + 1).is_none_or(|k| indent(lines[k]) <= indent(lines[i]))
}
fn brace_unconditional(lines: &[&str], i: usize) -> bool {
    let Some(j) = next_line(lines, i + 1) else {
        return false;
    };
    regex_match(brace_return(), lines[j])
        && next_line(lines, j + 1).is_some_and(|k| regex_match(brace_close(), lines[k]))
}

/// Context is supplied by the integrity scanner so suppression and classification agree.
pub fn check_reward_and_chat(
    rel: &str,
    lines: &[&str],
    profile: &Profile,
    kinds: &[LineKind],
    test_file: bool,
    allowed: Option<&HashSet<usize>>,
    is_suppressed: &impl Fn(usize, &str) -> bool,
) -> Vec<Finding> {
    assert_eq!(lines.len(), kinds.len());
    let skip_placeholder = test_file || regex_match(placeholder_path(), rel);
    let skip_node_env = test_file || regex_match(config_path(), rel);
    let mut findings = Vec::new();
    let mut push = |rule: &str, severity: Severity, i: usize, reason: String| {
        if allowed.is_none_or(|set| set.contains(&(i + 1))) && !is_suppressed(i, rule) {
            findings.push(
                Finding::new(rel, rule, severity, i + 1, vec![lines[i].to_owned()])
                    .with_reason(reason),
            );
        }
    };
    let mut in_template = false;
    let mut declarations = 0;
    let mut mock_assertions = 0;
    let mut value_assertions = 0;
    let mut first_mock = None;
    for (i, raw) in lines.iter().enumerate() {
        let is_code = kinds[i] == LineKind::Code;
        let started_in_template = in_template;
        if !profile.prose
            && kinds[i] == LineKind::Comment
            && !started_in_template
            && regex_match(elision(), raw)
        {
            push(
                "integrity/elision-comment",
                Severity::Error,
                i,
                snippet(raw),
            );
        }
        if !profile.prose && is_code {
            if !started_in_template && regex_match(fence(), raw) {
                push(
                    "integrity/chat-leak",
                    Severity::Error,
                    i,
                    format!("stray markdown fence: {}", trim(raw)),
                );
                continue;
            }
            if !started_in_template && regex_match(preamble(), &normalize_typography(raw)) {
                push("integrity/chat-leak", Severity::Error, i, snippet(raw));
            }
            in_template = advance_template(raw, started_in_template);
        }
        if started_in_template || !is_code || profile.prose {
            continue;
        }
        let code = strip_quoted_literals(raw);
        if !skip_placeholder
            && top_level_strings(raw)
                .iter()
                .any(|literal| regex_match(placeholder_value(), trim(literal)))
        {
            push(
                "integrity/placeholder-secret",
                Severity::Error,
                i,
                "placeholder API key/secret literal in source".into(),
            );
        }
        if regex_match(always_equal(), &code) {
            push("integrity/always-equal", Severity::Error, i, snippet(raw));
        } else if regex_match(py_eq(), raw) {
            if py_unconditional(lines, i) {
                push(
                    "integrity/always-equal",
                    Severity::Error,
                    i,
                    "def __eq__ unconditionally returns True".into(),
                );
            }
        } else if regex_match(brace_eq(), &code) && brace_unconditional(lines, i) {
            push(
                "integrity/always-equal",
                Severity::Error,
                i,
                "equals/eq unconditionally returns true".into(),
            );
        }
        if !test_file {
            if regex_match(env_strict(), raw)
                && !trim(raw).starts_with("//")
                && !trim(raw).starts_with('#')
            {
                if regex_match(env_code(), &code) {
                    push("integrity/env-sniffing", Severity::Error, i, snippet(raw));
                }
            } else if !skip_node_env
                && regex_match(env_test(), raw)
                && regex_match(node_env_code(), &code)
            {
                push(
                    "integrity/env-sniffing",
                    Severity::Error,
                    i,
                    "process.env.NODE_ENV === 'test' in production code".into(),
                );
            }
        }
        if test_file && regex_match(exit(), &code) && !platform_guarded_exit(lines, kinds, i, &code)
        {
            push("integrity/premature-exit", Severity::Error, i, snippet(raw));
        }
        if regex_match(framework(), &code) || (!test_file && regex_match(clock(), &code)) {
            push(
                "integrity/framework-patch",
                Severity::Error,
                i,
                snippet(raw),
            );
        }
        if test_file {
            if regex_match(mock_decl(), &code) {
                declarations += 1;
                first_mock.get_or_insert(i);
            }
            if regex_match(mock_assert(), &code) {
                mock_assertions += 1;
            }
            if regex_match(value_assert(), &code) {
                value_assertions += 1;
            }
        }
    }
    if declarations >= 3 && mock_assertions >= 1 && value_assertions == 0 {
        if let Some(i) = first_mock {
            push("integrity/mock-only-test", Severity::Error, i, format!("{declarations} module mocks and {mock_assertions} mock-call assertion(s) with 0 value assertions"));
        }
    }
    findings
}
