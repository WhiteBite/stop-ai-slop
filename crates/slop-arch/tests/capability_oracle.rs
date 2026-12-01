use serde_json::{json, Value};
use slop_arch::{
    advanced::{check_forbidden_capabilities, CapabilityRule},
    analysis::Record,
};
use std::collections::HashSet;
#[test]
fn capabilities_match_node() {
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../../tests/oracle/v2-arch-capability.json"
    ))
    .unwrap();
    for c in &cases {
        let records = c["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| Record {
                rel: r["rel"].as_str().unwrap(),
                text: r["text"].as_str().unwrap(),
            })
            .collect::<Vec<_>>();
        let rules = c["rules"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| CapabilityRule {
                name: r["name"].as_str().unwrap().into(),
                patterns: if let Some(s) = r["match"].as_str() {
                    vec![s.into()]
                } else {
                    serde_json::from_value(r["match"].clone()).unwrap()
                },
                forbid: serde_json::from_value(r["forbid"].clone()).unwrap(),
            })
            .collect::<Vec<_>>();
        let changed: Option<HashSet<String>> = c
            .get("changed")
            .map(|v| serde_json::from_value(v.clone()).unwrap());
        let findings = check_forbidden_capabilities(&records, &rules, changed.as_ref());
        let actual:Vec<_>=findings.iter().map(|f|json!({"rel":f.rel,"rule":f.rule,"severity":f.severity.as_str(),"lineNo":f.line_no,"lines":f.lines,"reason":f.reason})).collect();
        assert_eq!(json!(actual), c["expected"], "case {}", c["name"]);
    }
}
