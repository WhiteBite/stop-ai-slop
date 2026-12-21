use crate::{
    cap_findings_volume,
    json::{quote, quote_utf16},
    lossy_units, message_json, raw_message, rule, sanitize_repo_path_units, sarif_level, sorted,
    Language, ScanCoverage,
};
use slop_core::{baseline::fingerprint, sha256, Finding, RULES};
use std::collections::HashMap;

pub fn artifact_uri(path: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let clean = lossy_units(&sanitize_repo_path_units(path, 140));
    let mut out = String::new();
    for &b in clean.as_bytes() {
        if b == b'\\' || b == b'/' {
            out.push('/');
        } else if b.is_ascii_alphanumeric()
            || matches!(
                b,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            )
        {
            out.push(char::from(b));
        } else {
            out.push('%');
            out.push(char::from(HEX[(b >> 4) as usize]));
            out.push(char::from(HEX[(b & 15) as usize]));
        }
    }
    out
}

fn rule_entry(id: &str, description: &str, severity: &str) -> String {
    format!("{{\"id\":{},\"shortDescription\":{{\"text\":{}}},\"defaultConfiguration\":{{\"level\":{}}}}}", quote(id), quote(description), quote(severity))
}

fn result_fingerprint(f: &Finding) -> String {
    if !f.lines.is_empty() {
        fingerprint(f)
    } else {
        let text = format!(
            "{}\0{}\0{}\0{}",
            f.rel,
            f.rule,
            f.line_no,
            f.reason.as_deref().unwrap_or("")
        );
        sha256::hex(&sha256::digest(text.as_bytes())[..8])
    }
}

pub fn to_sarif(findings: &[Finding], lang: Language) -> String {
    to_sarif_with_coverage(findings, None, lang)
}

pub fn to_sarif_with_coverage(
    findings: &[Finding],
    coverage: Option<&ScanCoverage>,
    lang: Language,
) -> String {
    let capped = cap_findings_volume(findings);
    let sorted = sorted(&capped);
    let mut indices = HashMap::new();
    let mut entries = Vec::new();
    for r in RULES {
        indices.insert(r.id.to_owned(), entries.len());
        // Node rt() falls back to the Russian string whenever the English one is absent.
        let message = match lang {
            Language::En if !r.message_en.is_empty() => r.message_en,
            _ => r.message,
        };
        entries.push(rule_entry(r.id, message, sarif_level(r.severity.as_str())));
    }
    for f in &sorted {
        if !indices.contains_key(&f.rule) {
            indices.insert(f.rule.clone(), entries.len());
            let r = rule(&f.rule);
            entries.push(rule_entry(
                &f.rule,
                raw_message(&f.rule, lang),
                sarif_level(r.map_or(f.severity.as_str(), |r| r.severity)),
            ));
        }
    }
    let mut results = Vec::new();
    for f in sorted {
        let end = if f.lines.len() > 1 {
            format!(",\"endLine\":{}", f.line_no.max(1) + f.lines.len() - 1)
        } else {
            String::new()
        };
        let related = if f.related.is_empty() {
            String::new()
        } else {
            let locs = f.related.iter().enumerate().map(|(i, r)| format!(
                "{{\"id\":{},\"message\":{{\"text\":{}}},\"physicalLocation\":{{\"artifactLocation\":{{\"uri\":{},\"uriBaseId\":\"SRCROOT\"}},\"region\":{{\"startLine\":{},\"startColumn\":1}}}}}}",
                i + 1, quote_utf16(&crate::sanitize_untrusted_fragment_units(if r.message.is_empty() { &r.rel } else { &r.message }, 200)), quote(&artifact_uri(&r.rel)), r.line_no.max(1)
            )).collect::<Vec<_>>().join(",");
            format!(",\"relatedLocations\":[{locs}]")
        };
        results.push(format!(
            "{{\"ruleId\":{},\"ruleIndex\":{},\"level\":{},\"message\":{{\"text\":{}}},\"partialFingerprints\":{{\"stop-ai-slop/v2\":{}}},\"locations\":[{{\"physicalLocation\":{{\"artifactLocation\":{{\"uri\":{},\"uriBaseId\":\"SRCROOT\"}},\"region\":{{\"startLine\":{},\"startColumn\":1{end}}}}}}}]{related}}}",
            quote(&f.rule), indices[&f.rule], quote(sarif_level(f.severity.as_str())), message_json(f, raw_message(&f.rule, lang)), quote(&result_fingerprint(f)), quote(&artifact_uri(&f.rel)), f.line_no.max(1)
        ));
    }
    let invocations = sarif_invocations(coverage, lang);
    let properties = coverage.map_or_else(String::new, |c| {
        format!(",\"properties\":{{\"coverage\":{}}}", c.json())
    });
    format!("{{\"$schema\":\"https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json\",\"version\":\"2.1.0\",\"runs\":[{{\"tool\":{{\"driver\":{{\"name\":\"stop-ai-slop\",\"version\":{},\"informationUri\":\"https://github.com/WhiteBite/stop-ai-slop\",\"properties\":{{\"rulesVersion\":{}}},\"rules\":[{}]}}}}{properties},\"results\":[{}]{invocations}}}]}}", quote(env!("CARGO_PKG_VERSION")), crate::metadata::RULES_VERSION, entries.join(","), results.join(","))
}

/// Scan-degradation warnings as SARIF tool execution notifications; same shape as the Node emitter.
fn sarif_invocations(coverage: Option<&ScanCoverage>, lang: Language) -> String {
    let warnings = slop_core::warn::scan_warnings();
    let incomplete = coverage.is_some_and(ScanCoverage::scope_incomplete);
    if warnings.is_empty() && !incomplete {
        return String::new();
    }
    let mut entries = warnings
        .iter()
        .map(|w| {
            let detail = match &w.detail {
                Some(detail) => format!(",\"detail\":{}", quote_utf16(&crate::sanitize_untrusted_fragment_units(detail, 200))),
                None => String::new(),
            };
            format!(
                "{{\"level\":\"warning\",\"message\":{{\"text\":{}}},\"properties\":{{\"code\":{}{}}}}}",
                quote_utf16(&crate::sanitize_untrusted_fragment_units(&w.message, 200)),
                quote(&w.code),
                detail
            )
        })
        .collect::<Vec<_>>();
    if incomplete {
        let text = match lang {
            Language::En => "scan coverage is incomplete: the verdict applies to the scanned scope only",
            Language::Ru => "покрытие сканирования неполное: вердикт относится только к покрытой области",
        };
        entries.push(format!(
            "{{\"level\":\"warning\",\"message\":{{\"text\":{}}},\"properties\":{{\"code\":\"coverage-incomplete\"}}}}",
            quote(text)
        ));
    }
    let entries = entries.join(",");
    format!(",\"invocations\":[{{\"executionSuccessful\":true,\"toolExecutionNotifications\":[{entries}]}}]")
}
