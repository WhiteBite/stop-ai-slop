use serde_json::Value;
use slop_arch::resolve::{resolve_local_import, Alias, Context, TsScope};
fn scopes_of(data: &Value) -> Vec<TsScope> {
    data.as_array()
        .unwrap()
        .iter()
        .map(|s| TsScope {
            dir: s["dir"].as_str().unwrap().into(),
            base_url: s["baseUrl"].as_str().unwrap().into(),
            entries: s["entries"]
                .as_array()
                .unwrap()
                .iter()
                .map(|a| Alias {
                    prefix: a["prefix"].as_str().unwrap().into(),
                    suffix: a["suffix"].as_str().unwrap().into(),
                    wildcard: a["hasWildcard"].as_bool().unwrap(),
                    targets: serde_json::from_value(a["targets"].clone()).unwrap(),
                })
                .collect(),
        })
        .collect()
}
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
    let nested = &data["nested"];
    let nested_files: Vec<String> = serde_json::from_value(nested["files"].clone()).unwrap();
    let mut nested_ctx = Context::new("/repo", &nested_files, ".", vec![], None);
    nested_ctx.scopes = scopes_of(&nested["scopes"]);
    for case in nested["cases"].as_array().unwrap() {
        let from = case["from"].as_str().unwrap();
        let spec = case["spec"].as_str().unwrap();
        let lang = case["lang"].as_str().unwrap();
        let actual = resolve_local_import(from, lang, spec, &nested_ctx);
        assert_eq!(
            actual.as_deref(),
            case["expected"].as_str(),
            "nested {from} {lang} {spec}"
        );
    }
}
