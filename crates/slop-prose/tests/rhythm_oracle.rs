use serde_json::{json, Value};
use std::cell::Cell;

#[test]
fn rhythm_components_match_node_with_recorded_deflate_lengths() {
    let data: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-prose-rhythm.json")).unwrap();
    let mut compressed = 0;
    for case in data["cases"].as_array().unwrap() {
        let rel = case["rel"].as_str().unwrap();
        let text = case["text"].as_str().unwrap();
        let terms: Vec<String> = case
            .get("protectTerms")
            .map(|v| serde_json::from_value(v.clone()).unwrap())
            .unwrap_or_default();
        let used = Cell::new(false);
        let actual = if case["rhythm"] == true {
            slop_prose::rhythm::check_with_compressor(rel, text, &terms, |input| {
                used.set(true);
                assert_eq!(
                    input,
                    case["compressionInput"].as_str().unwrap().as_bytes(),
                    "{}",
                    case["name"]
                );
                Ok(case["compressedLength"].as_u64().unwrap() as usize)
            })
            .unwrap()
        } else {
            vec![]
        };
        if used.get() {
            compressed += 1;
        }
        let actual: Vec<_> = actual.into_iter().map(|f| json!({"rel":f.rel,"rule":f.rule,"severity":f.severity.as_str(),"lineNo":f.line_no,"lines":f.lines,"reason":f.reason})).collect();
        assert_eq!(json!(actual), case["expected"], "{}", case["name"]);
    }
    assert!(compressed > 20);
}

#[test]
fn unavailable_compression_fails_closed_but_short_prose_does_not_need_it() {
    let missing = |_: &[u8]| Err("DEFLATE unavailable".to_owned());
    assert!(slop_prose::rhythm::check_with_compressor(
        "doc.md",
        &"word ".repeat(200),
        &[],
        missing
    )
    .is_err());
    assert!(
        slop_prose::rhythm::check_with_compressor("doc.md", "short text", &[], missing)
            .unwrap()
            .is_empty()
    );
}

#[cfg(feature = "node-deflate")]
#[test]
fn node_derived_compressor_matches_rhythm_fixtures() {
    let data: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-prose-rhythm.json")).unwrap();
    for case in data["cases"].as_array().unwrap() {
        let input = case["compressionInput"].as_str().unwrap();
        let length = slop_prose::node_deflate::compressed_length(input.as_bytes()).unwrap();
        assert_eq!(
            length,
            case["compressedLength"].as_u64().unwrap() as usize,
            "{}",
            case["name"]
        );
        if case["rhythm"] != true {
            continue;
        }
        let terms: Vec<String> = case
            .get("protectTerms")
            .map(|v| serde_json::from_value(v.clone()).unwrap())
            .unwrap_or_default();
        let actual = slop_prose::rhythm::check_with_compressor(
            case["rel"].as_str().unwrap(),
            case["text"].as_str().unwrap(),
            &terms,
            slop_prose::node_deflate::compressed_length,
        )
        .unwrap();
        let actual: Vec<_> = actual.into_iter().map(|f| json!({"rel":f.rel,"rule":f.rule,"severity":f.severity.as_str(),"lineNo":f.line_no,"lines":f.lines,"reason":f.reason})).collect();
        assert_eq!(json!(actual), case["expected"], "{}", case["name"]);
    }
}
