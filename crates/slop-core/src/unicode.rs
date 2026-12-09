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
            '\u{200d}'
                if !idx
                    .checked_sub(1)
                    .and_then(|p| chars.get(p))
                    .is_some_and(|c| emoji(*c))
                    || !chars.get(idx + 1).is_some_and(|c| emoji(*c)) =>
            {
                return true;
            }
            _ => {}
        }
    }
    false
}

/// Characters outside string literals become spaces; positions are approximate for wide chars.
/// Escape forms only count inside strings: in regexes/charclasses they are sanitizer patterns.
pub fn string_span_mask(line: &str) -> String {
    let chars: Vec<char> = line.chars().collect();
    let mut out = String::with_capacity(line.len());
    let mut quote: Option<char> = None;
    let mut k = 0;
    while k < chars.len() {
        let ch = chars[k];
        if quote.is_some() {
            out.push(ch);
            if ch == '\\' {
                if k + 1 < chars.len() {
                    out.push(chars[k + 1]);
                    k += 1;
                }
                k += 1;
                continue;
            }
            if Some(ch) == quote {
                quote = None;
            }
            k += 1;
            continue;
        }
        if matches!(ch, '"' | '\'' | '`') {
            quote = Some(ch);
        }
        out.push(' ');
        k += 1;
    }
    out
}

fn bidi_escapes_hit(masked: &str) -> bool {
    masked.as_bytes().windows(6).any(|w| {
        w[0..2] == *b"\\u"
            && ((w[2..5] == *b"202" && matches!(w[5], b'a'..=b'e' | b'A'..=b'E'))
                || (w[2..5] == *b"206" && matches!(w[5], b'6'..=b'9')))
    })
}

/// Actual controls always hit; literal `\\u` escapes hit only inside string literals.
pub fn bidi_hit(line: &str) -> bool {
    if line
        .chars()
        .any(|c| matches!(c as u32, 0x202a..=0x202e | 0x2066..=0x2069))
    {
        return true;
    }
    bidi_escapes_hit(&string_span_mask(line))
}

/// Call on the code portion only; directional marks in comments may be legitimate.
pub fn bidi_mark_hit(code: &str) -> bool {
    if code.chars().any(|c| matches!(c, '\u{200e}' | '\u{200f}')) {
        return true;
    }
    string_span_mask(code)
        .as_bytes()
        .windows(6)
        .any(|w| w[0..5] == *b"\\u200" && matches!(w[5], b'e' | b'E' | b'f' | b'F'))
}

/// Detects CJK characters directly adjacent to an ASCII identifier character.
pub fn cjk_adjacent(line: &str) -> bool {
    fn cjk(c: char) -> bool {
        matches!(c as u32, 0x2e80..=0x2eff | 0x3400..=0x4dbf | 0x4e00..=0x9fff |
            0xf900..=0xfaff | 0x3040..=0x30ff | 0xac00..=0xd7af)
    }
    fn latin(c: char) -> bool {
        c.is_ascii_alphanumeric() || c == '_'
    }
    let mut previous = None;
    for c in line.chars() {
        if previous.is_some_and(|p| (cjk(p) && latin(c)) || (latin(p) && cjk(c))) {
            return true;
        }
        previous = Some(c);
    }
    false
}

/// Removes actual dangerous code points, preserving valid emoji ZWJ and an initial BOM.
/// `comment_start` is an optional UTF-16 code-unit offset, as in the Node implementation.
pub fn strip_bad_invisibles(line: &str, line_index: usize, comment_start: Option<usize>) -> String {
    let chars: Vec<_> = line.chars().collect();
    let bom_count = chars.iter().filter(|c| **c == '\u{feff}').count();
    let mut out = String::with_capacity(line.len());
    let mut pos = 0;
    for (idx, &ch) in chars.iter().enumerate() {
        let in_code = comment_start.is_none_or(|start| pos < start);
        pos += ch.len_utf16();
        if ch == '\u{200d}'
            && idx
                .checked_sub(1)
                .and_then(|i| chars.get(i))
                .is_some_and(|c| emoji(*c))
            && chars.get(idx + 1).is_some_and(|c| emoji(*c))
        {
            out.push(ch);
            continue;
        }
        if ch == '\u{feff}' && line_index == 0 && idx == 0 && bom_count == 1 {
            out.push(ch);
            continue;
        }
        let bad = matches!(ch as u32, 0x200b..=0x200d | 0x2060 | 0xfeff | 0x202a..=0x202e | 0x2066..=0x2069)
            || (in_code && matches!(ch, '\u{200e}' | '\u{200f}'));
        if !bad {
            out.push(ch);
        }
    }
    out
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
        // bare escapes outside string literals are sanitizer patterns, not smuggling
        assert!(!bidi_hit(concat!(r"\u", "2066")));
        assert!(!bidi_hit(concat!(r"let re = /[\u", "202e]/g")));
        assert!(bidi_hit(concat!(r#"let x = "\u"#, "2066", r#"""#)));
        assert!(!bidi_hit(r"\u202f"));
        assert!(bidi_mark_hit("\u{200e}"));
        assert!(bidi_mark_hit(concat!(r"const x = '\u", "200F'")));
        assert!(!bidi_mark_hit(concat!(r"\u", "200F")));
        assert!(!bidi_hit("\u{200e}"));
    }
}
