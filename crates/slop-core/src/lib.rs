pub mod baseline;
pub mod classify;
mod comment_regex;
mod comment_regex_data;
pub mod cross_reference;
pub mod diff;
pub mod diskio;
pub mod generated;
pub mod git_diff;
pub mod marker_scan;
mod obvious;
pub mod pathmatch;
mod profile_data;
pub mod profiles;
mod rules;
mod runs;
pub mod security_scan;
pub mod sha256;
pub mod slop_classify;
pub mod stable_file;
pub mod strict_json;
pub mod suppression;
pub mod unicode;
pub mod warn;
pub mod why;
pub use crate::rules::RULES;
pub use regress;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
    Advisory,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Error => "error",
            Severity::Warning => "warning",
            Severity::Advisory => "advisory",
        }
    }

    pub fn as_upper(self) -> &'static str {
        match self {
            Severity::Error => "ERROR",
            Severity::Warning => "WARNING",
            Severity::Advisory => "ADVISORY",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelatedLocation {
    pub rel: String,
    pub line_no: usize,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finding {
    pub rel: String,
    pub rule: String,
    pub severity: Severity,
    pub line_no: usize,
    pub lines: Vec<String>,
    pub reason: Option<String>,
    pub fix_hint: Option<String>,
    pub picture: Option<String>,
    pub related: Vec<RelatedLocation>,
}

impl Finding {
    pub fn new(
        rel: impl Into<String>,
        rule: impl Into<String>,
        severity: Severity,
        line_no: usize,
        lines: Vec<String>,
    ) -> Self {
        Self {
            rel: rel.into(),
            rule: rule.into(),
            severity,
            line_no: line_no.max(1),
            lines,
            reason: None,
            fix_hint: None,
            picture: None,
            related: Vec::new(),
        }
    }

    pub fn with_reason(mut self, reason: impl Into<String>) -> Self {
        self.reason = Some(reason.into());
        self
    }

    pub fn with_related(mut self, related: Vec<RelatedLocation>) -> Self {
        self.related = related;
        self
    }
}

#[derive(Debug, Clone, Copy)]
pub struct RuleMeta {
    pub id: &'static str,
    pub severity: Severity,
    pub message: &'static str,
    pub message_en: &'static str,
    pub why_en: &'static str,
    pub instead_en: &'static str,
}

pub fn find_core_rule(id: &str) -> Option<&'static RuleMeta> {
    RULES.iter().find(|r| r.id == id)
}

pub fn is_layered_known_rule(id: &str) -> bool {
    find_core_rule(id).is_some()
        || id == "arch/forbidden-capability"
        || rules::LAYERED_RULE_IDS.contains(&id)
}

pub fn is_security_rule(id: &str) -> bool {
    matches!(
        id,
        "vend/bidi-controls"
            | "vend/zero-width-chars"
            | "vend/cjk-noise"
            | "integrity/rules-backdoor"
    )
}

/// Trojan Source vectors: suppression directives never silence these rules.
pub fn is_never_suppressible(id: &str) -> bool {
    matches!(id, "vend/zero-width-chars" | "vend/bidi-controls")
}

pub fn cmp_js_strings(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

pub fn sort_findings(findings: &mut [Finding]) {
    findings.sort_by(|a, b| {
        cmp_js_strings(&a.rel, &b.rel)
            .then_with(|| a.line_no.cmp(&b.line_no))
            .then_with(|| cmp_js_strings(&a.rule, &b.rule))
    });
}
