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

    fn all(&self, units: &[u16]) -> Vec<Match> {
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
            let end = m.range.end;
            let empty = m.range.end == m.range.start;
            out.push(m);
            if empty {
                if end >= units.len() {
                    break;
                }
                offset = end + 1;
            } else {
                offset = end;
            }
        }
        out
    }

    fn ranges(&self, units: &[u16]) -> Vec<Range> {
        self.all(units).into_iter().map(|m| m.range).collect()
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
pattern!(ru_typography_quote_span, RU_TYPOGRAPHY_QUOTE_SPAN_RE);
pattern!(ru_typography_dash, RU_TYPOGRAPHY_DASH_RE);
pattern!(ru_typography_decimal, RU_TYPOGRAPHY_DECIMAL_RE);
pattern!(ru_typography_decimal_unit, RU_TYPOGRAPHY_DECIMAL_UNIT_RE);
pattern!(ru_typography_unit_token, RU_TYPOGRAPHY_UNIT_TOKEN_RE);
local!(inline_code, r"`[^`]*`");
local!(inline_code_nonempty, r"`[^`]+`");
local!(url, r"https?://\S+");
local!(html_comment, r"<!--[\s\S]*?-->");
local!(guillemet, r"«[^»]{1,120}»");
local!(quotes, r#""[^"\n]{1,120}""#);
local!(bold_bullet, r"^\s*[-*]\s+\*\*[^*]+\*\*\s*[:—-]");
local!(commit_scissors, r"^\s*#\s*-{8,}\s*>8\s*-{8,}");
local!(shape_image, r"!\[[^\]\n]*\]\([^)\n]*\)");
local!(shape_link, r"\[([^\]\n]+)\]\([^)\n]*\)");
local!(
    shape_leading_bullet,
    r"^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?"
);
local!(shape_heading_prefix, r"^\s*#{1,6}\s+");
local!(shape_quote_prefix, r"^\s*>\s?");
local!(shape_backtick, r"`([^`\n]*)`");
local!(shape_bold, r"(\*\*|__)(.*?)\1");
local!(shape_italic, r"(\*|_)(.*?)\1");
local!(shape_html, r"<[^>\n]+>");
local!(shape_url, r"https?://\S+");
local!(shape_path, r"(?:^|\s)(?:[\w.-]+/)+[\w.-]+");
local!(shape_issue_ref, r"#\d+\b");
local!(shape_bold_label, r"^\s*[-*+]\s+\*\*[^*\n]{1,70}:\*\*");
local!(shape_checkbox, r"^\s*[-*+]\s+\[[ xX]\]\s+");
local!(shape_bullet_body, r"^\s*(?:(?:[-*+])|(?:\d+[.)]))\s+(.*)$");
local!(shape_numbered, r"^\s*\d+[.)]");
local!(shape_terminal, r#"[.!?]["'`)\]]*\s*$"#);
local!(shape_contraction, r"\b\w+(?:n't|'(?:re|ve|ll|d|m|s|t))\b");

macro_rules! local_flags {
    ($name:ident, $source:literal, $flags:literal) => {
        fn $name() -> &'static JsRegex {
            static RE: OnceLock<JsRegex> = OnceLock::new();
            RE.get_or_init(|| JsRegex::new($source, $flags))
        }
    };
}
local_flags!(shape_word, r"[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*", "u");
local_flags!(
    shape_ext_path,
    r"[\w.-]+\.(?:js|ts|tsx|jsx|py|rb|go|rs|java|kt|cs|cpp|c|h|md|json|ya?ml|toml|sql|html|css)\b",
    "i"
);
local_flags!(shape_devin_session, r"^\s*link to devin session\s*:", "i");
local_flags!(shape_devin_desktop, r"^\s*open in devin desktop\s*:", "i");
local_flags!(shape_requested_by, r"^\s*requested by\s*:", "i");
local_flags!(
    shape_devin_trailer,
    r"devin review found nothing|devin is fixing|follow devin'?s work|findings?\]\([^\n]*app\.devin\.ai/review|for you to triage",
    "i"
);
local_flags!(doc_shape_file, r"\.(?:md|mdx)$", "i");
local_flags!(
    doc_shape_template,
    r"(?:^|/)\.github/(?:(?:issue_template|pull_request_template)(?:[/.]))",
    "i"
);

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
// smart typography is canonicalized only in the masked matching copy; reporting lines stay original
fn normalize_prose_typography(line: &str) -> String {
    line.replace(['‘', '’', 'ʼ', '＇'], "'")
        .replace(['“', '”', '„', '‟'], "\"")
        .replace(['‒', '―'], "—")
}

// U+FFFC mask placeholder and zero-width html comment deletion follow the Node maskProseLine reference.
fn mask(line: &str, protect_terms: &[String]) -> String {
    let mut out = replace_matches_with(html_comment(), &normalize_prose_typography(line), "");
    for re in [inline_code(), url(), guillemet(), quotes()] {
        out = replace_matches_with(re, &out, "\u{FFFC}");
    }
    for term in protect_terms {
        if !term.is_empty() {
            out = out.replace(&normalize_prose_typography(term), "\u{FFFC}");
        }
    }
    out
}

fn mask_typography_prose_line(line: &str) -> String {
    let mut out = line.to_owned();
    for re in [inline_code(), url(), html_comment()] {
        out = replace_matches(re, &out);
    }
    out
}
fn contains_cyrillic(text: &str) -> bool {
    text.chars()
        .any(|ch| matches!(ch, 'А'..='Я' | 'а'..='я' | 'Ё' | 'ё'))
}
fn contains_latin(text: &str) -> bool {
    text.chars().any(|ch| ch.is_ascii_alphabetic())
}
fn contains_latin_homoglyph(text: &str) -> bool {
    text.chars().any(|ch| {
        matches!(
            ch,
            'A' | 'a'
                | 'B'
                | 'C'
                | 'c'
                | 'E'
                | 'e'
                | 'H'
                | 'h'
                | 'K'
                | 'k'
                | 'M'
                | 'm'
                | 'O'
                | 'o'
                | 'P'
                | 'p'
                | 'T'
                | 'X'
                | 'x'
                | 'Y'
                | 'y'
        )
    })
}
fn contains_codeish_quote_char(text: &str) -> bool {
    text.chars().any(|ch| {
        matches!(
            ch,
            '\\' | '/' | '_' | '=' | '<' | '>' | '{' | '}' | '[' | ']'
        )
    })
}
fn word_script_counts(text: &str) -> (usize, usize) {
    let mut cyrillic = 0usize;
    let mut latin = 0usize;
    for token in tokens(text) {
        if contains_cyrillic(&token) {
            cyrillic += 1;
        }
        if contains_latin(&token) {
            latin += 1;
        }
    }
    (cyrillic, latin)
}
fn straight_quote_candidates(masked: &str) -> (usize, bool) {
    let units: Vec<_> = masked.encode_utf16().collect();
    let mut count = 0usize;
    let mut multiword = false;
    for range in ru_typography_quote_span().ranges(&units) {
        let span = &units[range];
        if span.len() < 2 {
            continue;
        }
        let inner = String::from_utf16_lossy(&span[1..span.len() - 1]);
        if !contains_cyrillic(&inner) || contains_codeish_quote_char(&inner) {
            continue;
        }
        let cyrillic_words = tokens(&inner)
            .iter()
            .filter(|token| contains_cyrillic(token))
            .count();
        count += 1;
        if cyrillic_words >= 2 {
            multiword = true;
        }
    }
    (count, multiword)
}
fn ru_typography_input(
    entries: &[(usize, String)],
    lines: &[&str],
) -> Option<Vec<(usize, String)>> {
    let typ_entries: Vec<_> = entries
        .iter()
        .map(|(idx, _)| (*idx, mask_typography_prose_line(lines[*idx])))
        .collect();
    let text = typ_entries
        .iter()
        .map(|(_, masked)| masked.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let (cyrillic, latin) = word_script_counts(&text);
    if cyrillic < patterns::RU_TYPOGRAPHY_MIN_CYRILLIC_WORDS || cyrillic < latin {
        return None;
    }
    Some(typ_entries)
}
fn compute_ru_straight_quote_typography(
    entries: &[(usize, String)],
    lines: &[&str],
) -> Option<(usize, usize)> {
    let typ_entries = ru_typography_input(entries, lines)?;
    let mut count = 0usize;
    let mut first_idx = None;
    let mut has_multiword = false;
    let mut quote_lines = HashSet::new();
    for (idx, masked) in &typ_entries {
        let (line_count, line_multiword) = straight_quote_candidates(masked);
        if line_count == 0 {
            continue;
        }
        count += line_count;
        quote_lines.insert(*idx);
        if first_idx.is_none() {
            first_idx = Some(*idx);
        }
        has_multiword |= line_multiword;
    }
    if count < patterns::RU_TYPOGRAPHY_MIN_QUOTE_SPANS
        || quote_lines.len() < patterns::RU_TYPOGRAPHY_MIN_QUOTE_LINES
        || !has_multiword
    {
        return None;
    }
    first_idx.map(|idx| (idx, count))
}
fn compute_ru_spaced_dash_typography(
    entries: &[(usize, String)],
    lines: &[&str],
) -> Option<(usize, usize)> {
    let typ_entries = ru_typography_input(entries, lines)?;
    let mut count = 0usize;
    let mut first_idx = None;
    let mut dash_lines = HashSet::new();
    for (idx, masked) in &typ_entries {
        let units: Vec<_> = masked.encode_utf16().collect();
        let line_count = ru_typography_dash().ranges(&units).len();
        if line_count == 0 {
            continue;
        }
        count += line_count;
        dash_lines.insert(*idx);
        if first_idx.is_none() {
            first_idx = Some(*idx);
        }
    }
    if count < patterns::RU_TYPOGRAPHY_MIN_DASHES
        || dash_lines.len() < patterns::RU_TYPOGRAPHY_MIN_DASH_LINES
    {
        return None;
    }
    first_idx.map(|idx| (idx, count))
}
fn compute_ru_decimal_typography(
    entries: &[(usize, String)],
    lines: &[&str],
) -> Option<(usize, usize)> {
    let typ_entries = ru_typography_input(entries, lines)?;
    let mut count = 0usize;
    let mut first_idx = None;
    let mut decimal_lines = HashSet::new();
    for (idx, masked) in &typ_entries {
        let units: Vec<_> = masked.encode_utf16().collect();
        let mut line_count = 0usize;
        for range in ru_typography_decimal().ranges(&units) {
            let suffix = String::from_utf16_lossy(&units[range.end..]);
            if matches(ru_typography_decimal_unit(), &suffix) {
                line_count += 1;
            }
        }
        if line_count == 0 {
            continue;
        }
        count += line_count;
        decimal_lines.insert(*idx);
        if first_idx.is_none() {
            first_idx = Some(*idx);
        }
    }
    if count < patterns::RU_TYPOGRAPHY_MIN_DECIMALS
        || decimal_lines.len() < patterns::RU_TYPOGRAPHY_MIN_DECIMAL_LINES
    {
        return None;
    }
    first_idx.map(|idx| (idx, count))
}
fn compute_ru_latin_homoglyph_typography(
    entries: &[(usize, String)],
    lines: &[&str],
) -> Option<(usize, usize, Vec<String>)> {
    ru_typography_input(entries, lines)?;
    let mut count = 0usize;
    let mut first_idx = None;
    let mut examples = Vec::new();
    let mut seen = HashSet::new();
    for (idx, masked) in entries {
        for token in tokens(masked) {
            if !contains_cyrillic(&token)
                || !contains_latin_homoglyph(&token)
                || matches(ru_typography_unit_token(), &token)
            {
                continue;
            }
            count += 1;
            if first_idx.is_none() {
                first_idx = Some(*idx);
            }
            if !seen.contains(&token) && examples.len() < 3 {
                seen.insert(token.clone());
                examples.push(token);
            }
        }
    }
    if count == 0 {
        return None;
    }
    first_idx.map(|idx| (idx, count, examples))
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

fn replace_matches_with(re: &JsRegex, text: &str, replacement: &str) -> String {
    let units: Vec<_> = text.encode_utf16().collect();
    let replacement_units: Vec<_> = replacement.encode_utf16().collect();
    let mut out = Vec::new();
    let mut offset = 0usize;
    for m in re.all(&units) {
        out.extend_from_slice(&units[offset..m.range.start]);
        out.extend_from_slice(&replacement_units);
        offset = m.range.end;
    }
    out.extend_from_slice(&units[offset..]);
    String::from_utf16_lossy(&out)
}

fn replace_capture_group(re: &JsRegex, text: &str, group: usize) -> String {
    let units: Vec<_> = text.encode_utf16().collect();
    let mut out = Vec::new();
    let mut offset = 0usize;
    for m in re.all(&units) {
        out.extend_from_slice(&units[offset..m.range.start]);
        if let Some(Some(range)) = m.captures.get(group.saturating_sub(1)) {
            out.extend_from_slice(&units[range.clone()]);
        }
        offset = m.range.end;
    }
    out.extend_from_slice(&units[offset..]);
    String::from_utf16_lossy(&out)
}

fn capture_group(re: &JsRegex, text: &str, group: usize) -> Option<String> {
    let units: Vec<_> = text.encode_utf16().collect();
    let m = re.first(&units)?;
    let range = m
        .captures
        .get(group.saturating_sub(1))
        .and_then(|range| range.clone())?;
    Some(String::from_utf16_lossy(&units[range]))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ShapeLineKind {
    Blank,
    Heading,
    Table,
    Bullet,
    Quote,
    Rule,
    Fence,
    Code,
    Prose,
}

struct ShapeRow<'a> {
    idx: usize,
    line: &'a str,
    kind: ShapeLineKind,
}

struct ShapeBullet {
    numbered: bool,
    checkbox: bool,
    bold_label: bool,
    words: usize,
    first: String,
    terminal: bool,
}

fn strip_shape_attribution_lines<'a>(lines: &[&'a str]) -> Vec<&'a str> {
    let mut kept: Vec<_> = lines
        .iter()
        .copied()
        .filter(|line| {
            !matches(shape_devin_session(), line)
                && !matches(shape_devin_desktop(), line)
                && !matches(shape_requested_by(), line)
                && !matches(shape_devin_trailer(), line)
        })
        .collect();
    while kept.last().is_some_and(|line| {
        js_trim(line).is_empty()
            || (js_trim(line).len() >= 3 && js_trim(line).chars().all(|ch| ch == '-'))
    }) {
        kept.pop();
    }
    kept
}

fn blank_shape_frontmatter_lines<'a>(lines: &[&'a str]) -> Vec<&'a str> {
    if lines.first().map_or(true, |line| js_trim(line) != "---") {
        return lines.to_vec();
    }
    let end = lines
        .iter()
        .enumerate()
        .skip(1)
        .find(|(_, line)| js_trim(line) == "---")
        .map(|(idx, _)| idx);
    lines
        .iter()
        .enumerate()
        .map(|(idx, line)| {
            if end.map_or(true, |cut| idx <= cut) {
                ""
            } else {
                *line
            }
        })
        .collect()
}

fn shape_markdown_text(line: &str) -> String {
    let mut out = replace_matches_with(shape_image(), line, " ");
    out = replace_capture_group(shape_link(), &out, 1);
    out = replace_matches_with(shape_leading_bullet(), &out, "");
    out = replace_matches_with(shape_heading_prefix(), &out, "");
    out = replace_matches_with(shape_quote_prefix(), &out, "");
    out = replace_capture_group(shape_backtick(), &out, 1);
    out = replace_capture_group(shape_bold(), &out, 2);
    out = replace_capture_group(shape_italic(), &out, 2);
    out = replace_matches_with(shape_html(), &out, " ");
    out = replace_matches_with(shape_url(), &out, " ");
    js_trim(&out).to_owned()
}

fn shape_words(text: &str) -> Vec<String> {
    let normalized = text.to_lowercase().replace(['’', '‘'], "'");
    let units: Vec<_> = normalized.encode_utf16().collect();
    shape_word()
        .ranges(&units)
        .into_iter()
        .map(|range| String::from_utf16_lossy(&units[range]))
        .collect()
}

fn classify_shape_lines<'a>(lines: &[&'a str]) -> Vec<ShapeRow<'a>> {
    let mut rows = Vec::new();
    let mut in_fence = false;
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = js_trim(line);
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            rows.push(ShapeRow {
                idx,
                line,
                kind: ShapeLineKind::Fence,
            });
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            rows.push(ShapeRow {
                idx,
                line,
                kind: ShapeLineKind::Code,
            });
            continue;
        }
        let mut kind = ShapeLineKind::Prose;
        if trimmed.is_empty() {
            kind = ShapeLineKind::Blank;
        } else if matches(shape_heading_prefix(), line) {
            kind = ShapeLineKind::Heading;
        } else if line.trim_start().starts_with('|') {
            kind = ShapeLineKind::Table;
        } else if matches(shape_bullet_body(), line) {
            kind = ShapeLineKind::Bullet;
        } else if trimmed.starts_with('>') {
            kind = ShapeLineKind::Quote;
        } else if trimmed.len() >= 3
            && (trimmed.chars().all(|ch| ch == '-')
                || trimmed.chars().all(|ch| ch == '*')
                || trimmed.chars().all(|ch| ch == '_'))
        {
            kind = ShapeLineKind::Rule;
        }
        rows.push(ShapeRow { idx, line, kind });
    }
    rows
}

fn shape_mean(values: &[f64]) -> f64 {
    if values.is_empty() {
        0.0
    } else {
        values.iter().sum::<f64>() / values.len() as f64
    }
}

fn shape_density(count: usize, words: usize) -> f64 {
    if words == 0 {
        0.0
    } else {
        count as f64 * 100.0 / words as f64
    }
}

struct ShapeFeatures {
    words: usize,
    heading_count: usize,
    canonical_pr_heading_count: usize,
    bullet_count: usize,
    bullet_line_ratio: f64,
    heading_line_ratio: f64,
    table_line_ratio: f64,
    scaffold_ratio: f64,
    bold_label_bullet_ratio: f64,
    bullet_terminal_period_ratio: f64,
    bullet_mean_words: f64,
    bullet_parallel_start_ratio: f64,
    numbered_bullet_ratio: f64,
    colon_density: f64,
    semicolon_density: f64,
    specificity_density: f64,
    evidence_noun_density: f64,
    pronoun_density: f64,
    contraction_density: f64,
    first_shape_line: usize,
    canonical_heading_line: usize,
}

fn compute_shape_features(input_lines: &[&str]) -> ShapeFeatures {
    let lines = blank_shape_frontmatter_lines(&strip_shape_attribution_lines(input_lines));
    let rows = classify_shape_lines(&lines);
    let content_rows: Vec<_> = rows
        .iter()
        .filter(|row| {
            !matches!(
                row.kind,
                ShapeLineKind::Blank | ShapeLineKind::Fence | ShapeLineKind::Code
            )
        })
        .collect();
    let nonblank_count = rows
        .iter()
        .filter(|row| !js_trim(row.line).is_empty())
        .count();
    let mut bullets = Vec::new();
    for row in content_rows
        .iter()
        .filter(|row| row.kind == ShapeLineKind::Bullet)
    {
        let raw = row.line;
        let body = capture_group(shape_bullet_body(), raw, 1).unwrap_or_else(|| raw.to_owned());
        let text = shape_markdown_text(&body);
        let tokens = shape_words(&text);
        bullets.push(ShapeBullet {
            numbered: matches(shape_numbered(), raw),
            checkbox: matches(shape_checkbox(), raw),
            bold_label: matches(shape_bold_label(), raw),
            words: tokens.len(),
            first: tokens.first().cloned().unwrap_or_default(),
            terminal: matches(shape_terminal(), raw),
        });
    }
    let headings: Vec<_> = content_rows
        .iter()
        .filter(|row| row.kind == ShapeLineKind::Heading)
        .map(|row| (row.idx, shape_markdown_text(row.line).to_lowercase()))
        .collect();
    let natural_text = content_rows
        .iter()
        .filter(|row| row.kind != ShapeLineKind::Table)
        .map(|row| shape_markdown_text(row.line))
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    let tokens = shape_words(&natural_text);
    let words = tokens.len();
    let numeric_tokens = tokens
        .iter()
        .filter(|token| {
            let mut parts = token.split('.');
            let first = parts.next().unwrap_or("");
            let second = parts.next();
            !first.is_empty()
                && first.chars().all(|ch| ch.is_ascii_digit())
                && parts.next().is_none()
                && second.map_or(true, |part| {
                    !part.is_empty() && part.chars().all(|ch| ch.is_ascii_digit())
                })
        })
        .count();
    let joined_lines = lines.join("\n");
    let inline_code = count_matches(inline_code_nonempty(), &joined_lines);
    let path_like =
        count_matches(shape_path(), &natural_text) + count_matches(shape_ext_path(), &natural_text);
    let issue_refs = count_matches(shape_issue_ref(), &joined_lines);
    let count_token = |needles: &[&str]| {
        tokens
            .iter()
            .filter(|token| needles.iter().any(|needle| token == needle))
            .count()
    };
    let first_person = count_token(&["i", "we", "me", "my", "mine", "our", "ours", "us"]);
    let second_person = count_token(&["you", "your", "yours", "yourself"]);
    let contractions = count_matches(shape_contraction(), &natural_text.to_lowercase());
    let evidence_nouns = count_token(&[
        "evidence",
        "measured",
        "measurement",
        "exact",
        "exactly",
        "locally",
        "reproducible",
        "inventory",
        "ratchet",
        "boundary",
        "boundaries",
    ]);
    let canonical_names = [
        "summary",
        "what",
        "why",
        "changes",
        "validation",
        "tests",
        "test plan",
        "impact",
    ];
    let canonical_match = |text: &str| {
        canonical_names
            .iter()
            .any(|name| text == *name || text.starts_with(&format!("{name} ")))
    };
    let canonical_pr_heading_count = headings
        .iter()
        .filter(|(_, text)| canonical_match(text))
        .count();
    let non_checkbox: Vec<_> = bullets.iter().filter(|bullet| !bullet.checkbox).collect();
    let mut bullet_start_counts = std::collections::HashMap::new();
    for bullet in &non_checkbox {
        if !bullet.first.is_empty() {
            *bullet_start_counts
                .entry(bullet.first.clone())
                .or_insert(0usize) += 1;
        }
    }
    let max_bullet_start = bullet_start_counts.values().copied().max().unwrap_or(0);
    let bullet_count = bullets.len();
    let content_line_count = content_rows.len().max(1);
    let lines_total = nonblank_count.max(1);
    let table_count = rows
        .iter()
        .filter(|row| row.kind == ShapeLineKind::Table)
        .count();
    let heading_count = headings.len();
    let heading_line_ratio = heading_count as f64 / content_line_count as f64;
    let bullet_line_ratio = bullet_count as f64 / content_line_count as f64;
    let table_line_ratio = table_count as f64 / lines_total as f64;
    let bullet_words: Vec<_> = bullets.iter().map(|bullet| bullet.words as f64).collect();
    let specificity_count = numeric_tokens + inline_code + path_like + issue_refs;
    let first_structural = content_rows.iter().find(|row| {
        matches!(
            row.kind,
            ShapeLineKind::Heading | ShapeLineKind::Bullet | ShapeLineKind::Table
        )
    });
    let first_canonical = headings.iter().find(|(_, text)| canonical_match(text));
    ShapeFeatures {
        words,
        heading_count,
        canonical_pr_heading_count,
        bullet_count,
        bullet_line_ratio,
        heading_line_ratio,
        table_line_ratio,
        scaffold_ratio: heading_line_ratio + bullet_line_ratio + table_line_ratio,
        bold_label_bullet_ratio: if non_checkbox.is_empty() {
            0.0
        } else {
            non_checkbox
                .iter()
                .filter(|bullet| bullet.bold_label)
                .count() as f64
                / non_checkbox.len() as f64
        },
        bullet_terminal_period_ratio: if non_checkbox.is_empty() {
            0.0
        } else {
            non_checkbox.iter().filter(|bullet| bullet.terminal).count() as f64
                / non_checkbox.len() as f64
        },
        bullet_mean_words: shape_mean(&bullet_words),
        bullet_parallel_start_ratio: if non_checkbox.is_empty() {
            0.0
        } else {
            max_bullet_start as f64 / non_checkbox.len() as f64
        },
        numbered_bullet_ratio: if bullet_count == 0 {
            0.0
        } else {
            bullets.iter().filter(|bullet| bullet.numbered).count() as f64 / bullet_count as f64
        },
        colon_density: shape_density(natural_text.matches(':').count(), words),
        semicolon_density: shape_density(natural_text.matches(';').count(), words),
        specificity_density: shape_density(specificity_count, words),
        evidence_noun_density: shape_density(evidence_nouns, words),
        pronoun_density: shape_density(first_person + second_person, words),
        contraction_density: shape_density(contractions, words),
        first_shape_line: first_structural.map_or(0, |row| row.idx),
        canonical_heading_line: first_canonical.map_or_else(
            || first_structural.map_or(0, |row| row.idx),
            |(idx, _)| *idx,
        ),
    }
}

fn evaluate_pr_shape(features: &ShapeFeatures) -> Vec<&'static str> {
    let mut signals = Vec::new();
    if features.canonical_pr_heading_count >= 1
        && features.bullet_count >= 4
        && features.pronoun_density < 1.0
    {
        signals.push("scaffolded-impersonal-bullets");
    }
    if features.bullet_count >= 3 && features.semicolon_density >= 1.0 {
        signals.push("semicolon-dense-bullets");
    }
    if features.bold_label_bullet_ratio > 0.0 {
        signals.push("bold-label-bullets");
    }
    if features.bullet_count >= 4
        && features.bullet_terminal_period_ratio >= 0.8
        && features.bullet_parallel_start_ratio >= 0.3
    {
        signals.push("terminal-parallel-bullets");
    }
    signals
}

fn evaluate_doc_shape(features: &ShapeFeatures) -> Vec<&'static str> {
    let mut signals = Vec::new();
    if features.words >= 100
        && features.scaffold_ratio >= 0.5
        && features.colon_density >= 4.5
        && features.bullet_count >= 10
        && features.bullet_mean_words <= 15.0
    {
        signals.push("compact-colon-scaffold");
    }
    signals
}

fn add_signal(signals: &mut Vec<(String, f64)>, tag: &str, weight: f64) {
    if !signals.iter().any(|(seen, _)| seen == tag) {
        signals.push((tag.to_owned(), weight));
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
fn is_soft_wrappable_prose_line(masked: &str) -> bool {
    let trimmed = js_trim(masked);
    if trimmed.is_empty() {
        return false;
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars[0] == '>' {
        return false;
    }
    if matches!(chars[0], '-' | '*' | '+') && chars.get(1).is_some_and(|c| js_whitespace(*c)) {
        return false;
    }
    if chars[0].is_ascii_digit() {
        let mut i = 0;
        while i < chars.len() && chars[i].is_ascii_digit() {
            i += 1;
        }
        if i < chars.len()
            && matches!(chars[i], '.' | ')')
            && chars.get(i + 1).is_some_and(|c| js_whitespace(*c))
        {
            return false;
        }
    }
    true
}

struct LogicalEntry {
    idx: usize,
    end_idx: usize,
    masked: String,
    // (line idx, start, end) in utf16 units within the joined text
    segments: Vec<(usize, usize, usize)>,
}

// plain soft-wrapped Markdown lines join into one logical paragraph; findings keep the first physical line
fn join_soft_wrapped_prose_entries(entries: &[(usize, String)]) -> Vec<LogicalEntry> {
    let mut groups = Vec::new();
    let mut current: Option<LogicalEntry> = None;
    let utf16_len = |s: &str| s.encode_utf16().count();
    for (idx, masked) in entries {
        let piece = js_trim(masked);
        let wrappable = is_soft_wrappable_prose_line(masked);
        let contiguous = current.as_ref().is_some_and(|cur| *idx == cur.end_idx + 1);
        if !wrappable || !contiguous {
            if let Some(cur) = current.take() {
                groups.push(cur);
            }
            if !wrappable {
                continue;
            }
        }
        if current.is_none() {
            current = Some(LogicalEntry {
                idx: *idx,
                end_idx: *idx,
                masked: String::new(),
                segments: Vec::new(),
            });
        }
        let cur = current.as_mut().expect("current entry");
        let start = if cur.masked.is_empty() {
            0
        } else {
            utf16_len(&cur.masked) + 1
        };
        if start > 0 {
            cur.masked.push(' ');
        }
        cur.masked.push_str(piece);
        cur.segments.push((*idx, start, start + utf16_len(piece)));
        cur.end_idx = *idx;
    }
    if let Some(cur) = current.take() {
        groups.push(cur);
    }
    groups
}

fn soft_wrapped_rhetoric_hits(
    entries: &[(usize, String)],
    direct_hit_lines: &HashSet<usize>,
) -> Vec<(usize, String, String)> {
    let mut hits = Vec::new();
    for entry in join_soft_wrapped_prose_entries(entries) {
        for (tag, re) in rhetoric() {
            if patterns::AGGREGATE_ONLY_RHETORIC_TAGS.contains(&tag.as_str()) {
                continue;
            }
            let units: Vec<u16> = entry.masked.encode_utf16().collect();
            let Some(m) = re.first(&units) else {
                continue;
            };
            let start = m.range.start;
            let end = m.range.end;
            let involved: Vec<_> = entry
                .segments
                .iter()
                .filter(|(_, s, e)| start < *e && end > *s)
                .collect();
            if involved.len() < 2
                || involved
                    .iter()
                    .any(|(li, _, _)| direct_hit_lines.contains(li))
            {
                continue;
            }
            let first = entry
                .segments
                .iter()
                .find(|(_, s, e)| start >= *s && start < *e)
                .unwrap_or(involved[0]);
            let matched_text = String::from_utf16_lossy(&units[m.range.clone()]);
            hits.push((first.0, tag.clone(), matched_text));
            break;
        }
    }
    hits
}

fn density_signal_weight(count: usize, threshold: u32, per: u32, word_count: usize) -> f64 {
    if count == 0 || word_count == 0 {
        return 0.0;
    }
    let rate_intensity =
        (count as f64 * f64::from(per)) / (f64::from(threshold) * word_count as f64);
    let count_intensity = count as f64 / patterns::DENSITY_MIN_COUNT as f64;
    rate_intensity
        .min(count_intensity)
        .min(patterns::AGGREGATE_DENSITY_MAX_WEIGHT)
}

fn aggregate_score(masked_lines: &[String]) -> AggregateScore {
    let doc = masked_lines.join("\n");
    let words = tokens(&doc);
    let mut signals: Vec<(String, f64)> = Vec::new();
    for (tag, re) in rhetoric() {
        // worth-mentioning overlaps throat-clearing on the same match; counting both double-scores one construct
        if tag == "en-measured-strong:worth-mentioning"
            && signals.iter().any(|(seen, _)| seen == "throat-clearing")
        {
            continue;
        }
        if masked_lines.iter().any(|line| matches(re, line)) {
            add_signal(&mut signals, tag, 1.0);
        }
    }
    for (tag, re, threshold, per) in density_patterns() {
        let weight = density_signal_weight(count_matches(re, &doc), *threshold, *per, words.len());
        if weight > 0.0 {
            add_signal(&mut signals, tag, weight);
        }
    }
    if lexical_density(masked_lines).fired {
        add_signal(&mut signals, "en-lexical-density", 1.0);
    }
    if count_matches(hype(), &doc) >= 2 {
        add_signal(&mut signals, "hype-density", 1.0);
    }
    if masked_lines
        .iter()
        .any(|line| best_noun_chain(&tokens(line)).0 >= patterns::RU_NOUN_CHAIN_MIN_RUN)
    {
        add_signal(&mut signals, "ru-noun-chain", 1.0);
    }

    let mut ranked: Vec<f64> = signals.iter().map(|(_, weight)| *weight).collect();
    ranked.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
    let construct_score: f64 = ranked
        .iter()
        .enumerate()
        .map(|(i, weight)| weight / ((i + 1) as f64).sqrt())
        .sum();
    let mut uniformity = Vec::new();
    let sentence_lengths: Vec<_> = split_sentences(&doc)
        .into_iter()
        .map(|sentence| tokens(sentence).len())
        .filter(|len| *len >= 4)
        .collect();
    if words.len() >= patterns::PROSE_RHYTHM_MIN_WORDS && sentence_lengths.len() >= 8 {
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

    let mut parts: Vec<String> = signals.iter().map(|(tag, _)| tag.clone()).collect();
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
    let mut direct_rhetoric_hit_lines = HashSet::new();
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
            // aggregate-only tells are too weak alone: they feed prose/ai-aggregate but never fire directly
            if patterns::AGGREGATE_ONLY_RHETORIC_TAGS.contains(&tag.as_str()) {
                continue;
            }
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
                direct_rhetoric_hit_lines.insert(i);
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
    for (idx, tag, hit) in soft_wrapped_rhetoric_hits(&prose_entries, &direct_rhetoric_hit_lines) {
        let snippet =
            String::from_utf16_lossy(&js_trim(&hit).encode_utf16().take(60).collect::<Vec<_>>());
        push(
            &mut findings,
            &rel,
            &lines,
            &file,
            "prose/ai-rhetoric",
            idx,
            format!("{tag}: {snippet}"),
        );
    }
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
    if opts.pr_body || opts.commit_message {
        let shape_input: Vec<_> = lines
            .iter()
            .enumerate()
            .map(|(i, line)| {
                if commit_artifact_line(i, line) {
                    *line
                } else {
                    ""
                }
            })
            .collect();
        let shape = compute_shape_features(&shape_input);
        let shape_signals = evaluate_pr_shape(&shape);
        if !shape_signals.is_empty() {
            let shape_idx = if shape_signals.contains(&"scaffolded-impersonal-bullets") {
                shape.canonical_heading_line
            } else {
                shape.first_shape_line
            };
            push_severity(
                &mut findings,
                &rel,
                &lines,
                &file,
                "prose/pr-shape",
                shape_idx,
                format!(
                    "structural PR-shape signals: {} ({} bullets, {} canonical headings, specificity {:.1}/100w, pronouns {:.1}/100w)",
                    shape_signals.join(","),
                    shape.bullet_count,
                    shape.canonical_pr_heading_count,
                    shape.specificity_density,
                    shape.pronoun_density
                ),
                Severity::Advisory,
            );
        }
    }
    if !(opts.pr_body || opts.commit_message)
        && matches(doc_shape_file(), &rel)
        && !is_changelog
        && !matches(doc_shape_template(), &rel)
    {
        let shape = compute_shape_features(&lines);
        let shape_signals = evaluate_doc_shape(&shape);
        if !shape_signals.is_empty() {
            push_severity(
                &mut findings,
                &rel,
                &lines,
                &file,
                "prose/doc-shape",
                shape.first_shape_line,
                format!(
                    "structural document-shape signals: {} (scaffold {:.2}, colons {:.1}/100w, {} bullets, mean bullet {:.1} words)",
                    shape_signals.join(","),
                    shape.scaffold_ratio,
                    shape.colon_density,
                    shape.bullet_count,
                    shape.bullet_mean_words
                ),
                Severity::Advisory,
            );
        }
    }
    if !prose_entries.is_empty() {
        let masked_lines: Vec<_> = prose_entries
            .iter()
            .map(|(_, masked)| masked.clone())
            .collect();
        let logical_entries = join_soft_wrapped_prose_entries(&prose_entries);
        let logical_masked: Vec<_> = logical_entries
            .iter()
            .map(|entry| entry.masked.clone())
            .collect();
        let doc = logical_masked.join("\n");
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
                if let Some(idx) = logical_entries
                    .iter()
                    .find(|entry| matches(re, &entry.masked))
                    .map(|entry| entry.idx)
                {
                    push(
                        &mut findings,
                        &rel,
                        &lines,
                        &file,
                        "prose/ai-density",
                        idx,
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
        if let Some((idx, count)) = compute_ru_straight_quote_typography(&prose_entries, &lines) {
            push(
                &mut findings,
                &rel,
                &lines,
                &file,
                "prose/ru-typography",
                idx,
                format!(
                    "ru-straight-quotes: {count} straight-quoted Cyrillic spans in Russian prose (>= {} across {} lines); use «ёлочки»",
                    patterns::RU_TYPOGRAPHY_MIN_QUOTE_SPANS,
                    patterns::RU_TYPOGRAPHY_MIN_QUOTE_LINES
                ),
            );
        }
        if let Some((idx, count)) = compute_ru_spaced_dash_typography(&prose_entries, &lines) {
            push(
                &mut findings,
                &rel,
                &lines,
                &file,
                "prose/ru-typography",
                idx,
                format!(
                    "ru-hyphen-dashes: {count} spaced hyphens used as dashes in Russian prose (>= {} across {} lines); use «—»",
                    patterns::RU_TYPOGRAPHY_MIN_DASHES,
                    patterns::RU_TYPOGRAPHY_MIN_DASH_LINES
                ),
            );
        }
        if let Some((idx, count)) = compute_ru_decimal_typography(&prose_entries, &lines) {
            push(
                &mut findings,
                &rel,
                &lines,
                &file,
                "prose/ru-typography",
                idx,
                format!(
                    "ru-decimal-points: {count} decimal points before Cyrillic units in Russian prose (>= {} across {} lines); use decimal comma",
                    patterns::RU_TYPOGRAPHY_MIN_DECIMALS,
                    patterns::RU_TYPOGRAPHY_MIN_DECIMAL_LINES
                ),
            );
        }
        if let Some((idx, count, examples)) =
            compute_ru_latin_homoglyph_typography(&prose_entries, &lines)
        {
            push(
                &mut findings,
                &rel,
                &lines,
                &file,
                "prose/ru-typography",
                idx,
                format!(
                    "ru-latin-homoglyphs: {count} mixed Cyrillic/Latin tokens in Russian prose: {}",
                    examples.join(",")
                ),
            );
        }
        let aggregate = aggregate_score(&logical_masked);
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
