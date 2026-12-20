//! Native port of Node `--report-unused-ignores` (`skill/scripts/src/integrity/unused-ignores.mjs`).

use crate::{config, relative};
use slop_core::{
    generated::{is_generated_file, GeneratedOptions},
    is_never_suppressible,
    marker_scan::{detect_selected_with_model, MarkerOptions},
    profiles::{by_name, profile_for},
    suppression::{
        extract_ignore_directives, neutralize_directive_lines, IgnoreDirective, IgnoreKind,
    },
    Finding, Severity,
};
use std::path::Path;

fn matches_target(directive: &IgnoreDirective, finding: &Finding) -> bool {
    if is_never_suppressible(&finding.rule) {
        return false;
    }
    if !directive.ids.iter().any(|id| id == &finding.rule) {
        return false;
    }
    match directive.kind {
        IgnoreKind::File => true,
        IgnoreKind::Line => finding.line_no == directive.line_no,
        IgnoreKind::Next => finding.line_no == directive.line_no + 1,
    }
}

fn check_file(
    rel: &str,
    lines: &[&str],
    config: &config::Config,
    extra_findings: &[Finding],
) -> Vec<Finding> {
    let profile = profile_for(rel).unwrap_or_else(|| by_name("legacy").expect("legacy profile"));
    let directives = extract_ignore_directives(lines, profile);
    if directives.is_empty() {
        return Vec::new();
    }
    let neutralized = neutralize_directive_lines(lines, &directives, profile);
    let refs: Vec<&str> = neutralized.iter().map(String::as_str).collect();
    let mut all = detect_selected_with_model(
        rel,
        &refs,
        profile,
        &MarkerOptions {
            max_length: config.max_length,
            ticket_pattern: config.ticket_pattern.as_ref(),
            ..Default::default()
        },
        config.suppression_model,
    );
    all.extend(slop_integrity::file::check_integrity_file(
        rel,
        &refs,
        &slop_integrity::file::FileOptions {
            ignore_directives: true,
            ..Default::default()
        },
    ));
    all.extend(extra_findings.iter().cloned());
    let mut findings = Vec::new();
    for d in &directives {
        if all.iter().any(|f| matches_target(d, f)) {
            continue;
        }
        let scope = if d.ids.is_empty() {
            "no live rules".to_owned()
        } else {
            d.ids.join(", ")
        };
        findings.push(
            Finding::new(
                rel,
                "integrity/unused-ignore",
                Severity::Warning,
                d.line_no,
                vec![d.raw.clone()],
            )
            .with_reason(format!("unused {} directive ({scope})", d.kind.as_str())),
        );
    }
    findings
}

pub(crate) fn scan(
    root: &Path,
    options: &crate::Options,
    config: &config::Config,
) -> Result<Option<Vec<Finding>>, String> {
    let attributes = crate::load_gitattributes(root).map_err(|e| e.to_string())?;
    let generated = GeneratedOptions {
        git_attributes: &attributes,
        root: Some(root),
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
        ..Default::default()
    };
    let mut findings = Vec::new();
    for path in crate::collect_with_policy(root, &options.paths, false, None)? {
        let rel = relative(root, &path);
        if config.excluded(&rel) {
            continue;
        }
        let Some(text) = slop_core::diskio::read_scannable(&path).map_err(|e| e.to_string())?
        else {
            continue;
        };
        if is_generated_file(&rel, &text, &generated)? {
            continue;
        }
        let normalized = text.replace("\r\n", "\n");
        let lines: Vec<&str> = normalized.split('\n').collect();
        let extra = if config.arch_forbidden_capabilities.is_empty() {
            Vec::new()
        } else {
            slop_arch::advanced::check_forbidden_capabilities(
                &[slop_arch::analysis::Record {
                    rel: &rel,
                    text: &text,
                }],
                &config.arch_forbidden_capabilities,
                None,
            )
        };
        findings.extend(check_file(&rel, &lines, config, &extra));
    }
    Ok(Some(config.apply(findings)))
}
