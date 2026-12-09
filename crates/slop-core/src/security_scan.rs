//! Security-only detector; this is not a full comment scanner.

use crate::{
    is_never_suppressible,
    profiles::{inline_marker_at, is_locale_path, Profile},
    slop_classify::SlopClassifier,
    suppression::{collect_suppressions_with_model, LineClass, SuppressionModel},
    unicode::{bidi_hit, bidi_mark_hit, cjk_adjacent, zero_width_hit},
    Finding, Severity,
};
use std::collections::HashSet;

#[derive(Default)]
pub struct SecurityOptions<'a> {
    pub diff_mode: bool,
    pub file_suppressed: Option<&'a HashSet<String>>,
}

/// Detects the three L1 security rules. Other L1 rules require the full scanner.
pub fn detect_security(
    rel: &str,
    lines: &[&str],
    profile: &Profile,
    options: &SecurityOptions<'_>,
) -> Vec<Finding> {
    detect_security_with_model(rel, lines, profile, options, SuppressionModel::Legacy)
}

pub(crate) fn detect_security_with_model(
    rel: &str,
    lines: &[&str],
    profile: &Profile,
    options: &SecurityOptions<'_>,
    suppression_model: SuppressionModel,
) -> Vec<Finding> {
    let clean: Vec<String> = lines
        .iter()
        .map(|line| {
            line.chars()
                .filter(|c| !matches!(*c as u32, 0x200b..=0x200f | 0xfeff))
                .collect()
        })
        .collect();
    let mut classifier = SlopClassifier::new(profile);
    let classes: Vec<_> = clean.iter().map(|line| classifier.classify(line)).collect();
    let supp_classes: Vec<_> = classes
        .iter()
        .map(|c| LineClass {
            doc: c.doc,
            literal: c.literal,
        })
        .collect();
    let clean_refs: Vec<_> = clean.iter().map(String::as_str).collect();
    let suppression = collect_suppressions_with_model(
        &clean_refs,
        &supp_classes,
        profile,
        options.diff_mode,
        suppression_model,
    );
    let locale = is_locale_path(rel);
    let mut findings = Vec::new();
    for (i, raw) in lines.iter().enumerate() {
        let mut push = |rule, severity| {
            if is_never_suppressible(rule)
                || (!suppression.suppresses(rule, i + 1)
                    && !options
                        .file_suppressed
                        .is_some_and(|ids| ids.contains(rule)))
            {
                findings.push(Finding::new(
                    rel,
                    rule,
                    severity,
                    i + 1,
                    vec![(*raw).to_owned()],
                ));
            }
        };
        // locale files carry mandatory zero-width joiners (Persian ZWNJ) and CJK-latin adjacency by design
        let zw;
        let zw_line = if locale {
            zw = raw.replace('\u{200c}', "");
            zw.as_str()
        } else {
            raw
        };
        if zero_width_hit(zw_line, if options.diff_mode { None } else { Some(i) }) {
            push("vend/zero-width-chars", Severity::Error);
        }
        if bidi_hit(raw) {
            push("vend/bidi-controls", Severity::Error);
        }
        let class = classes[i];
        if !class.comment && !class.doc && !class.literal && !profile.prose {
            let code = inline_marker_at(raw, profile).map_or(*raw, |m| &raw[..m.byte_offset]);
            if bidi_mark_hit(code) {
                push("vend/bidi-controls", Severity::Error);
            }
            if !locale && cjk_adjacent(code) {
                push("vend/cjk-noise", Severity::Warning);
            }
        }
    }
    findings
}
