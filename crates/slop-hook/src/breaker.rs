//! Pure circuit-breaker state transitions; file I/O and hook integration remain separate.
use serde_json::{json, Map, Value};
use slop_core::cmp_js_strings;

const MAX_ENTRIES: usize = 200;
const TTL_MS: i64 = 10 * 60 * 1000;
const JS_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

fn active(raw: &Value, now: i64) -> Result<Map<String, Value>, String> {
    if !(-JS_SAFE_INTEGER..=JS_SAFE_INTEGER).contains(&now) {
        return Err("unsupported current time".into());
    }
    let mut state = Map::new();
    let Some(entries) = raw.as_object() else {
        return Ok(state);
    };
    for (key, value) in entries {
        let (Some(ts), Some(count)) = (value.get("ts"), value.get("count")) else {
            continue;
        };
        if !ts.is_number() || !count.is_number() {
            continue;
        }
        let ts = ts.as_i64().ok_or("unsupported breaker timestamp")?;
        let count = count.as_i64().ok_or("unsupported breaker count")?;
        if !(-JS_SAFE_INTEGER..=JS_SAFE_INTEGER).contains(&ts)
            || !(-JS_SAFE_INTEGER..JS_SAFE_INTEGER).contains(&count)
        {
            return Err("breaker number outside JavaScript safe integer range".into());
        }
        if i128::from(now) - i128::from(ts) <= i128::from(TTL_MS) {
            state.insert(key.clone(), value.clone());
        }
    }
    Ok(state)
}
fn trim(state: &mut Map<String, Value>) {
    if state.len() <= MAX_ENTRIES {
        return;
    }
    let mut entries: Vec<_> = std::mem::take(state).into_iter().collect();
    entries.sort_by(|a, b| b.1["ts"].as_i64().cmp(&a.1["ts"].as_i64()));
    state.extend(entries.into_iter().take(MAX_ENTRIES));
}
/// Record a block for an already-normalized absolute path. Error means the caller must not silently discard state.
pub fn block(
    raw: &Value,
    normalized_file: &str,
    rules: &[String],
    now: i64,
) -> Result<(Value, i64), String> {
    let mut state = active(raw, now)?;
    let mut rules = rules.to_vec();
    rules.sort_by(|a, b| cmp_js_strings(a, b));
    rules.dedup();
    let key = format!("{}::{}", normalized_file, rules.join(","));
    let count = state
        .get(&key)
        .and_then(|v| v["count"].as_i64())
        .unwrap_or(0)
        .checked_add(1)
        .ok_or("breaker count overflow")?;
    state.insert(
        key,
        json!({"count": count, "ts": now, "file": normalized_file}),
    );
    trim(&mut state);
    Ok((Value::Object(state), count))
}
/// Return `None` when a clean edit does not require a state-file write.
pub fn pass(raw: &Value, normalized_file: &str, now: i64) -> Result<Option<Value>, String> {
    let mut state = active(raw, now)?;
    let prefix = format!("{normalized_file}::");
    let before = state.len();
    state.retain(|key, value| {
        value.get("file").and_then(Value::as_str) != Some(normalized_file)
            && !key.starts_with(&prefix)
    });
    if state.len() == before {
        return Ok(None);
    }
    trim(&mut state);
    Ok(Some(Value::Object(state)))
}
