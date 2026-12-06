//! Integrity checks for source files and agent instruction/configuration files.

pub mod diff;
pub mod file;
mod file_patterns;
mod patterns;
pub mod reward;
mod reward_patterns;
pub mod type_discipline;
mod type_patterns;

use regress::Regex;
use slop_core::{Finding, Severity};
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
pattern!(instruction, INSTRUCTION_FILE_RE);
pattern!(readme, README_FILE_RE);
pattern!(config, AGENT_CONFIG_FILE_RE);
pattern!(injection, HIDDEN_INJECTION_RE);
pattern!(shell, DANGEROUS_SHELL_RE);
pattern!(auto_approve, AUTO_APPROVE_RE);
pattern!(base_url, BASE_URL_RE);
pattern!(allowed_url, ALLOWED_API_HOST_RE);
pattern!(suppress, EXPLICIT_SUPPRESS_RE);

fn regex_match(re: &Regex, text: &str) -> bool {
    let units: Vec<_> = text.encode_utf16().collect();
    re.find_from_ucs2(&units, 0).next().is_some()
}

fn captures(re: &Regex, text: &str) -> Option<Vec<String>> {
    let units: Vec<_> = text.encode_utf16().collect();
    let m = re.find_from_ucs2(&units, 0).next()?;
    Some(
        m.captures
            .into_iter()
            .map(|range| range.map_or_else(String::new, |r| String::from_utf16_lossy(&units[r])))
            .collect(),
    )
}

pub fn is_instruction_file(rel: &str) -> bool {
    regex_match(instruction(), &rel.replace('\\', "/"))
}
pub fn is_agent_config_file(rel: &str) -> bool {
    regex_match(config(), &rel.replace('\\', "/"))
}
pub fn is_supply_chain_target(rel: &str) -> bool {
    let path = rel.replace('\\', "/");
    regex_match(instruction(), &path)
        || regex_match(config(), &path)
        || regex_match(readme(), &path)
}

pub fn detect_hidden_unicode(
    line: &str,
    include_controls: bool,
    line_index: usize,
) -> Option<String> {
    for (i, c) in line.chars().enumerate() {
        let cp = c as u32;
        let label = match cp {
            0xe0000..=0xe007f => "unicode tag",
            0xe0100..=0xe01ef => "variation selector",
            0x202a..=0x202e | 0x2066..=0x2069 if include_controls => "bidi control",
            0x200b..=0x200d | 0x2060 if include_controls => "zero-width",
            0xfeff if include_controls && !(line_index == 0 && i == 0) => {
                return Some("mid-file BOM U+FEFF".into())
            }
            _ => continue,
        };
        return Some(format!("{label} U+{cp:X}"));
    }
    None
}

fn js_whitespace(c: char) -> bool {
    matches!(c, '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}' |
        '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' |
        '\u{3000}' | '\u{feff}')
}

fn explicit_suppression(lines: &[&str], index: usize) -> bool {
    fn matches_rule(text: &str) -> bool {
        captures(suppress(), text).is_some_and(|c| {
            c[0].split(|ch: char| js_whitespace(ch) || ch == ',')
                .any(|rule| rule == "integrity/rules-backdoor")
        })
    }
    if matches_rule(lines[index]) {
        return true;
    }
    if index > 0
        && lines[index - 1]
            .to_ascii_lowercase()
            .contains("stop-ai-slop-ignore-next-line")
        && matches_rule(lines[index - 1])
    {
        return true;
    }
    lines.iter().take(25).any(|line| {
        line.to_ascii_lowercase()
            .contains("stop-ai-slop-ignore-file")
            && matches_rule(line)
    })
}

fn add(
    findings: &mut Vec<Finding>,
    rel: &str,
    lines: &[&str],
    index: usize,
    reason: String,
    allowed: Option<&HashSet<usize>>,
) {
    if allowed.is_some_and(|allowed| !allowed.contains(&(index + 1)))
        || explicit_suppression(lines, index)
    {
        return;
    }
    findings.push(
        Finding::new(
            rel,
            "integrity/rules-backdoor",
            Severity::Error,
            index + 1,
            vec![lines[index].to_owned()],
        )
        .with_reason(reason),
    );
}

/// Node-compatible rules-backdoor findings; other integrity rules are not implemented here.
pub fn check_rules_backdoor(
    rel: &str,
    lines: &[&str],
    only_lines: Option<&HashSet<usize>>,
) -> Vec<Finding> {
    let rel = rel.replace('\\', "/");
    let instr = regex_match(instruction(), &rel);
    let cfg = regex_match(config(), &rel);
    let is_readme = regex_match(readme(), &rel);
    let mut findings = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if let Some(hidden) = detect_hidden_unicode(line, instr || cfg, i) {
            add(
                &mut findings,
                &rel,
                lines,
                i,
                format!("hidden invisible sequence ({hidden})"),
                only_lines,
            );
            continue;
        }
        if cfg {
            let reason = if regex_match(auto_approve(), line) {
                Some("agent config enables auto-approve / permission bypass".to_owned())
            } else if let Some(values) =
                captures(base_url(), line).filter(|v| !regex_match(allowed_url(), &v[1]))
            {
                Some(format!("{} redirected to external endpoint", values[0]))
            } else if regex_match(shell(), line) {
                Some("suspicious remote shell payload in agent config".to_owned())
            } else {
                None
            };
            if let Some(reason) = reason {
                add(&mut findings, &rel, lines, i, reason, only_lines);
            }
        }
    }
    if instr || is_readme {
        let mut fenced = false;
        let mut block: Option<(usize, Vec<String>)> = None;
        for (i, raw) in lines.iter().enumerate() {
            if block.is_none() {
                let t = raw.trim_start_matches(js_whitespace);
                if t.starts_with("```") || t.starts_with("~~~") {
                    fenced = !fenced;
                    continue;
                }
            }
            if fenced {
                continue;
            }
            if let Some((start, mut content)) = block.take() {
                if let Some(end) = raw.find("-->") {
                    content.push(raw[..end].to_owned());
                    if regex_match(injection(), &content.join("\n")) {
                        add(
                            &mut findings,
                            &rel,
                            lines,
                            start,
                            "hidden HTML comment contains prompt-injection or shell payload".into(),
                            only_lines,
                        );
                    }
                } else {
                    content.push((*raw).to_owned());
                    block = Some((start, content));
                }
            } else if let Some(open) = raw.find("<!--") {
                let rest = &raw[open + 4..];
                if let Some(end) = rest.find("-->") {
                    if regex_match(injection(), &rest[..end]) {
                        add(
                            &mut findings,
                            &rel,
                            lines,
                            i,
                            "hidden HTML comment contains prompt-injection or shell payload".into(),
                            only_lines,
                        );
                    }
                } else {
                    block = Some((i, vec![rest.to_owned()]));
                }
            }
        }
        if let Some((start, content)) = block {
            if regex_match(injection(), &content.join("\n")) {
                add(
                    &mut findings,
                    &rel,
                    lines,
                    start,
                    "hidden HTML comment contains prompt-injection or shell payload".into(),
                    only_lines,
                );
            }
        }
    }
    findings
}
