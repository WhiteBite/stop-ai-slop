use serde_json::{json, Value};
use slop_clone::{compute, Source};
use slop_core::{profiles::profile_for, Finding};
use slop_integrity::file::is_test_file;
use std::collections::HashSet;

fn serialize(f: &Finding) -> Value {
    json!({"rel": f.rel, "rule": f.rule, "severity": f.severity.as_str(), "lineNo": f.line_no, "lines": f.lines, "reason": f.reason, "fixHint": f.fix_hint,
        "related": f.related.iter().map(|r| json!({"rel":r.rel,"lineNo":r.line_no,"message":r.message})).collect::<Vec<_>>() })
}
#[test]
fn clone_metrics_match_node() {
    let data: Vec<Value> =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-clones.json")).unwrap();
    for case in &data {
        let sources: Vec<_> = case["files"]
            .as_object()
            .unwrap()
            .iter()
            .filter_map(|(rel, text)| {
                if is_test_file(rel) {
                    return None;
                }
                Some(Source {
                    rel,
                    text: text.as_str().unwrap(),
                    profile: profile_for(rel)?,
                })
            })
            .collect();
        let changed = case["changed"].as_array().map(|a| {
            a.iter()
                .map(|s| s.as_str().unwrap().to_owned())
                .collect::<HashSet<_>>()
        });
        let m = compute(
            &sources,
            case["min"].as_u64().unwrap_or(10) as usize,
            changed.as_ref(),
            case["near"].as_bool().unwrap_or(false),
        );
        let expected = &case["expected"];
        assert_eq!(
            json!(m.findings.iter().map(serialize).collect::<Vec<_>>()),
            expected["findings"],
            "{} changed={changed:?}",
            case["name"]
        );
        assert_eq!(
            json!(m.near_findings.iter().map(serialize).collect::<Vec<_>>()),
            expected["nearFindings"],
            "{} changed={changed:?}",
            case["name"]
        );
        assert_eq!(
            m.total_sloc as u64,
            expected["totalSloc"].as_u64().unwrap(),
            "{}",
            case["name"]
        );
        assert_eq!(
            m.duplicated_sloc as u64,
            expected["duplicatedSloc"].as_u64().unwrap(),
            "{}",
            case["name"]
        );
        assert!(
            (m.clone_density_pct - expected["cloneDensityPct"].as_f64().unwrap()).abs() < 1e-10
        );
    }
    assert!(data.len() >= 150);
}
