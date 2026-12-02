//! Circuit-breaker transitions and experimental state-file persistence.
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
        // Delegate JS-specific object keys to avoid changing semantics.
        let array_index = key
            .parse::<u32>()
            .ok()
            .is_some_and(|n| n != u32::MAX && n.to_string() == *key);
        if key == "__proto__" || array_index {
            return Err("unsupported JavaScript object key in breaker state".into());
        }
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

/// Result of a block decision. State-write failures do not turn a block into a pass;
/// the caller can report or log the failure independently of the decision.
#[derive(Debug)]
pub struct BlockRecord {
    pub count: i64,
    pub tripped: bool,
    pub write_result: std::io::Result<()>,
}

fn read_state(path: &std::path::Path) -> Result<Value, String> {
    match std::fs::read(path) {
        Err(_) => Ok(Value::Null),
        // Delegate parse errors because serde_json rejects some valid JS values.
        Ok(bytes) => serde_json::from_str(&String::from_utf8_lossy(&bytes))
            .map_err(|_| "unsupported or invalid breaker JSON".to_owned()),
    }
}

fn write_state(path: &std::path::Path, state: &Value) -> std::io::Result<()> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, serde_json::to_vec(state)?)
}

/// Persist a block at a caller-selected path using an already-normalized absolute
/// filename. Unreadable/missing state is treated as empty as in Node; JSON or unsupported
/// numeric state returns an error before any write so a caller can fall back.
/// This currently has Node's non-transactional read/write semantics and is not
/// race-free; only the opt-in experimental native hook uses it.
pub fn record_block_at(
    state_path: &std::path::Path,
    normalized_file: &str,
    rules: &[String],
    now: i64,
    disabled: bool,
) -> Result<BlockRecord, String> {
    if disabled {
        return Ok(BlockRecord {
            count: 1,
            tripped: false,
            write_result: Ok(()),
        });
    }
    let (state, count) = block(&read_state(state_path)?, normalized_file, rules, now)?;
    let write_result = write_state(state_path, &state);
    Ok(BlockRecord {
        count,
        tripped: count >= 3,
        write_result,
    })
}

/// Persist a passing transition only when there are entries for this file.
/// The outer error is an unsupported state; the inner result reports I/O failure.
pub fn record_pass_at(
    state_path: &std::path::Path,
    normalized_file: &str,
    now: i64,
    disabled: bool,
) -> Result<std::io::Result<()>, String> {
    if disabled {
        return Ok(Ok(()));
    }
    let state = pass(&read_state(state_path)?, normalized_file, now)?;
    Ok(match state {
        Some(state) => write_state(state_path, &state),
        None => Ok(()),
    })
}
