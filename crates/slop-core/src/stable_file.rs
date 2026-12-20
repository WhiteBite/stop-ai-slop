//! Optimistic bounded file snapshots and same-directory publication; not a transaction.
#[cfg(unix)]
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::{
    fs::{self, Metadata},
    path::{Component, Path, PathBuf},
};
#[cfg(not(windows))]
use std::{
    fs::{File, OpenOptions},
    io::Read,
};
#[cfg(windows)]
use std::{
    fs::{File, OpenOptions},
    io::Write,
};

#[cfg(windows)]
mod windows;

const MAX_BYTES: u64 = 4 * 1024 * 1024;
static NEXT: AtomicU64 = AtomicU64::new(0);

/// Best-effort unpredictable temp suffix from std-only entropy (per-process RandomState keys, pid, counter, time); not cryptographic.
pub fn temp_random_hex() -> String {
    use std::{
        collections::hash_map::RandomState,
        hash::{BuildHasher, Hasher},
        time::{SystemTime, UNIX_EPOCH},
    };
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u64(u64::from(std::process::id()));
    hasher.write_u64(NEXT.fetch_add(1, Ordering::Relaxed));
    if let Ok(elapsed) = SystemTime::now().duration_since(UNIX_EPOCH) {
        hasher.write_u128(elapsed.as_nanos());
    }
    let seed = hasher.finish();
    crate::sha256::hex(&crate::sha256::digest(&seed.to_le_bytes())[..12])
}

pub struct Snapshot {
    pub bytes: Vec<u8>,
    meta: Metadata,
}

impl Snapshot {
    pub fn permissions(&self) -> fs::Permissions {
        self.meta.permissions()
    }
}

fn is_link(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// Resolve symlinked directory components via the parent while keeping the final component verbatim.
/// macOS `/var` -> `/private/var` and user-symlinked project dirs are legitimate intermediate links;
/// the final component stays unresolved so symlink-metadata and nofollow checks still apply to it.
pub(crate) fn resolve_intermediate(path: &Path) -> PathBuf {
    let Some(name) = path.file_name() else {
        return path.to_path_buf();
    };
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let mut missing = vec![name.to_os_string()];
    let mut current = parent.to_path_buf();
    loop {
        match fs::canonicalize(&current) {
            Ok(mut canonical) => {
                for part in missing.iter().rev() {
                    canonical.push(part);
                }
                return canonical;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let Some(part) = current.file_name() else {
                    return path.to_path_buf();
                };
                missing.push(part.to_os_string());
                if !current.pop() {
                    return path.to_path_buf();
                }
            }
            Err(_) => return path.to_path_buf(),
        }
    }
}

fn check_components(path: &Path) -> Result<bool, String> {
    let mut current = PathBuf::new();
    let components: Vec<_> = path.components().collect();
    for (index, part) in components.iter().enumerate() {
        current.push(part.as_os_str());
        if matches!(part, Component::Prefix(_)) {
            if !matches!(components.get(index + 1), Some(Component::RootDir)) {
                return Err("drive-relative path".into());
            }
            continue;
        }
        match fs::symlink_metadata(&current) {
            Ok(meta) if is_link(&meta) => return Err("symlink or reparse component".into()),
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(true)
}

/// Reject discovered symlink components; like snapshot checks, this is not race-free.
pub fn require_existing_path(path: &Path) -> Result<(), String> {
    let resolved = resolve_intermediate(path);
    if check_components(&resolved)? {
        Ok(())
    } else {
        Err("path disappeared".into())
    }
}

#[cfg(unix)]
fn valid(meta: &Metadata, limit: u64, single_link: bool) -> bool {
    use std::os::unix::fs::MetadataExt;
    meta.is_file() && (!single_link || meta.nlink() == 1) && meta.nlink() > 0 && meta.len() <= limit
}
#[cfg(not(any(unix, windows)))]
fn valid(_meta: &Metadata, _limit: u64, _single_link: bool) -> bool {
    false
}

#[cfg(unix)]
fn same(a: &Metadata, b: &Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev()
        && a.ino() == b.ino()
        && a.mode() == b.mode()
        && a.nlink() == b.nlink()
        && a.len() == b.len()
        && a.mtime() == b.mtime()
        && a.mtime_nsec() == b.mtime_nsec()
        && a.ctime() == b.ctime()
        && a.ctime_nsec() == b.ctime_nsec()
}
#[cfg(not(any(unix, windows)))]
fn same(_a: &Metadata, _b: &Metadata) -> bool {
    false
}

// Stable MetadataExt fields only; volume/file-index accessors are still unstable.
#[cfg(windows)]
fn same(a: &Metadata, b: &Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    a.file_attributes() == b.file_attributes()
        && a.creation_time() == b.creation_time()
        && a.last_write_time() == b.last_write_time()
        && a.file_size() == b.file_size()
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn open_read(path: &Path) -> std::io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    OpenOptions::new()
        .read(true)
        .custom_flags(0o400000 | 0o4000)
        .open(path)
}
// arm64 keeps the legacy O_NOFOLLOW bit instead of the asm-generic one.
#[cfg(all(target_os = "linux", target_arch = "aarch64"))]
fn open_read(path: &Path) -> std::io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    OpenOptions::new()
        .read(true)
        .custom_flags(0x8000 | 0o4000)
        .open(path)
}
#[cfg(target_os = "macos")]
fn open_read(path: &Path) -> std::io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    OpenOptions::new()
        .read(true)
        .custom_flags(0x100 | 0x4)
        .open(path)
}
// O_NOFOLLOW has no portable value on other unixes; the lstat checks in read_portable still reject links.
#[cfg(all(
    unix,
    not(any(
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
        target_os = "macos"
    ))
))]
fn open_read(path: &Path) -> std::io::Result<File> {
    OpenOptions::new().read(true).open(path)
}
#[cfg(not(any(unix, windows)))]
fn open_read(_path: &Path) -> std::io::Result<File> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "unsupported safe open",
    ))
}

pub fn read_optional(path: &Path) -> Result<Option<Snapshot>, String> {
    read_optional_with_limit(path, MAX_BYTES)
}

/// Read a snapshot with an explicit cap, up to the maximum supported 8 MiB.
pub fn read_optional_with_limit(path: &Path, limit: u64) -> Result<Option<Snapshot>, String> {
    read_with_limit(path, limit, true)
}

/// Read-only snapshots can accept shared inodes while still checking link count and identity.
pub fn read_shared_with_limit(path: &Path, limit: u64) -> Result<Option<Snapshot>, String> {
    read_with_limit(path, limit, false)
}

fn read_with_limit(path: &Path, limit: u64, single_link: bool) -> Result<Option<Snapshot>, String> {
    if limit == 0 || limit > 8 * 1024 * 1024 {
        return Err("invalid snapshot size limit".into());
    }
    #[cfg(windows)]
    return windows::read(path, limit, single_link);
    #[cfg(not(windows))]
    read_portable(path, limit, single_link)
}

#[cfg(not(windows))]
fn read_portable(path: &Path, limit: u64, single_link: bool) -> Result<Option<Snapshot>, String> {
    let resolved = resolve_intermediate(path);
    let path = resolved.as_path();
    if !check_components(path)? {
        return Ok(None);
    }
    let before = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !valid(&before, limit, single_link) {
        return Err("expected bounded regular single-link file".into());
    }
    let file = open_read(path).map_err(|e| e.to_string())?;
    let opened = file.metadata().map_err(|e| e.to_string())?;
    if !valid(&opened, limit, single_link) || !same(&before, &opened) {
        return Err("file changed before read".into());
    }
    let mut bytes = Vec::new();
    (&file)
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let after = file.metadata().map_err(|e| e.to_string())?;
    if !check_components(path)? {
        return Err("file disappeared during read".into());
    }
    let current = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !valid(&after, limit, single_link)
        || !valid(&current, limit, single_link)
        || !same(&opened, &after)
        || !same(&after, &current)
        || bytes.len() as u64 != after.len()
    {
        return Err("file changed during read".into());
    }
    Ok(Some(Snapshot { bytes, meta: after }))
}

#[cfg(any(unix, windows))]
fn check_staged(temp: &Path, file: &File, bytes: &[u8]) -> Result<(), String> {
    let staged = read_optional(temp)?.ok_or("temporary file disappeared")?;
    let descriptor = file.metadata().map_err(|e| e.to_string())?;
    if !same(&staged.meta, &descriptor) || staged.bytes != bytes {
        return Err("temporary file changed before publication".into());
    }
    Ok(())
}

pub fn replace(path: &Path, original: Option<Snapshot>, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err("updated file exceeds 4 MiB".into());
    }
    let resolved = resolve_intermediate(path);
    let path = resolved.as_path();
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        if original
            .as_ref()
            .is_some_and(|s| s.meta.permissions().mode() & 0o222 == 0)
        {
            return Err("file is read-only".into());
        }
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        check_components(parent)?;
        let basename = path
            .file_name()
            .ok_or("file has no name")?
            .to_string_lossy();
        for _ in 0..128 {
            let temp = parent.join(format!(
                ".{basename}.stop-ai-slop.{}.{}.tmp",
                std::process::id(),
                temp_random_hex()
            ));
            let mut file = match OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&temp)
            {
                Ok(file) => file,
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.to_string()),
            };
            let created = file.metadata().map_err(|e| e.to_string())?;
            let result = (|| -> Result<(), String> {
                file.write_all(bytes).map_err(|e| e.to_string())?;
                if let Some(old) = &original {
                    file.set_permissions(old.meta.permissions())
                        .map_err(|e| e.to_string())?;
                }
                file.sync_all().map_err(|e| e.to_string())?;
                let current = read_optional(path)?;
                check_staged(&temp, &file, bytes)?;
                match (&original, &current) {
                    (None, None) => {
                        check_components(parent)?;
                        fs::hard_link(&temp, path).map_err(|e| e.to_string())?;
                    }
                    (Some(old), Some(now))
                        if same(&old.meta, &now.meta) && old.bytes == now.bytes =>
                    {
                        check_components(path)?;
                        fs::rename(&temp, path).map_err(|e| e.to_string())?;
                    }
                    _ => return Err("file changed before replacement".into()),
                }
                Ok(())
            })();
            drop(file);
            match fs::symlink_metadata(&temp) {
                Ok(now) => {
                    use std::os::unix::fs::MetadataExt;
                    if now.dev() != created.dev() || now.ino() != created.ino() {
                        return Err("temporary file changed".into());
                    }
                    fs::remove_file(&temp).map_err(|e| e.to_string())?;
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                Err(e) => return Err(e.to_string()),
            }
            return result;
        }
        Err("no temporary name available".into())
    }
    #[cfg(windows)]
    {
        if original
            .as_ref()
            .is_some_and(|s| s.meta.permissions().readonly())
        {
            return Err("file is read-only".into());
        }
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        check_components(parent)?;
        let basename = path
            .file_name()
            .ok_or("file has no name")?
            .to_string_lossy();
        for _ in 0..128 {
            let temp = parent.join(format!(
                ".{basename}.stop-ai-slop.{}.{}.tmp",
                std::process::id(),
                temp_random_hex()
            ));
            let mut file = match OpenOptions::new().write(true).create_new(true).open(&temp) {
                Ok(file) => file,
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.to_string()),
            };
            let result = (|| -> Result<(), String> {
                file.write_all(bytes).map_err(|e| e.to_string())?;
                if let Some(old) = &original {
                    file.set_permissions(old.meta.permissions())
                        .map_err(|e| e.to_string())?;
                }
                file.sync_all().map_err(|e| e.to_string())?;
                let current = read_optional(path)?;
                check_staged(&temp, &file, bytes)?;
                match (&original, &current) {
                    (None, None) => {
                        check_components(parent)?;
                        fs::hard_link(&temp, path).map_err(|e| e.to_string())?;
                    }
                    (Some(old), Some(now))
                        if same(&old.meta, &now.meta) && old.bytes == now.bytes =>
                    {
                        check_components(path)?;
                        fs::rename(&temp, path).map_err(|e| e.to_string())?;
                    }
                    _ => return Err("file changed before replacement".into()),
                }
                Ok(())
            })();
            // The still-open handle is the reference; path metadata alone cannot prove file identity on Windows.
            let staged = file.metadata().map_err(|e| e.to_string()).and_then(|held| {
                match fs::symlink_metadata(&temp) {
                    Ok(now) => {
                        if same(&held, &now) {
                            Ok(())
                        } else {
                            Err("temporary file changed".into())
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    Err(e) => Err(e.to_string()),
                }
            });
            drop(file);
            match staged {
                Ok(()) => {
                    if fs::symlink_metadata(&temp).is_ok() {
                        fs::remove_file(&temp).map_err(|e| e.to_string())?;
                    }
                }
                Err(e) => return Err(e),
            }
            return result;
        }
        Err("no temporary name available".into())
    }
    // Remaining targets have no safe same-directory publication; callers surface the error.
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (path, original, bytes);
        Err("unsupported safe write".into())
    }
}

#[cfg(all(
    test,
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    #[test]
    fn nofollow_and_nonblock_open_do_not_follow_or_wait() {
        let dir = std::fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!(
                "slop-open-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
        fs::create_dir(&dir).unwrap();
        let target = dir.join("target");
        fs::write(&target, b"x").unwrap();
        let link = dir.join("link");
        symlink(&target, &link).unwrap();
        assert!(open_read(&link).is_err());
        let fifo = dir.join("fifo");
        assert!(std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap()
            .success());
        let mut fd = open_read(&fifo).unwrap();
        let mut data = [0u8; 1];
        assert_eq!(fd.read(&mut data).unwrap(), 0);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn staged_replacement_is_refused() {
        let dir = std::fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!(
                "slop-staged-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("temp");
        fs::write(&path, b"expected").unwrap();
        let file = File::open(&path).unwrap();
        assert!(check_staged(&path, &file, b"expected").is_ok());
        fs::write(&path, b"modified").unwrap();
        assert!(check_staged(&path, &file, b"expected").is_err());
        fs::remove_file(&path).unwrap();
        fs::write(&path, b"expected").unwrap();
        assert!(check_staged(&path, &file, b"expected").is_err());
        fs::remove_file(&path).unwrap();
        let foreign = dir.join("foreign");
        fs::write(&foreign, b"expected").unwrap();
        symlink(&foreign, &path).unwrap();
        assert!(check_staged(&path, &file, b"expected").is_err());
        assert_eq!(fs::read(&foreign).unwrap(), b"expected");
        fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use std::{
        process::Command,
        time::{SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn rooted_paths_and_reparse_components() {
        let dir = std::env::temp_dir().join(format!(
            "slop-windows-components-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let canonical = fs::canonicalize(&dir).unwrap();
        require_existing_path(&dir).unwrap();
        require_existing_path(&canonical).unwrap();
        assert!(read_optional(&canonical.join("missing")).unwrap().is_none());
        let file = dir.join("file");
        fs::write(&file, b"test").unwrap();
        assert_eq!(read_optional(&file).unwrap().unwrap().bytes, b"test");
        assert_eq!(
            read_optional(&canonical.join("file"))
                .unwrap()
                .unwrap()
                .bytes,
            b"test"
        );
        assert!(read_optional_with_limit(&file, 3).is_err());
        let hardlink = dir.join("hardlink");
        fs::hard_link(&file, &hardlink).unwrap();
        assert!(read_optional(&file).is_err());
        assert_eq!(
            read_shared_with_limit(&file, 4).unwrap().unwrap().bytes,
            b"test"
        );
        fs::remove_file(&hardlink).unwrap();
        assert!(require_existing_path(Path::new("C:relative")).is_err());
        let target = dir.join("target");
        let link = dir.join("junction");
        fs::create_dir(&target).unwrap();
        assert!(Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&target)
            .status()
            .unwrap()
            .success());
        assert!(require_existing_path(&link).is_err());
        // Intermediate junction components resolve to their target; only final-component reparse points stay rejected.
        assert!(read_optional(&link.join("missing")).unwrap().is_none());
        assert!(read_optional(&link.join("missing-dir").join("missing"))
            .unwrap()
            .is_none());
        let inner = target.join("inner");
        fs::write(&inner, b"inner").unwrap();
        assert_eq!(
            read_optional(&link.join("inner")).unwrap().unwrap().bytes,
            b"inner"
        );
        fs::remove_dir(&link).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn optimistic_replace_round_trip() {
        let dir = std::env::temp_dir().join(format!(
            "slop-windows-replace-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("state");
        assert!(read_optional(&path).unwrap().is_none());
        super::replace(&path, None, b"initial").unwrap();
        let original = read_optional(&path).unwrap().unwrap();
        super::replace(&path, Some(original), b"updated").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"updated");
        let stale = read_optional(&path).unwrap().unwrap();
        fs::write(&path, b"concurrent").unwrap();
        assert!(super::replace(&path, Some(stale), b"unsafe").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"concurrent");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
}
