//! Node-compatible prose checks, excluding the optional rhythm analysis.
#[cfg(feature = "node-deflate")]
pub mod node_deflate;
mod patterns;
pub mod rhythm;

use regress::{Match, Range, Regex};
use slop_core::{
    baseline::{js_trim, js_whitespace},
    is_layered_known_rule, Finding, Severity,
};
use std::{collections::HashSet, sync::OnceLock};

struct JsRegex {
    re: Regex,
    unicode: bool,
}

impl JsRegex {
    fn new(source: &str, flags: &str) -> Self {
        Self {
            re: Regex::with_flags(source, flags).expect("invalid prose regex"),
            unicode: flags.contains('u'),
        }
    }

    fn first(&self, units: &[u16]) -> Option<Match> {
        if self.unicode {
            self.re.find_from_utf16(units, 0).next()
        } else {
            self.re.find_from_ucs2(units, 0).next()
        }
    }

    fn ranges(&self, units: &[u16]) -> Vec<Range> {
        let mut out = Vec::new();
        let mut offset = 0usize;
        while offset <= units.len() {
            let found = if self.unicode {
                self.re.find_from_utf16(units, offset).next()
            } else {
                self.re.find_from_ucs2(units, offset).next()
            };
            let Some(m) = found else {
                break;
            };
            let range = m.range;
            if range.end == range.start {
                if range.end >= units.len() {
                    break;
                }
                offset = range.end + 1;
            } else {
                offset = range.end;
            }
            out.push(range);
        }
        out
    }
}

macro_rules! pattern {
    ($name:ident, $data:ident) => {
        fn $name() -> &'static JsRegex {
            static RE: OnceLock<JsRegex> = OnceLock::new();
            RE.get_or_init(|| JsRegex::new(patterns::$data.0, patterns::$data.1))
        }
    };
}
macro_rules! local {
    ($name:ident, $source:literal) => {
        fn $name() -> &'static JsRegex {
            static RE: OnceLock<JsRegex> = OnceLock::new();
            RE.get_or_init(|| JsRegex::new($source, ""))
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
local!(commit_scissors, r"^\s*#\s*-{8,}\s*>8\s*-{8,}");

fn tagged_patterns(data: &[(&str, &str, &str)]) -> Vec<(String, JsRegex)> {
    data.iter()
        .map(|(tag, re, flags)| ((*tag).into(), JsRegex::new(re, flags)))
        .collect()
}
fn chat_artifacts() -> &'static [(String, JsRegex)] {
    static RES: OnceLock<Vec<(String, JsRegex)>> = OnceLock::new();
    RES.get_or_init(|| tagged_patterns(patterns::CHAT_ARTIFACT_PATTERNS))
}
fn density_patterns() -> &'static [(String, JsRegex, u32, u32)] {
    static RES: OnceLock<Vec<(String, JsRegex, u32, u32)>> = OnceLock::new();
    RES.get_or_init(|| {
        patterns::EN_DENSITY_PATTERNS
            .iter()
            .chain(patterns::RU_DENSITY_PATTERNS.iter())
            .map(|(tag, re, flags, threshold, per)| {
                ((*tag).into(), JsRegex::new(re, flags), *threshold, *per)
            })
            .collect()
    })
}
fn lexical_patterns() -> &'static [(String, JsRegex)] {
    static RES: OnceLock<Vec<(String, JsRegex)>> = OnceLock::new();
    RES.get_or_init(|| tagged_patterns(patterns::EN_LEXICAL_DENSITY_PATTERNS))
}
fn noun_chain_suffix() -> &'static JsRegex {
    static RE: OnceLock<JsRegex> = OnceLock::new();
    RE.get_or_init(|| {
        JsRegex::new(
            patterns::RU_NOUN_CHAIN_SUFFIX_RE.0,
            patterns::RU_NOUN_CHAIN_SUFFIX_RE.1,
        )
    })
}
fn word_tokens() -> &'static JsRegex {
    static RE: OnceLock<JsRegex> = OnceLock::new();
    RE.get_or_init(|| JsRegex::new(patterns::WORD_TOKEN_RE.0, patterns::WORD_TOKEN_RE.1))
}
fn ai_fingerprints() -> &'static [(String, JsRegex)] {
    static RES: OnceLock<Vec<(String, JsRegex)>> = OnceLock::new();
    RES.get_or_init(|| tagged_patterns(patterns::AI_FINGERPRINT_PATTERNS))
}
fn rhetoric() -> &'static [(String, JsRegex)] {
    static RES: OnceLock<Vec<(String, JsRegex)>> = OnceLock::new();
    RES.get_or_init(|| {
        patterns::EN_RHETORIC_PATTERNS
            .iter()
            .chain(patterns::RU_RHETORIC_PATTERNS.iter())
            .map(|(tag, re, flags)| ((*tag).into(), JsRegex::new(re, flags)))
            .collect()
    })
}
fn matches(re: &JsRegex, text: &str) -> bool {
    re.first(&text.encode_utf16().collect::<Vec<_>>()).is_some()
}
fn count_matches(re: &JsRegex, text: &str) -> usize {
    re.ranges(&text.encode_utf16().collect::<Vec<_>>()).len()
}
fn matched(re: &JsRegex, text: &str) -> Option<String> {
    let units: Vec<_> = text.encode_utf16().collect();
    let m = re.first(&units)?;
    Some(String::from_utf16_lossy(&units[m.range]))
}
fn replace_matches(re: &JsRegex, text: &str) -> String {
    let units: Vec<_> = text.encode_utf16().collect();
    let mut out = Vec::new();
    let mut offset = 0;
    for range in re.ranges(&units) {
        out.extend_from_slice(&units[offset..range.start]);
        out.push(b' ' as u16);
        offset = range.end;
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
#[derive(Clone, Copy, PartialEq, Eq)]
enum AllowKind {
    Alias,
    Line,
    Next,
    File,
}

fn parse_allow(line: &str) -> Option<(HashSet<String>, AllowKind)> {
    let units: Vec<_> = line.encode_utf16().collect();
    let m = allow().first(&units)?;
    let body = m
        .captures
        .into_iter()
        .flatten()
        .next()
        .map(|r| String::from_utf16_lossy(&units[r]))
        .unwrap_or_default();
    let lower = line.to_lowercase();
    let kind = if lower.contains("stop-ai-slop-ignore-next-line") {
        AllowKind::Next
    } else if lower.contains("stop-ai-slop-ignore-line") {
        AllowKind::Line
    } else if lower.contains("stop-ai-slop-ignore-file") {
        AllowKind::File
    } else {
        AllowKind::Alias
    };
    let body = js_trim(&body).split("--").next().unwrap_or_default();
    let body = js_trim(body);
    if body.is_empty() {
        return None;
    }
    let mut ids = HashSet::new();
    let mut unknown = 0usize;
    for token in body
        .split(|ch| js_whitespace(ch) || ch == ',')
        .filter(|v| !v.is_empty())
    {
        let rule_id = token
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            && token.chars().all(|c| {
                c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '/' | '-')
            });
        if token == "*" || (rule_id && is_layered_known_rule(token)) {
            ids.insert(token.to_owned());
        } else {
            unknown += 1;
        }
    }
    if unknown > 0 || ids.is_empty() || ids.len() > 3 {
        return None;
    }
    Some((ids, kind))
}
fn allowed(lines: &[&str], i: usize, rule: &str, file: &HashSet<String>) -> bool {
    let includes = |set: &HashSet<String>| set.contains("*") || set.contains(rule);
    if includes(file) {
        return true;
    }
    if parse_allow(lines[i]).is_some_and(|(set, kind)| {
        matches!(kind, AllowKind::Line | AllowKind::Alias) && includes(&set)
    }) {
        return true;
    }
    i > 0
        && parse_allow(lines[i - 1]).is_some_and(|(set, kind)| {
            matches!(kind, AllowKind::Next | AllowKind::Alias) && includes(&set)
        })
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
        findings,
        rel,
        lines,
        file,
        rule,
        idx,
        reason,
        Severity::Warning,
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
                    .ranges(&masked.encode_utf16().collect::<Vec<_>>())
                    .len()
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

fn add_signal(signals: &mut Vec<String>, tag: &str) {
    if !signals.iter().any(|seen| seen == tag) {
        signals.push(tag.to_owned());
    }
}
fn tokens(text: &str) -> Vec<String> {
    let units: Vec<_> = text.encode_utf16().collect();
    word_tokens()
        .ranges(&units)
        .into_iter()
        .map(|range| String::from_utf16_lossy(&units[range]))
        .collect()
}
fn split_sentences(text: &str) -> Vec<&str> {
    let chars: Vec<_> = text.char_indices().collect();
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut i = 0usize;
    while i < chars.len() {
        if !matches!(chars[i].1, '.' | '!' | '?') {
            i += 1;
            continue;
        }
        let mut j = i;
        while j < chars.len() && matches!(chars[j].1, '.' | '!' | '?') {
            j += 1;
        }
        let mut k = j;
        while k < chars.len() && chars[k].1.is_whitespace() {
            k += 1;
        }
        if k > j || j == chars.len() {
            out.push(&text[start..chars[i].0]);
            start = if k < chars.len() {
                chars[k].0
            } else {
                text.len()
            };
            i = k;
        } else {
            i = j;
        }
    }
    out.push(&text[start..]);
    out
}
fn best_noun_chain(tokens: &[String]) -> (usize, usize) {
    let suffix = noun_chain_suffix();
    let mut best = 0usize;
    let mut best_start = 0usize;
    let mut t = 0usize;
    while t < tokens.len() {
        let mut len = 0usize;
        while t + len < tokens.len() && matches(suffix, &tokens[t + len].to_lowercase()) {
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
    (best, best_start)
}
struct LexicalDensity {
    fired: bool,
    distinct: usize,
    word_count: usize,
    hits: Vec<String>,
}
fn lexical_density(masked_lines: &[String]) -> LexicalDensity {
    let doc = masked_lines.join("\n");
    let word_count = tokens(&doc).len();
    let mut hits = Vec::new();
    for (tag, re) in lexical_patterns() {
        if matches(re, &doc) {
            hits.push(tag.clone());
        }
    }
    let distinct = hits.len();
    let fired = word_count >= patterns::DENSITY_MIN_WORDS
        && distinct >= patterns::LEXICAL_DENSITY_MIN_DISTINCT
        && distinct * patterns::LEXICAL_DENSITY_PER
            >= patterns::LEXICAL_DENSITY_THRESHOLD * word_count;
    LexicalDensity {
        fired,
        distinct,
        word_count,
        hits,
    }
}
struct AggregateScore {
    score: f64,
    construct_count: usize,
    uniformity_count: usize,
    parts: Vec<String>,
}
fn aggregate_score(masked_lines: &[String]) -> AggregateScore {
    let doc = masked_lines.join("\n");
    let mut signals = Vec::new();
    for (tag, re) in rhetoric() {
        if masked_lines.iter().any(|line| matches(re, line)) {
            add_signal(&mut signals, tag);
        }
    }
    for (tag, re, _, _) in density_patterns() {
        if count_matches(re, &doc) > 0 {
            add_signal(&mut signals, tag);
        }
    }
    if lexical_density(masked_lines).fired {
        add_signal(&mut signals, "en-lexical-density");
    }
    if count_matches(hype(), &doc) >= 2 {
        add_signal(&mut signals, "hype-density");
    }
    if masked_lines
        .iter()
        .any(|line| best_noun_chain(&tokens(line)).0 >= patterns::RU_NOUN_CHAIN_MIN_RUN)
    {
        add_signal(&mut signals, "ru-noun-chain");
    }

    let construct_score: f64 = (1..=signals.len()).map(|i| 1.0 / (i as f64).sqrt()).sum();
    let mut uniformity = Vec::new();
    let words = tokens(&doc);
    let sentence_lengths: Vec<_> = split_sentences(&doc)
        .into_iter()
        .map(|sentence| tokens(sentence).len())
        .filter(|len| *len >= 4)
        .collect();
    if sentence_lengths.len() >= 8 {
        let mean = sentence_lengths.iter().sum::<usize>() as f64 / sentence_lengths.len() as f64;
        let variance = sentence_lengths
            .iter()
            .map(|len| (*len as f64 - mean).powi(2))
            .sum::<f64>()
            / sentence_lengths.len() as f64;
        let cv = if mean > 0.0 {
            variance.sqrt() / mean
        } else {
            1.0
        };
        if cv < patterns::AGGREGATE_CV_MAX {
            uniformity.push("cv".to_owned());
        }
    }
    let lower: Vec<_> = words.iter().map(|word| word.to_lowercase()).collect();
    let win = 50usize;
    if lower.len() >= win * 2 {
        let windows = lower.len() - win + 1;
        let sum_ttr: f64 = (0..windows)
            .map(|i| lower[i..i + win].iter().collect::<HashSet<_>>().len() as f64 / win as f64)
            .sum();
        if sum_ttr / (windows as f64) < patterns::AGGREGATE_MATTR_MAX {
            uniformity.push("mattr".to_owned());
        }
    }

    let mut parts = signals.clone();
    parts.extend(uniformity.iter().cloned());
    AggregateScore {
        score: construct_score + uniformity.len() as f64 * patterns::AGGREGATE_UNIFORMITY_WEIGHT,
        construct_count: signals.len(),
        uniformity_count: uniformity.len(),
        parts,
    }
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
            if let Some((tokens, _)) = parse_allow(line) {
                file.extend(tokens);
            }
        }
    }
    let mut findings = Vec::new();
    let mut fence = None;
    let mut frontmatter = js_trim(lines[0]) == "---";
    let mut bullets = Vec::new();
    let mut prose_entries: Vec<(usize, String)> = Vec::new();
    let scissors = if opts.commit_message {
        lines
            .iter()
            .position(|line| matches(commit_scissors(), line))
    } else {
        None
    };
    let commit_artifact_line = |i: usize, line: &str| {
        !opts.commit_message
            || (scissors.map_or(true, |cut| i < cut) && !js_trim(line).starts_with('#'))
    };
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
        if !commit_artifact_line(i, raw) {
            flush_bullets(&mut bullets, &mut findings, &rel, &lines, &file);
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
            'urlscan: for range in ai_url().ranges(&units) {
                let url = String::from_utf16_lossy(&units[range.clone()]);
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
    let artifact_entries: Vec<_> = lines
        .iter()
        .enumerate()
        .filter(|(i, line)| commit_artifact_line(*i, line))
        .collect();
    let artifact_text = artifact_entries
        .iter()
        .map(|(_, line)| **line)
        .collect::<Vec<_>>()
        .join("\n");
    if (opts.pr_body || opts.commit_message)
        && matches(pr_unverified(), &artifact_text)
        && !matches(pr_evidence(), &artifact_text)
    {
        let idx = artifact_entries
            .iter()
            .find(|(_, line)| matches(pr_unverified(), line))
            .map(|(i, _)| *i)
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
        let masked_lines: Vec<_> = prose_entries
            .iter()
            .map(|(_, masked)| masked.clone())
            .collect();
        let doc = masked_lines.join("\n");
        let doc_units: Vec<_> = doc.encode_utf16().collect();
        let word_count = word_tokens().ranges(&doc_units).len();
        if word_count >= patterns::DENSITY_MIN_WORDS {
            for (tag, re, threshold, per) in density_patterns() {
                let count = re.ranges(&doc_units).len();
                if count < patterns::DENSITY_MIN_COUNT
                    || (count as u64) * (*per as u64) < (*threshold as u64) * (word_count as u64)
                {
                    continue;
                }
                if let Some((idx, _)) = prose_entries.iter().find(|(_, m)| matches(re, m)) {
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
        let lexical = lexical_density(&masked_lines);
        if lexical.fired {
            let mut first = None;
            'lexical_lines: for (idx, masked) in &prose_entries {
                for (tag, re) in lexical_patterns() {
                    if lexical.hits.iter().any(|hit| hit == tag) && matches(re, masked) {
                        first = Some(*idx);
                        break 'lexical_lines;
                    }
                }
            }
            if let Some(idx) = first {
                let terms = lexical
                    .hits
                    .iter()
                    .take(8)
                    .map(|tag| tag.strip_prefix("en-lex:").unwrap_or(tag))
                    .collect::<Vec<_>>()
                    .join(",");
                push(
                    &mut findings,
                    &rel,
                    &lines,
                    &file,
                    "prose/ai-density",
                    idx,
                    format!(
                        "en-lexical-density: {} distinct terms in {} words (>= {} per {}): {}",
                        lexical.distinct,
                        lexical.word_count,
                        patterns::LEXICAL_DENSITY_THRESHOLD,
                        patterns::LEXICAL_DENSITY_PER,
                        terms
                    ),
                );
            }
        }
        for (idx, masked) in &prose_entries {
            let line_tokens = tokens(masked);
            let (best, best_start) = best_noun_chain(&line_tokens);
            if best >= patterns::RU_NOUN_CHAIN_MIN_RUN {
                let chain = line_tokens[best_start..best_start + best].join(" ");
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
        let aggregate = aggregate_score(&masked_lines);
        if aggregate.construct_count >= 1 && aggregate.score >= patterns::AGGREGATE_SCORE_THRESHOLD
        {
            push(
                &mut findings,
                &rel,
                &lines,
                &file,
                "prose/ai-aggregate",
                prose_entries[0].0,
                format!(
                    "aggregate score {:.2} >= {:.2} ({} constructs, {} uniformity): {}",
                    aggregate.score,
                    patterns::AGGREGATE_SCORE_THRESHOLD,
                    aggregate.construct_count,
                    aggregate.uniformity_count,
                    aggregate.parts.join(",")
                ),
            );
        }
    }
    findings
}
