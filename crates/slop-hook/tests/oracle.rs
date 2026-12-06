use serde_json::Value;

#[test]
fn payload_extraction_matches_node() {
    let fixture: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-hook-payload.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let input = serde_json::to_string(&case["payload"]).unwrap();
        let actual = slop_hook::extract(&input, |path| {
            case["files"]
                .get(path)
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap();
        assert_eq!(actual, case["expected"], "{}", case["name"]);
        let extracted = &actual["extracted"];
        let groups: Vec<&Value> = if actual["shape"] == "apply_patch" {
            extracted.as_array().unwrap().iter().collect()
        } else if extracted.is_null() {
            Vec::new()
        } else {
            vec![extracted]
        };
        for (key, integrity) in [("checks", false), ("checksIntegrity", true)] {
            let mut checks = Vec::new();
            for group in &groups {
                let path = group["filePath"].as_str().unwrap();
                let lines: Vec<String> = serde_json::from_value(group["added"].clone()).unwrap();
                let disk = case["files"].get(path).and_then(Value::as_str);
                let fallback = lines.join("\n");
                let generated_paths: Vec<String> = case["settings"]["generatedPaths"]
                    .as_array()
                    .map(|v| {
                        v.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_owned)
                            .collect()
                    })
                    .unwrap_or_default();
                let generated = slop_core::generated::is_generated_file(
                    path,
                    disk.unwrap_or(&fallback),
                    &slop_core::generated::GeneratedOptions {
                        scan_generated: case["settings"]["scanGenerated"] == true,
                        generated_paths: &generated_paths,
                        ..Default::default()
                    },
                )
                .unwrap();
                let options = slop_core::marker_scan::MarkerOptions {
                    max_length: case["settings"]["maxLength"].as_u64().map(|v| v as usize),
                    ..Default::default()
                };
                let mut found = slop_hook::check_added_with(
                    path,
                    &lines,
                    generated,
                    integrity,
                    &options,
                    |items| {
                        items
                            .into_iter()
                            .filter_map(|mut item| {
                                match case["settings"]["rules"]
                                    .get(&item.rule)
                                    .and_then(Value::as_str)
                                {
                                    Some("off") => return None,
                                    Some("error") => item.severity = slop_core::Severity::Error,
                                    Some("warning") => item.severity = slop_core::Severity::Warning,
                                    _ => {}
                                }
                                Some(item)
                            })
                            .collect()
                    },
                );
                if actual["shape"] != "apply_patch" {
                    if let Some(numbers) = group["lineNos"].as_array() {
                        for finding in &mut found {
                            if let Some(number) =
                                numbers.get(finding.line_no - 1).and_then(Value::as_u64)
                            {
                                finding.line_no = number as usize;
                            }
                        }
                    }
                }
                checks.push(found.iter().map(|f| serde_json::json!({"rule":f.rule,"severity":f.severity.as_str(),"lineNo":f.line_no,"lines":f.lines,"reason":f.reason})).collect::<Vec<_>>());
            }
            assert_eq!(
                serde_json::json!(checks),
                case[key],
                "checks {}",
                case["name"]
            );
        }
    }
}

#[test]
fn undecodable_input_is_not_accepted_as_a_safe_edit() {
    assert!(slop_hook::extract("{not json", |_| None).is_err());
    assert!(slop_hook::extract(
        r#"{"tool_name":"Write","tool_input":{"file_path":"a.ts","content":"\ud800"}}"#,
        |_| None
    )
    .is_err());
}
