//! Same-directory replacement with static link checks and an optimistic content check.
#[cfg(not(unix))]
use std::fs;
use std::path::Path;
#[cfg(not(unix))]
use std::{fs::OpenOptions, io::Write};

pub(crate) struct Snapshot {
    pub bytes: Vec<u8>,
    pub(crate) permissions: std::fs::Permissions,
    #[cfg(unix)]
    inner: slop_core::stable_file::Snapshot,
}

#[cfg(unix)]
pub(crate) fn snapshot(path: &Path) -> Result<Option<Snapshot>, String> {
    Ok(
        slop_core::stable_file::read_optional(path)?.map(|inner| Snapshot {
            bytes: inner.bytes.clone(),
            permissions: inner.permissions(),
            inner,
        }),
    )
}

#[cfg(windows)]
pub(crate) fn snapshot(path: &Path) -> Result<Option<Snapshot>, String> {
    Ok(
        slop_core::stable_file::read_optional(path)?.map(|inner| Snapshot {
            bytes: inner.bytes.clone(),
            permissions: inner.permissions(),
        }),
    )
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn snapshot(path: &Path) -> Result<Option<Snapshot>, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("target must be a regular file, not a symlink".into());
    }
    Ok(Some(Snapshot {
        bytes: fs::read(path).map_err(|e| e.to_string())?,
        permissions: meta.permissions(),
    }))
}

#[cfg(unix)]
pub(crate) fn replace(path: &Path, bytes: &[u8], previous: Option<Snapshot>) -> Result<(), String> {
    slop_core::stable_file::replace(path, previous.map(|s| s.inner), bytes)
}

#[cfg(not(unix))]
pub(crate) fn replace(path: &Path, bytes: &[u8], previous: Option<Snapshot>) -> Result<(), String> {
    if previous
        .as_ref()
        .is_some_and(|snapshot| snapshot.permissions.readonly())
    {
        return Err("target is read-only".into());
    }
    let parent = path.parent().ok_or("target has no parent directory")?;
    let temp = (0..128)
        .find_map(|index| {
            let tmp = parent.join(format!(
                ".stop-ai-slop-write.{}.{}",
                std::process::id(),
                index
            ));
            match OpenOptions::new().write(true).create_new(true).open(&tmp) {
                Ok(file) => Some(Ok((tmp, file))),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => None,
                Err(error) => Some(Err(error.to_string())),
            }
        })
        .ok_or("no temporary file name available")??;
    let (tmp, mut file) = temp;
    let result = (|| {
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())?;
        if let Some(snapshot) = &previous {
            file.set_permissions(snapshot.permissions.clone())
                .map_err(|e| e.to_string())?;
        }
        drop(file);
        let now = snapshot(path)?;
        if now.as_ref().map(|item| &item.bytes) != previous.as_ref().map(|item| &item.bytes) {
            return Err("target changed during scan; refusing to overwrite".into());
        }
        fs::rename(&tmp, path).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        env, fs,
        time::{SystemTime, UNIX_EPOCH},
    };
    #[test]
    fn changed_target_is_not_overwritten() {
        let id = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = fs::canonicalize(env::temp_dir())
            .unwrap()
            .join(format!("slop-safe-write-{}-{id}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("target");
        fs::write(&path, b"original").unwrap();
        let previous = snapshot(&path).unwrap();
        fs::write(&path, b"changed").unwrap();
        assert!(replace(&path, b"new", previous).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"changed");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }
}
