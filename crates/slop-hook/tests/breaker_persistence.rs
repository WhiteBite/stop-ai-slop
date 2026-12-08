#[cfg(unix)]
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);
struct TempDir(PathBuf);
impl TempDir {
    fn new() -> Self {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!(
                "slop-hook-test-{}-{unique}-{}",
                std::process::id(),
                NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
            ));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(unix)]
fn substitute(value: &Value, from: &str, to: &str) -> Value {
    let serialized = serde_json::to_string(value).unwrap();
    let from = serde_json::to_string(from).unwrap();
    let to = serde_json::to_string(to).unwrap();
    serde_json::from_str(&serialized.replace(&from[1..from.len() - 1], &to[1..to.len() - 1]))
        .unwrap()
}

#[cfg(unix)]
#[test]
fn persisted_transitions_match_node() {
    let fixture: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-hook-breaker.json")).unwrap();
    let dir = TempDir::new();
    let state_path = dir.0.join("nested/state.json");
    let file = dir.0.join("src/file.ts").to_str().unwrap().to_owned();
    let now = fixture["now"].as_i64().unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let _ = fs::remove_file(&state_path);
        fs::create_dir_all(state_path.parent().unwrap()).unwrap();
        if let Some(raw) = case["raw"].as_str() {
            fs::write(&state_path, raw).unwrap();
        }
        if !case["initial"].is_null() {
            fs::write(
                &state_path,
                serde_json::to_vec(&substitute(&case["initial"], "<FILE>", &file)).unwrap(),
            )
            .unwrap();
        }
        // Delegate parse errors to avoid discarding JS-compatible state.
        if [
            "corrupt-state",
            "array-state",
            "mixed-invalid-and-expired",
            "cap-200",
        ]
        .iter()
        .any(|name| case["name"] == *name)
        {
            let before = fs::read(&state_path).unwrap();
            assert!(slop_hook::breaker::record_block_at(
                &state_path,
                &file,
                &["x".into()],
                now,
                false
            )
            .is_err());
            assert_eq!(fs::read(&state_path).unwrap(), before);
            continue;
        }
        for (step, expected) in case["steps"]
            .as_array()
            .unwrap()
            .iter()
            .zip(case["expected"].as_array().unwrap())
        {
            let time = now + step["time"].as_i64().unwrap_or(0);
            let result = if step["kind"] == "block" {
                let rules: Vec<String> = serde_json::from_value(step["rules"].clone()).unwrap();
                let record =
                    slop_hook::breaker::record_block_at(&state_path, &file, &rules, time, false)
                        .unwrap();
                record.write_result.unwrap();
                json!({"count":record.count,"tripped":record.tripped})
            } else {
                slop_hook::breaker::record_pass_at(&state_path, &file, time, false)
                    .unwrap()
                    .unwrap();
                Value::Null
            };
            assert_eq!(result, expected["result"], "{}", case["name"]);
            let state = fs::read(&state_path)
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .unwrap_or(Value::Null);
            assert_eq!(
                substitute(&state, &file, "<FILE>"),
                expected["state"],
                "{}",
                case["name"]
            );
        }
    }
}

#[cfg(not(any(unix, windows)))]
#[test]
fn unsupported_persistence_does_not_write() {
    let dir = TempDir::new();
    let state = dir.0.join("state.json");
    let result = slop_hook::breaker::record_block_at(&state, "file.ts", &["x".into()], 1, false);
    assert!(result.map_or(true, |record| record.write_result.is_err()));
    assert!(!state.exists());
}

#[test]
fn disabled_and_io_failure_do_not_authorize_blocked_writes() {
    let dir = TempDir::new();
    let path = dir.0.join("state.json");
    let rules = vec!["x".to_owned()];
    let disabled = slop_hook::breaker::record_block_at(&path, "/file.ts", &rules, 1, true).unwrap();
    assert_eq!(disabled.count, 1);
    assert!(!disabled.tripped);
    assert!(!path.exists());
    fs::create_dir(&path).unwrap();
    assert!(slop_hook::breaker::record_block_at(&path, "/file.ts", &rules, 1, false).is_err());
    assert!(path.is_dir());
}

#[test]
fn unsupported_numeric_state_is_not_overwritten() {
    let dir = TempDir::new();
    let path = dir.0.join("state.json");
    let original = r#"{"x":{"ts":1.5,"count":2}}"#;
    fs::write(&path, original).unwrap();
    assert!(
        slop_hook::breaker::record_block_at(&path, "/file.ts", &["x".into()], 1, false).is_err()
    );
    assert_eq!(fs::read_to_string(path).unwrap(), original);
}

#[test]
fn javascript_special_keys_are_not_overwritten() {
    let dir = TempDir::new();
    let path = dir.0.join("state.json");
    for original in [
        r#"{"__proto__":{"ts":1,"count":2}}"#,
        r#"{"12":{"ts":1,"count":2}}"#,
    ] {
        fs::write(&path, original).unwrap();
        assert!(
            slop_hook::breaker::record_block_at(&path, "/file.ts", &["x".into()], 1, false)
                .is_err()
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }
}

#[test]
fn javascript_valid_lone_surrogate_state_is_delegated_without_changes() {
    let dir = TempDir::new();
    let path = dir.0.join("state.json");
    let original = r#"{"x":{"ts":1,"count":2,"file":"\ud800"}}"#;
    fs::write(&path, original).unwrap();
    assert!(
        slop_hook::breaker::record_block_at(&path, "/file.ts", &["x".into()], 1, false).is_err()
    );
    assert_eq!(fs::read_to_string(path).unwrap(), original);
}
