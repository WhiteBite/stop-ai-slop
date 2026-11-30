//! Consecutive comment runs and file-summary header checks.

use crate::{
    baseline::{js_trim, js_whitespace},
    profiles::Profile,
    slop_classify::SlopLineClass,
    suppression::{is_directive, strip_marker, LineClass, Suppressions},
    why::has_why_marker,
    Finding, Severity,
};
use std::collections::HashSet;

fn is_userscript(lines: &[String]) -> bool {
    let tag = |line: &str, expected| {
        js_trim(line)
            .strip_prefix("//")
            .is_some_and(|s| js_trim(s) == expected)
    };
    lines.len() >= 2
        && tag(&lines[0], "==UserScript==")
        && tag(&lines[lines.len() - 1], "==/UserScript==")
}

fn is_license(lines: &[String]) -> bool {
    lines.iter().any(|l| l.contains("SPDX-License-Identifier"))
        || lines.iter().take(3).any(|line| {
            let text = js_trim(line);
            if !["//", "/*", "*", "(*", "<!--", "#", ";", "--"]
                .iter()
                .any(|p| text.starts_with(p))
            {
                return false;
            }
            let body = strip_marker(text)
                .trim_start_matches(js_whitespace)
                .to_lowercase();
            [
                "copyright",
                "license",
                "licensed",
                "spdx",
                "all rights reserved",
                "permission is hereby granted",
                "public domain",
                "mit license",
            ]
            .iter()
            .any(|p| body.starts_with(p))
        })
}

fn declaration_name(line: &str) -> Option<&str> {
    let line = line.trim_start_matches(js_whitespace);
    let mut tail = ["func", "type", "const", "var"].iter().find_map(|word| {
        let t = line.strip_prefix(word)?;
        t.chars()
            .next()
            .is_some_and(js_whitespace)
            .then_some(t.trim_start_matches(js_whitespace))
    })?;
    if line.starts_with("func") && tail.starts_with('(') {
        let end = tail.find(')')?;
        tail = tail[end + 1..].trim_start_matches(js_whitespace);
    }
    let len = tail
        .bytes()
        .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_')
        .count();
    if len == 0 {
        None
    } else {
        Some(&tail[..len])
    }
}

fn go_doc(lines: &[String], next: Option<&String>, profile: &Profile) -> bool {
    if !profile.go_doc || !lines.iter().all(|line| js_trim(line).starts_with("//")) {
        return false;
    }
    let name = next.and_then(|line| declaration_name(line));
    let head = strip_marker(js_trim(&lines[0]))
        .split(js_whitespace)
        .next()
        .unwrap_or("");
    name == Some(head)
}

fn wrapped_why(lines: &[String], max_len: usize) -> bool {
    if lines.len() != 2 {
        return false;
    }
    let text = lines
        .iter()
        .map(|line| strip_marker(js_trim(line)))
        .collect::<Vec<_>>()
        .join(" ");
    text.encode_utf16().count() <= max_len.saturating_mul(2) && has_why_marker(&text)
}

pub struct RunOptions<'a> {
    pub diff_mode: bool,
    pub file_suppressed: Option<&'a HashSet<String>>,
    pub max_length: usize,
}

pub fn check_runs(
    rel: &str,
    lines: &[String],
    classes: &[SlopLineClass],
    profile: &Profile,
    suppression: &Suppressions,
    options: &RunOptions<'_>,
) -> (Vec<Finding>, HashSet<usize>) {
    assert_eq!(lines.len(), classes.len());
    let mut findings = Vec::new();
    let mut userscript = HashSet::new();
    let mut start = None;
    for i in 0..=lines.len() {
        let in_run =
            i < lines.len() && classes[i].comment && !(i == 0 && lines[0].starts_with("#!"));
        if in_run && start.is_none() {
            start = Some(i);
        }
        if !in_run {
            if let Some(first) = start.take() {
                let run = &lines[first..i];
                let script = is_userscript(run);
                if script {
                    userscript.extend(first..i);
                }
                let suppress = suppression.suppresses("multi-line-comment", first + 1)
                    || options
                        .file_suppressed
                        .is_some_and(|s| s.contains("multi-line-comment"));
                if run.len() >= 2
                    && !profile.no_multi_line
                    && !is_license(run)
                    && !script
                    && !go_doc(run, lines.get(i), profile)
                    && !wrapped_why(run, options.max_length)
                    && !run.iter().all(|l| js_trim(l).starts_with('*'))
                    && !suppress
                {
                    findings.push(Finding::new(
                        rel,
                        "multi-line-comment",
                        Severity::Error,
                        first + 1,
                        run.to_vec(),
                    ));
                }
            }
        }
    }
    let mut end = 0;
    while end < lines.len() {
        let class = classes[end];
        if !class.comment
            || is_directive(
                &lines[end],
                LineClass {
                    doc: class.doc,
                    literal: class.literal,
                },
                profile,
            )
            || (end == 0 && lines[0].starts_with("#!"))
        {
            break;
        }
        end += 1;
    }
    let header = &lines[..end];
    let suppress = suppression.suppresses("vend/file-summary-header", 1)
        || options
            .file_suppressed
            .is_some_and(|s| s.contains("vend/file-summary-header"));
    if !options.diff_mode
        && end >= 2
        && !profile.no_summary_header
        && !is_license(header)
        && !is_userscript(header)
        && !go_doc(header, lines.get(end), profile)
        && !suppress
    {
        findings.push(Finding::new(
            rel,
            "vend/file-summary-header",
            Severity::Warning,
            1,
            header.to_vec(),
        ));
    }
    (findings, userscript)
}
