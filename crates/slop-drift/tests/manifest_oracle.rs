use serde_json::{json, Value};
use slop_drift::manifests::{
    bare_package_name, cargo_deps, declared_js_packages, go_requires, matches_ts_alias, python_deps,
};
use std::collections::HashSet;
fn sorted(values: HashSet<String>) -> Vec<String> {
    let mut v: Vec<_> = values.into_iter().collect();
    v.sort_by(|a, b| slop_core::cmp_js_strings(a, b));
    v
}
#[test]
fn manifests_match_node() {
    let data: Value = serde_json::from_str(include_str!(
        "../../../tests/oracle/v2-drift-manifests.json"
    ))
    .unwrap();
    for c in data["py"].as_array().unwrap() {
        let actual = python_deps(c["pyproject"].as_str(), c["requirements"].as_str());
        assert_eq!(
            json!({"hasManifest":actual.has_manifest,"deps":sorted(actual.deps)}),
            c["expected"],
            "python {c}"
        );
    }
    for c in data["rs"].as_array().unwrap() {
        let actual = cargo_deps(c["text"].as_str());
        assert_eq!(
            json!({"hasManifest":actual.has_manifest,"crates":sorted(actual.crates)}),
            c["expected"],
            "cargo {c}"
        );
    }
    for c in data["go"].as_array().unwrap() {
        let actual = go_requires(c["text"].as_str());
        assert_eq!(
            json!({"hasManifest":actual.has_manifest,"requires":actual.requires}),
            c["expected"],
            "go {c}"
        );
    }
    for c in data["js"].as_array().unwrap() {
        let actual = declared_js_packages(c["packages"].as_array().unwrap());
        assert_eq!(json!(sorted(actual)), c["expected"], "javascript {c}");
    }
    for c in data["bare"].as_array().unwrap() {
        assert_eq!(
            bare_package_name(c["spec"].as_str().unwrap()),
            c["expected"].as_str().unwrap(),
            "bare {c}"
        );
    }
    let aliases: Vec<_> = data["aliases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| slop_arch::resolve::Alias {
            prefix: a["prefix"].as_str().unwrap().into(),
            suffix: a["suffix"].as_str().unwrap().into(),
            wildcard: a["hasWildcard"].as_bool().unwrap(),
            targets: serde_json::from_value(a["targets"].clone()).unwrap(),
        })
        .collect();
    for c in data["alias"].as_array().unwrap() {
        assert_eq!(
            matches_ts_alias(c["spec"].as_str().unwrap(), &aliases),
            c["expected"].as_bool().unwrap(),
            "alias {c}"
        );
    }
}
