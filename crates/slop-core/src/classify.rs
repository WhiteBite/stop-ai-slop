//! Stateful integrity-layer line classification.

use crate::baseline::js_trim;
use crate::profiles::Profile;
use crate::slop_classify::SlopClassifier;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineKind {
    Blank,
    Code,
    Comment,
    Doc,
    Literal,
}

impl LineKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Blank => "blank",
            Self::Code => "code",
            Self::Comment => "comment",
            Self::Doc => "doc",
            Self::Literal => "literal",
        }
    }
}

pub struct LineClassifier<'a> {
    slop: SlopClassifier<'a>,
}

impl<'a> LineClassifier<'a> {
    pub fn new(profile: &'a Profile) -> Self {
        Self {
            slop: SlopClassifier::new(profile),
        }
    }

    pub fn classify(&mut self, raw: &str) -> LineKind {
        let class = self.slop.classify(raw);
        if class.literal {
            return LineKind::Literal;
        }
        if class.doc {
            return LineKind::Doc;
        }
        if class.comment {
            return LineKind::Comment;
        }
        if js_trim(raw).is_empty() {
            LineKind::Blank
        } else {
            LineKind::Code
        }
    }
}
