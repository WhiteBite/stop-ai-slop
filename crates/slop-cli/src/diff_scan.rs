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
use std::{
    collections::HashSet,
    fs,
    path::Path,
    process::{Command, Stdio},
};

#[derive(Debug)]
pub(crate) struct AddedLine {
    pub(crate) number: usize,
    pub(crate) text: String,
}

fn unquote_path(path: &str) -> String {
    if !(path.starts_with('"') && path.ends_with('"')) {
        return path.to_owned();
    }
    let bytes = path.as_bytes();
    let mut out = Vec::new();
    let mut i = 1;
    while i + 1 < bytes.len() {
        if bytes[i] != b'\\' {
            out.push(bytes[i]);
            i += 1;
            continue;
        }
        i += 1;
        if i + 1 >= bytes.len() {
            out.push(b'\\');
            break;
        }
        if (b'0'..=b'7').contains(&bytes[i]) {
            let mut val = 0_u16;
            let mut count = 0;
            while i + 1 < bytes.len() && count < 3 && (b'0'..=b'7').contains(&bytes[i]) {
                val = (val << 3) | u16::from(bytes[i] - b'0');
                count += 1;
                i += 1;
            }
            out.push(val as u8);
        } else {
            out.push(match bytes[i] {
                b'a' => 7,
                b'b' => 8,
                b'f' => 12,
                b'n' => 10,
                b'r' => 13,
                b't' => 9,
                b'v' => 11,
                other => other,
            });
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) fn parse_diff(diff: &str) -> Vec<(String, Vec<AddedLine>)> {
    let mut files: Vec<(String, Vec<AddedLine>)> = Vec::new();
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
                let path = unquote_path(path.trim());
                file = (path != "/dev/null")
                    .then(|| path.strip_prefix("b/").unwrap_or(&path).to_owned());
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
            let index = files
                .iter()
                .position(|(p, _)| p == name)
                .unwrap_or_else(|| {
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
    let suppression = collect_suppressions(&refs, &classes, profile, false);
    if suppression.file_all {
        None
    } else {
        suppression.file_scoped
    }
}

pub fn scan_diff(
    root: &Path,
    diff_ref: Option<&str>,
    config: &Config,
) -> Result<Option<Vec<Finding>>, String> {
    let in_git = Command::new("git")
        .args(["rev-parse", "--is-inside-work-tree"])
        .current_dir(root)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    if !in_git.is_ok_and(|status| status.success()) {
        return Ok(None);
    }
    let mut command = Command::new("git");
    command.args(["-c", "core.quotepath=false", "diff"]);
    if let Some(reference) = diff_ref {
        command.arg(reference);
    } else {
        command.arg("--cached");
    }
    let result = command
        .args(["-U0", "--no-color"])
        .current_dir(root)
        .output()
        .map_err(|e| e.to_string())?;
    if !result.status.success() {
        return Err(String::from_utf8_lossy(&result.stderr).trim().to_owned());
    }
    let attributes = load_gitattributes(root).map_err(|e| e.to_string())?;
    let gen = GeneratedOptions {
        git_attributes: &attributes,
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
    };
    let mut all = Vec::new();
    for (file, lines) in parse_diff(&String::from_utf8_lossy(&result.stdout)) {
        if !is_code_path(&file, true) || config.excluded(&file) {
            continue;
        }
        let disk = fs::read(root.join(&file))
            .ok()
            .map(|bytes| decode_text(&bytes));
        if disk.as_deref().is_some_and(|text| !is_scannable(text)) {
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
        if is_generated_file(&file, &content, &gen) {
            findings.retain(|f| is_security_rule(&f.rule));
        }
        all.extend(findings);
    }
    let baseline = Baseline::load(root).map_err(|e| e.to_string())?;
    Ok(Some(baseline.mask(config.apply(all))))
}
