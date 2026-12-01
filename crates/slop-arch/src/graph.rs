//! Strongly connected components and deterministic weighted cycle witnesses.
use slop_core::cmp_js_strings;
use std::collections::{HashMap, HashSet, VecDeque};

pub type Adjacency = HashMap<String, Vec<String>>;
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Edge {
    pub weight: usize,
    pub line_no: usize,
    pub symbols: Vec<String>,
}
pub type EdgeInfo = HashMap<String, HashMap<String, Edge>>;
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CycleEdge {
    pub from: String,
    pub to: String,
    pub meta: Edge,
    pub is_cut: bool,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cycle {
    pub steps: Vec<CycleEdge>,
    pub cut: CycleEdge,
    pub rest: usize,
}

fn sorted(mut values: Vec<String>) -> Vec<String> {
    values.sort_by(|a, b| cmp_js_strings(a, b));
    values
}
struct Frame {
    node: String,
    neighbors: Vec<String>,
    next: usize,
    entered: bool,
}
fn frame(node: String, adj: &Adjacency) -> Frame {
    Frame {
        neighbors: sorted(adj.get(&node).cloned().unwrap_or_default()),
        node,
        next: 0,
        entered: false,
    }
}

/// Uses an explicit DFS stack so a deep dependency graph cannot overflow the call stack.
pub fn find_sccs(nodes: &[String], adj: &Adjacency) -> Vec<Vec<String>> {
    let mut index = HashMap::<String, usize>::new();
    let mut low = HashMap::<String, usize>::new();
    let mut on_stack = HashSet::new();
    let mut stack = Vec::new();
    let mut sccs = Vec::new();
    let mut next = 0;
    for start in sorted(nodes.to_vec()) {
        if index.contains_key(&start) {
            continue;
        }
        let mut frames = vec![frame(start, adj)];
        while let Some(top) = frames.last_mut() {
            if !top.entered {
                top.entered = true;
                index.insert(top.node.clone(), next);
                low.insert(top.node.clone(), next);
                next += 1;
                stack.push(top.node.clone());
                on_stack.insert(top.node.clone());
            }
            if top.next < top.neighbors.len() {
                let neighbor = top.neighbors[top.next].clone();
                top.next += 1;
                if !index.contains_key(&neighbor) {
                    frames.push(frame(neighbor, adj));
                } else if on_stack.contains(&neighbor) {
                    let val = low[&top.node].min(index[&neighbor]);
                    low.insert(top.node.clone(), val);
                }
                continue;
            }
            let v = top.node.clone();
            if low[&v] == index[&v] {
                let mut component = Vec::new();
                loop {
                    let w = stack.pop().expect("Tarjan stack");
                    on_stack.remove(&w);
                    component.push(w.clone());
                    if w == v {
                        break;
                    }
                }
                if component.len() > 1 {
                    sccs.push(sorted(component));
                }
            }
            frames.pop();
            if let Some(parent) = frames.last() {
                let val = low[&parent.node].min(low[&v]);
                low.insert(parent.node.clone(), val);
            }
        }
    }
    sccs.sort_by(|a, b| cmp_js_strings(&a[0], &b[0]));
    sccs
}

pub fn shortest_cycle(scc: &[String], edges: &EdgeInfo) -> Option<Cycle> {
    let members: HashSet<_> = scc.iter().cloned().collect();
    let mut internal = Vec::new();
    for u in scc {
        if let Some(out) = edges.get(u) {
            for (v, meta) in out {
                if u != v && members.contains(v) {
                    internal.push(CycleEdge {
                        from: u.clone(),
                        to: v.clone(),
                        meta: meta.clone(),
                        is_cut: false,
                    });
                }
            }
        }
    }
    internal.sort_by(|a, b| {
        a.meta
            .weight
            .cmp(&b.meta.weight)
            .then_with(|| cmp_js_strings(&a.from, &b.from))
            .then_with(|| cmp_js_strings(&a.to, &b.to))
    });
    let cut = internal.into_iter().next()?;
    let mut prev: HashMap<String, Option<String>> = HashMap::from([(cut.to.clone(), None)]);
    let mut queue = VecDeque::from([cut.to.clone()]);
    while let Some(cur) = queue.pop_front() {
        if cur == cut.from {
            break;
        }
        let next = edges
            .get(&cur)
            .map(|out| {
                sorted(
                    out.keys()
                        .filter(|n| members.contains(*n) && *n != &cur)
                        .cloned()
                        .collect(),
                )
            })
            .unwrap_or_default();
        for neighbor in next {
            if !prev.contains_key(&neighbor) {
                prev.insert(neighbor.clone(), Some(cur.clone()));
                queue.push_back(neighbor);
            }
        }
    }
    let mut path = Vec::new();
    let mut cur = Some(cut.from.clone());
    while let Some(node) = cur {
        path.push(node.clone());
        cur = prev.get(&node).cloned().flatten();
    }
    path.reverse();
    if path.first() != Some(&cut.to) {
        return None;
    }
    let mut steps = Vec::new();
    for pair in path.windows(2) {
        let meta = edges
            .get(&pair[0])
            .and_then(|v| v.get(&pair[1]))
            .cloned()
            .unwrap_or(Edge {
                weight: 1,
                line_no: 1,
                symbols: vec![],
            });
        steps.push(CycleEdge {
            from: pair[0].clone(),
            to: pair[1].clone(),
            meta,
            is_cut: false,
        });
    }
    let mut step = cut.clone();
    step.is_cut = true;
    steps.push(step);
    Some(Cycle {
        steps,
        cut,
        rest: scc.len().saturating_sub(path.len()),
    })
}

pub fn cycle_key(members: &[String]) -> String {
    let unique: HashSet<_> = members.iter().cloned().collect();
    sorted(unique.into_iter().collect()).join(" <-> ")
}
pub fn covers_cycle_key(allowed: &[String], actual: &[String]) -> bool {
    let allowed: HashSet<_> = allowed.iter().collect();
    !actual.is_empty() && actual.iter().all(|a| allowed.contains(a))
}
