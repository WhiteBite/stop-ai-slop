use serde_json::{json, Value};
use slop_core::generated::GeneratedOptions;
use std::{collections::HashSet, fs};

#[test]
fn meta_artifacts_match_node() {
    let data: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-meta.json")).unwrap();
    let root = std::fs::canonicalize(std::env::temp_dir())
        .unwrap()
        .join(format!("slop-drift-meta-oracle-{}", std::process::id()));
    for case in data["cases"].as_array().unwrap() {
        let dir = root.join(case["name"].as_str().unwrap());
        let mut files = case["files"].as_object().unwrap().clone();
        if let Some(extra) = case.get("extraFiles").and_then(Value::as_object) {
            for (k, v) in extra {
                files.insert(k.clone(), v.clone());
            }
        }
        for (rel, text) in &files {
            let path = dir.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text.as_str().unwrap()).unwrap();
        }
        let changed: Option<HashSet<String>> = case
            .get("changed")
            .map(|v| serde_json::from_value(v.clone()).unwrap());
        let extra: Vec<String> = case
            .get("metaArtifactPaths")
            .map(|v| serde_json::from_value(v.clone()).unwrap())
            .unwrap_or_default();
        let generated = GeneratedOptions::default();
        let actual = slop_drift::meta::check_meta_files(
            &dir,
            &[".".to_owned()],
            changed.as_ref(),
            &generated,
            &|_| false,
            &extra,
        )
        .unwrap();
        let mut actual: Vec<_> = actual
            .into_iter()
            .map(|f| {
                json!({"rel":f.rel,"line":f.line_no,"rule":f.rule,"severity":f.severity.as_str()})
            })
            .collect();
        actual.sort_by(|a, b| {
            let key = |v: &Value| {
                (
                    v["rel"].as_str().unwrap_or("").to_owned(),
                    v["line"].as_u64().unwrap_or(0),
                    v["rule"].as_str().unwrap_or("").to_owned(),
                )
            };
            key(a).cmp(&key(b))
        });
        assert_eq!(json!(actual), case["expected"], "{}", case["name"]);
    }
    fs::remove_dir_all(root).unwrap();
}
