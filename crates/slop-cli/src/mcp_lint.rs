//! Deterministic lint of MCP tool definitions on the tools/list JSON surface.
use regress::Regex;
use serde_json::Value;
use slop_core::{Finding, Severity};
use slop_format::{findings_to_text, to_agent, to_rdjson, AgentOptions, Language};
use std::fs;

pub const DEFAULT_MAX_BYTES: usize = 8 * 1024;
const DESCRIPTION_MAX_CHARS: usize = 500;
const TRIGGER_MIN_WORDS: usize = 3;
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;

const MARKETING_PHRASES: &[&str] = &[
    "seamless", "seamlessly", "powerful", "powerfully", "revolutionary", "revolutionize", "revolutionized",
    "cutting-edge", "cutting edge", "state-of-the-art", "state of the art", "leverage", "leveraging", "leveraged",
    "supercharge", "supercharged", "game-changer", "game changer", "world-class", "best-in-class", "the best",
    "unlock", "unlocking", "unlocked", "unleash", "unleashing", "effortless", "effortlessly", "magical",
    "blazing-fast", "blazing fast", "next-generation", "next generation",
];

const TRIGGER_PATTERN: &str = "\\b(use|using|used|when|whenever|if|unless|until|while|before|after|during|instead|rather|returns?|yield(?:s|ing)?|responds?|outputs?|produces?|e\\.g\\.|i\\.e\\.|such as|for example|versus|vs\\.?|through|via|per|without|within|into|onto|upon|by|from|with|for|at|on|in|to|and|or|not|no|never|only|all|any|each|every|both|whether|once|first|then|next|last|also|as|is|are|was|were|be|been|it|its|this|that|these|those|you|your|we|our|they|their|who|which|what|how|why|where|there|here|than|so|such|too|can|could|will|would|shall|should|may|might|must|do|does|did|have|has|had)\\b|[:;]|->|→|⇒";

const NAME_STOP: &[&str] = &[
    "tool", "use", "this", "the", "a", "an", "to", "for", "and", "of", "in", "on", "with", "by", "is", "are",
    "that", "it", "its", "as", "at", "or", "from",
];

fn phrase_pattern(phrase: &str) -> String {
    let mut out = String::with_capacity(phrase.len() + 8);
    for ch in phrase.chars() {
        if ch == ' ' {
            out.push_str("\\s+");
        } else if "\\^$.|?*+()[]{}".contains(ch) {
            out.push('\\');
            out.push(ch);
        } else {
            out.push(ch);
        }
    }
    format!("\\b{out}\\b")
}

fn is_hidden_cp(cp: u32) -> bool {
    if cp < 0x20 {
        return cp != 0x09 && cp != 0x0a && cp != 0x0d;
    }
    if cp == 0x7f || (0x80..=0x9f).contains(&cp) {
        return true;
    }
    matches!(
        cp,
        0x200b..=0x200f
            | 0x202a..=0x202e
            | 0x2060
            | 0x2066..=0x2069
            | 0xfeff
            | 0xe0000..=0xe007f
            | 0xe0100..=0xe01ef
    )
}

fn hidden_chars(s: &str) -> Vec<String> {
    let mut hits = Vec::new();
    for ch in s.chars() {
        let cp = ch as u32;
        if is_hidden_cp(cp) {
            hits.push(format!("U+{cp:04X}"));
        }
        if hits.len() >= 3 {
            break;
        }
    }
    hits
}

fn words_of(s: &str) -> Vec<String> {
    let mut spaced = String::with_capacity(s.len() + 8);
    let mut prev: Option<char> = None;
    for ch in s.chars() {
        if let Some(p) = prev {
            if (p.is_ascii_lowercase() || p.is_ascii_digit()) && ch.is_ascii_uppercase() {
                spaced.push(' ');
            }
        }
        spaced.push(ch);
        prev = Some(ch);
    }
    spaced
        .to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_owned)
        .collect()
}

fn name_style(name: &str) -> &'static str {
    if name.contains('_') {
        "snake_case"
    } else if name.contains('-') {
        "kebab-case"
    } else if name.chars().any(|c| c.is_ascii_uppercase()) {
        if name.chars().next().is_some_and(|c| c.is_ascii_uppercase()) {
            "PascalCase"
        } else {
            "camelCase"
        }
    } else {
        "lowercase"
    }
}

fn confusable_key(name: &str) -> String {
    name.to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect()
}

struct LintCtx {
    marketing: Vec<(String, Regex)>,
    trigger: Regex,
}

impl LintCtx {
    fn new() -> Self {
        let marketing = MARKETING_PHRASES
            .iter()
            .filter_map(|p| {
                Regex::with_flags(&phrase_pattern(p), "i")
                    .ok()
                    .map(|re| (p.to_string(), re))
            })
            .collect();
        let trigger = Regex::with_flags(TRIGGER_PATTERN, "i").expect("trigger pattern compiles");
        Self { marketing, trigger }
    }
}

fn push(
    findings: &mut Vec<Finding>,
    tool: &Value,
    index: usize,
    rule: &str,
    severity: Severity,
    reason: String,
) {
    let name = tool.get("name").and_then(Value::as_str).filter(|s| !s.is_empty());
    let rel = name.map(str::to_owned).unwrap_or_else(|| format!("tools[{index}]"));
    findings.push(
        Finding::new(rel, rule, severity, index + 1, Vec::new()).with_reason(reason),
    );
}

pub fn lint_tools(tools: &[Value], max_bytes: usize) -> Vec<Finding> {
    let ctx = LintCtx::new();
    let mut findings = Vec::new();

    let named: Vec<(usize, &Value)> = tools
        .iter()
        .enumerate()
        .filter(|(_, t)| t.is_object())
        .collect();

    let mut style_order: Vec<&str> = Vec::new();
    let mut style_counts: Vec<(&str, usize)> = Vec::new();
    for (_, tool) in &named {
        let Some(name) = tool.get("name").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        let style = name_style(name);
        if !style_order.contains(&style) {
            style_order.push(style);
            style_counts.push((style, 0));
        }
        if let Some(entry) = style_counts.iter_mut().find(|(s, _)| *s == style) {
            entry.1 += 1;
        }
    }
    let mut modal_style: Option<&str> = None;
    let mut modal_count = 0usize;
    for (style, count) in &style_counts {
        if *count > modal_count {
            modal_style = Some(style);
            modal_count = *count;
        }
    }
    if modal_count < 2 {
        modal_style = None;
    }
    let styles_mixed = style_counts.len() > 1;

    let mut confusable: Vec<(String, Vec<String>)> = Vec::new();
    for (_, tool) in &named {
        let Some(name) = tool.get("name").and_then(Value::as_str) else { continue };
        let key = confusable_key(name);
        if key.is_empty() {
            continue;
        }
        if let Some(entry) = confusable.iter_mut().find(|(k, _)| *k == key) {
            entry.1.push(name.to_owned());
        } else {
            confusable.push((key, vec![name.to_owned()]));
        }
    }

    for (index, tool) in &named {
        let index = *index;
        let tool = *tool;
        let name = tool.get("name").and_then(Value::as_str).unwrap_or("");
        let description = tool.get("description").and_then(Value::as_str).unwrap_or("");

        let mut hidden: Vec<String> = Vec::new();
        if !name.is_empty() {
            hidden.extend(hidden_chars(name).into_iter().map(|h| format!("name {h}")));
        }
        if !description.is_empty() {
            hidden.extend(hidden_chars(description).into_iter().map(|h| format!("description {h}")));
        }
        if !hidden.is_empty() {
            push(&mut findings, tool, index, "mcp/hidden-chars", Severity::Error, hidden.join(", "));
        }

        if !description.is_empty() {
            let mut reasons: Vec<String> = Vec::new();
            let char_count = description.chars().count();
            if char_count > DESCRIPTION_MAX_CHARS {
                reasons.push(format!("{char_count} chars"));
            }
            let marketing: Vec<String> = ctx
                .marketing
                .iter()
                .filter(|(_, re)| re.find(description).is_some())
                .take(3)
                .map(|(p, _)| format!("\"{p}\""))
                .collect();
            if !marketing.is_empty() {
                reasons.push(format!("marketing: {}", marketing.join(", ")));
            }
            if !reasons.is_empty() {
                push(&mut findings, tool, index, "mcp/verbose-description", Severity::Warning, reasons.join("; "));
            }

            if !name.is_empty() {
                let name_words: std::collections::HashSet<String> = words_of(name).into_iter().collect();
                let desc_words = words_of(description);
                let content: Vec<&String> = desc_words
                    .iter()
                    .filter(|w| !name_words.contains(*w) && !NAME_STOP.contains(&w.as_str()))
                    .collect();
                if !desc_words.is_empty() && desc_words.len() <= 12 && content.is_empty() {
                    let snippet: String = description.chars().take(60).collect();
                    push(&mut findings, tool, index, "mcp/restated-name", Severity::Warning, format!("\"{snippet}\""));
                }
            }

            let word_count = description
                .split_whitespace()
                .filter(|w| w.chars().any(|c| c.is_alphanumeric()))
                .count();
            if word_count >= TRIGGER_MIN_WORDS && ctx.trigger.find(description).is_none() {
                push(
                    &mut findings,
                    tool,
                    index,
                    "mcp/missing-trigger",
                    Severity::Warning,
                    format!("{word_count} words, no use/when/return cue"),
                );
            }
        }

        if !name.is_empty() && styles_mixed {
            if let Some(modal) = modal_style {
                let style = name_style(name);
                if style != modal {
                    push(
                        &mut findings,
                        tool,
                        index,
                        "mcp/name-inconsistent",
                        Severity::Warning,
                        format!("style \"{style}\" vs majority \"{modal}\""),
                    );
                }
            }
            let key = confusable_key(name);
            if !key.is_empty() {
                if let Some((_, group)) = confusable.iter().find(|(k, _)| *k == key) {
                    if group.len() > 1 {
                        let others: Vec<String> = group
                            .iter()
                            .filter(|n| *n != name)
                            .map(|n| format!("\"{n}\""))
                            .collect();
                        if !others.is_empty() {
                            push(
                                &mut findings,
                                tool,
                                index,
                                "mcp/name-inconsistent",
                                Severity::Warning,
                                format!("confusable with {}", others.join(", ")),
                            );
                        }
                    }
                }
            }
        }

        if let Some(properties) = tool
            .get("inputSchema")
            .and_then(Value::as_object)
            .and_then(|s| s.get("properties"))
            .and_then(Value::as_object)
        {
            let missing: Vec<&str> = properties
                .iter()
                .filter(|(_, prop)| {
                    !(prop
                        .get("description")
                        .and_then(Value::as_str)
                        .is_some_and(|d| !d.trim().is_empty()))
                })
                .map(|(key, _)| key.as_str())
                .collect();
            if !missing.is_empty() {
                let shown: Vec<&str> = missing.iter().take(5).copied().collect();
                let mut reason = format!("no description: {}", shown.join(", "));
                if missing.len() > 5 {
                    reason.push_str(&format!(", +{}", missing.len() - 5));
                }
                push(&mut findings, tool, index, "mcp/missing-param-desc", Severity::Warning, reason);
            }
        }

        let bytes = serde_json::to_string(tool).map(|s| s.len()).unwrap_or(0);
        if bytes > max_bytes {
            push(
                &mut findings,
                tool,
                index,
                "mcp/oversized-definition",
                Severity::Warning,
                format!("{bytes} bytes > {max_bytes}"),
            );
        }
    }

    findings
}

fn tools_from_value(value: &Value) -> Option<Vec<Value>> {
    if let Some(arr) = value.as_array() {
        return Some(arr.clone());
    }
    let obj = value.as_object()?;
    if let Some(arr) = obj.get("tools").and_then(Value::as_array) {
        return Some(arr.clone());
    }
    let result = obj.get("result")?.as_object()?;
    result.get("tools").and_then(Value::as_array).cloned()
}

fn parse_tools_json(text: &str) -> Result<Option<Vec<Value>>, String> {
    let parsed = slop_hook::strict_json::parse_value(text).map_err(|_| "invalid JSON".to_owned())?;
    if let Some(tools) = tools_from_value(&parsed) {
        return Ok(Some(tools));
    }
    if let Some(content) = parsed
        .get("result")
        .and_then(|r| r.get("content"))
        .and_then(Value::as_array)
    {
        let text = content
            .iter()
            .find(|item| item.get("type").and_then(Value::as_str) == Some("text"))
            .and_then(|item| item.get("text"))
            .and_then(Value::as_str);
        if let Some(text) = text {
            let inner = slop_hook::strict_json::parse_value(text).map_err(|_| "invalid JSON".to_owned())?;
            if let Some(tools) = tools_from_value(&inner) {
                return Ok(Some(tools));
            }
        }
    }
    Ok(None)
}

fn read_tools_file(path: &str) -> Result<Vec<Value>, String> {
    let abs = std::env::current_dir()
        .map_err(|e| e.to_string())?
        .join(path);
    let meta = match fs::metadata(&abs) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(format!("path does not exist: {}", abs.display()));
        }
        Err(error) => return Err(format!("{}: {error}", abs.display())),
    };
    if !meta.is_file() {
        return Err("path is not a file".into());
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err("tools/list JSON exceeds 4 MiB".into());
    }
    let text = fs::read_to_string(&abs).map_err(|e| format!("read failed: {e}"))?;
    match parse_tools_json(&text)? {
        Some(tools) => Ok(tools),
        None => Err("no tools array found in input".into()),
    }
}

pub fn call(args: Option<&Value>, lang: Language) -> Result<String, String> {
    let obj = args.and_then(Value::as_object).ok_or("tool arguments must be an object")?;
    let tools = if let Some(value) = obj.get("tools") {
        value.as_array().ok_or("tools must be an array")?.clone()
    } else if let Some(value) = obj.get("json") {
        let text = value.as_str().ok_or("json must be a string")?;
        parse_tools_json(text)?.ok_or("no tools array found in input")?
    } else {
        let path = obj.get("path").and_then(Value::as_str).ok_or("path must be a string")?;
        read_tools_file(path)?
    };
    let max_bytes = obj
        .get("maxBytes")
        .and_then(Value::as_f64)
        .map(|n| n as usize)
        .unwrap_or(DEFAULT_MAX_BYTES);
    let format = obj.get("format").and_then(Value::as_str).unwrap_or("agent");
    let findings = lint_tools(&tools, max_bytes);
    let text = match format {
        "json" => to_rdjson(&findings),
        "text" => findings_to_text(&findings, false, lang),
        _ => to_agent(
            &findings,
            AgentOptions {
                language: lang,
                ..Default::default()
            },
        ),
    };
    Ok(text)
}
