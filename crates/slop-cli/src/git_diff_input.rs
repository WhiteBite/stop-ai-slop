use std::{collections::HashSet, path::Path, str};

const LIMIT: usize = 64 * 1024 * 1024;

pub(crate) struct Input {
    pub(crate) diff: String,
    pub(crate) changed: HashSet<String>,
}

fn run(root: &Path, args: &[&str], limit: usize) -> Result<Vec<u8>, String> {
    let out = crate::git_process::run(args, root, limit)?.ok_or("git unavailable")?;
    if !out.success {
        return Err("git diff command failed".into());
    }
    Ok(out.stdout)
}

fn validate_headers(diff: &str) -> Result<(), String> {
    let mut hunk = false;
    for line in diff.split('\n') {
        if line.starts_with("diff --git ") {
            hunk = false;
        } else if line.starts_with("@@ ") {
            hunk = true;
        } else if !hunk {
            if let Some(path) = line.strip_prefix("--- ") {
                slop_core::git_diff::header_path(path, 'a')?;
            } else if let Some(path) = line.strip_prefix("+++ ") {
                slop_core::git_diff::header_path(path, 'b')?;
            }
        }
    }
    Ok(())
}

fn read_input(root: &Path, reference: Option<&str>) -> Result<Option<Input>, String> {
    if reference.is_some_and(|reference| {
        reference.is_empty()
            || reference.len() > 1024
            || reference.starts_with('-')
            || reference.contains("..")
            || reference.contains('\0')
    }) {
        return Err("--diff requires a single commit reference".into());
    }
    let inside = crate::git_process::run(&["rev-parse", "--is-inside-work-tree"], root, 65536)?
        .ok_or("git unavailable")?;
    if !inside.success {
        return Ok(None);
    }
    let resolved = if let Some(reference) = reference {
        let spec = format!("{reference}^{{commit}}");
        let data = run(
            root,
            &["rev-parse", "--verify", "--end-of-options", &spec],
            1024 * 1024,
        )?;
        let hash = str::from_utf8(&data)
            .map_err(|_| "invalid Git revision")?
            .trim();
        if ![40, 64].contains(&hash.len())
            || !hash
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err("invalid Git commit id".into());
        }
        Some(hash.to_owned())
    } else {
        None
    };
    let index = run(
        root,
        &[
            "-c",
            "core.fsmonitor=false",
            "ls-files",
            "--cached",
            "--stage",
            "-z",
        ],
        32 * 1024 * 1024,
    )?;
    let entries = crate::staged_consistency::parse_index(&index);
    let index_names = match entries {
        Ok(entries) => {
            if crate::staged_consistency::has_unmerged(&entries) {
                return Err("unmerged Git index is unsupported for diff".into());
            }
            entries.iter().map(|entry| entry.path).collect::<Vec<_>>()
        }
        Err(error) if reference.is_none() => return Err(error),
        // WHY: cached-shaped output lacks object ids; commit diffs need a separate conflict check.
        Err(error) => {
            if !index.ends_with(&[0]) {
                return Err("incomplete Git diff name list".into());
            }
            let text = str::from_utf8(&index[..index.len() - 1])
                .map_err(|_| "Git diff name list contains invalid UTF-8")?;
            let names = text.split('\0').collect::<Vec<_>>();
            if names.iter().any(|name| name.contains('\t')) {
                return Err(error);
            }
            if !run(
                root,
                &["-c", "core.fsmonitor=false", "ls-files", "--unmerged", "-z"],
                32 * 1024 * 1024,
            )?
            .is_empty()
            {
                return Err("unmerged Git index is unsupported for diff".into());
            }
            names
        }
    };
    let mut args = vec![
        "-c",
        "core.quotepath=false",
        "-c",
        "core.fsmonitor=false",
        "diff",
    ];
    args.push(resolved.as_deref().unwrap_or("--cached"));
    args.extend([
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--no-relative",
        "--src-prefix=a/",
        "--dst-prefix=b/",
    ]);
    crate::git_attribute_preflight::trees(root, resolved.as_deref(), Some(&index_names))?;
    let mut patch_args = args.clone();
    patch_args.extend(["-U0", "--"]);
    let bytes = run(root, &patch_args, LIMIT)?;
    let mut total = bytes.len();
    let mut text = str::from_utf8(&bytes)
        .map_err(|_| "Git diff contains invalid UTF-8")?
        .to_owned();
    validate_headers(&text)?;
    let mut stats_args = args.clone();
    stats_args.extend(["--numstat", "-z", "--"]);
    let stats = run(root, &stats_args, LIMIT)?;
    total = total
        .checked_add(stats.len())
        .ok_or("Git diff exceeds total output limit")?;
    if total > LIMIT {
        return Err("Git diff exceeds total output limit".into());
    }
    let stats = str::from_utf8(&stats).map_err(|_| "Git diff contains invalid UTF-8")?;
    if !stats.is_empty() && !stats.ends_with('\0') {
        return Err("incomplete Git diff numstat".into());
    }
    let mut binary_count = 0;
    for record in stats.split('\0').filter(|s| !s.is_empty()) {
        let mut parts = record.splitn(3, '\t');
        let added = parts.next().ok_or("invalid Git diff numstat")?;
        let removed = parts.next().ok_or("invalid Git diff numstat")?;
        let path = parts
            .next()
            .filter(|s| !s.is_empty())
            .ok_or("invalid Git diff numstat")?;
        let numeric = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        if !((numeric(added) && numeric(removed)) || (added == "-" && removed == "-")) {
            return Err("invalid Git diff numstat".into());
        }
        if added != "-"
            || !(slop_core::profiles::profile_for(path).is_some()
                || slop_integrity::is_supply_chain_target(path)
                || slop_integrity::diff::is_diff_sensitive(path))
        {
            continue;
        }
        binary_count += 1;
        if binary_count > 256 {
            return Err("Git diff exceeds binary source limit".into());
        }
        let literal = format!(":(literal){path}");
        let mut force_args = args.clone();
        force_args.extend(["--text", "-U0", "--", &literal]);
        let patch = run(root, &force_args, LIMIT)?;
        total = total
            .checked_add(patch.len())
            .ok_or("Git diff exceeds total output limit")?;
        if total > LIMIT {
            return Err("Git diff exceeds total output limit".into());
        }
        if patch.contains(&0) {
            return Err(format!(
                "Git diff contains binary data for {}",
                serde_json::to_string(path).unwrap_or_default()
            ));
        }
        let patch = str::from_utf8(&patch).map_err(|_| "Git diff contains invalid UTF-8")?;
        validate_headers(patch)?;
        text.push_str(patch);
    }
    let ordered = if reference.is_none() {
        crate::staged_consistency::check_bytes(root, &text, &index)?
    } else {
        crate::staged_consistency::changed_paths_ordered(&text)?
    };
    let changed = ordered.into_iter().collect();
    // WHY: integrity's downstream reader must not follow obvious unsafe entries.
    #[cfg(unix)]
    {
        let mut seen = std::collections::HashSet::new();
        let mut total_bytes = 0usize;
        let mut in_hunk = false;
        for line in text.split('\n') {
            if line.starts_with("diff --git ") {
                in_hunk = false;
            } else if line.starts_with("@@ ") {
                in_hunk = true;
            } else if !in_hunk {
                if let Some(header) = line.strip_prefix("+++ ") {
                    if let Some(path) = slop_core::git_diff::header_path(header, 'b')? {
                        if (slop_core::profiles::is_code_path(&path, true)
                            || slop_integrity::is_supply_chain_target(&path))
                            && seen.insert(path.clone())
                        {
                            if seen.len() > 10000 {
                                return Err("Git diff exceeds 10000 source files".into());
                            }
                            if let Some(snapshot) =
                                slop_core::stable_file::read_optional(&root.join(&path))?
                            {
                                total_bytes = total_bytes
                                    .checked_add(snapshot.bytes.len())
                                    .ok_or("Git diff sources exceed 256 MiB")?;
                                if total_bytes > 256 * 1024 * 1024 {
                                    return Err("Git diff sources exceed 256 MiB".into());
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(Some(Input {
        diff: text,
        changed,
    }))
}

pub(crate) fn read_shared(root: &Path, reference: Option<&str>) -> Result<Option<Input>, String> {
    read_input(root, reference)
}

pub fn read(root: &Path, reference: Option<&str>) -> Result<Option<String>, String> {
    Ok(read_input(root, reference)?.map(|input| input.diff))
}
