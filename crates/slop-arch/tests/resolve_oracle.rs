use serde_json::Value;
use slop_arch::resolve::{resolve_local_import, Alias, Context};
#[test]
fn resolution_matches_node() {
    let data: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-arch-resolve.json")).unwrap();
    let files: Vec<String> = serde_json::from_value(data["files"].clone()).unwrap();
    let aliases = data["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| Alias {
            prefix: a["prefix"].as_str().unwrap().into(),
            suffix: a["suffix"].as_str().unwrap().into(),
            wildcard: a["hasWildcard"].as_bool().unwrap(),
            targets: serde_json::from_value(a["targets"].clone()).unwrap(),
        })
        .collect();
    let ctx = Context::new(
        "/repo",
        &files,
        ".",
        aliases,
        Some("example.org/app".into()),
    );
    for case in data["cases"].as_array().unwrap() {
        let from = case["from"].as_str().unwrap();
        let spec = case["spec"].as_str().unwrap();
        let lang = case["lang"].as_str().unwrap();
        let actual = resolve_local_import(from, lang, spec, &ctx);
        assert_eq!(
            actual.as_deref(),
            case["expected"].as_str(),
            "{from} {lang} {spec}"
        );
    }
}
