//! Conservative JSON validation before a native hook can authorize an event.
use serde_json::Value;
use std::collections::HashSet;

const MAX_ITEMS: usize = 100_000;
const MAX_DEPTH: usize = 64;

pub fn parse_object(text: &str) -> Result<Value, String> {
    let value = parse_value(text)?;
    if !value.is_object() {
        return Err("hook payload must be an object".into());
    }
    Ok(value)
}

pub fn parse_value(text: &str) -> Result<Value, String> {
    let value: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let mut pending = vec![&value];
    let mut seen = 0usize;
    while let Some(value) = pending.pop() {
        seen += 1;
        if seen > MAX_ITEMS {
            return Err("JSON exceeds value limit".into());
        }
        match value {
            Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    if !f.is_finite() {
                        return Err("invalid JSON number".into());
                    }
                }
            }
            Value::String(s) if s.contains('\0') => return Err("JSON string contains NUL".into()),
            Value::Array(items) => pending.extend(items),
            Value::Object(items) => {
                if items.keys().any(|k| k.contains('\0')) {
                    return Err("JSON key contains NUL".into());
                }
                pending.extend(items.values());
            }
            _ => (),
        }
        if seen + pending.len() > MAX_ITEMS {
            return Err("JSON exceeds value limit".into());
        }
    }
    let bytes = text.as_bytes();
    let mut stack: Vec<Option<HashSet<String>>> = Vec::new();
    let mut i = 0usize;
    let mut keys = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'"' => {
                let start = i;
                i += 1;
                while i < bytes.len() {
                    if bytes[i] == b'\\' {
                        i += 2;
                    } else if bytes[i] == b'"' {
                        break;
                    } else {
                        i += 1;
                    }
                }
                let mut next = i + 1;
                while next < bytes.len() && matches!(bytes[next], b' ' | b'\t' | b'\r' | b'\n') {
                    next += 1;
                }
                if bytes.get(next) == Some(&b':') {
                    keys += 1;
                    if keys > MAX_ITEMS {
                        return Err("JSON exceeds key limit".into());
                    }
                    let key: String =
                        serde_json::from_str(&text[start..=i]).map_err(|e| e.to_string())?;
                    let set = stack
                        .last_mut()
                        .and_then(Option::as_mut)
                        .ok_or("invalid key")?;
                    if !set.insert(key) {
                        return Err("duplicate JSON key".into());
                    }
                }
            }
            b'{' | b'[' => {
                stack.push(if bytes[i] == b'{' {
                    Some(HashSet::new())
                } else {
                    None
                });
                if stack.len() > MAX_DEPTH {
                    return Err("JSON exceeds depth limit".into());
                }
            }
            b'}' | b']' => {
                stack.pop();
            }
            _ => (),
        }
        i += 1;
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::{parse_object, parse_value};
    #[test]
    fn reject_duplicates_unicode_limits_and_wrong_roots() {
        for input in [
            "[]",
            "null",
            "{bad",
            r#"{"x":1,"\u0078":2}"#,
            r#"{"x":"\u0000"}"#,
            r#"{"x":"\ud800"}"#,
            r#"{"x":1e999}"#,
        ] {
            assert!(parse_object(input).is_err(), "{input}");
        }
        assert!(parse_object(r#"{"x":"\\u0000", "emoji":"😀"}"#).is_ok());
        assert!(parse_value(r#"[1,{"x":2}]"#).is_ok());
        assert!(parse_value(r#"[{"x":1,"x":2}]"#).is_err());
        assert!(parse_object(&format!("{{\"x\":{}0{}}}", "[".repeat(64), "]".repeat(64))).is_err());
        assert!(parse_object(&format!("{{\"x\":[{}]}}", "0,".repeat(100_000) + "0")).is_err());
    }
}
