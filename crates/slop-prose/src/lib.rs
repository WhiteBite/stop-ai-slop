//! Node-compatible prose checks, excluding the optional rhythm analysis.
#[cfg(feature = "node-deflate")]
pub mod node_deflate;
mod patterns;
pub mod rhythm;

use regress::Regex;
use slop_core::{
    baseline::{js_trim, js_whitespace},
    Finding, Severity,
};
use std::{collections::HashSet, sync::OnceLock};

macro_rules! pattern {
    ($name:ident, $data:ident) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| {
                Regex::with_flags(patterns::$data.0, patterns::$data.1)
                    .expect("invalid generated regex")
            })
        }
    };
}
macro_rules! local {
    ($name:ident, $source:literal) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| Regex::new($source).expect("invalid prose regex"))
        }
    };
}
pattern!(extension, PROSE_EXT_RE);
pattern!(changelog, CHANGELOG_FILE_RE);
pattern!(allow, ALLOW_PROSE_RE);
pattern!(diff_anchored, DIFF_ANCHORED_RE);
pattern!(hype, HYPE_WORDS_RE);
pattern!(pr_template, PR_TEMPLATE_RE);
pattern!(pr_filler, PR_FILLER_RE);
pattern!(pr_unverified, PR_UNVERIFIED_PASS_RE);
pattern!(pr_evidence, PR_CMD_EVIDENCE_RE);
pattern!(ai_url, AI_URL_RE);
pattern!(ai_utm, AI_UTM_RE);
pattern!(md_image_residue, MD_IMAGE_RESIDUE_RE);
pattern!(md_link_residue, MD_LINK_RESIDUE_RE);
pattern!(plain_residue_file, PLAIN_RESIDUE_FILE_RE);
pattern!(rst_file, RST_FILE_RE);
local!(inline_code, r"`[^`]*`");
local!(inline_code_nonempty, r"`[^`]+`");
local!(url, r"https?://\S+");
local!(html_comment, r"<!--[\s\S]*?-->");
local!(guillemet, r"«[^»]{1,120}»");
local!(quotes, r#""[^"\n]{1,120}""#);
local!(bold_bullet, r"^\s*[-*]\s+\*\*[^*]+\*\*\s*[:—-]");

fn tagged_patterns(data: &[(&str, &str, &str)]) -> Vec<(String, Regex)> {
    data.iter()
        .map(|(tag, re, flags)| {
            (
                (*tag).into(),
                Regex::with_flags(re, *flags).expect("invalid generated regex"),
            )
        })
        .collect()
}
fn chat_artifacts() -> &'static [(String, Regex)] {
    static RES: OnceLock<Vec<(String, Regex)>> = OnceLock::new();
    RES.get_or_init(|| tagged_patterns(patterns::CHAT_ARTIFACT_PATTERNS))
}
fn density_patterns() -> &'static [(String, Regex, u32, u32)] {
    static RES: OnceLock<Vec<(String, Regex, u32, u32)>> = OnceLock::new();
    RES.get_or_init(|| {
        patterns::EN_DENSITY_PATTERNS
            .iter()
            .chain(patterns::RU_DENSITY_PATTERNS.iter())
            .map(|(tag, re, flags, threshold, per)| {
                (
                    (*tag).into(),
                    Regex::with_flags(re, *flags).expect("invalid generated regex"),
                    *threshold,
                    *per,
                )
            })
            .collect()
    })
}
fn noun_chain_suffix() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::with_flags(
            patterns::RU_NOUN_CHAIN_SUFFIX_RE.0,
            patterns::RU_NOUN_CHAIN_SUFFIX_RE.1,
        )
        .expect("invalid generated regex")
    })
}
fn word_tokens() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::with_flags(patterns::WORD_TOKEN_RE.0, patterns::WORD_TOKEN_RE.1)
            .expect("invalid generated regex")
    })
}
fn ai_fingerprints() -> &'static [(String, Regex)] {
    static RES: OnceLock<Vec<(String, Regex)>> = OnceLock::new();
    RES.get_or_init(|| tagged_patterns(patterns::AI_FINGERPRINT_PATTERNS))
}
fn rhetoric() -> &'static [(String, Regex)] {
    static RES: OnceLock<Vec<(String, Regex)>> = OnceLock::new();
    RES.get_or_init(|| {
        patterns::EN_RHETORIC_PATTERNS
            .iter()
            .chain(patterns::RU_RHETORIC_PATTERNS.iter())
            .map(|(tag, re, flags)| {
                (
                    (*tag).into(),
                    Regex::with_flags(re, *flags).expect("invalid generated regex"),
                )
            })
            .collect()
    })
}
fn matches(re: &Regex, text: &str) -> bool {
    re.find_from_ucs2(&text.encode_utf16().collect::<Vec<_>>(), 0)
        .next()
        .is_some()
}
fn matched(re: &Regex, text: &str) -> Option<String> {
    let units: Vec<_> = text.encode_utf16().collect();
    let m = re.find_from_ucs2(&units, 0).next()?;
    Some(String::from_utf16_lossy(&units[m.range]))
}
fn replace_matches(re: &Regex, text: &str) -> String {
    let units: Vec<_> = text.encode_utf16().collect();
    let mut out = Vec::new();
    let mut offset = 0;
    for m in re.find_from_ucs2(&units, 0) {
        out.extend_from_slice(&units[offset..m.range.start]);
        out.push(b' ' as u16);
        offset = m.range.end;
    }
    out.extend_from_slice(&units[offset..]);
    String::from_utf16_lossy(&out)
}
fn mask(line: &str, protect_terms: &[String]) -> String {
    let mut out = line.to_owned();
    for re in [inline_code(), url(), html_comment(), guillemet(), quotes()] {
        out = replace_matches(re, &out);
    }
    for term in protect_terms {
        if !term.is_empty() {
            out = out.replace(term, " ");
        }
    }
    out
}
fn parse_allow(line: &str) -> Option<HashSet<String>> {
    let units: Vec<_> = line.encode_utf16().collect();
    let m = allow().find_from_ucs2(&units, 0).next()?;
    let body = m
        .captures
        .into_iter()
        .flatten()
        .next()
        .map(|r| String::from_utf16_lossy(&units[r]))
        .unwrap_or_default();
    let body = js_trim(&body);
    if body.is_empty() {
        return Some(HashSet::from(["*".to_owned()]));
    }
    Some(
        body.split(|ch| js_whitespace(ch) || ch == ',')
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .collect(),
    )
}
fn allowed(lines: &[&str], i: usize, rule: &str, file: &HashSet<String>) -> bool {
    let includes = |set: &HashSet<String>| set.contains("*") || set.contains(rule);
    includes(file)
        || parse_allow(lines[i]).is_some_and(|set| includes(&set))
        || (i > 0 && parse_allow(lines[i - 1]).is_some_and(|set| includes(&set)))
}
fn push(
    findings: &mut Vec<Finding>,
    rel: &str,
    lines: &[&str],
    file: &HashSet<String>,
    rule: &str,
    idx: usize,
    reason: String,
) {
    push_severity(
        findings, rel, lines, file, rule, idx, reason, Severity::Warning,
    )
}
#[allow(clippy::too_many_arguments)]
fn push_severity(
    findings: &mut Vec<Finding>,
    rel: &str,
    lines: &[&str],
    file: &HashSet<String>,
    rule: &str,
    idx: usize,
    reason: String,
    severity: Severity,
) {
    if !allowed(lines, idx, rule, file) {
        findings.push(
            Finding::new(rel, rule, severity, idx + 1, vec![lines[idx].to_owned()])
                .with_reason(reason),
        );
    }
}
fn flush_bullets(
    run: &mut Vec<(usize, String)>,
    findings: &mut Vec<Finding>,
    rel: &str,
    lines: &[&str],
    file: &HashSet<String>,
) {
    if run.len() >= 4 {
        let inline = run
            .iter()
            .any(|(i, _)| matches(inline_code_nonempty(), lines[*i]));
        let count: usize = run
            .iter()
            .map(|(_, masked)| {
                hype()
                    .find_from_ucs2(&masked.encode_utf16().collect::<Vec<_>>(), 0)
                    .count()
            })
            .sum();
        if !inline && count >= 2 {
            push(
                findings,
                rel,
                lines,
                file,
                "prose/ai-rhetoric",
                run[0].0,
                format!("{} consecutive AI hype bold-leadin bullets", run.len()),
            );
        }
    }
    run.clear();
}

#[derive(Default)]
pub struct Options<'a> {
    pub protect_terms: &'a [String],
    pub pr_body: bool,
    pub commit_message: bool,
}

pub fn is_prose_file(rel: &str) -> bool {
    matches(extension(), &rel.replace('\\', "/"))
}

/// Scans text without rhythm heuristics; callers must reject rhythm rather than omit it silently.
pub fn check_prose_text(rel: &str, text: &str, opts: &Options<'_>) -> Vec<Finding> {
    let rel = rel.replace('\\', "/");
    let normalized = text.replace("\r\n", "\n");
    let lines: Vec<_> = normalized.split('\n').collect();
    let basename = rel.rsplit('/').next().unwrap_or(&rel);
    let is_changelog = matches(changelog(), &rel)
        || basename
            .get(..9)
            .is_some_and(|s| s.eq_ignore_ascii_case("changelog"));
    let mut file = HashSet::new();
    for line in lines.iter().take(10) {
        if line
            .to_ascii_lowercase()
            .contains("stop-ai-slop-ignore-file")
        {
            if let Some(tokens) = parse_allow(line) {
                file.extend(tokens);
            }
        }
    }
    let mut findings = Vec::new();
    let mut fence = None;
    let mut frontmatter = js_trim(lines[0]) == "---";
    let mut bullets = Vec::new();
    let mut prose_entries: Vec<(usize, String)> = Vec::new();
    for (i, raw) in lines.iter().enumerate() {
        let trimmed = js_trim(raw);
        if frontmatter {
            if i > 0 && trimmed == "---" {
                frontmatter = false;
            }
            continue;
        }
        let fence_char = if trimmed.starts_with("```") {
            Some('`')
        } else if trimmed.starts_with("~~~") {
            Some('~')
        } else {
            None
        };
        if let Some(ch) = fence_char {
            flush_bullets(&mut bullets, &mut findings, &rel, &lines, &file);
            if fence.is_none() {
                fence = Some(ch);
            } else if fence == Some(ch) {
                fence = None;
            }
            continue;
        }
        if fence.is_some() {
            continue;
        }
        let masked = mask(raw, opts.protect_terms);
        if !trimmed.starts_with('#') && !trimmed.starts_with('|') {
            prose_entries.push((i, masked.clone()));
        }
        if matches(bold_bullet(), raw) {
            bullets.push((i, masked.clone()));
        } else {
            flush_bullets(&mut bullets, &mut findings, &rel, &lines, &file);
        }
        if !is_changelog {
            if let Some(hit) = matched(diff_anchored(), &masked) {
                push(
                    &mut findings,
                    &rel,
                    &lines,
                    &file,
                    "prose/diff-anchored-doc",
                    i,
                    hit,
                );
            }
        }
        for (tag, re) in rhetoric() {
            if let Some(hit) = matched(re, &masked) {
                let snippet = String::from_utf16_lossy(
                    &js_trim(&hit).encode_utf16().take(60).collect::<Vec<_>>(),
                );
                push(
                    &mut findings,
                    &rel,
                    &lines,
                    &file,
                    "prose/ai-rhetoric",
                    i,
                    format!("{tag}: {snippet}"),
                );
                break;
            }
        }
        for (tag, re) in chat_artifacts() {
            if let Some(hit) = matched(re, &masked) {
                let snippet = String::from_utf16_lossy(
                    &js_trim(&hit).encode_utf16().take(60).collect::<Vec<_>>(),
                );
                push_severity(
                    &mut findings,
                    &rel,
                    &lines,
                    &file,
                    "prose/chat-artifact",
                    i,
                    format!("{tag}: {snippet}"),
                    Severity::Error,
                );
                break;
            }
        }
        for (tag, re) in ai_fingerprints() {
            if let Some(hit) = matched(re, &masked) {
                let snippet = String::from_utf16_lossy(
                    &js_trim(&hit).encode_utf16().take(60).collect::<Vec<_>>(),
                );
                push_severity(
                    &mut findings,
                    &rel,
                    &lines,
                    &file,
                    "prose/ai-fingerprint",
                    i,
                    format!("{tag}: {snippet}"),
                    Severity::Error,
                );
                break;
            }
        }
        {
            let units: Vec<_> = raw.encode_utf16().collect();
            'urlscan: for m in ai_url().find_from_ucs2(&units, 0) {
                let url = String::from_utf16_lossy(&units[m.range.clone()]);
                if let Some(hit) = matched(ai_utm(), &url) {
                    push_severity(
                        &mut findings,
                        &rel,
                        &lines,
                        &file,
                        "prose/ai-fingerprint",
                        i,
                        format!("ai-referrer-url: {hit}"),
                        Severity::Error,
                    );
                    break 'urlscan;
                }
            }
        }
        if matches(plain_residue_file(), &rel) {
            if matches(md_image_residue(), raw) {
                push_severity(
                    &mut findings,
                    &rel,
                    &lines,
                    &file,
                    "prose/ai-fingerprint",
                    i,
                    "markdown image residue in plain-text file".into(),
                    Severity::Error,
                );
            } else if matches(rst_file(), &rel) && matches(md_link_residue(), raw) {
                push_severity(
                    &mut findings,
                    &rel,
                    &lines,
                    &file,
                    "prose/ai-fingerprint",
                    i,
                    "markdown link residue in reStructuredText file".into(),
                    Severity::Error,
                );
            }
        }
        if opts.pr_body || opts.commit_message {
            if matches(pr_template(), raw) {
                push(
                    &mut findings,
                    &rel,
                    &lines,
                    &file,
                    "prose/pr-slop",
                    i,
                    "unfilled PR template placeholder".into(),
                );
            } else if let Some(hit) = matched(pr_filler(), &masked) {
                push(
                    &mut findings,
                    &rel,
                    &lines,
                    &file,
                    "prose/pr-slop",
                    i,
                    format!("generic PR filler: {hit}"),
                );
            }
        }
    }
    flush_bullets(&mut bullets, &mut findings, &rel, &lines, &file);
    if (opts.pr_body || opts.commit_message)
        && matches(pr_unverified(), text)
        && !matches(pr_evidence(), text)
    {
        let idx = lines
            .iter()
            .position(|line| matches(pr_unverified(), line))
            .unwrap_or(0);
        push(
            &mut findings,
            &rel,
            &lines,
            &file,
            "prose/pr-slop",
            idx,
            "unverified 'All tests pass' claim without test command or output".into(),
        );
    }
    if !prose_entries.is_empty() {
        let doc = prose_entries
            .iter()
            .map(|(_, m)| m.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let doc_units: Vec<_> = doc.encode_utf16().collect();
        let word_count = word_tokens().find_from_ucs2(&doc_units, 0).count();
        if word_count >= patterns::DENSITY_MIN_WORDS {
            for (tag, re, threshold, per) in density_patterns() {
                let count = re.find_from_ucs2(&doc_units, 0).count();
                if count < patterns::DENSITY_MIN_COUNT
                    || (count as u64) * (*per as u64) < (*threshold as u64) * (word_count as u64)
                {
                    continue;
                }
                if let Some((idx, _)) = prose_entries
                    .iter()
                    .find(|(_, m)| matches(re, m))
                {
                    push(
                        &mut findings,
                        &rel,
                        &lines,
                        &file,
                        "prose/ai-density",
                        *idx,
                        format!(
                            "{tag}: {count} occurrences in {word_count} words (>= {threshold} per {per})"
                        ),
                    );
                }
            }
        }
        let suffix = noun_chain_suffix();
        for (idx, masked) in &prose_entries {
            let units: Vec<_> = masked.encode_utf16().collect();
            let tokens: Vec<String> = word_tokens()
                .find_from_ucs2(&units, 0)
                .map(|m| String::from_utf16_lossy(&units[m.range]))
                .collect();
            let mut best = 0usize;
            let mut best_start = 0usize;
            let mut t = 0usize;
            while t < tokens.len() {
                let mut len = 0usize;
                while t + len < tokens.len()
                    && matches(suffix, &tokens[t + len].to_lowercase())
                {
                    len += 1;
                }
                if len > best {
                    best = len;
                    best_start = t;
                }
                if len > 0 {
                    t += len;
                } else {
                    t += 1;
                }
            }
            if best >= patterns::RU_NOUN_CHAIN_MIN_RUN {
                let chain = tokens[best_start..best_start + best].join(" ");
                let chain_units: Vec<_> = chain.encode_utf16().take(80).collect();
                let snippet = String::from_utf16_lossy(&chain_units);
                push(
                    &mut findings,
                    &rel,
                    &lines,
                    &file,
                    "prose/noun-chain",
                    *idx,
                    format!("ru-noun-chain: {best} chained verbal nouns: {snippet}"),
                );
            }
        }
    }
    findings
}
