//! Language profiles and comment boundaries shared with the Node scanner.

use crate::baseline::{js_trim, js_whitespace};
use crate::profile_data::{CLI_SKIPPED, EXTENSIONS, FILENAMES, PROFILES, SKIPPED};
use crate::slop_classify::SlopClassifier;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocKind {
    JsDoc,
    TripleSlash,
    TsReference,
    PythonDouble,
    PythonSingle,
}

#[derive(Debug)]
pub struct Profile {
    pub name: &'static str,
    pub prefixes: &'static [&'static str],
    pub blocks: &'static [(&'static str, &'static str)],
    pub docs: &'static [DocKind],
    pub suffixes: &'static [&'static str],
    pub rem_prefix: bool,
    pub templates: bool,
    pub go_doc: bool,
    pub no_multi_line: bool,
    pub no_summary_header: bool,
    pub block_scalars: bool,
    pub directives: bool,
    pub prose: bool,
}

pub fn by_name(name: &str) -> Option<&'static Profile> {
    PROFILES.iter().find(|p| p.name == name)
}

/// Extension matching takes precedence over filename prefixes, as in Node.
pub fn profile_for(path: &str) -> Option<&'static Profile> {
    let base = path.rsplit(['/', '\\']).next().unwrap_or("").to_lowercase();
    if let Some((_, profile)) = FILENAMES.iter().find(|(name, _)| *name == base) {
        return by_name(profile);
    }
    let rest = base.trim_start_matches('.');
    if let Some(dot) = rest.rfind('.') {
        if let Some((_, profile)) = EXTENSIONS.iter().find(|(ext, _)| *ext == &rest[dot..]) {
            return by_name(profile);
        }
    }
    FILENAMES
        .iter()
        .find(|(name, _)| base.strip_prefix(name).is_some_and(|s| s.starts_with('.')))
        .and_then(|(_, profile)| by_name(profile))
}

pub fn is_code_path(path: &str, cli: bool) -> bool {
    let skipped = if cli { CLI_SKIPPED } else { SKIPPED };
    !path
        .split(['/', '\\'])
        .any(|segment| skipped.contains(&segment))
        && profile_for(path).is_some()
}

fn lang_tagged(base: &str) -> bool {
    // filename form requires a region subtag (messages.ja_JP.toml); bare two-letter tags are too ambiguous
    let Some(dot) = base.rfind('.') else {
        return false;
    };
    if dot == 0 || dot == base.len() - 1 {
        return false;
    }
    let stem = &base[..dot];
    let Some(tag) = stem.rsplit('.').next() else {
        return false;
    };
    let parts: Vec<&str> = tag.split(['-', '_']).collect();
    if parts.len() != 2 {
        return false;
    }
    let (lang, region) = (parts[0], parts[1]);
    stem.len() > tag.len()
        && (2..=3).contains(&lang.len())
        && lang.bytes().all(|b| b.is_ascii_lowercase())
        && (2..=4).contains(&region.len())
        && region.bytes().all(|b| b.is_ascii_alphabetic())
}

/// Translation resources: i18n dir segments or region-tagged filenames.
pub fn is_locale_path(path: &str) -> bool {
    let normalized = path.replace('\\', "/");
    let lower = normalized.to_lowercase();
    let segments: Vec<&str> = lower.split('/').collect();
    for segment in &segments[..segments.len().saturating_sub(1)] {
        if matches!(
            *segment,
            "i18n" | "l10n" | "locale" | "locales" | "translation" | "translations"
        ) {
            return true;
        }
    }
    let base = normalized.rsplit('/').next().unwrap_or("");
    lang_tagged(base)
}

pub fn is_comment_line(line: &str, profile: &Profile) -> bool {
    let t = js_trim(line);
    // `*` is a comment middle only before whitespace, `/` or EOL: `*ident` is a dereference
    profile.prefixes.iter().any(|p| {
        t.starts_with(p)
            && (*p != "*"
                || t.len() == 1
                || t[1..]
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_whitespace() || c == '/'))
    }) || (profile.suffixes.iter().any(|s| t.ends_with(s))
        && profile.blocks.iter().any(|(open, _)| t.contains(open)))
        || (profile.rem_prefix
            && t.get(..3)
                .is_some_and(|head| head.eq_ignore_ascii_case("rem"))
            && t.get(3..)
                .and_then(|tail| tail.chars().next())
                .is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_'))
}

/// Returns the matched opening byte length and closing delimiter.
pub fn doc_open(line: &str, kind: DocKind) -> Option<(usize, &'static str)> {
    match kind {
        DocKind::JsDoc if line.starts_with("/**") => Some((3, "*/")),
        DocKind::TripleSlash if line.starts_with("///") => Some((3, "")),
        DocKind::TsReference if line.starts_with("///") => {
            let tail = line[3..].trim_start_matches(js_whitespace);
            if tail
                .get(..10)
                .is_some_and(|s| s.eq_ignore_ascii_case("<reference"))
                && tail
                    .get(10..)
                    .and_then(|s| s.chars().next())
                    .is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_')
            {
                Some((line.len() - tail.len() + 10, ""))
            } else {
                None
            }
        }
        DocKind::PythonDouble | DocKind::PythonSingle => {
            let delim = if kind == DocKind::PythonDouble {
                "\"\"\""
            } else {
                "'''"
            };
            if line.starts_with(delim) {
                Some((3, delim))
            } else if line.starts_with(['r', 'b', 'f']) && line[1..].starts_with(delim) {
                Some((4, delim))
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Includes block and docstring continuation lines, matching Node's `commentLines`.
pub fn comment_lines<'a>(lines: &[&'a str], profile: &Profile) -> Vec<&'a str> {
    let mut classifier = SlopClassifier::new(profile);
    lines
        .iter()
        .copied()
        .filter(|line| {
            let class = classifier.classify(line);
            class.comment || class.doc
        })
        .collect()
}

#[derive(Debug, PartialEq, Eq)]
pub struct InlineMarker {
    /// Byte offset into the original UTF-8 line.
    pub byte_offset: usize,
    /// JavaScript UTF-16 code-unit offset, useful for Node interoperability.
    pub utf16_offset: usize,
    pub marker: &'static str,
}

fn inline_result(line: &str, offset: usize, marker: &'static str) -> InlineMarker {
    InlineMarker {
        byte_offset: offset,
        utf16_offset: line[..offset].encode_utf16().count(),
        marker,
    }
}

fn markers(profile: &Profile) -> Vec<&'static str> {
    profile
        .prefixes
        .iter()
        .filter_map(|&p| match p {
            "//" if profile.name != "py" && profile.name != "pascal" => Some("//"),
            "#" => Some(" #"),
            "--" => Some("--"),
            "%" => Some("%"),
            ";" => Some(";"),
            "!" => Some("!"),
            _ => None,
        })
        .collect()
}

fn template_marker(line: &str, markers: &[&'static str]) -> Option<InlineMarker> {
    let mut stack: Vec<char> = Vec::new();
    let mut i = 0;
    while i < line.len() {
        let c = line[i..].chars().next()?;
        let len = c.len_utf8();
        match stack.last().copied() {
            Some(quote @ ('\'' | '"' | '`')) => {
                if c == '\\' {
                    i += len;
                    if let Some(next) = line[i..].chars().next() {
                        i += next.len_utf8();
                    }
                } else if c == quote {
                    stack.pop();
                    i += len;
                } else if quote == '`' && line[i..].starts_with("${") {
                    stack.push('{');
                    i += 2;
                } else {
                    i += len;
                }
            }
            Some('{') => {
                if matches!(c, '\'' | '"' | '`' | '{') {
                    stack.push(c);
                } else if c == '}' {
                    stack.pop();
                }
                i += len;
            }
            _ => {
                if let Some(&marker) = markers.iter().find(|m| line[i..].starts_with(**m)) {
                    return (i > 0).then(|| inline_result(line, i, marker));
                }
                if matches!(c, '\'' | '"' | '`') {
                    stack.push(c);
                }
                i += len;
            }
        }
    }
    None
}

pub fn inline_marker_at(line: &str, profile: &Profile) -> Option<InlineMarker> {
    let markers = markers(profile);
    if profile.templates {
        return template_marker(line, &markers);
    }
    for marker in markers {
        if let Some(i) = line.find(marker).filter(|i| *i > 0) {
            let prefix = &line[..i];
            if marker == "//" && prefix.trim_end_matches(js_whitespace).ends_with("://") {
                continue;
            }
            if prefix
                .chars()
                .filter(|c| matches!(c, '\'' | '"' | '`'))
                .count()
                % 2
                != 0
            {
                continue;
            }
            return Some(inline_result(line, i, marker));
        }
    }
    None
}

pub fn inline_comment(line: &str, profile: &Profile) -> Option<String> {
    let found = inline_marker_at(line, profile)?;
    if found.marker == "//" {
        Some(line[found.byte_offset..].to_owned())
    } else {
        Some(format!(
            "//{}",
            line[found.byte_offset + found.marker.len()..].trim_start_matches(js_whitespace)
        ))
    }
}
