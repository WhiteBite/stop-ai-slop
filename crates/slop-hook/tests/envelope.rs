//! Mirror of tests/hook-payload/dialects.mjs envelope rows; keep in sync by hand.
use serde_json::{json, Value};

fn envelope(payload: Value) -> slop_hook::HookEnvelope {
    slop_hook::normalize_hook_envelope(&payload)
}

#[test]
fn copilot_camel_case_normalizes_onto_snake_contract() {
    let env = envelope(json!({
        "sessionId": "s", "timestamp": 1, "cwd": "/repo",
        "toolName": "create", "toolArgs": { "filePath": "a.ts", "content": "x" }
    }));
    assert_eq!(env.tool_name, json!("create"));
    assert!(env.copilot_native);
    assert_eq!(env.cwd.as_deref(), Some("/repo"));
    assert_eq!(
        env.tool_input,
        json!({ "filePath": "a.ts", "content": "x" })
    );
}

#[test]
fn string_encoded_args_parse_and_broken_args_fall_back() {
    let env = envelope(json!({ "toolName": "create", "toolArgs": "{\"filePath\":\"a.ts\"}" }));
    assert_eq!(env.tool_input, json!({ "filePath": "a.ts" }));
    let broken = envelope(json!({ "toolName": "create", "toolArgs": "{not json" }));
    assert_eq!(broken.tool_input, json!({}));
}

#[test]
fn snake_case_and_string_input() {
    let env = envelope(json!({
        "hook_event_name": "PreToolUse", "session_id": "s", "cwd": "/repo",
        "tool_name": "Write", "tool_input": { "file_path": "a.ts" }
    }));
    assert_eq!(env.tool_name, json!("Write"));
    assert!(!env.copilot_native);
    assert_eq!(env.cwd.as_deref(), Some("/repo"));
    let string_input =
        envelope(json!({ "tool_name": "Write", "tool_input": "{\"file_path\":\"a.ts\"}" }));
    assert_eq!(string_input.tool_input, json!({ "file_path": "a.ts" }));
}

#[test]
fn null_and_edge_payloads() {
    let null_env = envelope(Value::Null);
    assert!(!null_env.copilot_native);
    assert_eq!(null_env.tool_input, json!({}));
    assert_eq!(envelope(json!({ "tool_name": "Write" })).cwd, None);
    assert_eq!(envelope(json!({ "toolName": "x", "cwd": "" })).cwd, None);
    // A payload carrying both spellings is treated as snake_case.
    assert!(
        !envelope(json!({ "toolName": "create", "tool_name": "Write", "tool_input": {} }))
            .copilot_native
    );
    // A present null tool_name counts as defined.
    assert!(
        !envelope(json!({ "toolName": "create", "tool_name": null, "toolArgs": {} }))
            .copilot_native
    );
    // Non-object args fall back to an empty object.
    assert_eq!(
        envelope(json!({ "toolName": "x", "toolArgs": [1, 2] })).tool_input,
        json!({})
    );
    assert_eq!(
        envelope(json!({ "toolName": "x", "toolArgs": 4 })).tool_input,
        json!({})
    );
}

#[test]
fn extraction_uses_normalized_envelope() {
    let copilot = serde_json::to_string(&json!({
        "sessionId": "s", "toolName": "Write",
        "toolArgs": { "filePath": "src/file.ts", "content": "alpha\nalpha\n" }
    }))
    .unwrap();
    let actual = slop_hook::extract(&copilot, |_| None).unwrap();
    assert_eq!(actual["shape"], json!("write"));
    assert_eq!(actual["extracted"]["added"], json!(["alpha", "alpha"]));
    let snake_string = serde_json::to_string(&json!({
        "tool_name": "Write", "tool_input": "{\"file_path\":\"src/file.ts\",\"content\":\"alpha\\nalpha\\n\"}"
    }))
    .unwrap();
    assert_eq!(
        slop_hook::extract(&snake_string, |_| None).unwrap()["extracted"]["added"],
        json!(["alpha", "alpha"])
    );
}
