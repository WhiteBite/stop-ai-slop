#![cfg(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
use slop_core::stable_file::{
    read_optional, read_optional_with_limit, read_shared_with_limit, replace,
};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::PathBuf,
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let path = std::fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!(
                "slop-stable-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[test]
fn file_types_and_optimistic_writes() {
    let t = Temp::new();
    let p = t.0.join("state");
    let foreign = t.0.join("foreign");
    fs::write(&foreign, "foreign").unwrap();
    assert!(read_optional(&p).unwrap().is_none());
    assert!(read_optional(&t.0.join("missing").join("child"))
        .unwrap()
        .is_none());
    replace(&p, None, b"initial").unwrap();
    assert_eq!(
        fs::metadata(&p).unwrap().permissions().mode() & 0o777,
        0o600
    );
    fs::set_permissions(&p, fs::Permissions::from_mode(0o640)).unwrap();
    let original = read_optional(&p).unwrap().unwrap();
    replace(&p, Some(original), b"updated").unwrap();
    assert_eq!(
        fs::metadata(&p).unwrap().permissions().mode() & 0o777,
        0o640
    );
    let stale = read_optional(&p).unwrap().unwrap();
    fs::write(&p, "concurrent").unwrap();
    assert!(replace(&p, Some(stale), b"unsafe").is_err());
    assert_eq!(fs::read(&p).unwrap(), b"concurrent");
    fs::remove_file(&p).unwrap();
    fs::write(&p, "appeared").unwrap();
    assert!(replace(&p, None, b"unsafe").is_err());
    assert_eq!(fs::read(&p).unwrap(), b"appeared");
    fs::set_permissions(&p, fs::Permissions::from_mode(0o444)).unwrap();
    let readonly = read_optional(&p).unwrap();
    assert!(replace(&p, readonly, b"unsafe").is_err());
    fs::remove_file(&p).unwrap();
    symlink(&foreign, &p).unwrap();
    assert!(read_optional(&p).is_err());
    fs::remove_file(&p).unwrap();
    fs::hard_link(&foreign, &p).unwrap();
    assert!(read_optional(&p).is_err());
    assert_eq!(
        read_shared_with_limit(&p, 1024).unwrap().unwrap().bytes,
        b"foreign"
    );
    assert!(replace(&p, read_shared_with_limit(&p, 1024).unwrap(), b"unsafe").is_err());
    fs::remove_file(&p).unwrap();
    assert!(Command::new("mkfifo").arg(&p).status().unwrap().success());
    assert!(read_optional(&p).is_err());
    fs::remove_file(&p).unwrap();
    fs::write(&p, vec![b'x'; 4 * 1024 * 1024 + 1]).unwrap();
    assert!(read_optional(&p).is_err());
    assert!(read_optional_with_limit(&p, 8 * 1024 * 1024).is_ok());
    assert!(read_optional_with_limit(&p, 0).is_err());
    assert!(read_optional_with_limit(&p, 8 * 1024 * 1024 + 1).is_err());
    assert_eq!(fs::read(&foreign).unwrap(), b"foreign");
}
