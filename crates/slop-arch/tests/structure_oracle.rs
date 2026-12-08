use serde_json::{json, Value};
use slop_arch::{
    analysis::Record,
    structure::{analyze_structure, count_sloc, StructureOptions},
};
use std::collections::HashSet;
#[test]
fn structure_matches_node() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-arch-structure.json")).unwrap();
    for case in &cases {
        let files = case["files"].as_object().unwrap();
        let mut paths: Vec<_> = files.keys().cloned().collect();
        paths.sort_by(|a, b| slop_core::cmp_js_strings(a, b));
        let records: Vec<_> = paths
            .iter()
            .map(|rel| Record {
                rel,
                text: files[rel].as_str().unwrap(),
            })
            .collect();
        for r in &records {
            assert_eq!(
                count_sloc(r.text, r.rel),
                case["sloc"][r.rel].as_u64().unwrap() as usize,
                "sloc {}",
                r.rel
            );
        }
        let scope: Vec<String> = serde_json::from_value(case["paths"].clone()).unwrap();
        let changed: Option<HashSet<String>> = case
            .get("changed")
            .map(|v| serde_json::from_value(v.clone()).unwrap());
        let opts = StructureOptions {
            max_file_lines: case["maxFileLines"].as_u64().unwrap() as usize,
            max_dir_entries: case["maxDirEntries"].as_u64().unwrap() as usize,
            max_function_lines: case
                .get("maxFunctionLines")
                .and_then(|v| v.as_u64())
                .unwrap_or(150) as usize,
            scope_prefixes: &scope,
            changed_files: changed.as_ref(),
        };
        let actual:Vec<_>=analyze_structure(&records,&opts).iter().map(|f|json!({"rel":f.rel,"rule":f.rule,"severity":f.severity.as_str(),"lineNo":f.line_no,"lines":f.lines,"reason":f.reason,"fixHint":f.fix_hint,"picture":f.picture})).collect();
        assert_eq!(json!(actual), case["expected"], "case {}", case["name"]);
    }
}
