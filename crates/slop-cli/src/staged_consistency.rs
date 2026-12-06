use std::{
    path::{Component, Path},
    str,
};

fn git(root: &Path, args: &[&str], limit: usize) -> Result<Vec<u8>, String> {
    let output = crate::git_process::run(args, root, limit)?.ok_or("git unavailable")?;
    if !output.success {
        return Err("git staged preflight failed".into());
    }
    Ok(output.stdout)
}

// WHY: this preflight is optimistic; Git and the worktree may change afterwards.
pub fn check(root: &Path) -> Result<(), String> {
    // Preserve the existing non-repository result, but do not mistake a missing Git for it.
    let inside = crate::git_process::run(&["rev-parse", "--is-inside-work-tree"], root, 65536)?
        .ok_or("git unavailable")?;
    if !inside.success {
        return Ok(());
    }
    if !git(
        root,
        &["-c", "core.fsmonitor=false", "ls-files", "--unmerged", "-z"],
        32 * 1024 * 1024,
    )?
    .is_empty()
    {
        return Err("unmerged Git index is unsupported".into());
    }
    crate::git_attribute_preflight::trees(root, None)?;
    let raw = git(
        root,
        &[
            "-c",
            "core.fsmonitor=false",
            "diff",
            "--cached",
            "--no-ext-diff",
            "--no-renames",
            "--name-only",
            "--diff-filter=ACMT",
            "-z",
            "--",
        ],
        32 * 1024 * 1024,
    )?;
    if !raw.is_empty() && !raw.ends_with(&[0]) {
        return Err("incomplete staged path list".into());
    }
    let mut total = 0usize;
    for (i, name) in raw.split(|b| *b == 0).filter(|b| !b.is_empty()).enumerate() {
        if i >= 10000 {
            return Err("staged diff exceeds 10000 files".into());
        }
        let rel = str::from_utf8(name).map_err(|_| "staged path is not UTF-8")?;
        if !Path::new(rel)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
        {
            return Err("unsafe staged path".into());
        }
        let label = serde_json::to_string(rel).map_err(|e| e.to_string())?;
        let index = git(
            root,
            &[
                "--literal-pathspecs",
                "-c",
                "core.fsmonitor=false",
                "ls-files",
                "--stage",
                "-z",
                "--",
                rel,
            ],
            1024 * 1024,
        )?;
        let record = index
            .strip_suffix(&[0])
            .ok_or("incomplete staged index entry")?;
        let record = str::from_utf8(record).map_err(|_| "staged index is not UTF-8")?;
        let (meta, path) = record
            .split_once('\t')
            .ok_or("invalid staged index entry")?;
        let mut fields = meta.split(' ');
        let mode = fields.next().ok_or("invalid staged index mode")?;
        let oid = fields.next().ok_or("invalid staged index object")?;
        let stage = fields.next().ok_or("invalid staged index stage")?;
        if path != rel
            || !["100644", "100755"].contains(&mode)
            || stage != "0"
            || fields.next().is_some()
            || ![40, 64].contains(&oid.len())
            || !oid
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err(format!("unsupported staged index entry: {label}"));
        }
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
        let size = git(root, &["cat-file", "-s", oid], 128)?;
        let size = str::from_utf8(&size)
            .ok()
            .and_then(|s| s.trim().parse::<usize>().ok())
            .ok_or("invalid staged object size")?;
        if size > 4 * 1024 * 1024 {
            return Err(format!("staged source {label}: exceeds 4 MiB"));
        }
        let bytes = git(root, &["cat-file", "blob", oid], 4 * 1024 * 1024)?;
        if bytes != snapshot.bytes {
            return Err(format!("working file differs from staged version: {label}"));
        }
    }
    Ok(())
}
