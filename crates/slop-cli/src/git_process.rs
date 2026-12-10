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
    run_fallback("git", args, cwd, limit, std::time::Duration::from_secs(10))
}

// No-fcntl fallback: reader thread owns the pipe, main thread holds the deadline; descendant kills best effort.
#[cfg(not(any(
    all(
        target_os = "linux",
        any(target_arch = "x86_64", target_arch = "aarch64")
    ),
    target_os = "macos"
)))]
fn run_fallback(
    program: &str,
    args: &[&str],
    cwd: &Path,
    limit: usize,
    deadline: std::time::Duration,
) -> Result<Option<Output>, String> {
    use std::{
        io::{self, Read},
        sync::mpsc,
        thread,
        time::Instant,
    };
    let mut child = match Command::new(program)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("git spawn failed: {e}")),
    };
    let mut stdout = child.stdout.take().ok_or("git stdout unavailable")?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut out = Vec::new();
        let mut buf = [0u8; 8192];
        let result: Result<Vec<u8>, String> = loop {
            match stdout.read(&mut buf) {
                Ok(0) => break Ok(out),
                Ok(n) if out.len() + n > limit => break Err("git stdout exceeds limit".into()),
                Ok(n) => out.extend_from_slice(&buf[..n]),
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => break Err(format!("git stdout read failed: {e}")),
            }
        };
        let _ = tx.send(result);
    });
    let stop = |child: &mut std::process::Child| {
        let _ = child.kill();
        let _ = child.wait();
    };
    let start = Instant::now();
    let mut data = None;
    let mut status = None;
    loop {
        if status.is_none() {
            match child.try_wait() {
                Ok(s) => status = s,
                Err(e) => {
                    stop(&mut child);
                    return Err(format!("git wait failed: {e}"));
                }
            }
        }
        if data.is_none() {
            match rx.recv_timeout(std::time::Duration::from_millis(5)) {
                Ok(result) => data = Some(result),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    stop(&mut child);
                    return Err("git stdout reader disconnected".into());
                }
            }
        }
        if data.as_ref().is_some_and(|r| r.is_err()) {
            stop(&mut child);
            return Err(data.unwrap().err().unwrap_or_default());
        }
        if status.is_some() {
            if let Some(Ok(bytes)) = data.take() {
                let exit = status.unwrap_or_default();
                return Ok(Some(Output {
                    stdout: bytes,
                    success: exit.success(),
                    code: exit.code(),
                }));
            }
        }
        if start.elapsed() >= deadline {
            stop(&mut child);
            return Err("git timed out".into());
        }
    }
}

#[cfg(all(
    test,
    not(any(
        all(
            target_os = "linux",
            any(target_arch = "x86_64", target_arch = "aarch64")
        ),
        target_os = "macos"
    ))
))]
mod tests {
    use super::run_fallback;
    use std::time::{Duration, Instant};

    #[test]
    fn finished_child_reports_output() {
        let dir = std::env::temp_dir();
        let result = run_fallback(
            "cmd",
            &["/c", "echo hello"],
            &dir,
            65536,
            Duration::from_secs(10),
        );
        let out = result.expect("run").expect("spawned");
        assert!(out.success);
        assert!(String::from_utf8_lossy(&out.stdout).contains("hello"));
    }

    #[test]
    fn hanging_child_is_killed_within_deadline() {
        let dir = std::env::temp_dir();
        let start = Instant::now();
        let result = run_fallback(
            "cmd",
            &["/c", "ping", "-n", "30", "127.0.0.1", ">nul"],
            &dir,
            65536,
            Duration::from_millis(500),
        );
        let elapsed = start.elapsed();
        assert!(
            matches!(&result, Err(e) if e.contains("timed out")),
            "expected timeout error"
        );
        assert!(
            elapsed < Duration::from_secs(10),
            "hang outlived the deadline: {elapsed:?}"
        );
    }

    #[test]
    fn oversized_output_is_capped() {
        let dir = std::env::temp_dir();
        let result = run_fallback(
            "cmd",
            &["/c", "echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
            &dir,
            4,
            Duration::from_secs(10),
        );
        assert!(
            matches!(&result, Err(e) if e.contains("exceeds limit")),
            "expected cap error"
        );
    }
}
