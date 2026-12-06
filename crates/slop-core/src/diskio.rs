//! Node-compatible decoding for scanner input.

use std::{fs, io, path::Path};

pub fn decode_text(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
        let little = bytes[0] == 0xff;
        let (chunks, remainder) = bytes[2..].as_chunks::<2>();
        let mut units: Vec<u16> = chunks
            .iter()
            .map(|pair| {
                if little {
                    u16::from_le_bytes([pair[0], pair[1]])
                } else {
                    u16::from_be_bytes([pair[0], pair[1]])
                }
            })
            .collect();
        if units.first() == Some(&0xfeff) {
            units.remove(0);
        }
        let mut text = String::from_utf16_lossy(&units);
        if !remainder.is_empty() {
            text.push('\u{fffd}');
        }
        text
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

/// Node checks the first 8192 UTF-16 code units, rather than bytes or Unicode scalars.
pub fn is_scannable(text: &str) -> bool {
    !text.encode_utf16().take(8192).any(|unit| unit == 0)
}

/// Returns `None` for a binary input; I/O errors remain distinguishable.
pub fn read_scannable(path: &Path) -> io::Result<Option<String>> {
    let text = decode_text(&fs::read(path)?);
    Ok(is_scannable(&text).then_some(text))
}

/// Bounded optimistic source read on Unix and Windows; other platforms retain the legacy reader.
pub fn read_scannable_snapshot(path: &Path) -> io::Result<(Option<String>, usize)> {
    #[cfg(any(unix, windows))]
    let bytes = crate::stable_file::read_optional(path)
        .map_err(io::Error::other)?
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "source file disappeared"))?
        .bytes;
    #[cfg(not(any(unix, windows)))]
    let bytes = fs::read(path)?;
    let size = bytes.len();
    let text = decode_text(&bytes);
    Ok((is_scannable(&text).then_some(text), size))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decoding_boms_and_invalid_sequences() {
        assert_eq!(decode_text(b"a\xffb"), "a\u{fffd}b");
        assert_eq!(
            decode_text(&[0xff, 0xfe, 0x41, 0, 0x3d, 0xd8, 0, 0xde]),
            "A😀"
        );
        assert_eq!(
            decode_text(&[0xfe, 0xff, 0, 0x41, 0xd8, 0x3d, 0xde, 0]),
            "A😀"
        );
        assert_eq!(
            decode_text(&[0xff, 0xfe, 0xff, 0xfe, 0x41, 0, 0x42]),
            "A\u{fffd}"
        );
        assert_eq!(decode_text(&[0xff, 0xfe, 0x00, 0xd8]), "\u{fffd}");
    }

    #[test]
    fn binary_limit_uses_utf16_units() {
        assert!(!is_scannable(&format!("{}\0", "😀".repeat(4095))));
        assert!(is_scannable(&format!("{}\0", "😀".repeat(4096))));
        assert!(!is_scannable(&format!("{}\0", "a".repeat(8191))));
        assert!(is_scannable(&format!("{}\0", "a".repeat(8192))));
    }
}
