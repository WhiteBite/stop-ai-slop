use std::fmt::Write;

pub fn quote(text: &str) -> String {
    let mut out = String::from("\"");
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Encodes isolated UTF-16 surrogates as JSON escapes, matching JSON.stringify.
pub fn quote_utf16(units: &[u16]) -> String {
    let mut out = String::from("\"");
    for decoded in char::decode_utf16(units.iter().copied()) {
        match decoded {
            Ok(c) => {
                let value = quote(&c.to_string());
                out.push_str(&value[1..value.len() - 1]);
            }
            Err(err) => {
                let _ = write!(out, "\\u{:04x}", err.unpaired_surrogate());
            }
        }
    }
    out.push('"');
    out
}
