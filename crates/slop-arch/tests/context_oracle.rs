use serde_json::{json, Value};
use slop_arch::{
    barrel::detect_barrel_target,
    config::{build_context, parse_go_module, parse_ts_paths},
    resolve::Context,
};
#[test]
fn contexts_and_barrels_match_node() {
    let data: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-arch-context.json")).unwrap();
    for c in data["tsCases"].as_array().unwrap() {
        let text = c["text"].as_str().unwrap();
        let actual = parse_ts_paths(text);
        let actual = json!({"baseUrl":actual.base_url,"entries":actual.entries.iter().map(|e|json!({"prefix":e.prefix,"suffix":e.suffix,"hasWildcard":e.wildcard,"targets":e.targets})).collect::<Vec<_>>()});
        assert_eq!(actual, c["expected"], "tsconfig: {text:?}");
    }
    for c in data["goCases"].as_array().unwrap() {
        let text = c["text"].as_str().unwrap();
        assert_eq!(
            parse_go_module(text).as_deref(),
            c["expected"].as_str(),
            "go.mod: {text:?}"
        );
    }
    let files: Vec<String> = serde_json::from_value(data["files"].clone()).unwrap();
    let ctx = Context::new("/repo", &files, ".", vec![], None);
    for c in data["barrels"].as_array().unwrap() {
        let rel = c["rel"].as_str().unwrap();
        let text = c["text"].as_str().unwrap();
        assert_eq!(
            json!(detect_barrel_target(rel, text, &ctx)),
            c["expected"],
            "barrel: {rel} {text:?}"
        );
    }
}
#[test]
fn first_existing_config_wins_even_if_invalid() {
    let path = std::fs::canonicalize(std::env::temp_dir())
        .unwrap()
        .join(format!("slop-arch-context-{}", std::process::id()));
    std::fs::create_dir_all(&path).unwrap();
    std::fs::write(
        path.join("jsconfig.json"),
        r#"{"compilerOptions":{"baseUrl":"ok"}}"#,
    )
    .unwrap();
    std::fs::write(path.join("tsconfig.json"), "not json").unwrap();
    std::fs::write(path.join("go.mod"), "module example.org/app\n").unwrap();
    let ctx = build_context(&path, &[]);
    assert_eq!(ctx.base_url, ".");
    assert_eq!(ctx.go_module.as_deref(), Some("example.org/app"));
    std::fs::remove_file(path.join("tsconfig.json")).unwrap();
    assert_eq!(build_context(&path, &[]).base_url, "ok");
    std::fs::remove_dir_all(path).unwrap();
}
