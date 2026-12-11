//! Node-compatible subtractive prose autofix planning.
use regress::Regex;
use slop_core::{
    baseline::{js_trim, js_whitespace},
    Finding,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::OnceLock,
};

pub(crate) struct ProseFixPlan {
    pub(crate) removed: BTreeSet<usize>,
    pub(crate) replaced: BTreeMap<usize, String>,
}

fn structural_empty() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new("^[\\s>]*(?:[-*+]\\s*)?(?:\\d+[.)]\\s*)?$")
            .expect("valid structural prose regex")
    })
}

fn utf16(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn from_utf16(units: &[u16]) -> String {
    String::from_utf16_lossy(units)
}

fn compile(pattern: String, flags: &str) -> Option<Regex> {
    Regex::with_flags(&pattern, flags).ok()
}

fn has_independent_claim(rest: &str) -> bool {
    let mut chars: Vec<char> = js_trim(rest).chars().collect();
    while chars
        .first()
        .is_some_and(|c| matches!(c, ')' | ']' | '}' | '"' | '\'' | '»'))
    {
        chars.remove(0);
    }
    while chars
        .last()
        .is_some_and(|c| matches!(c, '(' | '[' | '{' | '"' | '\'' | '«'))
    {
        chars.pop();
    }
    let text: String = chars.into_iter().collect();
    let text = js_trim(&text);
    let has_end = text.chars().any(|c| matches!(c, '.' | '!' | '?' | '…'));
    let has_tail = text.ends_with(';') || text.ends_with(':');
    if !has_end && !has_tail {
        return false;
    }
    let mut words = 0usize;
    let mut in_word = false;
    for ch in text.chars() {
        if ch.is_alphanumeric() {
            if !in_word {
                words += 1;
            }
            in_word = true;
        } else {
            in_word = false;
        }
    }
    if words < 2 {
        return false;
    }
    let lower = text.to_lowercase();
    ![
        "this is important",
        "it is important",
        "this matters",
        "это очень важно",
        "это важно",
    ]
    .iter()
    .any(|prefix| {
        lower.starts_with(prefix)
            && lower[prefix.len()..]
                .chars()
                .next()
                .is_none_or(|ch| !ch.is_alphanumeric() && ch != '_')
    })
}

fn structural_or_sentence_prefix(units: &[u16], index: usize) -> bool {
    let prefix = &units[..index];
    if structural_empty()
        .find_from_ucs2(prefix, 0)
        .next()
        .is_some()
    {
        return true;
    }
    let text = from_utf16(prefix);
    let chars: Vec<char> = text.chars().collect();
    let mut i = chars.len();
    while i > 0 && js_whitespace(chars[i - 1]) {
        i -= 1;
    }
    if i == chars.len() {
        return false;
    }
    while i > 0 && matches!(chars[i - 1], ')' | ']' | '}' | '"' | '\'' | '»') {
        i -= 1;
    }
    i > 0 && matches!(chars[i - 1], '.' | '!' | '?')
}

fn capitalize_first(text: &str) -> String {
    for (index, ch) in text.char_indices() {
        if ch.is_alphabetic() {
            let upper: String = ch.to_uppercase().collect();
            return format!(
                "{}{}{}",
                &text[..index],
                upper,
                &text[index + ch.len_utf8()..]
            );
        }
    }
    text.to_owned()
}

fn excise_frame(line: &str, frame_source: &str) -> Option<String> {
    let units = utf16(line);
    let re = compile(format!("{frame_source}[\\s,;:—–-]*"), "giu")?;
    for m in re.find_from_ucs2(&units, 0) {
        let range = m.range.clone();
        if !structural_or_sentence_prefix(&units, range.start) {
            continue;
        }
        let rest = from_utf16(&units[range.end..]);
        if !has_independent_claim(&rest) {
            continue;
        }
        let mut out = units[..range.start].to_vec();
        out.extend(capitalize_first(&rest).encode_utf16());
        return Some(from_utf16(&out));
    }
    None
}

fn delete_copy_wrapper(line: &str) -> Option<String> {
    const PREFIX: &str = "^([\\s>]*(?:[-*+]\\s+|\\d+[.)]\\s+)?)";
    const COPY_WRAPPER: &str = "(?:chatgpt|gemini|copilot)\\s+said\\s*:[ \\t]*";
    let units = utf16(line);
    let re = compile(format!("{PREFIX}{COPY_WRAPPER}"), "iu")?;
    let m = re.find_from_ucs2(&units, 0).next()?;
    let rest = from_utf16(&units[m.range.end..]);
    if js_trim(&rest).is_empty() {
        return Some(String::new());
    }
    if !has_independent_claim(&rest) {
        return None;
    }
    let prefix = m.captures.first().and_then(|capture| capture.clone())?;
    let mut out = units[prefix].to_vec();
    out.extend(capitalize_first(&rest).encode_utf16());
    Some(from_utf16(&out))
}

fn is_space_tab(unit: u16) -> bool {
    unit == b' ' as u16 || unit == b'\t' as u16
}

fn remove_token_span(units: &[u16], start: usize, end: usize) -> Vec<u16> {
    let mut before = units[..start].to_vec();
    let mut after = units[end..].to_vec();
    if after.first().is_some_and(|u| is_space_tab(*u))
        && before.last().is_some_and(|u| is_space_tab(*u))
    {
        let keep = after
            .iter()
            .position(|u| !is_space_tab(*u))
            .unwrap_or(after.len());
        after.drain(..keep);
    } else if (after.is_empty()
        || after.first().is_some_and(|u| {
            matches!(*u, 46 | 44 | 59 | 58 | 33 | 63 | 41 | 93 | 125) || *u == 0xbb
        }))
        && before.last().is_some_and(|u| is_space_tab(*u))
    {
        while before.last().is_some_and(|u| is_space_tab(*u)) {
            before.pop();
        }
    }
    before.extend(after);
    before
}

fn excise_exact_tokens(line: &str, sources: &[&str]) -> Option<String> {
    let mut current = utf16(line);
    let mut changed = false;
    for source in sources {
        let re = compile((*source).to_owned(), "i")?;
        while let Some(m) = re.find_from_ucs2(&current, 0).next() {
            let range = m.range.clone();
            current = remove_token_span(&current, range.start, range.end);
            changed = true;
        }
    }
    changed.then(|| from_utf16(&current))
}

fn trailing_url_punctuation(url: &str) -> (&str, &str) {
    let mut end = url.len();
    while end > 0 {
        let ch = url[..end].chars().next_back().expect("non-empty prefix");
        if !matches!(ch, ')' | ',' | '.' | ';' | ':' | '>' | '"' | '\'') {
            break;
        }
        end -= ch.len_utf8();
    }
    url.split_at(end)
}

fn ai_utm_param(param: &str) -> bool {
    let Some((name, value)) = param.split_once('=') else {
        return false;
    };
    if !name.eq_ignore_ascii_case("utm_source") {
        return false;
    }
    let value = value.to_lowercase();
    [
        "chatgpt.com",
        "openai",
        "claude",
        "perplexity",
        "copilot",
        "gemini",
    ]
    .iter()
    .any(|host| value.starts_with(host))
}

fn strip_ai_referrer_url(url: &str) -> String {
    let (core, suffix) = trailing_url_punctuation(url);
    let (before_hash, hash) = core
        .find('#')
        .map_or((core, ""), |index| (&core[..index], &core[index..]));
    let Some(query_at) = before_hash.find('?') else {
        return url.to_owned();
    };
    let head = &before_hash[..query_at];
    let params: Vec<&str> = before_hash[query_at + 1..].split('&').collect();
    let kept: Vec<&str> = params
        .iter()
        .copied()
        .filter(|param| !ai_utm_param(param))
        .collect();
    if kept.len() == params.len() {
        return url.to_owned();
    }
    if kept.is_empty() {
        format!("{head}{hash}{suffix}")
    } else {
        format!("{head}?{}{hash}{suffix}", kept.join("&"))
    }
}

fn url_end(text: &str) -> usize {
    // angle brackets and quotes are markup delimiters, never URL characters
    text.char_indices()
        .find(|(_, ch)| js_whitespace(*ch) || matches!(*ch, '<' | '>' | '"'))
        .map_or(text.len(), |(index, _)| index)
}

fn strip_ai_referrers(line: &str) -> Option<String> {
    let mut out = String::with_capacity(line.len());
    let mut offset = 0usize;
    let mut changed = false;
    while offset < line.len() {
        let rest = &line[offset..];
        let http = rest.find("http://").map(|i| (i, "http://"));
        let https = rest.find("https://").map(|i| (i, "https://"));
        let Some((start, _scheme)) = [http, https].into_iter().flatten().min_by_key(|(i, _)| *i)
        else {
            break;
        };
        let absolute = offset + start;
        out.push_str(&line[offset..absolute]);
        let url_start = absolute;
        let len = url_end(&line[url_start..]);
        let url = &line[url_start..url_start + len];
        let stripped = strip_ai_referrer_url(url);
        changed |= stripped != url;
        out.push_str(&stripped);
        offset = url_start + len;
    }
    if !changed {
        return None;
    }
    out.push_str(&line[offset..]);
    Some(out)
}

fn delete_standalone_sentence(line: &str, sentence_source: &str) -> Option<String> {
    const PREFIX: &str = "^([\\s>]*(?:[-*+]\\s+|\\d+[.)]\\s+)?)";
    let units = utf16(line);
    let body = format!("(?:{sentence_source})");
    let sole = compile(format!("{PREFIX}{body}[.!?]?[ \\t]*$"), "iu")?;
    if sole.find_from_ucs2(&units, 0).next().is_some() {
        return Some(String::new());
    }
    let leading = compile(format!("{PREFIX}({body}[.!?][ \\t]+)"), "iu")?;
    if let Some(m) = leading.find_from_ucs2(&units, 0).next() {
        let range = m.range.clone();
        let prefix = m.captures.first().and_then(|capture| capture.clone())?;
        let mut out = units[..range.start].to_vec();
        out.extend_from_slice(&units[prefix]);
        out.extend_from_slice(&units[range.end..]);
        return Some(from_utf16(&out));
    }
    let middle = compile(format!("([.!?]\\s+){body}[.!?][ \\t]+"), "iu")?;
    if let Some(m) = middle.find_from_ucs2(&units, 0).next() {
        let range = m.range.clone();
        let separator = m.captures.first().and_then(|capture| capture.clone())?;
        let mut out = units[..range.start].to_vec();
        out.extend_from_slice(&units[separator]);
        out.extend_from_slice(&units[range.end..]);
        return Some(from_utf16(&out));
    }
    let trailing = compile(format!("([.!?]\\s+){body}[.!?][ \\t]*$"), "iu")?;
    if let Some(m) = trailing.find_from_ucs2(&units, 0).next() {
        let range = m.range.clone();
        let separator = m.captures.first().and_then(|capture| capture.clone())?;
        let mut out = units[..range.start].to_vec();
        out.extend_from_slice(&units[separator]);
        out.extend_from_slice(&units[range.end..]);
        return Some(from_utf16(&out).trim_end().to_owned());
    }
    None
}

fn tag_of(finding: &Finding) -> &str {
    finding
        .reason
        .as_deref()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("")
}

fn sentence_artifact(tag: &str) -> Option<&'static str> {
    Some(match tag {
        "en-hope-helps" => "\\bi\\s+hope\\s+this\\s+helps\\b",
        "en-certainly" => "\\bcertainly\\b",
        // wildcards stop at clause boundaries so independent clauses survive; span is capped
        "en-would-you-like" => "\\bwould\\s+you\\s+like\\s+me\\s+to\\b[^.!?;:—–]{0,120}",
        "en-let-me-know" => "\\blet\\s+me\\s+know\\s+if\\s+you\\s+(?:need|have)\\b[^.!?;:—–]{0,120}",
        "en-any-questions" => "\\bif\\s+you\\s+have\\s+any\\s+(?:further\\s+)?questions\\b",
        "ru-hope-helps" => "надеюсь[,.]?\\s+это\\s+поможет",
        "ru-want-me" => "хотите,\\s*я\\s+[^.!?;:—–]{0,120}",
        "ru-any-questions" => "если\\s+у\\s+вас\\s+(?:есть|возникнут|остались)\\s+вопросы",
        "en-great-question" => "\\bgreat\\s+question\\b",
        "ru-great-question" => "отличный\\s+вопрос",
        _ => return None,
    })
}

fn frame_artifact(tag: &str) -> Option<&'static str> {
    Some(match tag {
        "en-great-question" => "\\bgreat\\s+question\\b",
        "ru-great-question" => "отличный\\s+вопрос",
        "en-sure-here" => "\\bsure[,!]?\\s+here(?:\\s+is|'s|\\s+are)\\b",
        _ => return None,
    })
}

const THROAT_CLEARING_FRAMES: &[&str] = &[
    "\\bit\\s+is\\s+worth\\s+noting\\s+that\\b",
    "стоит\\s+отметить\\s*,\\s*что(?![\\p{L}\\p{N}])",
    "важно\\s+(?:понимать|помнить|отметить)\\s*,?\\s*что(?![\\p{L}\\p{N}])",
    "как\\s+мы\\s+видим\\s*,",
    "таким\\s+образом,?\\s+можно\\s+сделать\\s+вывод\\s*,?\\s*что(?![\\p{L}\\p{N}])",
];

const OAICITE_TOKENS: &[&str] = &[
    "【[^】\\n]{0,80}oaicite(?::[^】\\n]{0,80})?】",
    "oaicite:\\{\\{[^{}\\n]{1,80}\\}\\}",
];
const DAGGER_TOKENS: &[&str] = &["【[^】\\n]{0,80}†source[^】\\n]{0,80}】", "†source\\b"];

fn prose_line_fix(line: &str, finding: &Finding) -> Option<String> {
    let tag = tag_of(finding);
    if finding.rule == "prose/chat-artifact" {
        if let Some(sentence) = sentence_artifact(tag) {
            if let Some(deleted) = delete_standalone_sentence(line, sentence) {
                return Some(deleted);
            }
        }
        if let Some(frame) = frame_artifact(tag) {
            return excise_frame(line, frame);
        }
        return None;
    }
    if finding.rule == "prose/ai-rhetoric"
        && matches!(tag, "throat-clearing" | "ru-hollow" | "ru-kancelyarit")
    {
        for frame in THROAT_CLEARING_FRAMES {
            if let Some(fixed) = excise_frame(line, frame) {
                return Some(fixed);
            }
        }
    }
    if finding.rule == "prose/ai-fingerprint" {
        if tag == "copy-wrapper" {
            return delete_copy_wrapper(line);
        }
        if tag == "oaicite-citation" {
            return excise_exact_tokens(line, OAICITE_TOKENS);
        }
        if tag == "dagger-source" {
            return excise_exact_tokens(line, DAGGER_TOKENS);
        }
        if tag == "ai-referrer-url" {
            return strip_ai_referrers(line);
        }
    }
    None
}

/// Node `planProseFixes`: independent per-line subtraction with sequential findings.
pub(crate) fn plan_prose_fixes(lines: &[String], findings: &[Finding]) -> ProseFixPlan {
    let mut plan = ProseFixPlan {
        removed: BTreeSet::new(),
        replaced: BTreeMap::new(),
    };
    let mut by_line: BTreeMap<usize, Vec<&Finding>> = BTreeMap::new();
    for finding in findings {
        if finding.rule != "prose/chat-artifact"
            && finding.rule != "prose/ai-rhetoric"
            && finding.rule != "prose/ai-fingerprint"
        {
            continue;
        }
        by_line.entry(finding.line_no).or_default().push(finding);
    }
    for (line_no, line_findings) in by_line {
        let original = lines.get(line_no - 1).map(String::as_str).unwrap_or("");
        let mut current = original.to_owned();
        for finding in line_findings {
            let Some(fixed) = prose_line_fix(&current, finding) else {
                continue;
            };
            current = fixed;
            if current.is_empty() {
                break;
            }
        }
        if current.is_empty() {
            plan.removed.insert(line_no);
        } else if current != original {
            plan.replaced.insert(line_no, current);
        }
    }
    plan
}
