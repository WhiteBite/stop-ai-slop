//! Scan-degradation warnings mirrored into every output format; stderr emission stays for humans.
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScanWarning {
    pub code: String,
    pub message: String,
    pub detail: Option<String>,
}

fn registry() -> &'static Mutex<Vec<ScanWarning>> {
    static REGISTRY: OnceLock<Mutex<Vec<ScanWarning>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(Vec::new()))
}

/// Emits once per distinct (code, message, detail). Messages are repo-controlled and stored raw;
/// stderr mirroring happens in the CLI through slop-format neutralization, never verbatim from here.
pub fn emit_warning(code: &str, message: &str, detail: Option<String>) {
    let entry = ScanWarning {
        code: code.to_owned(),
        message: message.to_owned(),
        detail,
    };
    let mut warnings = registry().lock().unwrap_or_else(|e| e.into_inner());
    if warnings.iter().any(|w| w == &entry) {
        return;
    }
    warnings.push(entry);
}

pub fn scan_warnings() -> Vec<ScanWarning> {
    registry().lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Test hook: long-lived test binaries scan many fixtures per key.
pub fn reset_warnings() {
    registry().lock().unwrap_or_else(|e| e.into_inner()).clear();
}
