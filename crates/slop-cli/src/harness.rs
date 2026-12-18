//! Unified native harness over the existing layer engines.
use crate::{
    arch_scan, clone_scan, config::Config, drift_scan, integrity_scan, scan_l1, ui_scan, Finding,
    Options,
};
use std::path::Path;

pub(crate) fn scan(
    root: &Path,
    options: &Options,
    config: &Config,
    layer: &str,
    include_comments: bool,
) -> Result<Option<Vec<Finding>>, String> {
    let input = match &options.mode {
        crate::ScanMode::Staged => crate::git_diff_input::read_shared(root, None)?,
        crate::ScanMode::Diff(reference) => {
            crate::git_diff_input::read_shared(root, Some(reference))?
        }
        _ => None,
    };
    scan_with_input(
        root,
        options,
        config,
        layer,
        include_comments,
        input.as_ref(),
    )
}

pub(crate) fn scan_with_input(
    root: &Path,
    options: &Options,
    config: &Config,
    layer: &str,
    include_comments: bool,
    input: Option<&crate::git_diff_input::Input>,
) -> Result<Option<Vec<Finding>>, String> {
    let mut findings = Vec::new();
    if include_comments {
        let Some(items) = scan_l1(root, options, config, input)? else {
            return Ok(None);
        };
        findings.extend(items);
    }
    for name in ["integrity", "arch", "drift", "clones"] {
        if layer != "all" && layer != name {
            continue;
        }
        let items = match name {
            "integrity" => integrity_scan(root, options, config, input)?,
            "arch" => arch_scan(root, options, config, input)?,
            "drift" => drift_scan(root, options, config, input)?,
            "clones" => clone_scan(root, options, config, input)?,
            _ => unreachable!(),
        };
        let Some(items) = items else { return Ok(None) };
        findings.extend(items);
    }
    if layer == "ui" {
        let Some(items) = ui_scan(root, options, config, input)? else {
            return Ok(None);
        };
        findings.extend(items);
    }
    Ok(Some(findings))
}
