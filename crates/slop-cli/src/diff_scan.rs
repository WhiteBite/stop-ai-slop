//! Added-line scans over Git's zero-context unified diff.

use crate::config::Config;
use slop_core::{
    baseline::Baseline,
    diskio::{decode_text, is_scannable},
    generated::{is_generated_file, load_gitattributes, GeneratedOptions},
    is_security_rule,
    marker_scan::{detect_selected, MarkerOptions},
    profiles::{is_code_path, profile_for, Profile},
    slop_classify::SlopClassifier,
    suppression::{collect_suppressions, LineClass},
    Finding,
};
use slop_format::ScanCoverage;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

#[derive(Debug)]
pub(crate) struct AddedLine {
    pub(crate) number: usize,
    pub(crate) text: String,
}

pub(crate) fn parse_diff(diff: &str) -> Vec<(String, Vec<AddedLine>)> {
    let mut files: Vec<(String, Vec<AddedLine>)> = Vec::new();
    let mut indexes: HashMap<String, usize> = HashMap::new();
    let mut file: Option<String> = None;
    let mut hunk = false;
    let mut line_no = 0;
    for raw in diff.split('\n') {
        if raw.starts_with("diff --git ") {
            file = None;
            hunk = false;
            continue;
        }
        if !hunk {
            if let Some(path) = raw.strip_prefix("+++ ") {
                file = slop_core::git_diff::header_path(path, 'b').ok().flatten();
                continue;
            }
        }
        if raw.starts_with("@@ ") {
            line_no = raw
                .find('+')
                .map(|i| {
                    raw[i + 1..]
                        .bytes()
                        .take_while(u8::is_ascii_digit)
                        .fold(0_usize, |n, digit| {
                            n.saturating_mul(10)
                                .saturating_add(usize::from(digit - b'0'))
                        })
                })
                .unwrap_or(0);
            hunk = true;
            continue;
        }
        if !hunk || file.is_none() {
            continue;
        }
        if let Some(text) = raw.strip_prefix('+') {
            let name = file.as_ref().unwrap();
            let index = *indexes.entry(name.clone()).or_insert_with(|| {
                files.push((name.clone(), Vec::new()));
                files.len() - 1
            });
            files[index].1.push(AddedLine {
                number: line_no,
                text: text.strip_suffix('\r').unwrap_or(text).to_owned(),
            });
            line_no += 1;
        } else if !raw.starts_with('-') && !raw.starts_with('\\') {
            line_no += 1;
        }
    }
    files
}

fn file_suppressions(lines: &[AddedLine], profile: &Profile) -> Option<HashSet<String>> {
    let mut classifier = SlopClassifier::new(profile);
    let refs: Vec<_> = lines.iter().map(|line| line.text.as_str()).collect();
    let classes: Vec<_> = refs
        .iter()
        .map(|line| {
            let c = classifier.classify(line);
            LineClass {
                doc: c.doc,
                literal: c.literal,
            }
        })
        .collect();
    let suppression = collect_suppressions(&refs, &classes, profile, true);
    if suppression.file_all {
        None
    } else {
        suppression.file_scoped
    }
}

pub fn scan_diff_input(
    root: &Path,
    input: &crate::git_diff_input::Input,
    config: &Config,
    mut coverage: Option<&mut ScanCoverage>,
) -> Result<Option<Vec<Finding>>, String> {
    let diff = &input.diff;
    let attributes = load_gitattributes(root).map_err(|e| e.to_string())?;
    let gen = GeneratedOptions {
        git_attributes: &attributes,
        root: Some(root),
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
        ..Default::default()
    };
    let mut all = Vec::new();
    for (file, lines) in parse_diff(diff) {
        if !is_code_path(&file, true) {
            if let Some(coverage) = coverage.as_deref_mut() {
                coverage.note_skipped("nonCode");
            }
            continue;
        }
        if config.excluded(&file) {
            if let Some(coverage) = coverage.as_deref_mut() {
                coverage.note_skipped("excluded");
            }
            continue;
        }
        #[cfg(unix)]
        let disk = slop_core::stable_file::read_optional(&root.join(&file))?
            .map(|snapshot| decode_text(&snapshot.bytes));
        #[cfg(not(unix))]
        let disk = std::fs::read(root.join(&file))
            .ok()
            .map(|bytes| decode_text(&bytes));
        if disk.as_deref().is_some_and(|text| !is_scannable(text)) {
            if let Some(coverage) = coverage.as_deref_mut() {
                coverage.note_skipped("binary");
            }
            continue;
        }
        let profile = profile_for(&file).unwrap();
        let file_ids = file_suppressions(&lines, profile);
        let mut findings = Vec::new();
        let mut start = 0;
        while start < lines.len() {
            let mut end = start + 1;
            while end < lines.len() && lines[end].number == lines[end - 1].number + 1 {
                end += 1;
            }
            let refs: Vec<_> = lines[start..end]
                .iter()
                .map(|line| line.text.as_str())
                .collect();
            let options = MarkerOptions {
                diff_mode: true,
                max_length: config.max_length,
                ticket_pattern: config.ticket_pattern.as_ref(),
                file_suppressed: file_ids.as_ref(),
            };
            for mut finding in detect_selected(&file, &refs, profile, &options) {
                finding.line_no += lines[start].number - 1;
                findings.push(finding);
            }
            start = end;
        }
        let content = disk.unwrap_or_else(|| {
            lines
                .iter()
                .map(|line| line.text.as_str())
                .collect::<Vec<_>>()
                .join("\n")
        });
        let generated = is_generated_file(&file, &content, &gen)?;
        if let Some(coverage) = coverage.as_deref_mut() {
            if generated {
                coverage.note_skipped("generatedExempt");
            } else {
                coverage.note_scanned();
            }
        }
        if generated {
            findings.retain(|f| is_security_rule(&f.rule));
        }
        all.extend(findings);
    }
    // Validate the baseline even though added lines cannot consume old entries.
    Baseline::load(root).map_err(|e| e.to_string())?;
    Ok(Some(config.apply(all)))
}
