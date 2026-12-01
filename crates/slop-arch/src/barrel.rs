//! Detect pure one-hop JavaScript and TypeScript re-export barrels.
use crate::imports::{capture, strip_comments};
use crate::resolve::{resolve_local_import, Context};
use regress::Regex;
use slop_core::baseline::js_trim;
use std::sync::OnceLock;

pub fn detect_barrel_target(rel: &str, text: &str, ctx: &Context) -> Option<Vec<String>> {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    let ext = name
        .rfind('.')
        .filter(|i| *i > 0)
        .map(|i| name[i..].to_ascii_lowercase())
        .unwrap_or_default();
    if ![".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"].contains(&ext.as_str()) {
        return None;
    }
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r#"^export\s+(?:\*|\{[^}]+\})\s+from\s+["']([^"']+)["'];?$"#).unwrap()
    });
    let clean = strip_comments(text);
    let lines: Vec<_> = js_trim(&clean)
        .split('\n')
        .map(js_trim)
        .filter(|s| !s.is_empty())
        .collect();
    if lines.is_empty() {
        return None;
    }
    let mut targets = Vec::new();
    for line in lines {
        let spec = capture(re, line)?;
        if let Some(target) = resolve_local_import(rel, "js", &spec[0], ctx) {
            targets.push(target);
        }
    }
    (!targets.is_empty()).then_some(targets)
}
