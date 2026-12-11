//! Rhythm metrics with an explicit DEFLATE provider; the CLI does not yet enable this mode.
use regress::Regex;
use slop_core::{baseline::js_trim, Finding, Severity};
use std::{collections::HashMap, sync::OnceLock};

macro_rules! pattern {
    ($name:ident, $source:literal $(, $flags:literal)?) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| Regex::with_flags($source, concat!($($flags)?)).unwrap())
        }
    };
}
pattern!(words, r"[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*", "u");
pattern!(word_parts, r"[\p{L}\p{N}]+", "u");
pattern!(sentences, r"[.!?]+(?:\s+|$)");
pattern!(paragraphs, r"\n\s*\n");

fn word_list(text: &str, re: &Regex) -> Vec<String> {
    let units: Vec<_> = text.encode_utf16().collect();
    re.find_from_utf16(&units, 0)
        .map(|m| String::from_utf16_lossy(&units[m.range]))
        .collect()
}
fn split(text: &str, re: &Regex) -> Vec<String> {
    let units: Vec<_> = text.encode_utf16().collect();
    let mut parts = Vec::new();
    let mut start = 0;
    for m in re.find_from_ucs2(&units, 0) {
        parts.push(String::from_utf16_lossy(&units[start..m.range.start]));
        start = m.range.end;
    }
    parts.push(String::from_utf16_lossy(&units[start..]));
    parts
}
fn prose_lines(text: &str, protect: &[String]) -> Vec<String> {
    let normalized = text.replace("\r\n", "\n");
    let lines: Vec<_> = normalized.split('\n').collect();
    let mut frontmatter = js_trim(lines[0]) == "---";
    let mut fence = None;
    let mut result = Vec::new();
    for (i, raw) in lines.iter().enumerate() {
        let trimmed = js_trim(raw);
        if frontmatter {
            if i > 0 && trimmed == "---" {
                frontmatter = false;
            }
            continue;
        }
        let mark = if trimmed.starts_with("```") {
            Some('`')
        } else if trimmed.starts_with("~~~") {
            Some('~')
        } else {
            None
        };
        if let Some(ch) = mark {
            if fence.is_none() {
                fence = Some(ch);
            } else if fence == Some(ch) {
                fence = None;
            }
            continue;
        }
        if fence.is_none() && !trimmed.starts_with('#') && !trimmed.starts_with('|') {
            result.push(super::mask(raw, protect));
        }
    }
    result
}
fn is_exempt(rel: &str, text: &str) -> bool {
    let rel = rel.replace('\\', "/");
    let basename = rel.rsplit('/').next().unwrap_or(&rel);
    if super::matches(super::changelog(), &rel)
        || basename
            .get(..9)
            .is_some_and(|s| s.eq_ignore_ascii_case("changelog"))
    {
        return true;
    }
    text.replace("\r\n", "\n").split('\n').take(10).any(|line| {
        line.to_ascii_lowercase()
            .contains("stop-ai-slop-ignore-file")
            && super::parse_allow(line)
                .is_some_and(|(s, _)| s.contains("*") || s.contains("prose/rhythm-monotony"))
    })
}
/// Runs rhythm checks with an injected raw-DEFLATE length provider.
/// Returns an error rather than silently skipping compression when no provider can reproduce Node.
pub fn check_with_compressor<F>(
    rel: &str,
    text: &str,
    protect: &[String],
    compressor: F,
) -> Result<Vec<Finding>, String>
where
    F: FnOnce(&[u8]) -> Result<usize, String>,
{
    if is_exempt(rel, text) {
        return Ok(Vec::new());
    }
    let rel = rel.replace('\\', "/");
    let lines = prose_lines(text, protect);
    let joined = lines.join("\n");
    let body = js_trim(&joined);
    let tokens = word_list(body, words());
    if tokens.len() < 150 {
        return Ok(Vec::new());
    }
    let mut reasons = Vec::new();
    let counts: Vec<_> = split(body, sentences())
        .into_iter()
        .map(|s| word_list(&s, word_parts()).len())
        .filter(|n| *n >= 4)
        .collect();
    if counts.len() >= 8 {
        let mean = counts.iter().map(|n| *n as f64).sum::<f64>() / counts.len() as f64;
        let variance = counts
            .iter()
            .map(|n| (*n as f64 - mean).powi(2))
            .sum::<f64>()
            / counts.len() as f64;
        let cv = if mean > 0.0 {
            variance.sqrt() / mean
        } else {
            1.0
        };
        if cv < 0.22 {
            reasons.push(format!(
                "uniform sentence cadence (CV={cv:.2} < 0.22 across {} sentences)",
                counts.len()
            ));
        }
    }
    let tokens: Vec<_> = tokens.into_iter().map(|w| w.to_lowercase()).collect();
    let win = 50;
    if tokens.len() >= win * 2 {
        let mut frequencies: HashMap<&str, usize> = HashMap::new();
        for word in &tokens[..win] {
            *frequencies.entry(word).or_default() += 1;
        }
        let windows = tokens.len() - win + 1;
        let mut sum = frequencies.len() as f64 / win as f64;
        for i in 1..windows {
            let old = tokens[i - 1].as_str();
            let n = frequencies.get_mut(old).unwrap();
            *n -= 1;
            if *n == 0 {
                frequencies.remove(old);
            }
            *frequencies.entry(tokens[i + win - 1].as_str()).or_default() += 1;
            sum += frequencies.len() as f64 / win as f64;
        }
        let mattr = sum / windows as f64;
        if mattr < 0.55 {
            reasons.push(format!(
                "low lexical diversity (MATTR-50={mattr:.2} < 0.55)"
            ));
        }
    }
    let paras: Vec<_> = split(body, paragraphs())
        .into_iter()
        .map(|s| word_list(&s, word_parts()).len())
        .filter(|n| *n >= 25)
        .collect();
    for trio in paras.windows(3) {
        if trio.iter().max().unwrap() - trio.iter().min().unwrap() <= 2 {
            reasons.push(format!(
                "3+ consecutive symmetric paragraphs ({}/{}/{} words)",
                trio[0], trio[1], trio[2]
            ));
            break;
        }
    }
    if body.len() >= 600 {
        let ratio = compressor(body.as_bytes())? as f64 / body.len() as f64;
        if ratio < 0.36 {
            reasons.push(format!(
                "high prose repetitiveness (DEFLATE ratio={ratio:.2} < 0.36)"
            ));
        }
    }
    let first = lines.first().cloned().unwrap_or_default();
    Ok(reasons
        .into_iter()
        .map(|reason| {
            Finding::new(
                &rel,
                "prose/rhythm-monotony",
                Severity::Warning,
                1,
                vec![first.clone()],
            )
            .with_reason(reason)
        })
        .collect())
}
