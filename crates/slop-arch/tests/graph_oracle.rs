use serde_json::{json, Value};
use slop_arch::graph::{
    covers_cycle_key, cycle_key, find_sccs, shortest_cycle, Adjacency, CycleEdge, Edge, EdgeInfo,
};
fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap().into())
        .collect()
}
fn edge(e: &CycleEdge, cut: bool) -> Value {
    let mut v = json!({"from":e.from,"to":e.to,"weight":e.meta.weight,"lineNo":e.meta.line_no,"symbols":e.meta.symbols});
    if cut {
        v["isCut"] = json!(true);
    }
    v
}
#[test]
fn graphs_match_node() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-arch-graph.json")).unwrap();
    for (i, c) in cases.iter().enumerate() {
        let nodes = strings(&c["nodes"]);
        let mut adj = Adjacency::new();
        let mut info = EdgeInfo::new();
        for e in c["edges"].as_array().unwrap() {
            let from = e["from"].as_str().unwrap().to_owned();
            let to = e["to"].as_str().unwrap().to_owned();
            adj.entry(from.clone()).or_default().push(to.clone());
            info.entry(from).or_default().insert(
                to,
                Edge {
                    weight: e["weight"].as_u64().unwrap() as usize,
                    line_no: e["lineNo"].as_u64().unwrap() as usize,
                    symbols: strings(&e["symbols"]),
                },
            );
        }
        let components = find_sccs(&nodes, &adj);
        assert_eq!(json!(components), c["expected"]["components"], "graph {i}");
        let cycles: Vec<_> = components.iter().map(|scc| shortest_cycle(scc,&info).map(|cycle| json!({"steps":cycle.steps.iter().map(|e| edge(e,e.is_cut)).collect::<Vec<_>>(),"cut":edge(&cycle.cut,false),"rest":cycle.rest}))).collect();
        assert_eq!(json!(cycles), c["expected"]["cycles"], "graph {i}");
        assert_eq!(
            json!(components.iter().map(|c| cycle_key(c)).collect::<Vec<_>>()),
            c["expected"]["keys"],
            "graph {i}"
        );
        assert_eq!(
            json!(components
                .iter()
                .map(|c| covers_cycle_key(&nodes, c))
                .collect::<Vec<_>>()),
            c["expected"]["covers"],
            "graph {i}"
        );
    }
    assert!(cases.len() > 500);
}
#[test]
fn deep_graph_does_not_recurse() {
    let n = 20_000;
    let nodes: Vec<_> = (0..n).map(|i| format!("{i:05}")).collect();
    let mut adj = Adjacency::new();
    for i in 0..n {
        adj.insert(nodes[i].clone(), vec![nodes[(i + 1) % n].clone()]);
    }
    let sccs = find_sccs(&nodes, &adj);
    assert_eq!(sccs.len(), 1);
    assert_eq!(sccs[0].len(), n);
}
