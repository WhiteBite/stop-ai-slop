//! Bounded optimistic Windows snapshots; component checks and opens are not atomic.
use super::{check_components, is_link, Snapshot};
use std::{
    fs::{self, File, OpenOptions},
    io::Read,
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::Path,
};

const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const ATTR_DIRECTORY: u32 = 0x10;
const ATTR_DEVICE: u32 = 0x40;
const ATTR_REPARSE: u32 = 0x400;
const FILE_TYPE_DISK: u32 = 1;

#[repr(C)]
#[derive(Clone, Copy)]
struct FileTime {
    low: u32,
    high: u32,
}
#[repr(C)]
struct HandleInformation {
    attributes: u32,
    creation: FileTime,
    access: FileTime,
    write: FileTime,
    volume: u32,
    size_high: u32,
    size_low: u32,
    links: u32,
    index_high: u32,
    index_low: u32,
}
#[repr(C)]
struct BasicInformation {
    creation: i64,
    access: i64,
    write: i64,
    change: i64,
    attributes: u32,
}
#[link(name = "kernel32")]
extern "system" {
    fn GetFileInformationByHandle(
        handle: *mut std::ffi::c_void,
        info: *mut HandleInformation,
    ) -> i32;
    fn GetFileInformationByHandleEx(
        handle: *mut std::ffi::c_void,
        class: i32,
        info: *mut std::ffi::c_void,
        size: u32,
    ) -> i32;
    fn GetFileType(handle: *mut std::ffi::c_void) -> u32;
}

#[derive(Debug, PartialEq, Eq)]
struct Identity {
    volume: u32,
    index: u64,
    size: u64,
    links: u32,
    attributes: u32,
    creation: i64,
    write: i64,
    change: i64,
}

fn identity(file: &File, limit: u64, single_link: bool) -> Result<Identity, String> {
    let handle = file.as_raw_handle();
    let mut info = std::mem::MaybeUninit::<HandleInformation>::uninit();
    let mut basic = std::mem::MaybeUninit::<BasicInformation>::uninit();
    // The handle stays owned by file and Windows fills each structure on success.
    let (info, basic) = unsafe {
        if GetFileType(handle) != FILE_TYPE_DISK
            || GetFileInformationByHandle(handle, info.as_mut_ptr()) == 0
            || GetFileInformationByHandleEx(
                handle,
                0,
                basic.as_mut_ptr().cast(),
                std::mem::size_of::<BasicInformation>() as u32,
            ) == 0
        {
            return Err(format!(
                "Windows file information unavailable: {}",
                std::io::Error::last_os_error()
            ));
        }
        (info.assume_init(), basic.assume_init())
    };
    let size = (u64::from(info.size_high) << 32) | u64::from(info.size_low);
    if info.attributes != basic.attributes
        || info.attributes & (ATTR_DIRECTORY | ATTR_DEVICE | ATTR_REPARSE) != 0
        || info.links == 0
        || (single_link && info.links != 1)
        || size > limit
    {
        return Err("expected bounded regular single-link file".into());
    }
    Ok(Identity {
        volume: info.volume,
        index: (u64::from(info.index_high) << 32) | u64::from(info.index_low),
        size,
        links: info.links,
        attributes: info.attributes,
        creation: basic.creation,
        write: basic.write,
        change: basic.change,
    })
}

fn open(path: &Path) -> Result<File, String> {
    OpenOptions::new()
        .read(true)
        .custom_flags(OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|e| e.to_string())
}

pub(super) fn read(path: &Path, limit: u64, single_link: bool) -> Result<Option<Snapshot>, String> {
    let resolved = super::resolve_intermediate(path);
    let path = resolved.as_path();
    if !check_components(path)? {
        return Ok(None);
    }
    let before = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !before.is_file() || is_link(&before) || before.len() > limit {
        return Err("expected bounded regular single-link file".into());
    }
    let file = open(path)?;
    let initial = identity(&file, limit, single_link)?;
    if before.file_attributes() != initial.attributes
        || before.len() != initial.size
        || before.creation_time() != initial.creation as u64
        || before.last_write_time() != initial.write as u64
        || initial != identity(&open(path)?, limit, single_link)?
    {
        return Err("file changed before read".into());
    }
    let mut bytes = Vec::new();
    (&file)
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let after = identity(&file, limit, single_link)?;
    if !check_components(path)? {
        return Err("file disappeared during read".into());
    }
    let current = identity(&open(path)?, limit, single_link)?;
    if initial != after || after != current || bytes.len() as u64 != after.size {
        return Err("file changed during read".into());
    }
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || is_link(&meta) {
        return Err("file changed during read".into());
    }
    Ok(Some(Snapshot { bytes, meta }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn distinct_files_have_distinct_identity() {
        let dir = std::env::temp_dir().join(format!(
            "slop-windows-id-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let first = dir.join("first");
        let second = dir.join("second");
        fs::write(&first, b"same").unwrap();
        fs::write(&second, b"same").unwrap();
        let first = open(&first).unwrap();
        let second = open(&second).unwrap();
        assert_ne!(
            identity(&first, 4, true).unwrap(),
            identity(&second, 4, true).unwrap()
        );
        drop(first);
        drop(second);
        fs::remove_dir_all(dir).unwrap();
    }
}
