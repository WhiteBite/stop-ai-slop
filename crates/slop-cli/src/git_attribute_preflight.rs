//! Optimistic metadata preflight for attributes before invoking content-producing Git diff.
use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    str,
};

fn attributes(path: &Path) -> Result<(), String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Git attributes {}: {error}", path.display())),
    };
    #[cfg(unix)]
    let single_link = {
        use std::os::unix::fs::MetadataExt;
        meta.nlink() == 1
    };
    #[cfg(not(unix))]
    let single_link = true;
    if !meta.is_file()
        || meta.file_type().is_symlink()
        || !single_link
        || meta.len() > 4 * 1024 * 1024
    {
        return Err(format!("unsafe Git attributes file: {}", path.display()));
    }
    Ok(())
}

fn root_check(root: &Path) -> Result<(), String> {
    attributes(&root.join(".gitattributes"))
}

fn check_name(
    root: &Path,
    index: usize,
    name: &str,
    seen: &mut HashSet<PathBuf>,
) -> Result<(), String> {
    if name.is_empty() {
        return Err("empty Git diff name".into());
    }
    if index >= 100_000 || name.len() > 4096 {
        return Err("Git diff name list exceeds limits".into());
    }
    let parts: Vec<_> = name.split('/').collect();
    if Path::new(name).is_absolute()
        || parts.len() > 129
        || parts
            .iter()
            .any(|p| p.is_empty() || *p == "." || *p == "..")
        || (cfg!(windows) && name.contains(['\\', ':']))
    {
        return Err("unsafe Git diff name".into());
    }
    let mut dir = root.to_path_buf();
    for part in &parts[..parts.len().saturating_sub(1)] {
        dir.push(part);
        if !seen.insert(dir.clone()) {
            continue;
        }
        if seen.len() > 10_000 {
            return Err("Git attributes preflight exceeds 10000 directories".into());
        }
        let meta = match fs::symlink_metadata(&dir) {
            Ok(meta) => meta,
            Err(error) if error.kind() == io::ErrorKind::NotFound => break,
            Err(error) => {
                return Err(format!(
                    "Git attributes directory {}: {error}",
                    dir.display()
                ))
            }
        };
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err(format!(
                "unsafe Git attributes directory: {}",
                dir.display()
            ));
        }
        attributes(&dir.join(".gitattributes"))?;
    }
    Ok(())
}

fn names(root: &Path, bytes: &[u8], seen: &mut HashSet<PathBuf>) -> Result<(), String> {
    if !bytes.is_empty() && !bytes.ends_with(&[0]) {
        return Err("incomplete Git diff name list".into());
    }
    if bytes.is_empty() {
        return Ok(());
    }
    for (index, name) in bytes[..bytes.len() - 1].split(|b| *b == 0).enumerate() {
        let name = str::from_utf8(name).map_err(|_| "Git diff name list contains invalid UTF-8")?;
        check_name(root, index, name, seen)?;
    }
    Ok(())
}

fn git(root: &Path, args: &[&str], limit: usize) -> Result<crate::git_process::Output, String> {
    crate::git_process::run(args, root, limit)?.ok_or_else(|| "git unavailable".into())
}

fn check_git_path(root: &Path, output: &[u8]) -> Result<(), String> {
    if output.len() > 4096 {
        return Err("invalid Git attributes path".into());
    }
    let path = std::str::from_utf8(output).map_err(|_| "invalid Git attributes path")?;
    let path = path
        .strip_suffix('\n')
        .ok_or("invalid Git attributes path")?;
    let path = path.strip_suffix('\r').unwrap_or(path);
    if path.is_empty() || path.contains('\0') {
        return Err("invalid Git attributes path".into());
    }
    attributes(&root.join(path))
}

// WHY: worktree diffs can consult attributes, so inspect index and base tree first.
pub(crate) fn trees(
    root: &Path,
    reference: Option<&str>,
    index_names: Option<&[&str]>,
) -> Result<(), String> {
    root_check(root)?;
    let info = git(root, &["rev-parse", "--git-path", "info/attributes"], 4096)?;
    if !info.success {
        return Err("Git info attributes path lookup failed".into());
    }
    check_git_path(root, &info.stdout)?;
    let configured = git(
        root,
        &["config", "--path", "--get", "core.attributesfile"],
        4096,
    )?;
    if configured.success {
        check_git_path(root, &configured.stdout)?;
    } else if configured.code == Some(1) {
        let xdg = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute());
        let base = xdg.or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
                .map(|p| p.join(".config"))
        });
        if let Some(base) = base {
            attributes(&base.join("git").join("attributes"))?;
        }
    } else {
        return Err("Git global attributes path lookup failed".into());
    }
    let mut seen = HashSet::new();
    if let Some(index_names) = index_names {
        for (index, name) in index_names.iter().enumerate() {
            check_name(root, index, name, &mut seen)?;
        }
    } else {
        let index = git(
            root,
            &["-c", "core.fsmonitor=false", "ls-files", "--cached", "-z"],
            32 * 1024 * 1024,
        )?;
        if !index.success {
            return Err("Git index path enumeration failed".into());
        }
        names(root, &index.stdout, &mut seen)?;
    }
    let head = if reference.is_none() {
        let out = git(
            root,
            &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
            1024,
        )?;
        if out.success {
            Some(
                String::from_utf8(out.stdout)
                    .map_err(|_| "invalid Git base commit")?
                    .trim()
                    .to_owned(),
            )
        } else if out.code == Some(1) {
            None
        } else {
            return Err("Git HEAD lookup failed".into());
        }
    } else {
        None
    };
    if let Some(commit) = reference.or(head.as_deref()) {
        if ![40, 64].contains(&commit.len())
            || !commit
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err("invalid Git base commit".into());
        }
        let tree = git(
            root,
            &[
                "-c",
                "core.fsmonitor=false",
                "ls-tree",
                "-r",
                "-z",
                "--name-only",
                commit,
                "--",
            ],
            32 * 1024 * 1024,
        )?;
        if !tree.success {
            return Err("Git base tree path enumeration failed".into());
        }
        names(root, &tree.stdout, &mut seen)?;
    }
    Ok(())
}
