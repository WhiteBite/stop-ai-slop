//! Stateful integrity-layer line classification.

use crate::baseline::js_trim;
use crate::profiles::{doc_open, is_comment_line, Profile};

#[derive(Debug, PartialEq, Eq)]
pub enum LineKind {
    Blank,
    Code,
    Comment,
    Doc,
}

impl LineKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Blank => "blank",
            Self::Code => "code",
            Self::Comment => "comment",
            Self::Doc => "doc",
        }
    }
}

pub struct LineClassifier<'a> {
    profile: &'a Profile,
    block_close: Option<&'static str>,
    doc_close: Option<&'static str>,
}

impl<'a> LineClassifier<'a> {
    pub fn new(profile: &'a Profile) -> Self {
        Self {
            profile,
            block_close: None,
            doc_close: None,
        }
    }

    pub fn classify(&mut self, raw: &str) -> LineKind {
        let trimmed = js_trim(raw);
        if let Some(end) = self.doc_close {
            if trimmed.contains(end) {
                self.doc_close = None;
            }
            return LineKind::Doc;
        }
        if let Some(end) = self.block_close {
            if trimmed.contains(end) {
                self.block_close = None;
            }
            return LineKind::Comment;
        }
        if trimmed.is_empty() {
            return LineKind::Blank;
        }
        for &doc in self.profile.docs {
            if let Some((length, end)) = doc_open(trimmed, doc) {
                if !end.is_empty() && !trimmed[length..].contains(end) {
                    self.doc_close = Some(end);
                }
                return LineKind::Doc;
            }
        }
        for &(open, close) in self.profile.blocks {
            if let Some(after) = trimmed.strip_prefix(open) {
                if !after.contains(close) {
                    self.block_close = Some(close);
                }
                return LineKind::Comment;
            }
        }
        if is_comment_line(trimmed, self.profile) {
            LineKind::Comment
        } else {
            LineKind::Code
        }
    }
}
