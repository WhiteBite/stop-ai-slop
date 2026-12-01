use serde_json::{json, Value};
use slop_arch::{
    advanced::{check_hotspot_rot, measure_nesting_depth, HotspotOptions},
    analysis::Record,
};
use std::collections::HashMap;
#[test]
fn hotspots_match_node() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-arch-hotspot.json")).unwrap();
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
        for (i, r) in records.iter().enumerate() {
            assert_eq!(
                measure_nesting_depth(r.text, slop_core::profiles::profile_for(r.rel)),
                c["depths"][i].as_u64().unwrap() as usize,
                "depth {}",
                r.rel
            );
        }
        let churn: HashMap<String, usize> = serde_json::from_value(c["churn"].clone()).unwrap();
        let opts = HotspotOptions {
            churn: &churn,
            min_churn: c["minChurn"].as_u64().unwrap() as usize,
            min_sloc: c["minSloc"].as_u64().unwrap() as usize,
            min_depth: c["minDepth"].as_u64().unwrap() as usize,
            clone_density_pct: c["density"].as_f64(),
        };
        let actual:Vec<_>=check_hotspot_rot(&records,&opts).iter().map(|f|json!({"rel":f.rel,"rule":f.rule,"severity":f.severity.as_str(),"lineNo":f.line_no,"lines":f.lines,"reason":f.reason})).collect();
        assert_eq!(json!(actual), c["expected"], "density {}", c["density"]);
    }
}
