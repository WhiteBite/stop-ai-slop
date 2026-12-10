//! L1 comment and security checks; scanner-level parity is not yet established.

use crate::{
    baseline::{js_trim, js_whitespace},
    comment_regex::{
        blank_quoted_spans, fill_utf16, has_strong_marker_units, is_citation_units,
        plan_reason_units, weak_marker_hits_units,
    },
    cross_reference::is_cross_file_ref,
    obvious::is_obvious_comment,
    profiles::{inline_comment, Profile},
    runs::{check_runs, RunOptions},
    security_scan::{detect_security_with_model, SecurityOptions},
    slop_classify::SlopClassifier,
    suppression::{
        collect_suppressions_with_model, is_directive, strip_marker, LineClass, SuppressionModel,
    },
    why::has_why_marker,
    Finding, Severity,
};
use std::collections::HashSet;

#[derive(Default)]
pub struct MarkerOptions<'a> {
    pub diff_mode: bool,
    pub max_length: Option<usize>,
    /// Precompiled ECMAScript ticket pattern; invalid patterns must be rejected by the caller.
    pub ticket_pattern: Option<&'a regress::Regex>,
    pub file_suppressed: Option<&'a HashSet<String>>,
}

fn step_reason(text: &str) -> Option<&'static str> {
    let lower = text.to_lowercase();
    for word in ["step", "шаг", "schritt", "étape", "paso"] {
        if let Some(rest) = lower.strip_prefix(word) {
            if rest.chars().next().is_some_and(js_whitespace)
                && rest
                    .trim_start_matches(js_whitespace)
                    .starts_with(|c: char| c.is_ascii_digit())
            {
                return Some("step-word");
            }
        }
    }
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    if digits > 0
        && text.as_bytes().get(digits) == Some(&b'.')
        && !text
            .as_bytes()
            .get(digits + 1)
            .is_some_and(u8::is_ascii_digit)
    {
        return Some("bare-number");
    }
    None
}

fn is_divider(text: &str) -> bool {
    text.chars().count() >= 6
        && text.chars().all(|c| {
            matches!(c, '-' | '=' | '#' | '*')
                || js_whitespace(c)
                || matches!(c as u32, 0x2500..=0x257f)
        })
}

fn divider_reason(text: &str) -> Option<&'static str> {
    if is_divider(text) {
        Some("bare-line")
    } else if is_divider(js_trim(strip_marker(text))) {
        Some("comment-marked")
    } else {
        None
    }
}

fn markdown_reason(text: &str) -> Option<&'static str> {
    if text.starts_with("**") {
        return Some("bold");
    }
    if let Some(after) = text.strip_prefix('-') {
        if after.chars().next().is_some_and(js_whitespace)
            && !after.trim_start_matches(js_whitespace).is_empty()
        {
            return Some("list");
        }
    }
    if let Some(after) = text.strip_prefix('|') {
        for (middle, _) in after.match_indices('|') {
            if middle > 0 && after[middle + 1..].find('|').is_some_and(|i| i > 0) {
                return Some("table");
            }
        }
    }
    None
}

fn has_ticket(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut n = 0;
    for (i, &c) in bytes.iter().enumerate() {
        if c.is_ascii_uppercase() {
            n += 1;
        } else {
            if c == b'-' && n > 0 && bytes.get(i + 1).is_some_and(u8::is_ascii_digit) {
                return true;
            }
            n = 0;
        }
    }
    false
}

fn has_issue_link(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes
        .windows(2)
        .any(|w| w[0] == b'#' && w[1].is_ascii_digit())
    {
        return true;
    }
    ["http://", "https://"].iter().any(|needle| {
        text.match_indices(needle).any(|(i, _)| {
            text[i + needle.len()..]
                .chars()
                .next()
                .is_some_and(|c| !js_whitespace(c))
        })
    })
}

fn this_opener(text: &str) -> bool {
    let lower = text.to_lowercase();
    fn after<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
        let rest = text.strip_prefix(prefix)?;
        if !rest.chars().next().is_some_and(js_whitespace) {
            return None;
        }
        Some(rest.trim_start_matches(js_whitespace))
    }
    if let Some(body) = after(&lower, "this") {
        if ["function", "class", "method", "component"]
            .iter()
            .any(|word| {
                body.strip_prefix(word).is_some_and(|tail| {
                    tail.chars()
                        .next()
                        .is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_')
                })
            })
        {
            return true;
        }
    }
    for prefix in ["эта", "это", "этат", "этот", "данная", "данный"] {
        if let Some(body) = after(&lower, prefix) {
            if ["функци", "класс", "метод", "компонент"]
                .iter()
                .any(|word| body.starts_with(word))
            {
                return true;
            }
        }
    }
    for (prefixes, words) in [
        (
            &["diese", "dieser", "dieses"][..],
            &["funktion", "klasse", "methode", "komponente"][..],
        ),
        (
            &["cette"][..],
            &["fonction", "classe", "méthode", "composant"][..],
        ),
        (
            &["esta", "este"][..],
            &["función", "clase", "método", "componente"][..],
        ),
    ] {
        for prefix in prefixes {
            if let Some(body) = after(&lower, prefix) {
                if words.iter().any(|word| body.starts_with(word)) {
                    return true;
                }
            }
        }
    }
    false
}

fn add_vocabulary(text: &str, words: &mut HashSet<&'static str>) -> bool {
    let lower = text.to_ascii_lowercase();
    let mut found = false;
    for word in [
        "additionally",
        "boasts",
        "bolstered",
        "crucial",
        "delve",
        "emphasizing",
        "enduring",
        "garner",
        "intricate",
        "intricacies",
        "interplay",
        "meticulously",
        "meticulous",
        "pivotal",
        "tapestry",
        "testament",
        "vibrant",
        "fostering",
        "showcasing",
    ] {
        if lower.match_indices(word).any(|(i, _)| {
            let before = lower[..i].chars().next_back();
            let after = lower[i + word.len()..].chars().next();
            let boundary = |c: char| !c.is_ascii_alphanumeric() && c != '_';
            before.is_none_or(boundary) && after.is_none_or(boundary)
        }) {
            words.insert(word);
            found = true;
        }
    }
    found
}

fn has_long_link(text: &str) -> bool {
    ["http://", "https://"].iter().any(|needle| {
        text.match_indices(needle).any(|(i, _)| {
            text[i + needle.len()..]
                .chars()
                .take_while(|c| !js_whitespace(*c))
                .map(char::len_utf16)
                .sum::<usize>()
                >= 30
        })
    })
}

fn todo_word(text: &str) -> bool {
    for word in ["TODO", "FIXME"] {
        if text
            .get(..word.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(word))
            && text
                .get(word.len()..)
                .and_then(|s| s.chars().next())
                .is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_')
        {
            return true;
        }
    }
    let bytes = text.as_bytes();
    text.match_indices("XXX").any(|(i, _)| {
        (i == 0 || !bytes[i - 1].is_ascii_alphabetic())
            && bytes.get(i + 3).is_none_or(|c| !c.is_ascii_alphabetic())
    })
}

fn flush_weak(
    rel: &str,
    lines: &[String],
    suppression: &crate::suppression::Suppressions,
    options: &MarkerOptions<'_>,
    count: &mut usize,
    first: &mut Option<usize>,
    findings: &mut Vec<Finding>,
) {
    if *count >= 2 {
        if let Some(i) = *first {
            let rule = "changelog-marker";
            if !suppression.suppresses(rule, i + 1)
                && !options
                    .file_suppressed
                    .is_some_and(|set| set.contains(rule))
            {
                findings.push(
                    Finding::new(rel, rule, Severity::Error, i + 1, vec![lines[i].clone()])
                        .with_reason("weak-marker-pair"),
                );
            }
        }
    }
    *count = 0;
    *first = None;
}

fn has_advisory(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    ["cve-", "ghsa-"].iter().any(|token| {
        lower.match_indices(token).any(|(i, _)| {
            i == 0
                || !lower.as_bytes()[i - 1].is_ascii_alphanumeric()
                    && lower.as_bytes()[i - 1] != b'_'
        })
    })
}

/// Detects comment rules without the separate Unicode/security checks.
pub fn detect_markers(
    rel: &str,
    raw: &[&str],
    profile: &Profile,
    options: &MarkerOptions<'_>,
) -> Vec<Finding> {
    detect_selected_impl(rel, raw, profile, options, false, SuppressionModel::Legacy)
}

/// Combines comment and security findings in Node detector order.
/// CLI and scanner-level parity require additional integration work.
pub fn detect_selected(
    rel: &str,
    raw: &[&str],
    profile: &Profile,
    options: &MarkerOptions<'_>,
) -> Vec<Finding> {
    detect_selected_with_model(rel, raw, profile, options, SuppressionModel::Legacy)
}

pub fn detect_selected_with_model(
    rel: &str,
    raw: &[&str],
    profile: &Profile,
    options: &MarkerOptions<'_>,
    suppression_model: SuppressionModel,
) -> Vec<Finding> {
    detect_selected_impl(rel, raw, profile, options, true, suppression_model)
}

fn detect_selected_impl(
    rel: &str,
    raw: &[&str],
    profile: &Profile,
    options: &MarkerOptions<'_>,
    include_security: bool,
    suppression_model: SuppressionModel,
) -> Vec<Finding> {
    let lines: Vec<String> = raw
        .iter()
        .map(|line| {
            line.chars()
                .filter(|c| !matches!(*c as u32, 0x200b..=0x200f | 0xfeff))
                .collect()
        })
        .collect();
    let mut classifier = SlopClassifier::new(profile);
    let classes: Vec<_> = lines.iter().map(|line| classifier.classify(line)).collect();
    let suppress_classes: Vec<_> = classes
        .iter()
        .map(|c| LineClass {
            doc: c.doc,
            literal: c.literal,
        })
        .collect();
    let line_refs: Vec<_> = lines.iter().map(String::as_str).collect();
    let suppression = collect_suppressions_with_model(
        &line_refs,
        &suppress_classes,
        profile,
        options.diff_mode,
        suppression_model,
    );
    let mut findings: Vec<_> = suppression
        .self_suppress
        .iter()
        .map(|&n| {
            Finding::new(
                rel,
                "vend/self-suppression",
                Severity::Warning,
                n,
                vec![lines[n - 1].clone()],
            )
        })
        .collect();
    let (run_findings, userscript) = check_runs(
        rel,
        &lines,
        &classes,
        profile,
        &suppression,
        &RunOptions {
            diff_mode: options.diff_mode,
            file_suppressed: options.file_suppressed,
            max_length: options.max_length.unwrap_or(120),
        },
    );
    findings.extend(run_findings);
    let security = if include_security {
        detect_security_with_model(
            rel,
            raw,
            profile,
            &SecurityOptions {
                diff_mode: options.diff_mode,
                file_suppressed: options.file_suppressed,
            },
            suppression_model,
        )
    } else {
        Vec::new()
    };
    let mut security = security.into_iter().peekable();
    let mut vocabulary = HashSet::new();
    let mut first_vocabulary = None;
    let mut weak_count = 0;
    let mut weak_first = None;
    let mut obvious = Vec::new();
    let mut code_lines = 0;
    let mut utf16_scratch = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        while security.peek().is_some_and(|f| f.line_no == i + 1) {
            findings.push(security.next().expect("peeked finding"));
        }
        let class = classes[i];
        if !class.comment && !class.doc && !js_trim(line).is_empty() {
            code_lines += 1;
        }
        if class.literal
            || userscript.contains(&i)
            || is_directive(line, suppress_classes[i], profile)
        {
            continue;
        }
        if !class.comment && !class.doc {
            flush_weak(
                rel,
                &lines,
                &suppression,
                options,
                &mut weak_count,
                &mut weak_first,
                &mut findings,
            );
        }
        let inline;
        let comment = if class.comment || class.doc {
            line.as_str()
        } else {
            inline = inline_comment(line, profile);
            match inline.as_deref() {
                Some(s) => s,
                None => continue,
            }
        };
        let body = strip_marker(js_trim(comment));
        let mut add = |rule: &str, severity: Severity, reason: Option<&str>| {
            if !suppression.suppresses(rule, i + 1)
                && !options
                    .file_suppressed
                    .is_some_and(|set| set.contains(rule))
            {
                let mut finding =
                    Finding::new(rel, rule, severity, i + 1, vec![comment.to_owned()]);
                finding.reason = reason.map(str::to_owned);
                findings.push(finding);
            }
        };
        let unquoted = blank_quoted_spans(comment);
        let (strong_marker, weak) = {
            let units = fill_utf16(&unquoted, &mut utf16_scratch);
            (
                has_strong_marker_units(units),
                weak_marker_hits_units(units),
            )
        };
        if strong_marker {
            add("changelog-marker", Severity::Error, Some("strong-marker"));
        }
        if !class.doc
            && comment.encode_utf16().count() > options.max_length.unwrap_or(120)
            && !has_long_link(comment)
            && !has_why_marker(body)
        {
            add("long-comment", Severity::Error, None);
        }
        if !class.doc {
            if let Some(reason) = step_reason(body) {
                add("vend/step-numbered", Severity::Warning, Some(reason));
            }
        }
        if let Some(reason) = divider_reason(js_trim(comment)) {
            add("vend/section-divider", Severity::Warning, Some(reason));
        }
        if !class.doc {
            if let Some(reason) = markdown_reason(body) {
                add("vend/markdown-in-comment", Severity::Warning, Some(reason));
            }
        }
        if this_opener(body) {
            add("vend/this-function-opener", Severity::Warning, None);
        }
        let todo = todo_word(body);
        let ticket = has_ticket(comment);
        let issue_link = has_issue_link(comment);
        let ticket_scan_needed =
            !class.doc && !todo && !issue_link && options.ticket_pattern.is_some();
        let advisory = ticket_scan_needed && has_advisory(comment);
        let (plan, ticket_hit, citation_hit) = {
            let units = fill_utf16(body, &mut utf16_scratch);
            let ticket_hit = ticket_scan_needed
                && !advisory
                && options
                    .ticket_pattern
                    .is_some_and(|pattern| pattern.find_from_ucs2(units, 0).next().is_some());
            (
                plan_reason_units(units),
                ticket_hit,
                !class.doc && is_citation_units(units),
            )
        };
        if let Some(reason) = plan {
            if !(todo && (ticket || issue_link)) {
                add("vend/ai-plan-narration", Severity::Warning, Some(reason));
            }
        }
        if todo && !ticket && !issue_link {
            add("vend/generic-todo", Severity::Warning, None);
        }
        if ticket_hit {
            add("vend/ticket-ref", Severity::Warning, None);
        }
        if !class.doc && is_cross_file_ref(body) {
            add("vend/cross-file-ref", Severity::Warning, None);
        }
        if citation_hit {
            add("vend/research-citation", Severity::Warning, None);
        }
        if class.comment || class.doc {
            if weak > 0 {
                weak_count += weak;
                if weak_first.is_none() {
                    weak_first = Some(i);
                }
            }
            if class.comment && !class.doc && !profile.prose && !todo {
                let next = (i + 1..lines.len()).find(|j| !js_trim(&lines[*j]).is_empty());
                let prev_ok = i == 0 || (!classes[i - 1].comment && !classes[i - 1].doc);
                if let Some(j) = next {
                    let next_class = classes[j];
                    if prev_ok
                        && !next_class.comment
                        && !next_class.doc
                        && !next_class.literal
                        && is_obvious_comment(body, &lines[j])
                    {
                        obvious.push(i);
                    }
                }
            }
        } else if weak >= 2 {
            add(
                "changelog-marker",
                Severity::Error,
                Some("inline-weak-marker-pair"),
            );
        }
        if !class.doc && add_vocabulary(comment, &mut vocabulary) && first_vocabulary.is_none() {
            first_vocabulary = Some(i);
        }
    }
    flush_weak(
        rel,
        &lines,
        &suppression,
        options,
        &mut weak_count,
        &mut weak_first,
        &mut findings,
    );
    if !obvious.is_empty() && code_lines > 0 && (obvious.len() as f64) / (code_lines as f64) >= 0.02
    {
        let rule = "vend/obvious-comment";
        for i in obvious {
            if !suppression.suppresses(rule, i + 1)
                && !options
                    .file_suppressed
                    .is_some_and(|set| set.contains(rule))
            {
                findings.push(Finding::new(
                    rel,
                    rule,
                    Severity::Warning,
                    i + 1,
                    vec![lines[i].clone()],
                ));
            }
        }
    }
    if vocabulary.len() >= 3 {
        if let Some(i) = first_vocabulary {
            let rule = "vend/ai-vocab-density";
            if !suppression.suppresses(rule, i + 1)
                && !options
                    .file_suppressed
                    .is_some_and(|ids| ids.contains(rule))
            {
                findings.push(Finding::new(
                    rel,
                    rule,
                    Severity::Warning,
                    i + 1,
                    vec![lines[i].clone()],
                ));
            }
        }
    }
    findings
}
