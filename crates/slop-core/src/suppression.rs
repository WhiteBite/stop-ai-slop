//! Rule-scoped suppression handling for the future comment scanner.

use crate::{
    baseline::{js_trim, js_whitespace},
    find_core_rule,
    profiles::{inline_marker_at, is_comment_line, Profile},
};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SuppressionModel {
    #[default]
    Legacy,
    Strict,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct LineClass {
    pub doc: bool,
    pub literal: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Suppressions {
    pub file_all: bool,
    pub file_scoped: Option<HashSet<String>>,
    /// None means the directive suppresses every rule at that line.
    pub per_line: HashMap<usize, Option<HashSet<String>>>,
    pub self_suppress: Vec<usize>,
}

impl Suppressions {
    pub fn suppresses(&self, rule: &str, line_no: usize) -> bool {
        self.file_all
            || self.file_scoped.as_ref().is_some_and(|s| s.contains(rule))
            || self
                .per_line
                .get(&line_no)
                .is_some_and(|s| s.as_ref().is_none_or(|ids| ids.contains(rule)))
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Kind {
    Line,
    Next,
    File,
}

/// Shared port of Node `stripCommentMarker`: opener, trailing `*/`/`-->`/`--}}` and triple-quote wrappers.
pub fn strip_marker(line: &str) -> &str {
    let mut body = js_trim(line);
    let prefix = if body.starts_with("//") {
        body.chars().take_while(|c| *c == '/').count()
    } else if let Some(rest) = body.strip_prefix("/*") {
        2 + rest.chars().take_while(|c| *c == '*').count()
    } else if let Some(rest) = body.strip_prefix("(*") {
        2 + rest.chars().take_while(|c| *c == '*').count()
    } else if let Some(rest) = body.strip_prefix("<!--") {
        4 + rest.chars().take_while(|c| *c == '-').count()
    } else if body.starts_with("{{!--") {
        5
    } else if body.starts_with("{{!-") {
        4
    } else if body.starts_with("{{!") {
        3
    } else if let Some(rest) = body.strip_prefix("{{/*") {
        4 + rest.chars().take_while(|c| *c == '*').count()
    } else if body.starts_with("--") {
        body.chars().take_while(|c| *c == '-').count()
    } else if body.starts_with("::") {
        body.chars().take_while(|c| *c == ':').count()
    } else if body.starts_with("..") {
        body.chars().take_while(|c| *c == '.').count()
    } else {
        body.chars()
            .next()
            .filter(|c| matches!(c, '*' | '#' | ';' | '%' | '!' | '\'' | '"'))
            .map_or(0, |c| body.chars().take_while(|v| *v == c).count())
    };
    body = &body[prefix..];
    if body.chars().next().is_some_and(js_whitespace) {
        body = &body[body.chars().next().unwrap().len_utf8()..];
    }
    for suffix in ["*/", "-->", "--}}"] {
        let trimmed = body.trim_end_matches(js_whitespace);
        if let Some(rest) = trimmed.strip_suffix(suffix) {
            body = rest;
        }
    }
    let quote = if body.starts_with("\"\"\"") || body.starts_with("'''") {
        0
    } else if body.starts_with(['r', 'b', 'f']) {
        1
    } else {
        0
    };
    if body
        .get(quote..)
        .is_some_and(|s| s.starts_with("\"\"\"") || s.starts_with("'''"))
    {
        body = &body[quote + 3..];
    }
    if body.ends_with("\"\"\"") || body.ends_with("'''") {
        body = &body[..body.len() - 3];
    }
    body
}

fn directive<'a>(line: &'a str, class: LineClass, profile: &Profile) -> Option<(Kind, &'a str)> {
    if class.doc || class.literal {
        return None;
    }
    let body = if is_comment_line(line, profile) {
        strip_marker(line)
    } else {
        let m = inline_marker_at(line, profile)?;
        &line[m.byte_offset + m.marker.len()..]
    };
    let body = body.trim_start_matches(js_whitespace);
    let tail = body.strip_prefix("stop-ai-slop-ignore-")?;
    for (name, kind) in [
        ("next-line", Kind::Next),
        ("line", Kind::Line),
        ("file", Kind::File),
    ] {
        if let Some(after) = tail.strip_prefix(name) {
            if after
                .chars()
                .next()
                .is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_')
            {
                return Some((kind, after));
            }
        }
    }
    None
}

pub(crate) fn is_directive(line: &str, class: LineClass, profile: &Profile) -> bool {
    directive(line, class, profile).is_some()
}

pub(crate) struct Parsed {
    kind: Kind,
    ids: HashSet<String>,
    valid: bool,
    legacy_ok: bool,
}

const MAX_DIRECTIVE_RULE_IDS: usize = 3;
const IGNORE_FILE_HEAD_LINES: usize = 25;
const MIN_REASON_CODEPOINTS: usize = 12;

fn reason_is_weak(reason: &str) -> bool {
    let trimmed = reason.trim_matches(js_whitespace);
    if trimmed.chars().count() < MIN_REASON_CODEPOINTS {
        return true;
    }
    let tokens = trimmed
        .split(js_whitespace)
        .filter(|t| t.chars().any(|c| c.is_alphanumeric()))
        .count();
    tokens < 2
}

fn is_rule_id(token: &str) -> bool {
    let mut chars = token.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_lowercase() || c.is_ascii_digit())
        && token
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '/' | '-'))
}

// canonical grammar: 1-3 known ids + `--` reason mandatory; legacy relaxes the reason, blanket/unknown ids dead
fn parse(kind: Kind, raw_tail: &str) -> Parsed {
    let mut tail = raw_tail.trim_end_matches(js_whitespace);
    for closer in ["*/", "-->", "--}}"] {
        if let Some(rest) = tail.strip_suffix(closer) {
            tail = rest.trim_end_matches(js_whitespace);
            break;
        }
    }
    let (list_part, reason) = match tail.find("--") {
        Some(idx) => (
            &tail[..idx],
            Some(tail[idx + 2..].trim_matches(js_whitespace).to_owned()),
        ),
        None => (tail, None),
    };
    let tokens: Vec<_> = list_part
        .split(|c: char| js_whitespace(c) || c == ',')
        .filter(|t| !t.is_empty())
        .collect();
    let mut ids = HashSet::new();
    let mut unknown = 0usize;
    for t in &tokens {
        if is_rule_id(t) && (find_core_rule(t).is_some() || *t == "arch/forbidden-capability") {
            ids.insert((*t).to_owned());
        } else {
            unknown += 1;
        }
    }
    let mut valid = !tokens.is_empty() && tokens.len() <= MAX_DIRECTIVE_RULE_IDS && unknown == 0;
    match &reason {
        None => valid = false,
        Some(r) if reason_is_weak(r) => valid = false,
        _ => {}
    }
    let legacy_ok = !tokens.is_empty()
        && tokens.len() <= MAX_DIRECTIVE_RULE_IDS
        && unknown == 0
        && !ids.is_empty();
    Parsed {
        kind,
        ids,
        valid,
        legacy_ok,
    }
}

pub fn collect_suppressions(
    lines: &[&str],
    classes: &[LineClass],
    profile: &Profile,
    diff_mode: bool,
) -> Suppressions {
    collect_suppressions_with_model(lines, classes, profile, diff_mode, SuppressionModel::Legacy)
}

pub fn collect_suppressions_with_model(
    lines: &[&str],
    classes: &[LineClass],
    profile: &Profile,
    diff_mode: bool,
    model: SuppressionModel,
) -> Suppressions {
    assert_eq!(
        lines.len(),
        classes.len(),
        "each line requires a classification"
    );
    let mut result = Suppressions {
        file_all: false,
        file_scoped: None,
        per_line: HashMap::new(),
        self_suppress: Vec::new(),
    };
    let mut file_seen = false;
    for (i, &line) in lines.iter().enumerate() {
        let Some((kind, tail)) = directive(line, classes[i], profile) else {
            continue;
        };
        let mut parsed = parse(kind, tail);
        if parsed.kind == Kind::File {
            if i + 1 > IGNORE_FILE_HEAD_LINES || file_seen {
                parsed.valid = false;
                parsed.legacy_ok = false;
            } else {
                file_seen = true;
            }
        }
        // diff scans and the strict model validate strictly; legacy full-scan keeps invalid directives silently inert
        let strict = diff_mode || model == SuppressionModel::Strict;
        let honored = if strict {
            parsed.valid
        } else {
            parsed.valid || parsed.legacy_ok
        };
        if !honored {
            if strict {
                result.self_suppress.push(i + 1);
            }
            continue;
        }
        match parsed.kind {
            Kind::File => result
                .file_scoped
                .get_or_insert_with(HashSet::new)
                .extend(parsed.ids),
            Kind::Line => {
                result.per_line.insert(i + 1, Some(parsed.ids));
            }
            Kind::Next => {
                result.per_line.insert(i + 2, Some(parsed.ids));
            }
        }
    }
    result
}
