//! Baseline v2 fingerprints and masking, shared with the Node engine.

use std::collections::{HashMap, HashSet};
#[cfg(not(any(unix, windows)))]
use std::fs;
use std::io;
use std::path::Path;

use crate::{cmp_js_strings, sha256, Finding};

/// JavaScript's String.trim differs from Rust's Unicode whitespace at U+FEFF.
pub fn js_whitespace(c: char) -> bool {
    matches!(c, '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}' |
        '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' |
        '\u{3000}' | '\u{feff}')
}

/// Trim the ECMAScript whitespace and line terminator set.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(js_whitespace)
}

/// Fingerprints the rule and trimmed source lines, not the file path or line number.
pub fn fingerprint(finding: &Finding) -> String {
    let mut input = finding.rule.clone();
    input.push('\n');
    for (i, line) in finding.lines.iter().enumerate() {
        if i != 0 {
            input.push('\n');
        }
        input.push_str(js_trim(line));
    }
    sha256::hex(&sha256::digest(input.as_bytes())[..8])
}

/// MCP lists legacy keys first, then fingerprints, preserving each Set's insertion order.
pub fn entries_in_node_order(text: &str) -> Vec<String> {
    let mut legacy = Vec::new();
    let mut fingerprints = Vec::new();
    let mut seen_legacy = HashSet::new();
    let mut seen_fingerprints = HashSet::new();
    for raw in text.split('\n') {
        let line = js_trim(raw);
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(fp) = line.strip_prefix("fp:") {
            if seen_fingerprints.insert(fp) {
                fingerprints.push(format!("fp:{fp}"));
            }
        } else if let Some((path, number)) = line.rsplit_once(':') {
            if !path.is_empty()
                && !path.contains(['\r', '\n', '\u{2028}', '\u{2029}'])
                && !number.is_empty()
                && number.bytes().all(|b| b.is_ascii_digit())
                && seen_legacy.insert(line)
            {
                legacy.push(line.to_owned());
            }
        }
    }
    legacy.extend(fingerprints);
    legacy
}

#[derive(Debug, Default, Clone)]
pub struct Baseline {
    pub legacy: HashSet<String>,
    pub fingerprints: HashSet<String>,
    /// rel paths paired with each fingerprint by the preceding `rel:line` key, as in Node's fpRel.
    pub fp_rel: HashMap<String, HashSet<String>>,
}

// Mirrors Node's /^.+:\d+$/ on an already-split line: `.` excludes the JS line terminators.
fn is_legacy_key(line: &str) -> bool {
    let Some((path, number)) = line.rsplit_once(':') else {
        return false;
    };
    !path.is_empty()
        && !path.contains(['\r', '\n', '\u{2028}', '\u{2029}'])
        && !number.is_empty()
        && number.bytes().all(|b| b.is_ascii_digit())
}

impl Baseline {
    /// Same pairing pass as Node's parseBaselineText: an `fp:` line adopts the rel of the key line before it.
    pub fn parse(text: &str) -> Self {
        let mut result = Self::default();
        let mut pending_key: Option<&str> = None;
        for raw in text.split('\n') {
            let line = js_trim(raw);
            if line.is_empty() || line.starts_with('#') {
                pending_key = None;
                continue;
            }
            if let Some(fp) = line.strip_prefix("fp:") {
                result.fingerprints.insert(fp.to_owned());
                if let Some(key) = pending_key.take() {
                    if let Some((rel, _)) = key.rsplit_once(':') {
                        result
                            .fp_rel
                            .entry(fp.to_owned())
                            .or_default()
                            .insert(rel.to_owned());
                    }
                }
                continue;
            }
            if is_legacy_key(line) {
                result.legacy.insert(line.to_owned());
                pending_key = Some(line);
            } else {
                pending_key = None;
            }
        }
        result
    }

    /// Missing baseline files are treated as empty; other I/O failures are reported.
    pub fn load(root: &Path) -> io::Result<Self> {
        let path = root.join("stop-ai-slop.baseline.txt");
        #[cfg(any(unix, windows))]
        let text = match crate::stable_file::read_optional(&path).map_err(io::Error::other)? {
            Some(snapshot) => String::from_utf8(snapshot.bytes).map_err(io::Error::other)?,
            None => return Ok(Self::default()),
        };
        #[cfg(not(any(unix, windows)))]
        let text = match fs::read_to_string(path) {
            Ok(text) => text,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(err) => return Err(err),
        };
        if text.contains('\0') {
            return Err(io::Error::other("baseline contains NUL"));
        }
        Ok(Self::parse(&text))
    }

    pub fn contains(&self, finding: &Finding) -> bool {
        if self.fingerprints.is_empty() {
            self.legacy
                .contains(&format!("{}:{}", finding.rel, finding.line_no))
        } else {
            self.fingerprints.contains(&fingerprint(finding))
        }
    }

    /// Each fingerprint suppresses at most one finding, in input order.
    pub fn mask(&self, findings: Vec<Finding>) -> Vec<Finding> {
        self.mask_impl(findings, false)
    }

    /// Single-file scans (post-write hook) must not spend fingerprints owned by other files.
    pub fn mask_file_scoped(&self, findings: Vec<Finding>) -> Vec<Finding> {
        self.mask_impl(findings, true)
    }

    fn mask_impl(&self, findings: Vec<Finding>, file_scope: bool) -> Vec<Finding> {
        if self.fingerprints.is_empty() {
            return findings.into_iter().filter(|f| !self.contains(f)).collect();
        }
        let mut remaining = self.fingerprints.clone();
        findings
            .into_iter()
            .filter(|f| {
                let fp = fingerprint(f);
                if file_scope
                    && !self
                        .fp_rel
                        .get(&fp)
                        .is_some_and(|rels| rels.contains(f.rel.as_str()))
                {
                    return true;
                }
                !remaining.remove(&fp)
            })
            .collect()
    }

    /// Produces the same stable v2 representation as the Node writer.
    pub fn serialize_findings(findings: &[Finding]) -> String {
        let mut pairs: Vec<_> = findings
            .iter()
            .map(|f| (format!("{}:{}", f.rel, f.line_no), fingerprint(f)))
            .collect();
        pairs.sort_by(|a, b| cmp_js_strings(&a.0, &b.0).then_with(|| cmp_js_strings(&a.1, &b.1)));
        pairs.dedup();
        let mut text = String::from("# slop-gate baseline v2: relpath:line + fp:<hash>\n");
        for (key, fp) in pairs {
            text.push_str(&key);
            text.push_str("\nfp:");
            text.push_str(&fp);
            text.push('\n');
        }
        text
    }
}

#[cfg(test)]
mod tests {
    use super::{entries_in_node_order, fingerprint, Baseline};
    use crate::{Finding, Severity};

    fn finding(rel: &str, line: usize, text: &str) -> Finding {
        Finding::new(
            rel,
            "changelog-marker",
            Severity::Error,
            line,
            vec![text.to_owned()],
        )
    }

    #[test]
    fn mcp_entries_preserve_separate_insertion_order_and_node_regexp() {
        let input = "# comment\nfp:two\na:1\nfp:one\na:1\nb:2\nfp:two\n\u{feff}c:3\u{feff}\nno:１２\nfoo\u{2028}bar:9\nfp:\n";
        assert_eq!(
            entries_in_node_order(input),
            vec!["a:1", "b:2", "c:3", "fp:two", "fp:one", "fp:"]
        );
        let parsed = Baseline::parse(input);
        assert_eq!(parsed.legacy.len(), 3);
        assert_eq!(parsed.fingerprints.len(), 3);
    }

    #[test]
    fn node_compatible_fingerprint_and_whitespace() {
        let f = finding("x.ts", 2, "\u{feff}  // was x, now y \u{feff}");
        assert_eq!(
            fingerprint(&f),
            fingerprint(&finding("y.ts", 9, "// was x, now y"))
        );
        assert_eq!(fingerprint(&f), "15ef8e00eba39f93");
    }

    #[test]
    fn legacy_and_fingerprint_masking() {
        let a = finding("x.ts", 2, "// was x, now y");
        let b = finding("y.ts", 3, "// was x, now y");
        let legacy = Baseline::parse("# header\r\nx.ts:2\r\nnot-a-key\n");
        assert_eq!(legacy.mask(vec![a.clone(), b.clone()]), vec![b.clone()]);
        let current = Baseline::parse(&format!(
            "x.ts:2\nfp:{}\nfp:{}\n",
            fingerprint(&a),
            fingerprint(&a)
        ));
        assert!(current.contains(&a));
        assert_eq!(current.mask(vec![a, b.clone()]), vec![b]);
    }

    #[test]
    fn file_scoped_mask_does_not_spend_foreign_fingerprints() {
        let foreign = finding("b.ts", 5, "// was x, now y");
        let owned = finding("a.ts", 2, "// was x, now y");
        let fp = fingerprint(&owned);
        let baseline = Baseline::parse(&format!("a.ts:2\nfp:{fp}\n"));
        assert_eq!(
            baseline.mask(vec![foreign.clone(), owned.clone()]),
            vec![owned.clone()]
        );
        assert_eq!(
            baseline.mask_file_scoped(vec![foreign.clone(), owned.clone()]),
            vec![foreign.clone()]
        );
        assert_eq!(
            baseline.mask_file_scoped(vec![owned, foreign.clone()]),
            vec![foreign.clone()]
        );
        // An fp: line without a preceding key owns no rel, so scoped masking keeps everything.
        let unpaired = Baseline::parse(&format!("fp:{fp}\n"));
        assert!(unpaired.fp_rel.is_empty());
        assert_eq!(
            unpaired.mask_file_scoped(vec![foreign.clone()]),
            vec![foreign.clone()]
        );
        // Blank or comment lines break the key->fp pairing, as in Node.
        let broken = Baseline::parse(&format!("a.ts:2\n# note\nfp:{fp}\n"));
        assert!(broken.fp_rel.is_empty());
        assert_eq!(
            broken.mask_file_scoped(vec![foreign.clone()]),
            vec![foreign]
        );
    }

    #[test]
    fn serialization_uses_javascript_utf16_order() {
        let private_use = finding("\u{e000}.ts", 1, "x");
        let astral = finding("😀.ts", 1, "x");
        let text = Baseline::serialize_findings(&[private_use, astral]);
        let lines: Vec<_> = text.lines().collect();
        assert_eq!(lines[1], "😀.ts:1");
        assert_eq!(lines[3], "\u{e000}.ts:1");
    }

    #[test]
    fn serialize_sorts_and_deduplicates_pairs() {
        let a = finding("z.ts", 2, "// was x, now y");
        let b = finding("a.ts", 1, "// was x, now y");
        let text = Baseline::serialize_findings(&[a.clone(), b, a]);
        let lines: Vec<_> = text.lines().collect();
        assert_eq!(lines.len(), 5);
        assert_eq!(lines[1], "a.ts:1");
        assert_eq!(lines[3], "z.ts:2");
    }
}
