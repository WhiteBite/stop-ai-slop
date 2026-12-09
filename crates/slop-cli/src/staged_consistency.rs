use std::{
    collections::{HashMap, HashSet},
    path::{Component, Path},
    str,
};

pub(crate) struct IndexEntry<'a> {
    pub(crate) mode: &'a str,
    pub(crate) oid: &'a str,
    pub(crate) stage: u8,
    pub(crate) path: &'a str,
}

pub(crate) fn parse_index(bytes: &[u8]) -> Result<Vec<IndexEntry<'_>>, String> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    if !bytes.ends_with(&[0]) {
        return Err("incomplete staged index".into());
    }
    let text = str::from_utf8(&bytes[..bytes.len() - 1])
        .map_err(|_| "staged index contains non-UTF-8 paths")?;
    let records: Vec<_> = text.split('\0').collect();
    if records.len() > 100000 {
        return Err("staged index exceeds 100000 entries".into());
    }
    let mut entries = Vec::with_capacity(records.len());
    for record in records {
        let (meta, path) = record
            .split_once('\t')
            .filter(|(_, path)| !path.is_empty())
            .ok_or("invalid staged index entry")?;
        let mut fields = meta.split(' ');
        let mode = fields.next().ok_or("invalid staged index entry")?;
        let oid = fields.next().ok_or("invalid staged index entry")?;
        let stage = fields.next().ok_or("invalid staged index entry")?;
        if fields.next().is_some()
            || mode.len() != 6
            || !mode.bytes().all(|b| b.is_ascii_digit())
            || ![40, 64].contains(&oid.len())
            || !oid
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            || !matches!(stage, "0" | "1" | "2" | "3")
        {
            return Err("invalid staged index entry".into());
        }
        entries.push(IndexEntry {
            mode,
            oid,
            stage: stage.as_bytes()[0] - b'0',
            path,
        });
    }
    Ok(entries)
}

pub(crate) fn has_unmerged(entries: &[IndexEntry<'_>]) -> bool {
    entries.iter().any(|entry| entry.stage != 0)
}

pub(crate) fn changed_paths_ordered(diff: &str) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut paths = Vec::new();
    let mut hunk = false;
    for line in diff.split('\n') {
        if line.starts_with("diff --git ") {
            hunk = false;
        } else if line.starts_with("@@ ") {
            hunk = true;
        } else if !hunk {
            if let Some(header) = line.strip_prefix("+++ ") {
                if let Some(path) = slop_core::git_diff::header_path(header, 'b')? {
                    if seen.insert(path.clone()) {
                        paths.push(path);
                    }
                }
            }
        }
    }
    Ok(paths)
}

fn sha1_compress(state: &mut [u32; 5], block: &[u8]) {
    let mut w = [0_u32; 80];
    for (word, bytes) in w.iter_mut().zip(block.as_chunks::<4>().0.iter()) {
        *word = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    }
    for i in 16..80 {
        w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
    }
    let [mut a, mut b, mut c, mut d, mut e] = *state;
    for (i, word) in w.iter().enumerate() {
        let (f, k) = match i {
            0..=19 => ((b & c) | ((!b) & d), 0x5a827999),
            20..=39 => (b ^ c ^ d, 0x6ed9eba1),
            40..=59 => ((b & c) | (b & d) | (c & d), 0x8f1bbcdc),
            _ => (b ^ c ^ d, 0xca62c1d6),
        };
        let next = a
            .rotate_left(5)
            .wrapping_add(f)
            .wrapping_add(e)
            .wrapping_add(k)
            .wrapping_add(*word);
        e = d;
        d = c;
        c = b.rotate_left(30);
        b = a;
        a = next;
    }
    for (slot, value) in state.iter_mut().zip([a, b, c, d, e]) {
        *slot = slot.wrapping_add(value);
    }
}

fn sha1(bytes: &[u8]) -> [u8; 20] {
    let mut state: [u32; 5] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    let (blocks, remainder) = bytes.as_chunks::<64>();
    for block in blocks {
        sha1_compress(&mut state, block);
    }
    let mut padding = [0_u8; 128];
    padding[..remainder.len()].copy_from_slice(remainder);
    padding[remainder.len()] = 0x80;
    let length = if remainder.len() < 56 { 64 } else { 128 };
    let bit_len = (bytes.len() as u64).wrapping_mul(8);
    padding[length - 8..length].copy_from_slice(&bit_len.to_be_bytes());
    for block in padding[..length].as_chunks::<64>().0 {
        sha1_compress(&mut state, block);
    }
    let mut out = [0_u8; 20];
    for (chunk, value) in out.as_chunks_mut::<4>().0.iter_mut().zip(state) {
        chunk.copy_from_slice(&value.to_be_bytes());
    }
    out
}

fn blob_digest(bytes: &[u8], oid_len: usize) -> String {
    let mut blob = Vec::with_capacity(bytes.len() + 32);
    blob.extend_from_slice(format!("blob {}\0", bytes.len()).as_bytes());
    blob.extend_from_slice(bytes);
    if oid_len == 40 {
        slop_core::sha256::hex(&sha1(&blob))
    } else {
        slop_core::sha256::hex(&slop_core::sha256::digest(&blob))
    }
}

pub(crate) fn check_bytes(root: &Path, diff: &str, index: &[u8]) -> Result<Vec<String>, String> {
    let wanted = changed_paths_ordered(diff)?;
    if wanted.len() > 10000 {
        return Err("staged diff exceeds 10000 files".into());
    }
    if wanted.is_empty() {
        return Ok(Vec::new());
    }
    let entries = parse_index(index)?;
    let names: HashSet<_> = wanted.iter().map(String::as_str).collect();
    let mut found = HashMap::new();
    for entry in &entries {
        if !names.contains(entry.path) {
            continue;
        }
        let label = serde_json::to_string(entry.path).map_err(|e| e.to_string())?;
        if entry.stage != 0
            || !["100644", "100755"].contains(&entry.mode)
            || found.contains_key(entry.path)
        {
            return Err(format!("unsupported staged index entry: {label}"));
        }
        found.insert(entry.path, entry.oid);
    }
    let mut total = 0usize;
    for rel in &wanted {
        let label = serde_json::to_string(rel).map_err(|e| e.to_string())?;
        if !Path::new(rel)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
        {
            return Err("unsafe staged path".into());
        }
        let oid = found
            .get(rel.as_str())
            .ok_or_else(|| format!("staged index entry missing: {label}"))?;
        let snapshot =
            slop_core::stable_file::read_shared_with_limit(&root.join(rel), 4 * 1024 * 1024)
                .map_err(|e| format!("staged source {label}: {e}"))?
                .ok_or_else(|| format!("staged source {label}: file missing"))?;
        total = total
            .checked_add(snapshot.bytes.len())
            .ok_or("staged sources exceed 256 MiB")?;
        if total > 256 * 1024 * 1024 {
            return Err("staged sources exceed 256 MiB".into());
        }
        if blob_digest(&snapshot.bytes, oid.len()) != *oid {
            return Err(format!("working file differs from staged version: {label}"));
        }
    }
    Ok(wanted)
}

#[cfg(test)]
mod tests {
    use super::{blob_digest, changed_paths_ordered, parse_index};

    #[test]
    fn sha1_vectors() {
        assert_eq!(
            blob_digest(b"", 40),
            "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"
        );
        assert_eq!(
            blob_digest(b"abc", 40),
            "f2ba8f84ab5c1bce84a7b441cb1959cfc7093b7f"
        );
        assert_eq!(
            blob_digest(b"", 64),
            "473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813"
        );
    }

    #[test]
    fn bulk_stage_output_marks_unmerged_entries() {
        let oid = "0".repeat(40);
        let index = format!("100644 {oid} 1\tconflict.ts\0100644 {oid} 2\tconflict.ts\0");
        let entries = parse_index(index.as_bytes()).unwrap();
        assert_eq!(entries.len(), 2);
        assert!(super::has_unmerged(&entries));
    }

    #[test]
    fn diff_paths_are_ordered_and_exclude_deletions() {
        let diff = "diff --git a/z.ts b/z.ts\n--- a/z.ts\n+++ b/z.ts\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/d.ts b/d.ts\n--- a/d.ts\n+++ /dev/null\ndiff --git a/a.ts b/a.ts\n--- /dev/null\n+++ b/a.ts\n";
        assert_eq!(changed_paths_ordered(diff).unwrap(), vec!["z.ts", "a.ts"]);
    }

    #[test]
    fn blob_hashes_match_git() {
        use std::{
            io::Write,
            path::Path,
            process::{Command, Stdio},
        };
        fn git_hash(root: &Path, bytes: &[u8]) -> Option<String> {
            let mut child = Command::new("git")
                .args(["hash-object", "--stdin"])
                .current_dir(root)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .ok()?;
            child.stdin.as_mut()?.write_all(bytes).ok()?;
            let out = child.wait_with_output().ok()?;
            out.status
                .success()
                .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
        }
        let base = std::env::temp_dir().join(format!(
            "slop-staged-hash-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|time| time.as_nanos())
                .unwrap_or(0)
        ));
        let sha1_root = base.join("sha1");
        let sha256_root = base.join("sha256");
        std::fs::create_dir_all(&sha1_root).unwrap();
        std::fs::create_dir_all(&sha256_root).unwrap();
        let init_sha1 = Command::new("git")
            .args(["init", "-q"])
            .current_dir(&sha1_root)
            .status()
            .is_ok_and(|status| status.success());
        let init_sha256 = Command::new("git")
            .args(["init", "-q", "--object-format=sha256"])
            .current_dir(&sha256_root)
            .status()
            .is_ok_and(|status| status.success());
        let bytes = b"blob content\nwith lines\n";
        if init_sha1 {
            assert_eq!(
                Some(blob_digest(bytes, 40)),
                git_hash(&sha1_root, bytes),
                "sha1 Git blob"
            );
        }
        if init_sha256 {
            assert_eq!(
                Some(blob_digest(bytes, 64)),
                git_hash(&sha256_root, bytes),
                "sha256 Git blob"
            );
        }
        let _ = std::fs::remove_dir_all(base);
    }
}
