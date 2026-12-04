//! Experimental prompt guard; unsupported JSON is delegated to Node.
use crate::prompt_guard_data::{CONTEXT, PATTERN};
use serde_json::Value;
use slop_core::baseline::js_trim;
use std::io::{self, Read, Write};

fn output(raw: &str) -> Result<Option<String>, ()> {
    let trimmed = js_trim(raw);
    let mut is_json = false;
    let prompt = if trimmed.starts_with('{') {
        let data = slop_hook::strict_json::parse_object(trimmed).map_err(|_| ())?;
        let value = ["prompt", "user_prompt", "text"]
            .iter()
            .find_map(|key| data.get(key).filter(|v| !v.is_null()));
        is_json = true;
        match value {
            None => String::new(),
            Some(Value::String(text)) => text.clone(),
            _ => return Err(()),
        }
    } else {
        trimmed.to_owned()
    };
    let regex = regress::Regex::with_flags(PATTERN.0, PATTERN.1).map_err(|_| ())?;
    let units: Vec<_> = prompt.encode_utf16().collect();
    if regex.find_from_ucs2(&units, 0).next().is_none() {
        return Ok(None);
    }
    if is_json {
        Ok(Some(serde_json::json!({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": CONTEXT}}).to_string()))
    } else {
        Ok(Some(CONTEXT.to_owned()))
    }
}

pub fn run() -> Option<u8> {
    let mut input = Vec::new();
    io::stdin()
        .take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut input)
        .ok()?;
    if input.len() > 4 * 1024 * 1024 || input.contains(&0) {
        return None;
    }
    let response = output(std::str::from_utf8(&input).ok()?).ok()?;
    if let Some(text) = response {
        let mut stdout = io::stdout().lock();
        writeln!(stdout, "{text}").ok()?;
    }
    Some(0)
}
