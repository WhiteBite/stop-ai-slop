use std::path::{Component, Path};

/// Decode one unified-diff path; malformed paths are never replaced lossily.
pub fn header_path(header: &str, side: char) -> Result<Option<String>, String> {
    let path = if header.starts_with('"') {
        let bytes = header.as_bytes();
        let mut out = Vec::new();
        let mut i = 1;
        let mut closed = false;
        while i < bytes.len() {
            let b = bytes[i];
            i += 1;
            if b == b'"' {
                closed = true;
                break;
            }
            if b != b'\\' {
                out.push(b);
                continue;
            }
            let b = *bytes.get(i).ok_or("invalid Git diff path escape")?;
            i += 1;
            if (b'0'..=b'7').contains(&b) {
                let next = bytes.get(i..i + 2).ok_or("invalid Git diff path escape")?;
                if !next.iter().all(|c| (b'0'..=b'7').contains(c)) {
                    return Err("invalid Git diff path escape".into());
                }
                let value = u16::from(b - b'0') * 64
                    + u16::from(next[0] - b'0') * 8
                    + u16::from(next[1] - b'0');
                if value > 255 {
                    return Err("invalid Git diff path escape".into());
                }
                out.push(value as u8);
                i += 2;
            } else {
                out.push(match b {
                    b'a' => 7,
                    b'b' => 8,
                    b'f' => 12,
                    b'n' => 10,
                    b'r' => 13,
                    b't' => 9,
                    b'v' => 11,
                    b'"' => b'"',
                    b'\\' => b'\\',
                    _ => return Err("invalid Git diff path escape".into()),
                });
            }
        }
        if !closed || (i < bytes.len() && bytes[i] != b'\t') {
            return Err("invalid quoted Git diff path".into());
        }
        String::from_utf8(out).map_err(|_| "Git diff path contains invalid UTF-8")?
    } else {
        header.split('\t').next().unwrap_or("").to_owned()
    };
    if path == "/dev/null" {
        return Ok(None);
    }
    let path = path
        .strip_prefix(&format!("{side}/"))
        .ok_or("invalid Git diff path prefix")?;
    if path.is_empty()
        || path.contains('\0')
        || path
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == "..")
        || path.as_bytes().get(1) == Some(&b':') && path.as_bytes()[0].is_ascii_alphabetic()
        || !Path::new(path)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
        || cfg!(windows) && path.contains('\\')
    {
        return Err("unsafe Git diff path".into());
    }
    Ok(Some(path.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::header_path;
    #[test]
    fn decodes_and_rejects_unsafe_paths() {
        assert_eq!(
            header_path("\"b/caf\\303\\251.ts\"", 'b').unwrap().unwrap(),
            "café.ts"
        );
        assert_eq!(
            header_path("b/ending-space.ts \t", 'b').unwrap().unwrap(),
            "ending-space.ts "
        );
        assert_eq!(header_path("/dev/null", 'a').unwrap(), None);
        for path in [
            "\"b/\\377.ts\"",
            "\"b/\\400.ts\"",
            "\"b/\\3.ts\"",
            "\"b/\\q.ts\"",
            "b/../x",
            "b//x",
            "b/C:/x",
            "\"b/unterminated",
        ] {
            assert!(header_path(path, 'b').is_err(), "{path}");
        }
    }
}
