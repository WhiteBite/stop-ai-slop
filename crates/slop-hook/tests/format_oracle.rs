use serde_json::Value;
use slop_core::{Finding, Severity};
use slop_format::Language;

#[test]
fn hook_messages_and_banners_match_node() {
    let fixture: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-hook-format.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let file = case["file"].as_str().unwrap();
        let findings: Vec<_> = case["findings"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| {
                Finding::new(
                    file,
                    f["rule"].as_str().unwrap(),
                    match f["severity"].as_str().unwrap() {
                        "error" => Severity::Error,
                        "warning" => Severity::Warning,
                        "advisory" => Severity::Advisory,
                        other => panic!("unexpected severity {other}"),
                    },
                    f["lineNo"].as_u64().unwrap() as usize,
                    serde_json::from_value(f["lines"].clone()).unwrap(),
                )
            })
            .collect();
        for (key, lang) in [("en", Language::En), ("ru", Language::Ru)] {
            let actual = slop_hook::format_hook_findings(
                file,
                &findings,
                case["patch"].as_bool().unwrap(),
                "slop-gate",
                lang,
            );
            assert_eq!(
                actual,
                case["expected"][key].as_str().unwrap(),
                "{} {key}",
                case["name"]
            );
        }
    }
    for banner in fixture["banners"].as_array().unwrap() {
        let lang = if banner["lang"] == "en" {
            Language::En
        } else {
            Language::Ru
        };
        let rules: Vec<String> = serde_json::from_value(banner["rules"].clone()).unwrap();
        let actual = slop_hook::format_loop_banner(
            banner["file"].as_str().unwrap(),
            &rules,
            banner["count"].as_i64().unwrap(),
            lang,
        );
        assert_eq!(actual, banner["expected"].as_str().unwrap());
    }
}
