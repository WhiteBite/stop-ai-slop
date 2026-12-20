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

pub const SCAN_FILE_BYTES: u64 = 4 * 1024 * 1024;

fn is_oversize(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|meta| meta.len() > SCAN_FILE_BYTES)
        .unwrap_or(false)
}

/// Bounded optimistic source read on Unix and Windows; other platforms retain the legacy reader.
/// Oversized inputs degrade to a skip flag instead of an error so one large file cannot abort the scan.
pub fn read_scannable_snapshot(path: &Path) -> io::Result<(Option<String>, usize, bool)> {
    if is_oversize(path) {
        return Ok((None, 0, true));
    }
    let read = (|| {
        #[cfg(any(unix, windows))]
        return crate::stable_file::read_optional(path)
            .map_err(io::Error::other)?
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "source file disappeared"))
            .map(|snapshot| snapshot.bytes);
        #[cfg(not(any(unix, windows)))]
        fs::read(path)
    })();
    let bytes = match read {
        Ok(bytes) => bytes,
        Err(_) if is_oversize(path) => return Ok((None, 0, true)),
        Err(error) => return Err(error),
    };
    let size = bytes.len();
    let text = decode_text(&bytes);
    Ok((is_scannable(&text).then_some(text), size, false))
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
    fn oversize_snapshot_skips_instead_of_erroring() {
        let dir = std::env::temp_dir().join(format!("slop-diskio-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let big = dir.join("big.ts");
        fs::write(&big, vec![b'a'; 5 * 1024 * 1024]).unwrap();
        let (text, size, skipped) = read_scannable_snapshot(&big).unwrap();
        assert!(text.is_none() && size == 0 && skipped);
        let small = dir.join("small.ts");
        fs::write(
            &small,
            b"// alpha
",
        )
        .unwrap();
        let (text, _size, skipped) = read_scannable_snapshot(&small).unwrap();
        assert!(text.is_some() && !skipped);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_parent_directory_reads_through() {
        let base = std::env::temp_dir().join(format!("slop-symlink-parent-{}", std::process::id()));
        let real = base.join("real");
        fs::create_dir_all(&real).unwrap();
        fs::write(real.join("file.ts"), b"// alpha\n").unwrap();
        std::os::unix::fs::symlink(&real, base.join("link")).unwrap();
        let through = base.join("link").join("file.ts");
        let (text, _size, skipped) = read_scannable_snapshot(&through).unwrap();
        assert!(text.is_some() && !skipped);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn binary_limit_uses_utf16_units() {
        assert!(!is_scannable(&format!("{}\0", "😀".repeat(4095))));
        assert!(is_scannable(&format!("{}\0", "😀".repeat(4096))));
        assert!(!is_scannable(&format!("{}\0", "a".repeat(8191))));
        assert!(is_scannable(&format!("{}\0", "a".repeat(8192))));
    }
}
