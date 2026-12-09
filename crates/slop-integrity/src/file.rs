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
    profiles::{by_name, inline_marker_at, profile_for, Profile},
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
pattern!(debug_residue, DEBUG_RESIDUE_RE);
patterns!(py_debug_residue, PY_DEBUG_RESIDUE_RES);
patterns!(empty_test_inline, EMPTY_TEST_INLINE_RES);
patterns!(empty_test_open, EMPTY_TEST_OPEN_RES);
pattern!(empty_test_close, EMPTY_TEST_CLOSE_RE);
pattern!(py_test_def_inline, PY_TEST_DEF_INLINE_RE);
pattern!(py_test_def_open, PY_TEST_DEF_OPEN_RE);
pattern!(py_def_inline_pass, PY_DEF_INLINE_PASS_RE);
pattern!(py_def_open, PY_DEF_OPEN_RE);
pattern!(py_pass_stmt, PY_PASS_STMT_RE);
pattern!(py_stub_decorator, PY_STUB_DECORATOR_RE);
pattern!(js_ts_ext, JS_TS_EXT_RE);
patterns!(test_sleep, TEST_SLEEP_RES);
pattern!(expect_call, EXPECT_CALL_RE);
pattern!(expect_matcher, EXPECT_MATCHER_RE);
pattern!(snapshot_assert, SNAPSHOT_ASSERT_RE);
pattern!(assert_stmt, ASSERT_RE);
local_pattern!(
    py_except_pass,
    r"^\s*except\b[^:]*:\s*(?:pass|\.\.\.)\s*(?:#.*)?$"
);
local_pattern!(py_except, r"^\s*except\b[^:]*:\s*(?:#.*)?$");
local_pattern!(go_empty, r"\bif\s+err\s*!=\s*nil\s*\{\s*\}");
local_pattern!(go_open, r"\bif\s+err\s*!=\s*nil\s*\{\s*$");
local_pattern!(go_close, r"^\s*\}\s*$");
local_pattern!(catch_empty, r"\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}");
local_pattern!(catch_open, r"\bcatch\s*(?:\([^)]*\))?\s*\{\s*$");
local_pattern!(catch_close, r"^\s*\}\s*(?:finally\b.*)?$");
local_pattern!(throw_or_panic, r"\b(?:throw|panic)\b");

fn find_expect_open(s: &str) -> Option<usize> {
    for (idx, _) in s.match_indices("expect") {
        // Method calls like supertest's `.expect(200)` are not the assertion global.
        let before_ok = idx == 0
            || !s[..idx]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.');
        if !before_ok {
            continue;
        }
        let tail = &s[idx + "expect".len()..];
        let trimmed = tail.trim_start_matches(js_whitespace);
        if trimmed.starts_with('(') {
            return Some(s.len() - trimmed.len());
        }
    }
    None
}

fn unterminated_expect_reason(
    lines: &[&str],
    kinds: &[LineKind],
    index: usize,
    profile: &Profile,
    bare: &str,
) -> Option<&'static str> {
    if regex_match(expect_matcher(), bare) {
        return None;
    }
    let open = find_expect_open(bare)?;
    let bytes = bare.as_bytes();
    let mut depth = 0i32;
    let mut close = None;
    for (j, &b) in bytes.iter().enumerate().skip(open) {
        if b == b'(' {
            depth += 1;
        } else if b == b')' {
            depth -= 1;
            if depth == 0 {
                close = Some(j);
                break;
            }
        }
    }
    let close = close?;
    let rest = bare[close + 1..].trim_matches(js_whitespace);
    if rest.ends_with('.') {
        return None;
    }
    let j = next_code_index(kinds, index + 1);
    let next_is_dot = j < lines.len()
        && kinds[j] == LineKind::Code
        && bare_line(lines, kinds, j, profile)
            .trim_start_matches(js_whitespace)
            .starts_with('.');
    if rest.is_empty() {
        return if next_is_dot {
            None
        } else {
            Some("expect() without matcher assertion")
        };
    }
    if rest.starts_with('.') {
        return if next_is_dot {
            None
        } else {
            Some("expect() chain without matcher assertion")
        };
    }
    Some("expect() without matcher assertion")
}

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
fn any(re: &[Regex], text: &str) -> bool {
    re.iter().any(|re| regex_match(re, text))
}

fn cut_inline_comment<'a>(code: &'a str, profile: &Profile) -> &'a str {
    let mut cut = code.len();
    if profile.prefixes.contains(&"/*") {
        if let Some(i) = code.find("/*") {
            cut = i;
        }
    }
    for marker in ["//", "#", "--"] {
        if !profile.prefixes.contains(&marker) {
            continue;
        }
        if let Some(i) = code.find(marker) {
            if i < cut {
                cut = i;
            }
        }
    }
    &code[..cut]
}

fn live_code<'a>(raw: &'a str, profile: &Profile) -> &'a str {
    match inline_marker_at(raw, profile) {
        Some(m) => &raw[..m.byte_offset],
        None => raw,
    }
}

fn next_code_index(kinds: &[LineKind], from: usize) -> usize {
    let mut j = from;
    while j < kinds.len()
        && matches!(
            kinds[j],
            LineKind::Blank | LineKind::Comment | LineKind::Doc
        )
    {
        j += 1;
    }
    j
}

fn body_only_pass(lines: &[&str], kinds: &[LineKind], def_index: usize) -> bool {
    let def_indent = indent(lines[def_index]);
    let mut saw = false;
    for j in def_index + 1..lines.len() {
        if matches!(
            kinds[j],
            LineKind::Blank | LineKind::Comment | LineKind::Doc
        ) {
            continue;
        }
        if indent(lines[j]) <= def_indent {
            break;
        }
        saw = true;
        if !regex_match(py_pass_stmt(), lines[j]) {
            return false;
        }
    }
    saw
}

fn has_stub_decorator(lines: &[&str], kinds: &[LineKind], def_index: usize) -> bool {
    for j in (0..def_index).rev() {
        match kinds[j] {
            LineKind::Blank | LineKind::Comment => continue,
            LineKind::Code => {
                if !lines[j].trim_start_matches(js_whitespace).starts_with('@') {
                    return false;
                }
                if regex_match(py_stub_decorator(), lines[j]) {
                    return true;
                }
            }
            _ => return false,
        }
    }
    false
}

fn bare_line(lines: &[&str], kinds: &[LineKind], j: usize, profile: &Profile) -> String {
    if kinds[j] != LineKind::Code {
        return String::new();
    }
    let stripped = strip_quoted_literals(lines[j]);
    cut_inline_comment(&stripped, profile).to_owned()
}

pub fn is_test_file(rel: &str) -> bool {
    regex_match(test_file(), &rel.replace('\\', "/"))
}

// canonical grammar: 1-3 known ids, blanket inert, unknown ids invalidate; full-scans skip the `--` reason (legacy)
fn directive_known_id(id: &str) -> bool {
    slop_core::find_core_rule(id).is_some()
        || id == "arch/forbidden-capability"
        || id.starts_with("integrity/")
        || id.starts_with("arch/")
}

fn directive_matches(raw: &str, rule: &str) -> bool {
    let Some(groups) = captures(ignore_directive(), raw) else {
        return false;
    };
    // the capture class swallows the `-- reason` tail; the rule list ends at the separator
    let list = trim(&groups[0]);
    let list = list.split("--").next().unwrap_or("");
    let tokens: Vec<_> = list
        .split(|c: char| js_whitespace(c) || c == ',')
        .filter(|t| !t.is_empty())
        .collect();
    if tokens.is_empty() || tokens.len() > 3 {
        return false;
    }
    if tokens.iter().any(|t| !directive_known_id(t)) {
        return false;
    }
    tokens.iter().any(|id| *id == rule)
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

// a comment documenting the swallow is the correct pattern; a TODO is an admission, not a justification
fn strip_comment_marks(text: &str) -> &str {
    let t = trim(text);
    let t = t
        .trim_start_matches(|c: char| c == '/' || c == '*' || c == '#' || c == '-' || c == ';')
        .trim_end_matches(|c: char| c == '*' || c == '/');
    trim(t)
}

fn non_empty_comment(text: &str) -> bool {
    let stripped = strip_comment_marks(text);
    if stripped.is_empty() {
        return false;
    }
    let lower = stripped.to_ascii_lowercase();
    !(lower.starts_with("todo") && !lower[4..].starts_with(|c: char| c.is_ascii_alphanumeric()))
        && !(lower.starts_with("fixme")
            && !lower[5..].starts_with(|c: char| c.is_ascii_alphanumeric()))
}

fn braces_contain_comment(raw: &str) -> bool {
    let Some(open) = raw.find('{') else {
        return false;
    };
    let Some(close) = raw.rfind('}') else {
        return false;
    };
    if close <= open {
        return false;
    }
    let inner = trim(&raw[open + 1..close]);
    inner.starts_with("/*") && non_empty_comment(inner)
}

fn catch_body_documented(
    lines: &[&str],
    kinds: &[LineKind],
    open_idx: usize,
    close_idx: usize,
    profile: &Profile,
) -> bool {
    for k in open_idx + 1..close_idx {
        if matches!(kinds[k], LineKind::Comment | LineKind::Doc) && non_empty_comment(lines[k]) {
            return true;
        }
    }
    let inline = inline_comment(lines[open_idx], profile);
    !inline.is_empty() && non_empty_comment(inline)
}

fn py_trailing_comment(raw: &str) -> bool {
    match raw.find('#') {
        Some(idx) => non_empty_comment(&raw[idx..]),
        None => false,
    }
}

fn empty_catch(
    lines: &[&str],
    kinds: &[LineKind],
    index: usize,
    code: &str,
    profile: &Profile,
    python: bool,
    go: bool,
) -> Option<String> {
    let raw = lines[index];
    if python {
        if regex_match(py_except_pass(), raw) {
            if !py_trailing_comment(raw) {
                return Some(trim(raw).to_owned());
            }
            return None;
        }
        if regex_match(py_except(), raw) {
            let j = next_code_index(kinds, index + 1);
            if j < lines.len() && kinds[j] == LineKind::Code {
                let next = lines[j];
                if indent(next) > indent(raw)
                    && regex_match(py_pass_stmt(), next)
                    && {
                        let k = next_code_index(kinds, j + 1);
                        k >= lines.len() || indent(lines[k]) <= indent(raw)
                    }
                    && !py_trailing_comment(raw)
                    && !py_trailing_comment(next)
                    && !catch_body_documented(lines, kinds, index, j, profile)
                {
                    return Some("except: pass".into());
                }
            }
        }
    } else if go {
        if regex_match(go_empty(), code) {
            if !braces_contain_comment(raw) {
                return Some("if err != nil {}".into());
            }
            return None;
        }
        if regex_match(go_open(), code) {
            let j = next_code_index(kinds, index + 1);
            if j < lines.len()
                && kinds[j] == LineKind::Code
                && regex_match(go_close(), &bare_line(lines, kinds, j, profile))
                && !catch_body_documented(lines, kinds, index, j, profile)
            {
                return Some("empty if err != nil block".into());
            }
        }
    } else {
        let bare = cut_inline_comment(code, profile);
        if regex_match(catch_empty(), code) {
            if !braces_contain_comment(raw) {
                return Some("catch {}".into());
            }
            return None;
        }
        if regex_match(promise_catch(), code) {
            if !braces_contain_comment(raw) {
                return Some(".catch(() => {})".into());
            }
            return None;
        }
        if regex_match(catch_open(), bare) {
            let j = next_code_index(kinds, index + 1);
            if j < lines.len()
                && kinds[j] == LineKind::Code
                && regex_match(catch_close(), &bare_line(lines, kinds, j, profile))
                && !catch_body_documented(lines, kinds, index, j, profile)
            {
                return Some("empty catch block".into());
            }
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
    let pyi = rel.len() >= 4 && rel[rel.len() - 4..].eq_ignore_ascii_case(".pyi");
    let go = regex_match(go_ext(), &rel);
    let js_ts = regex_match(js_ts_ext(), &rel);
    let mut findings = check_rules_backdoor(&rel, lines, options.only_lines);
    let suppressed =
        |i: usize, rule: &str| !options.ignore_directives && is_suppressed(lines, i, rule);
    findings.extend(crate::trust::check_trust_file(
        &rel,
        lines,
        options.only_lines,
        &suppressed,
    ));
    if is_supply_chain_target(&rel) && profile_for(&rel).is_none() {
        return findings;
    }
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
        let bare = if code_line {
            cut_inline_comment(&code, profile)
        } else {
            ""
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
            if let Some(reason) = empty_catch(lines, &kinds, i, &code, profile, python, go) {
                add("integrity/empty-catch", Severity::Error, reason);
            }
            if !profile.prose
                && !suppressed(i, "integrity/debug-residue")
                && (regex_match(debug_residue(), bare)
                    || (python && any(py_debug_residue(), bare)))
            {
                add("integrity/debug-residue", Severity::Error, snippet(raw));
            }
        }
        if is_test && code_line && !profile.prose && !suppressed(i, "integrity/empty-test") {
            let live = live_code(raw, profile);
            let empty = if python {
                regex_match(py_test_def_inline(), live)
                    || (regex_match(py_test_def_open(), live)
                        && body_only_pass(lines, &kinds, i))
            } else {
                any(empty_test_inline(), live)
                    || (any(empty_test_open(), live) && {
                        let j = next_code_index(&kinds, i + 1);
                        j < lines.len()
                            && kinds[j] == LineKind::Code
                            && regex_match(empty_test_close(), &bare_line(lines, &kinds, j, profile))
                    })
            };
            if empty {
                add("integrity/empty-test", Severity::Error, snippet(raw));
            }
        }
        if python && !is_test && !pyi && code_line && !suppressed(i, "integrity/py-pass-body") {
            let live = live_code(raw, profile);
            let stub = regex_match(py_def_inline_pass(), live)
                || (regex_match(py_def_open(), live)
                    && body_only_pass(lines, &kinds, i)
                    && !has_stub_decorator(lines, &kinds, i));
            if stub {
                add("integrity/py-pass-body", Severity::Warning, snippet(raw));
            }
        }
        if is_test && code_line && any(test_sleep(), &code) {
            add("integrity/test-sleep", Severity::Warning, snippet(raw));
        }
        if is_test
            && js_ts
            && code_line
            && !suppressed(i, "integrity/unterminated-expect")
            && regex_match(expect_call(), bare)
        {
            if let Some(reason) = unterminated_expect_reason(lines, &kinds, i, profile, bare) {
                add(
                    "integrity/unterminated-expect",
                    Severity::Error,
                    reason.to_owned(),
                );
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
    if is_test && js_ts {
        let mut snap = 0usize;
        let mut snap_idx = None;
        let mut other = 0usize;
        for (i, raw) in lines.iter().enumerate() {
            if kinds[i] != LineKind::Code {
                continue;
            }
            let code = strip_quoted_literals(raw);
            if regex_match(snapshot_assert(), &code) {
                if options
                    .only_lines
                    .map_or(true, |set| set.contains(&(i + 1)))
                {
                    snap += 1;
                    if snap_idx.is_none() {
                        snap_idx = Some(i);
                    }
                }
                continue;
            }
            if regex_match(assert_stmt(), &code) {
                other += 1;
            }
        }
        if snap >= 2 && other == 0 {
            if let Some(i) = snap_idx {
                if !suppressed(i, "integrity/snapshot-only-test") {
                    findings.push(
                        Finding::new(
                            &rel,
                            "integrity/snapshot-only-test",
                            Severity::Warning,
                            i + 1,
                            vec![lines[i].to_owned()],
                        )
                        .with_reason(format!(
                            "{snap} snapshot assertion(s), 0 non-snapshot assertions"
                        )),
                    );
                }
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
