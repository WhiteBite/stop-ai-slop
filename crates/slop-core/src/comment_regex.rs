//! ECMAScript patterns shared with the Node comment detector.

use crate::comment_regex_data as patterns;
use regress::Regex;
use std::sync::OnceLock;

macro_rules! pattern {
    ($name:ident, $data:ident) => {
        fn $name() -> &'static Regex {
            static REGEX: OnceLock<Regex> = OnceLock::new();
            REGEX.get_or_init(|| {
                Regex::with_flags(patterns::$data.0, patterns::$data.1)
                    .expect(concat!("invalid generated regex: ", stringify!($data)))
            })
        }
    };
}

pattern!(changelog_strong, CHANGELOG_STRONG);
pattern!(changelog_weak, CHANGELOG_WEAK);
pattern!(plan_reference, AI_PLAN_REFERENCE);
pattern!(plan_ack, AI_PLAN_ACK);
pattern!(citation_author, CITATION_AUTHOR_YEAR);
pattern!(citation_arxiv, CITATION_ARXIV);
pattern!(obvious_why, OBVIOUS_WHY);

pub fn fill_utf16<'a>(text: &str, scratch: &'a mut Vec<u16>) -> &'a [u16] {
    scratch.clear();
    scratch.extend(text.encode_utf16());
    scratch
}

fn matches_units(re: &Regex, units: &[u16]) -> bool {
    re.find_from_ucs2(units, 0).next().is_some()
}

pub fn has_strong_marker_units(units: &[u16]) -> bool {
    matches_units(changelog_strong(), units)
}

pub fn weak_marker_hits_units(units: &[u16]) -> usize {
    changelog_weak().find_from_ucs2(units, 0).count()
}

pub fn plan_reason_units(units: &[u16]) -> Option<&'static str> {
    if matches_units(plan_reference(), units) {
        Some("plan-reference")
    } else if matches_units(plan_ack(), units) {
        Some("instruction-ack")
    } else {
        None
    }
}

pub fn is_citation_units(units: &[u16]) -> bool {
    matches_units(citation_author(), units) || matches_units(citation_arxiv(), units)
}

pub fn has_obvious_why(text: &str) -> bool {
    let units: Vec<u16> = text.encode_utf16().collect();
    matches_units(obvious_why(), &units)
}

/// Mirrors the Node quoted-span mask without altering unquoted content.
pub fn blank_quoted_spans(text: &str) -> String {
    static QUOTED: OnceLock<Regex> = OnceLock::new();
    let re = QUOTED.get_or_init(|| {
        Regex::new(r#""[^"\n]*"|(?<![A-Za-z0-9])'[^'\n]*'(?![A-Za-z0-9])"#)
            .expect("invalid quoted span pattern")
    });
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut out = Vec::new();
    let mut last = 0;
    for m in re.find_from_ucs2(&units, 0) {
        let range = m.range();
        out.extend_from_slice(&units[last..range.start]);
        out.extend_from_slice(&[b'"' as u16, b'"' as u16]);
        last = range.end;
    }
    out.extend_from_slice(&units[last..]);
    String::from_utf16(&out).expect("quoted-span replacement preserves UTF-16 pairs")
}
