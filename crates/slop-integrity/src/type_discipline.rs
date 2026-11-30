//! Type escape checks shared with the Node integrity detector.

use crate::{captures, js_whitespace, regex_match, type_patterns as patterns};
use regress::Regex;
use slop_core::{Finding, Severity};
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
pattern!(ts, TS_EXT_RE);
pattern!(py, PY_EXT_RE);
pattern!(safety, SAFETY_RE);
pattern!(double_cast, TS_DOUBLE_CAST_RE);
pattern!(as_any, TS_AS_ANY_RE);
pattern!(cast_any, PY_CAST_ANY_RE);
pattern!(py_def, PY_DEF_RE);

fn literal_pattern(pattern: &'static str, slot: &'static OnceLock<Regex>) -> &'static Regex {
    slot.get_or_init(|| Regex::new(pattern).expect("invalid literal mask"))
}

fn replace_all(input: &str, regex: &Regex, replace: &str) -> String {
    let units: Vec<_> = input.encode_utf16().collect();
    let replacement: Vec<_> = replace.encode_utf16().collect();
    let mut out = Vec::new();
    let mut last = 0;
    for m in regex.find_from_ucs2(&units, 0) {
        out.extend_from_slice(&units[last..m.start()]);
        out.extend_from_slice(&replacement);
        last = m.end();
    }
    out.extend_from_slice(&units[last..]);
    String::from_utf16_lossy(&out)
}

fn code_only(raw: &str) -> String {
    static DOUBLE: OnceLock<Regex> = OnceLock::new();
    static SINGLE: OnceLock<Regex> = OnceLock::new();
    static BACKTICK: OnceLock<Regex> = OnceLock::new();
    static SLASH: OnceLock<Regex> = OnceLock::new();
    static HASH: OnceLock<Regex> = OnceLock::new();
    let mut text = replace_all(
        raw,
        literal_pattern(r#""(?:\\.|[^"\\])*""#, &DOUBLE),
        "\"\"",
    );
    text = replace_all(&text, literal_pattern(r"'(?:\\.|[^'\\])*'", &SINGLE), "''");
    text = replace_all(
        &text,
        literal_pattern(r"`(?:\\.|[^`\\])*`", &BACKTICK),
        "``",
    );
    text = replace_all(&text, literal_pattern(r"//.*$", &SLASH), "");
    replace_all(&text, literal_pattern(r"#.*$", &HASH), "")
}

fn full_match(re: &Regex, text: &str) -> Option<String> {
    let units: Vec<_> = text.encode_utf16().collect();
    let m = re.find_from_ucs2(&units, 0).next()?;
    Some(String::from_utf16_lossy(&units[m.range()]))
}

/// Returns type-escape findings only; other integrity rules are handled separately.
pub fn check_type_discipline(
    rel: &str,
    lines: &[&str],
    target_lines: Option<&HashSet<usize>>,
) -> Vec<Finding> {
    let is_ts = regex_match(ts(), rel);
    let is_py = regex_match(py(), rel);
    if !is_ts && !is_py {
        return Vec::new();
    }
    static ANY_PARAM: OnceLock<Regex> = OnceLock::new();
    let mut findings = Vec::new();
    for (i, raw) in lines.iter().enumerate() {
        if target_lines.is_some_and(|target| !target.contains(&(i + 1))) {
            continue;
        }
        let trimmed = raw.trim_matches(js_whitespace);
        if trimmed.is_empty()
            || ["//", "*", "/*", "#"]
                .iter()
                .any(|prefix| trimmed.starts_with(prefix))
            || raw
                .to_ascii_lowercase()
                .contains("stop-ai-slop-ignore-line")
            || regex_match(safety(), raw)
            || (i > 0 && regex_match(safety(), lines[i - 1]))
        {
            continue;
        }
        let code = code_only(raw);
        let result = if is_ts {
            if let Some(found) = full_match(double_cast(), &code) {
                let snippet: String = found.trim_matches(js_whitespace).chars().take(50).collect();
                Some((
                    Severity::Error,
                    format!("double type-escape cast \"{snippet}\" without // SAFETY:"),
                ))
            } else if regex_match(as_any(), &code) {
                Some((
                    Severity::Warning,
                    "unannotated `as any` escape without // SAFETY:".into(),
                ))
            } else {
                None
            }
        } else if regex_match(cast_any(), &code) {
            Some((
                Severity::Warning,
                "unannotated `cast(Any, ...)` escape without # SAFETY:".into(),
            ))
        } else if let Some(groups) = captures(py_def(), &code) {
            let units: Vec<_> = groups[0].encode_utf16().collect();
            let re = literal_pattern(r":\s*Any\b", &ANY_PARAM);
            let count = re.find_from_ucs2(&units, 0).count();
            (count >= 2).then(|| {
                (
                    Severity::Warning,
                    format!("{count} unmotivated ': Any' parameters without # SAFETY:"),
                )
            })
        } else {
            None
        };
        if let Some((severity, reason)) = result {
            findings.push(
                Finding::new(
                    rel,
                    "integrity/type-escape-chain",
                    severity,
                    i + 1,
                    vec![trimmed.to_owned()],
                )
                .with_reason(reason),
            );
        }
    }
    findings
}
