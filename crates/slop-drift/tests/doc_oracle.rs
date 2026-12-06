use serde_json::{json, Value};
use std::{collections::HashSet, fs};

#[test]
fn documentation_references_match_node() {
    let data: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-drift-docs.json")).unwrap();
    let root = std::fs::canonicalize(std::env::temp_dir())
        .unwrap()
        .join(format!("slop-drift-doc-oracle-{}", std::process::id()));
    for case in data["cases"].as_array().unwrap() {
        let dir = root.join(case["name"].as_str().unwrap());
        for (rel, text) in case["files"].as_object().unwrap() {
            let path = dir.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text.as_str().unwrap()).unwrap();
        }
        let changed: Option<HashSet<String>> = case
            .get("changed")
            .map(|v| serde_json::from_value(v.clone()).unwrap());
        let flags: Option<HashSet<String>> = case
            .get("flags")
            .map(|v| serde_json::from_value(v.clone()).unwrap());
        let actual =
            slop_drift::docs::check_doc_refs(&dir, changed.as_ref(), flags.as_ref()).unwrap();
        let actual: Vec<_> = actual.into_iter().map(|f| json!({"rel":f.rel,"rule":f.rule,"severity":f.severity.as_str(),"lineNo":f.line_no,"lines":f.lines,"reason":f.reason,"fixHint":f.fix_hint})).collect();
        assert_eq!(json!(actual), case["expected"], "{}", case["name"]);
    }
    fs::remove_dir_all(root).unwrap();
}
#[test]
fn invalid_percent_encoding_fails_closed() {
    let dir = std::fs::canonicalize(std::env::temp_dir())
        .unwrap()
        .join(format!("slop-drift-bad-uri-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    for anchor in ["%ZZ", "%+1", "%E0%A4%A"] {
        fs::write(dir.join("AGENTS.md"), format!("[broken](#{anchor})\n")).unwrap();
        assert!(slop_drift::docs::check_doc_refs(&dir, None, None).is_err());
    }
    fs::remove_dir_all(dir).unwrap();
}
