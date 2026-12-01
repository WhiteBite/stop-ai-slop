use serde_json::{json, Value};
use slop_arch::imports::extract_raw_imports;
#[test]
fn imports_match_node() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-arch-imports.json")).unwrap();
    for case in &cases {
        let rel = case["rel"].as_str().unwrap();
        let text = case["text"].as_str().unwrap();
        let imports = extract_raw_imports(rel, text);
        let actual = json!({"lang":imports.lang,"imports":imports.imports.iter().map(|i| json!({"spec":i.spec,"lineNo":i.line_no,"kind":i.kind,"weight":i.weight,"symbols":i.symbols})).collect::<Vec<_>>()});
        assert_eq!(actual, case["expected"], "{rel} {text:?}");
    }
    assert!(cases.len() > 500);
}
