//! Rule-scoped suppression handling for the future comment scanner.

use crate::{
    baseline::{js_trim, js_whitespace},
    find_core_rule,
    profiles::{inline_marker_at, is_comment_line, Profile},
};
use std::collections::{HashMap, HashSet};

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

fn ids(tail: &str) -> Option<HashSet<String>> {
    let list = tail.split("--").next().unwrap_or("");
    let tokens: Vec<_> = list
        .split(js_whitespace)
        .filter(|s| !s.is_empty())
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(
            tokens
                .into_iter()
                .filter(|s| find_core_rule(s).is_some() || *s == "arch/forbidden-capability")
                .map(str::to_owned)
                .collect(),
        )
    }
}

pub fn collect_suppressions(
    lines: &[&str],
    classes: &[LineClass],
    profile: &Profile,
    diff_mode: bool,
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
    for (i, &line) in lines.iter().enumerate() {
        let Some((kind, tail)) = directive(line, classes[i], profile) else {
            continue;
        };
        let ids = ids(tail);
        if diff_mode && ids.as_ref().is_none_or(HashSet::is_empty) {
            result.self_suppress.push(i + 1);
            continue;
        }
        match kind {
            Kind::File => match ids {
                None => result.file_all = true,
                Some(ids) => result
                    .file_scoped
                    .get_or_insert_with(HashSet::new)
                    .extend(ids),
            },
            Kind::Line => {
                result.per_line.insert(i + 1, ids);
            }
            Kind::Next => {
                result.per_line.insert(i + 2, ids);
            }
        }
    }
    result
}
