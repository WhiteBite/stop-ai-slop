use serde_json::{json, Value};
use slop_arch::{
    analysis::{analyze_graph, GraphOptions, Layer, Record},
    config::parse_ts_paths,
    resolve::Context,
};
use std::collections::HashSet;
#[test]
fn architecture_graph_findings_match_node() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-arch-analysis.json")).unwrap();
    for c in &cases {
        let obj = c["files"].as_object().unwrap();
        let mut files: Vec<_> = obj.keys().cloned().collect();
        files.sort_by(|a, b| slop_core::cmp_js_strings(a, b));
        let records = files
            .iter()
            .map(|f| Record {
                rel: f,
                text: obj[f].as_str().unwrap(),
            })
            .collect::<Vec<_>>();
        let paths = parse_ts_paths(c["tsconfig"].as_str().unwrap());
        let ctx = Context::new(
            "/repo",
            &files,
            &paths.base_url,
            paths.entries,
            c["goModule"].as_str().map(str::to_owned),
        );
        let layers = c["layers"]
            .as_array()
            .map(|l| {
                l.iter()
                    .map(|l| Layer {
                        name: l["name"].as_str().unwrap().into(),
                        patterns: if let Some(s) = l["match"].as_str() {
                            vec![s.into()]
                        } else {
                            serde_json::from_value(l["match"].clone()).unwrap()
                        },
                        allow: serde_json::from_value(l["allow"].clone()).unwrap(),
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let allowed: Vec<Vec<String>> = c
            .get("allowCycles")
            .map(|v| serde_json::from_value(v.clone()).unwrap())
            .unwrap_or_default();
        let changed: Option<HashSet<String>> = c
            .get("changed")
            .map(|v| serde_json::from_value(v.clone()).unwrap());
        let findings = analyze_graph(
            &records,
            &ctx,
            &GraphOptions {
                layers: &layers,
                allow_cycles: &allowed,
                changed_files: changed.as_ref(),
            },
        );
        let actual:Vec<Value>=findings.iter().map(|f|{
            let mut v=json!({"rel":f.rel,"rule":f.rule,"severity":f.severity.as_str(),"lineNo":f.line_no,"lines":f.lines,"reason":f.reason,"fixHint":f.fix_hint});
            if let Some(pic)=&f.picture {v["picture"]=json!(pic);}
            if !f.related.is_empty() {v["related"]=json!(f.related.iter().map(|r|json!({"rel":r.rel,"lineNo":r.line_no,"message":r.message})).collect::<Vec<_>>());}
            v
        }).collect();
        assert_eq!(json!(actual), c["expected"], "case {}", c["name"]);
    }
}
