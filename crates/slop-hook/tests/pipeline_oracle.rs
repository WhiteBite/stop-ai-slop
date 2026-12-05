use serde_json::{json, Value};
use slop_core::{
    generated::{is_generated_file, GeneratedOptions},
    marker_scan::MarkerOptions,
    Severity,
};
use slop_format::Language;

#[test]
fn composed_payload_checks_and_messages_match_node() {
    let fixture: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-hook-payload.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let payload = serde_json::to_string(&case["payload"]).unwrap();
        let generated_paths: Vec<String> = case["settings"]["generatedPaths"]
            .as_array()
            .map(|v| {
                v.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let options = MarkerOptions {
            max_length: case["settings"]["maxLength"].as_u64().map(|v| v as usize),
            ..Default::default()
        };
        for (key, integrity) in [("checks", false), ("checksIntegrity", true)] {
            let groups = slop_hook::evaluate_with(
                &payload,
                |path| {
                    case["files"]
                        .get(path)
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                },
                |path, added| {
                    let disk = case["files"].get(path).and_then(Value::as_str);
                    let fallback = added.join("\n");
                    is_generated_file(
                        path,
                        disk.unwrap_or(&fallback),
                        &GeneratedOptions {
                            scan_generated: case["settings"]["scanGenerated"] == true,
                            generated_paths: &generated_paths,
                            ..Default::default()
                        },
                    )
                    .unwrap()
                },
                integrity,
                &options,
                |_, items| {
                    items
                        .into_iter()
                        .filter_map(|mut item| {
                            match case["settings"]["rules"]
                                .get(&item.rule)
                                .and_then(Value::as_str)
                            {
                                Some("off") => return None,
                                Some("error") => item.severity = Severity::Error,
                                Some("warning") => item.severity = Severity::Warning,
                                _ => {}
                            }
                            Some(item)
                        })
                        .collect()
                },
            )
            .unwrap_or_else(|e| panic!("{}: {e}", case["name"]));
            let found: Vec<_> = groups.iter().map(|group| group.findings.iter().map(|f| json!({"rule":f.rule,"severity":f.severity.as_str(),"lineNo":f.line_no,"lines":f.lines,"reason":f.reason})).collect::<Vec<_>>()).collect();
            assert_eq!(json!(found), case[key], "{} {key}", case["name"]);
            for (name, lang) in [("en", Language::En), ("ru", Language::Ru)] {
                let messages: Vec<_> = groups
                    .iter()
                    .map(|group| {
                        (!group.findings.is_empty()).then(|| {
                            slop_hook::format_hook_findings(
                                &group.file_path,
                                &group.findings,
                                group.patch,
                                "slop-gate",
                                lang,
                            )
                        })
                    })
                    .collect();
                assert_eq!(
                    json!(messages),
                    case["messages"][name][key],
                    "{} {key} {name}",
                    case["name"]
                );
            }
        }
    }
}

#[test]
fn unsupported_negative_positions_require_fallback() {
    let payload = json!({"tool_name":"MultiEdit", "tool_input":{"file_path":"a.ts", "edits":[
        {"old_string":"a\nb\nc\nd", "new_string":"a"},
        {"old_string":"a", "new_string":"// first\n// second"}
    ]}})
    .to_string();
    let result = slop_hook::evaluate_with(
        &payload,
        |_| Some("a\nb\nc\nd".into()),
        |_, _| false,
        false,
        &Default::default(),
        |_, v| v,
    );
    assert!(result.is_err());
}
