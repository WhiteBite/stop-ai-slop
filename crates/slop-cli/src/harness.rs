//! Unified native harness over the existing layer engines.
use crate::{
    arch_scan, clone_scan, config::Config, drift_scan, integrity_scan, scan_l1, Finding, Options,
};
use std::path::Path;

pub(crate) fn scan(
    root: &Path,
    options: &Options,
    config: &Config,
    layer: &str,
    include_comments: bool,
) -> Result<Option<Vec<Finding>>, String> {
    let mut findings = Vec::new();
    if include_comments {
        let Some(items) = scan_l1(root, options, config)? else {
            return Ok(None);
        };
        findings.extend(items);
    }
    for name in ["integrity", "arch", "drift", "clones"] {
        if layer != "all" && layer != name {
            continue;
        }
        let items = match name {
            "integrity" => integrity_scan(root, options, config)?,
            "arch" => arch_scan(root, options, config)?,
            "drift" => drift_scan(root, options, config)?,
            "clones" => clone_scan(root, options, config)?,
            _ => unreachable!(),
        };
        let Some(items) = items else { return Ok(None) };
        findings.extend(items);
    }
    Ok(Some(findings))
}
