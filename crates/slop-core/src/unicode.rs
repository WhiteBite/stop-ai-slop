//! Unicode security primitives matching the Node marker rules.

fn emoji(c: char) -> bool {
    matches!(c as u32, 0x2600..=0x27bf | 0x1f300..=0x1f5ff | 0x1f600..=0x1f64f |
        0x1f680..=0x1f6c5 | 0x1f900..=0x1f9ff)
}

/// `line_index` is zero-based; `None` means diff mode where a leading BOM is not exempt.
pub fn zero_width_hit(line: &str, line_index: Option<usize>) -> bool {
    let chars: Vec<char> = line.chars().collect();
    for (idx, ch) in chars.iter().enumerate() {
        match ch {
            '\u{200b}' | '\u{200c}' | '\u{2060}' => return true,
            '\u{feff}' if !(line_index == Some(0) && idx == 0) => return true,
            '\u{200d}' => {
                if !idx
                    .checked_sub(1)
                    .and_then(|p| chars.get(p))
                    .is_some_and(|c| emoji(*c))
                    || !chars.get(idx + 1).is_some_and(|c| emoji(*c))
                {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
}

/// Both actual controls and literal JavaScript-style `\\u` escapes are considered.
pub fn bidi_hit(line: &str) -> bool {
    if line
        .chars()
        .any(|c| matches!(c as u32, 0x202a..=0x202e | 0x2066..=0x2069))
    {
        return true;
    }
    line.as_bytes().windows(6).any(|w| {
        w[0..2] == *b"\\u"
            && ((w[2..5] == *b"202" && matches!(w[5], b'a'..=b'e' | b'A'..=b'E'))
                || (w[2..5] == *b"206" && matches!(w[5], b'6'..=b'9')))
    })
}

/// Call on the code portion only; directional marks in comments may be legitimate.
pub fn bidi_mark_hit(code: &str) -> bool {
    code.chars().any(|c| matches!(c, '\u{200e}' | '\u{200f}'))
        || code
            .as_bytes()
            .windows(6)
            .any(|w| w[0..5] == *b"\\u200" && matches!(w[5], b'e' | b'E' | b'f' | b'F'))
}

#[cfg(test)]
mod tests {
    use super::{bidi_hit, bidi_mark_hit, zero_width_hit};

    #[test]
    fn zero_width_bom_and_emoji_exceptions() {
        assert!(!zero_width_hit("\u{feff}hello", Some(0)));
        assert!(zero_width_hit("\u{feff}hello", None));
        assert!(zero_width_hit("\u{feff}hello", Some(1)));
        assert!(zero_width_hit("\u{feff}x\u{feff}", Some(0)));
        assert!(zero_width_hit("hello\u{200b}", Some(0)));
        assert!(!zero_width_hit("👩\u{200d}💻", Some(0)));
        assert!(zero_width_hit("x\u{200d}💻", Some(0)));
    }

    #[test]
    fn control_and_directional_mark_ranges() {
        for cp in 0x202a..=0x202e {
            assert!(bidi_hit(&char::from_u32(cp).unwrap().to_string()));
        }
        for cp in 0x2066..=0x2069 {
            assert!(bidi_hit(&char::from_u32(cp).unwrap().to_string()));
        }
        assert!(bidi_hit(concat!(r"const x = '\u", "202E'")));
        assert!(bidi_hit(concat!(r"\u", "2066")));
        assert!(!bidi_hit(r"\u202f"));
        assert!(bidi_mark_hit("\u{200e}"));
        assert!(bidi_mark_hit(concat!(r"\u", "200F")));
        assert!(!bidi_hit("\u{200e}"));
    }
}
