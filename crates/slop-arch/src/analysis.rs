//! Dependency graph construction and graph-based architecture checks.
use crate::{
    barrel::detect_barrel_target,
    graph::{covers_cycle_key, find_sccs, shortest_cycle, Adjacency, Cycle, Edge, EdgeInfo},
    imports::extract_raw_imports,
    resolve::{resolve_local_import, Context},
};
use regress::Regex;
use slop_core::{Finding, RelatedLocation, Severity};
use std::collections::{HashMap, HashSet};

pub struct Record<'a> {
    pub rel: &'a str,
    pub text: &'a str,
}
#[derive(Debug, Clone)]
pub struct Layer {
    pub name: String,
    pub patterns: Vec<String>,
    pub allow: Vec<String>,
}
#[derive(Default)]
pub struct GraphOptions<'a> {
    pub layers: &'a [Layer],
    pub allow_cycles: &'a [Vec<String>],
    pub changed_files: Option<&'a HashSet<String>>,
}
struct CompiledLayer<'a> {
    source: &'a Layer,
    patterns: Vec<Regex>,
}
pub(crate) fn glob_regex(glob: &str) -> Regex {
    let glob = glob.replace('\\', "/");
    let mut out = String::from("^");
    let mut chars = glob.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' if chars.peek() == Some(&'*') => {
                chars.next();
                out.push_str(".*");
            }
            '*' => out.push_str("[^/]*"),
            '?' => out.push_str("[^/]"),
            '.' | '+' | '^' | '$' | '{' | '}' | '(' | ')' | '|' | '[' | ']' => {
                out.push('\\');
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    out.push('$');
    Regex::new(&out).expect("escaped glob")
}
fn match_layer<'a>(rel: &str, layers: &'a [CompiledLayer<'_>]) -> Option<&'a Layer> {
    let units: Vec<_> = rel.encode_utf16().collect();
    layers
        .iter()
        .find(|l| {
            l.patterns
                .iter()
                .any(|re| re.find_from_ucs2(&units, 0).next().is_some())
        })
        .map(|l| l.source)
}
fn changed(path: &str, set: Option<&HashSet<String>>) -> bool {
    set.is_none_or(|s| s.contains(path))
}
fn draw_cycle(cycle: &Cycle) -> String {
    let mut lines = Vec::new();
    for (i, step) in cycle.steps.iter().enumerate() {
        let prefix = if i == 0 {
            "  ".to_owned()
        } else {
            format!("{}└─▶ ", "  ".repeat(i))
        };
        let note = if step.meta.symbols.is_empty() {
            format!("{} import", step.meta.weight)
        } else {
            step.meta
                .symbols
                .iter()
                .take(2)
                .cloned()
                .collect::<Vec<_>>()
                .join(", ")
        };
        lines.push(format!("{prefix}{} ({note})", step.from));
    }
    let last = cycle.steps.last().unwrap();
    let hint = if last.is_cut {
        format!(
            " (cheapest cut: {} import{})",
            last.meta.weight,
            if last.meta.weight == 1 { "" } else { "s" }
        )
    } else {
        String::new()
    };
    lines.push(format!("  ━━━▶ {}{hint}", cycle.steps[0].from));
    if cycle.rest > 0 {
        lines.push(format!(
            "  + {} more module(s) in this strongly connected component",
            cycle.rest
        ));
    }
    lines.join("\n")
}
/// Records must be in Node's file traversal order. This does not run file/directory or advanced checks.
pub fn analyze_graph(
    records: &[Record<'_>],
    ctx: &Context,
    opts: &GraphOptions<'_>,
) -> Vec<Finding> {
    let layers: Vec<_> = opts
        .layers
        .iter()
        .map(|l| CompiledLayer {
            source: l,
            patterns: l.patterns.iter().map(|p| glob_regex(p)).collect(),
        })
        .collect();
    let barrels: HashMap<_, _> = records
        .iter()
        .filter_map(|r| {
            detect_barrel_target(r.rel, r.text, ctx).map(|targets| (r.rel.to_owned(), targets))
        })
        .collect();
    let mut adjacency: Adjacency = records
        .iter()
        .map(|r| (r.rel.to_owned(), Vec::new()))
        .collect();
    let mut edges = EdgeInfo::new();
    let mut findings = Vec::new();
    for record in records {
        let raw = extract_raw_imports(record.rel, record.text);
        let Some(lang) = raw.lang else { continue };
        let src_layer = match_layer(record.rel, &layers);
        for imp in raw.imports {
            let dynamic = imp.kind == "dynamic-import";
            let Some(target) = resolve_local_import(record.rel, lang, &imp.spec, ctx) else {
                continue;
            };
            if target == record.rel {
                continue;
            }
            let candidates: Vec<String> = barrels
                .get(&target)
                .map(|v| {
                    v.iter()
                        .filter(|dst| dst.as_str() != record.rel)
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            let final_targets = if candidates.is_empty() {
                vec![target]
            } else {
                candidates
            };
            for dst in final_targets {
                if !dynamic {
                    let neighbors = adjacency.entry(record.rel.into()).or_default();
                    if !neighbors.contains(&dst) {
                        neighbors.push(dst.clone());
                    }
                    let edge = edges
                        .entry(record.rel.into())
                        .or_default()
                        .entry(dst.clone())
                        .or_insert_with(|| Edge {
                            weight: 0,
                            line_no: imp.line_no,
                            symbols: Vec::new(),
                        });
                    edge.weight += imp.weight;
                    edge.symbols.extend(imp.symbols.iter().cloned());
                }
                if let (Some(src), Some(dst_layer)) = (src_layer, match_layer(&dst, &layers)) {
                    if src.name != dst_layer.name
                        && !src.allow.contains(&dst_layer.name)
                        && changed(record.rel, opts.changed_files)
                    {
                        let mut finding = Finding::new(
                            record.rel,
                            "arch/layer-boundary",
                            if dynamic {
                                Severity::Warning
                            } else {
                                Severity::Error
                            },
                            imp.line_no,
                            vec![],
                        )
                        .with_reason(format!(
                            "layer \"{}\" cannot import \"{}\" ({dst}){}",
                            src.name,
                            dst_layer.name,
                            if dynamic { " (dynamic import)" } else { "" }
                        ));
                        let mut seen = HashSet::new();
                        let allowed: Vec<_> = src
                            .allow
                            .iter()
                            .filter(|a| seen.insert(*a))
                            .cloned()
                            .collect();
                        let allowed = if allowed.is_empty() {
                            "none".into()
                        } else {
                            allowed.join(", ")
                        };
                        finding.fix_hint = Some(format!(
                            "remove import of {dst} or route through an allowed layer ({allowed})"
                        ));
                        findings.push(finding);
                    }
                }
            }
        }
    }
    let files = records.iter().map(|r| r.rel.to_owned()).collect::<Vec<_>>();
    for scc in find_sccs(&files, &adjacency) {
        if opts
            .allow_cycles
            .iter()
            .any(|allowed| covers_cycle_key(allowed, &scc))
            || !scc.iter().any(|r| changed(r, opts.changed_files))
        {
            continue;
        }
        let Some(cycle) = shortest_cycle(&scc, &edges) else {
            continue;
        };
        let names = format!(
            "{} → {}",
            cycle
                .steps
                .iter()
                .map(|s| s.from.as_str())
                .collect::<Vec<_>>()
                .join(" → "),
            cycle.steps[0].from
        );
        let cut = &cycle.cut;
        let symbols = if cut.meta.symbols.is_empty() {
            format!("{} import", cut.meta.weight)
        } else {
            cut.meta
                .symbols
                .iter()
                .take(3)
                .cloned()
                .collect::<Vec<_>>()
                .join(", ")
        };
        let mut finding = Finding::new(
            &cut.from,
            "arch/module-cycle",
            Severity::Error,
            cut.meta.line_no,
            vec![],
        )
        .with_reason(format!("{}-module cycle: {names}", scc.len()));
        finding.fix_hint=Some(format!("break the cheapest edge {} -> {} ({symbols}) by extracting shared code to a leaf module",cut.from,cut.to));
        finding.picture = Some(draw_cycle(&cycle));
        finding.related = cycle
            .steps
            .iter()
            .map(|s| RelatedLocation {
                rel: s.from.clone(),
                line_no: s.meta.line_no,
                message: format!("imports {}", s.to),
            })
            .collect();
        findings.push(finding);
    }
    findings
}
