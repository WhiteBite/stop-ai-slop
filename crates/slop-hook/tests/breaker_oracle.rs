use serde_json::{json, Value};

#[test]
fn breaker_state_matches_node_transitions() {
    let fixture: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-hook-breaker.json")).unwrap();
    let now = fixture["now"].as_i64().unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        // These cases exercise persistence refusal, not the pure transition API.
        if [
            "corrupt-state",
            "array-state",
            "mixed-invalid-and-expired",
            "cap-200",
        ]
            .iter()
            .any(|name| case["name"] == *name)
        {
            continue;
        }
        let mut state: Value = case.get("initial").cloned().unwrap_or_else(|| {
            case["raw"]
                .as_str()
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or(Value::Null)
        });
        for (i, step) in case["steps"].as_array().unwrap().iter().enumerate() {
            let time = now + step["time"].as_i64().unwrap_or(0);
            let result = if step["kind"] == "block" {
                let rules: Vec<String> = serde_json::from_value(step["rules"].clone()).unwrap();
                let (next, count) =
                    slop_hook::breaker::block(&state, "<FILE>", &rules, time).unwrap();
                state = next;
                json!({"count":count,"tripped":count >= 3})
            } else {
                if let Some(next) = slop_hook::breaker::pass(&state, "<FILE>", time).unwrap() {
                    state = next;
                }
                Value::Null
            };
            assert_eq!(
                json!({"result":result,"state":state}),
                case["expected"][i],
                "{} step {i}",
                case["name"]
            );
        }
    }
}

#[test]
fn unsupported_numeric_state_fails_closed() {
    let state = json!({"<FILE>::x":{"ts":1700000000000.5,"count":1}});
    assert!(slop_hook::breaker::block(&state, "<FILE>", &["x".into()], 1700000000001).is_err());
    let state = json!({"<FILE>::x":{"ts":1700000000000_i64,"count":i64::MAX}});
    assert!(slop_hook::breaker::block(&state, "<FILE>", &["x".into()], 1700000000001).is_err());
}
