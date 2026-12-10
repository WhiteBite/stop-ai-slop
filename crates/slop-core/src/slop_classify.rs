//! Stateful classification for the comment detector, including YAML block scalars.

use crate::{
    baseline::{js_trim, js_whitespace},
    profiles::{doc_open, is_comment_line, Profile},
};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SlopLineClass {
    pub comment: bool,
    pub doc: bool,
    pub literal: bool,
}

pub struct SlopClassifier<'a> {
    profile: &'a Profile,
    block_close: Option<&'static str>,
    doc_close: Option<&'static str>,
    literal_indent: Option<usize>,
}

fn yaml_scalar_indent(line: &str) -> Option<usize> {
    let indent = line.bytes().take_while(|b| *b == b' ').count();
    let rest = &line[indent..];
    if rest.starts_with('#') {
        return None;
    }
    let after = if let Some(rest) = rest.strip_prefix("- ") {
        rest
    } else {
        rest
    };
    for (pos, c) in after.char_indices() {
        if c != ':' {
            continue;
        }
        let t = after[pos + 1..].trim_start_matches(js_whitespace);
        let Some(t) = t.strip_prefix(['|', '>']) else {
            continue;
        };
        let t = t.strip_prefix(['+', '-']).unwrap_or(t);
        let t = t.trim_start_matches(|c: char| c.is_ascii_digit());
        let t = t.trim_start_matches(js_whitespace);
        if t.is_empty() || t.starts_with('#') {
            return Some(indent);
        }
    }
    if let Some(t) = rest.strip_prefix('-') {
        let t = t.trim_start_matches(js_whitespace);
        if let Some(t) = t.strip_prefix(['|', '>']) {
            let t = t.strip_prefix(['+', '-']).unwrap_or(t);
            let t = t.trim_start_matches(|c: char| c.is_ascii_digit());
            let t = t.trim_start_matches(js_whitespace);
            if t.is_empty() || t.starts_with('#') {
                return Some(indent);
            }
        }
    }
    None
}

impl<'a> SlopClassifier<'a> {
    pub fn new(profile: &'a Profile) -> Self {
        Self {
            profile,
            block_close: None,
            doc_close: None,
            literal_indent: None,
        }
    }

    pub fn classify(&mut self, line: &str) -> SlopLineClass {
        let t = js_trim(line);
        if self.profile.block_scalars {
            if let Some(indent) = self.literal_indent {
                if t.is_empty()
                    || line.encode_utf16().count()
                        - line
                            .trim_start_matches(js_whitespace)
                            .encode_utf16()
                            .count()
                        > indent
                {
                    return SlopLineClass {
                        literal: true,
                        ..Default::default()
                    };
                }
                self.literal_indent = None;
            }
            if let Some(indent) = yaml_scalar_indent(line) {
                self.literal_indent = Some(indent);
            }
        }
        if let Some(end) = self.doc_close {
            if t.contains(end) {
                self.doc_close = None;
            }
            return SlopLineClass {
                doc: true,
                ..Default::default()
            };
        }
        if let Some(end) = self.block_close {
            if t.contains(end) {
                self.block_close = None;
            }
            return SlopLineClass {
                comment: true,
                ..Default::default()
            };
        }
        for &doc in self.profile.docs {
            if let Some((length, end)) = doc_open(t, doc) {
                if !t[length..].contains(end) {
                    self.doc_close = Some(end);
                }
                return SlopLineClass {
                    doc: true,
                    ..Default::default()
                };
            }
        }
        // compiler directives (//go:embed, //line) are functional code wearing a comment shape
        if self.profile.directives
            && (t.starts_with("//go:")
                || t == "//line"
                || t.starts_with("//line ")
                || t.starts_with("//line\t"))
        {
            return SlopLineClass::default();
        }
        for &(open, end) in self.profile.blocks {
            if let Some(after) = t.strip_prefix(open) {
                if !after.contains(end) {
                    self.block_close = Some(end);
                    return SlopLineClass {
                        comment: true,
                        ..Default::default()
                    };
                }
            }
        }
        SlopLineClass {
            comment: is_comment_line(line, self.profile),
            ..Default::default()
        }
    }
}
