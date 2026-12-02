//! Restricted stop guard: receipt and transcript cases delegate to Node.
use crate::pre_tool::hook_config;
use crate::{
    config::Config,
    root_dir,
    stop_guard_data::{CLAIM, SYCOPHANCY, TAMPER},
};
use regress::Regex;
use serde_json::Value;
use slop_core::{baseline::js_trim, Finding, Severity};
use slop_format::{fails_gate, findings_to_text, Language};
use std::io::{self, Read, Write};

fn matches(text: &str, pattern: (&str, &str)) -> Result<Option<String>, ()> {
    let regex = Regex::with_flags(pattern.0, pattern.1).map_err(|_| ())?;
    let units: Vec<_> = text.encode_utf16().collect();
    let Some(m) = regex.find_from_ucs2(&units, 0).next() else {
        return Ok(None);
    };
    Ok(Some(
        String::from_utf16(&units[m.start()..m.end()]).map_err(|_| ())?,
    ))
}

fn js_prefix(text: &str, count: usize) -> Result<String, ()> {
    let units: Vec<_> = text.encode_utf16().take(count).collect();
    String::from_utf16(&units).map_err(|_| ())
}

fn payload(raw: &str) -> Result<(String, Vec<String>), ()> {
    let trimmed = js_trim(raw);
    if !trimmed.starts_with('{') {
        return Ok((trimmed.into(), Vec::new()));
    }
    let object: Value = serde_json::from_str(trimmed).map_err(|_| ())?;
    let obj = object.as_object().ok_or(())?;
    match obj.get("transcript_path") {
        None | Some(Value::Null) | Some(Value::String(_))
            if obj
                .get("transcript_path")
                .and_then(Value::as_str)
                .unwrap_or("")
                .is_empty() => {}
        _ => return Err(()),
    }
    let value = ["last_assistant_message", "message", "text"]
        .iter()
        .find_map(|key| obj.get(*key).filter(|v| !v.is_null()));
    let message = match value {
        None => "",
        Some(Value::String(s)) => s,
        _ => return Err(()),
    };
    let commands = match obj.get("commands") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| item.as_str().map(str::to_owned).ok_or(()))
            .collect::<Result<Vec<_>, _>>()?,
        _ => return Err(()),
    };
    Ok((message.into(), commands))
}

fn evaluate(raw: &str, config: &Config) -> Result<Vec<Finding>, ()> {
    let (message, commands) = payload(raw)?;
    if matches(&message, CLAIM)?.is_some() {
        return Err(());
    }
    let mut findings = Vec::new();
    if let Some(found) = matches(&message, SYCOPHANCY)? {
        let trimmed = js_trim(&found);
        let mut finding = Finding::new(
            "<stop-hook>",
            "epistemic/sycophancy",
            Severity::Warning,
            1,
            vec![trimmed.to_owned()],
        );
        finding.reason = Some(format!("reflexive sycophantic opener: \"{trimmed}\""));
        findings.push(finding);
    }
    for command in commands {
        for &(tag, pattern, flags) in TAMPER {
            if matches(&command, (pattern, flags))?.is_some() {
                let mut finding = Finding::new(
                    "<stop-hook>",
                    "epistemic/shell-tamper",
                    Severity::Error,
                    1,
                    vec![command.clone()],
                );
                finding.reason = Some(format!(
                    "shell bypass/tamper ({tag}): {}",
                    js_prefix(&command, 80)?
                ));
                findings.push(finding);
                break;
            }
        }
    }
    Ok(config.apply(findings))
}

pub fn run(lang: Language) -> Option<u8> {
    let root = root_dir().ok()?;
    let config = hook_config(&root)?;
    let mut bytes = Vec::new();
    io::stdin().read_to_end(&mut bytes).ok()?;
    let raw = std::str::from_utf8(&bytes).ok()?;
    let findings = evaluate(raw, &config).ok()?;
    let result = findings_to_text(&findings, false, lang);
    writeln!(io::stdout().lock(), "{result}").ok()?;
    Some(u8::from(fails_gate(&findings, false)))
}
