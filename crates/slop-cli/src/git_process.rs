//! Bounded Git stdout and deadline on supported POSIX targets, not a sandbox.
use std::{
    path::Path,
    process::{Command, Stdio},
};

pub(crate) struct Output {
    pub stdout: Vec<u8>,
    pub success: bool,
    pub code: Option<i32>,
}

#[cfg(any(
    all(
        target_os = "linux",
        any(target_arch = "x86_64", target_arch = "aarch64")
    ),
    target_os = "macos"
))]
pub(crate) fn run(args: &[&str], cwd: &Path, limit: usize) -> Result<Option<Output>, String> {
    use std::{
        io::{self, Read},
        os::{fd::AsRawFd, unix::process::CommandExt},
        thread,
        time::{Duration, Instant},
    };
    unsafe extern "C" {
        fn fcntl(fd: i32, cmd: i32, ...) -> i32;
        fn kill(pid: i32, signal: i32) -> i32;
    }
    #[cfg(target_os = "linux")]
    const NONBLOCK: i32 = 0o4000;
    #[cfg(target_os = "macos")]
    const NONBLOCK: i32 = 0x4;
    let grouped = std::env::var("STOP_AI_SLOP_NATIVE_LAUNCHER_GROUP")
        .ok()
        .as_deref()
        != Some("1");
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if grouped {
        cmd.process_group(0);
    }
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("git spawn failed: {e}")),
    };
    let pid = child.id() as i32;
    let mut stdout = child.stdout.take().ok_or("git stdout unavailable")?;
    let stop = |child: &mut std::process::Child| {
        // The process group can still exist after the group leader exits.
        if grouped {
            unsafe {
                kill(-pid, 9);
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    };
    let flags = unsafe { fcntl(stdout.as_raw_fd(), 3) };
    if flags < 0 || unsafe { fcntl(stdout.as_raw_fd(), 4, flags | NONBLOCK) } < 0 {
        stop(&mut child);
        return Err("cannot bound git stdout".into());
    }
    let start = Instant::now();
    let mut data = Vec::new();
    let mut status = None;
    let mut eof = false;
    let mut buf = [0u8; 65536];
    loop {
        while !eof {
            if start.elapsed() >= Duration::from_secs(10) {
                stop(&mut child);
                return Err("git timed out".into());
            }
            match stdout.read(&mut buf) {
                Ok(0) => eof = true,
                Ok(n) => {
                    if n > limit.saturating_sub(data.len()) {
                        stop(&mut child);
                        return Err("git stdout exceeds limit".into());
                    }
                    data.extend_from_slice(&buf[..n]);
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => {
                    stop(&mut child);
                    return Err(format!("git stdout read failed: {e}"));
                }
            }
        }
        if status.is_none() {
            match child.try_wait() {
                Ok(s) => status = s,
                Err(e) => {
                    stop(&mut child);
                    return Err(format!("git wait failed: {e}"));
                }
            }
        }
        if eof {
            if let Some(status) = status {
                return Ok(Some(Output {
                    stdout: data,
                    success: status.success(),
                    code: status.code(),
                }));
            }
        }
        if start.elapsed() >= Duration::from_secs(10) {
            stop(&mut child);
            return Err("git timed out".into());
        }
        thread::sleep(Duration::from_millis(1));
    }
}

#[cfg(not(any(
    all(
        target_os = "linux",
        any(target_arch = "x86_64", target_arch = "aarch64")
    ),
    target_os = "macos"
)))]
pub(crate) fn run(args: &[&str], cwd: &Path, limit: usize) -> Result<Option<Output>, String> {
    let result = match Command::new("git")
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    {
        Ok(output) => output,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("git spawn failed: {e}")),
    };
    if result.stdout.len() > limit {
        return Err("git stdout exceeds limit".into());
    }
    Ok(Some(Output {
        success: result.status.success(),
        code: result.status.code(),
        stdout: result.stdout,
    }))
}
