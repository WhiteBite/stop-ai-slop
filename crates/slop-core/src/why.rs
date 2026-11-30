//! Marker matching for intentional rationale comments.

use crate::baseline::js_whitespace;

fn ascii_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}
fn russian(c: char) -> bool {
    ('а'..='я').contains(&c) || c == 'ё'
}
fn german(c: char) -> bool {
    c.is_ascii_lowercase() || "äöüß".contains(c)
}
fn french(c: char) -> bool {
    c.is_ascii_lowercase() || "éèêàùç".contains(c)
}
fn spanish(c: char) -> bool {
    c.is_ascii_lowercase() || "áéíóúñ".contains(c)
}

fn bounded(text: &str, needle: &str, charset: fn(char) -> bool, end_boundary: bool) -> bool {
    text.match_indices(needle).any(|(i, _)| {
        let before = text[..i].chars().next_back();
        let after = text[i + needle.len()..].chars().next();
        before.is_none_or(|c| !charset(c)) && (!end_boundary || after.is_none_or(|c| !charset(c)))
    })
}

/// Matches the Node WHY marker set, including language-specific boundaries.
pub fn has_why_marker(text: &str) -> bool {
    let lower = text.to_lowercase();
    let mut normalized = String::new();
    let mut whitespace = false;
    for c in lower.chars() {
        if js_whitespace(c) {
            if !whitespace {
                normalized.push(' ');
                whitespace = true;
            }
        } else {
            normalized.push(c);
            whitespace = false;
        }
    }
    for term in [
        "because",
        "since",
        "otherwise",
        "workaround",
        "workarounds",
        "caveat",
        "caveats",
        "to avoid",
        "by design",
        "however",
        "trade-off",
        "trade-offs",
        "tradeoff",
        "tradeoffs",
        "fail when",
        "fails when",
        "invariant",
        "invariants",
        "so that",
        "in order to",
        "must",
        "cannot",
        "never",
    ] {
        if bounded(&normalized, term, ascii_word, true) {
            return true;
        }
    }
    for term in ["e.g.", "note:"] {
        if bounded(&normalized, term, ascii_word, false) {
            return true;
        }
    }
    for term in [
        "потому что",
        "иначе",
        "воркэраунд",
        "обход",
        "чтобы",
        "специально",
        "напр.",
    ] {
        if bounded(&normalized, term, russian, true) {
            return true;
        }
    }
    for term in ["denn", "sonst", "um zu vermeiden"] {
        if bounded(&normalized, term, german, true) {
            return true;
        }
    }
    for term in ["car", "sinon", "contournement", "pour éviter"] {
        if bounded(&normalized, term, french, true) {
            return true;
        }
    }
    for term in ["porque", "si no", "solución alternativa", "para evitar"] {
        if bounded(&normalized, term, spanish, true) {
            return true;
        }
    }
    false
}
