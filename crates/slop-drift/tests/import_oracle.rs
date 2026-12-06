use serde_json::{json, Value};
use slop_arch::{analysis::Record, config::build_context};
use std::{collections::HashSet, fs};

#[test]
fn unresolved_imports_match_node() {
    let data: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-drift-imports.json")).unwrap();
    let root = std::fs::canonicalize(std::env::temp_dir())
        .unwrap()
        .join(format!("slop-drift-import-oracle-{}", std::process::id()));
    for case in data["cases"].as_array().unwrap() {
        let dir = root.join(case["name"].as_str().unwrap());
        for (rel, text) in case["files"].as_object().unwrap() {
            let path = dir.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text.as_str().unwrap()).unwrap();
        }
        let paths: Vec<String> = serde_json::from_value(case["records"].clone()).unwrap();
        let texts: Vec<String> = paths
            .iter()
            .map(|p| fs::read_to_string(dir.join(p)).unwrap())
            .collect();
        let records: Vec<_> = paths
            .iter()
            .zip(&texts)
            .map(|(rel, text)| Record { rel, text })
            .collect();
        let ctx = build_context(&dir, &paths);
        let changed: Option<HashSet<String>> = case
            .get("changed")
            .map(|v| serde_json::from_value(v.clone()).unwrap());
        let actual =
            slop_drift::imports::check_imports(&dir, &records, &ctx, changed.as_ref()).unwrap();
        let actual: Vec<_> = actual.into_iter().map(|f| json!({"rel":f.rel,"rule":f.rule,"severity":f.severity.as_str(),"lineNo":f.line_no,"lines":f.lines,"reason":f.reason,"fixHint":f.fix_hint})).collect();
        assert_eq!(json!(actual), case["expected"], "{}", case["name"]);
    }
    fs::remove_dir_all(root).unwrap();
}
