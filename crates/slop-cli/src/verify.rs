//! Experimental command verification. This is not a sandbox.
#[cfg(any(unix, windows))]
mod imp {
    use crate::{baseline_edit::safe_root, config::Config, receipt, safe_write, Options};
    use serde_json::{Map, Value};
    use slop_core::baseline::{js_trim, js_whitespace};
    #[cfg(unix)]
    use std::os::unix::process::CommandExt;
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;
    use std::{
        fs,
        io::{self, Read, Write},
        path::{Component, Path, PathBuf},
        process::{Child, Command, Stdio},
        sync::mpsc,
        thread,
        time::{Duration, Instant, SystemTime, UNIX_EPOCH},
    };
    const MAX_OUTPUT: usize = 8 * 1024 * 1024;
    const PENDING: &[u8] =
        b"{\"version\":0,\"status\":\"verification in progress or interrupted\"}\n";

    fn target(root: &Path, opt: Option<&str>) -> Result<PathBuf, String> {
        let rel = Path::new(opt.unwrap_or(".stop-ai-slop/receipt.json"));
        let parts: Vec<_> = rel.components().collect();
        if parts.len() != 2
            || parts[0] != Component::Normal(".stop-ai-slop".as_ref())
            || !matches!(parts[1], Component::Normal(_))
        {
            return Err(
                "native --verify receipt must be a file directly inside .stop-ai-slop".into(),
            );
        }
        Ok(root.join(rel))
    }
    fn check_dir(root: &Path, create: bool) -> Result<(), String> {
        let dir = root.join(".stop-ai-slop");
        match fs::symlink_metadata(&dir) {
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {
                slop_core::stable_file::require_existing_path(&dir)
            }
            Ok(_) => Err(".stop-ai-slop must be a real directory".into()),
            Err(e) if e.kind() == io::ErrorKind::NotFound && create => {
                fs::create_dir(&dir).map_err(|e| e.to_string())?;
                check_dir(root, false)
            }
            Err(e) => Err(e.to_string()),
        }
    }
    fn snapshot(path: &Path) -> Result<Option<safe_write::Snapshot>, String> {
        match fs::symlink_metadata(path) {
            Ok(meta) if meta.len() > 1024 * 1024 => {
                return Err("existing receipt exceeds 1 MiB".into())
            }
            Ok(_) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        }
        let snapshot = safe_write::snapshot(path)?;
        if snapshot
            .as_ref()
            .is_some_and(|s| s.bytes.len() > 1024 * 1024)
        {
            return Err("existing receipt exceeds 1 MiB".into());
        }
        Ok(snapshot)
    }
    fn check_pending(
        root: &Path,
        path: &Path,
        default: &Path,
    ) -> Result<safe_write::Snapshot, String> {
        check_dir(root, false)?;
        if path != default {
            let old_default =
                snapshot(default)?.ok_or("pending default receipt removed during command")?;
            if old_default.bytes != PENDING {
                return Err("pending default receipt changed during command".into());
            }
        }
        let current = snapshot(path)?.ok_or("pending receipt removed during command")?;
        if current.bytes != PENDING {
            return Err("pending receipt changed during command".into());
        }
        Ok(current)
    }
    fn timestamp() -> Result<String, String> {
        let ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_millis();
        let ms = i64::try_from(ms).map_err(|e| e.to_string())?;
        let seconds = ms / 1000;
        let days = seconds / 86400;
        let rem = seconds % 86400;
        let z = days + 719468;
        let era = z.div_euclid(146097);
        let doe = z - era * 146097;
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        let y = yoe + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = mp + if mp < 10 { 3 } else { -9 };
        let y = y + i64::from(m <= 2);
        if !(0..=9999).contains(&y) {
            return Err("timestamp out of range".into());
        }
        Ok(format!(
            "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
            rem / 3600,
            rem / 60 % 60,
            rem % 60,
            ms % 1000
        ))
    }
    fn sanitize(line: &str) -> String {
        let filtered: String = line
            .chars()
            .filter_map(|c| {
                let cp = c as u32;
                if c == '\t' || c == '\n' || c == '\r' {
                    Some(' ')
                } else if cp < 0x20
                    || cp == 0x7f
                    || (0x200b..=0x200f).contains(&cp)
                    || cp == 0x2060
                    || cp == 0xfeff
                    || (0x202a..=0x202e).contains(&cp)
                    || (0x2066..=0x2069).contains(&cp)
                    || (0xe0000..=0xe007f).contains(&cp)
                    || (0xe0100..=0xe01ef).contains(&cp)
                {
                    None
                } else {
                    Some(c)
                }
            })
            .collect();
        let mut collapsed = String::new();
        let mut space = false;
        for c in filtered.chars() {
            if js_whitespace(c) {
                space = !collapsed.is_empty();
            } else {
                if space {
                    collapsed.push(' ');
                    space = false;
                }
                collapsed.push(c);
            }
        }
        if collapsed.encode_utf16().count() <= 120 {
            return collapsed;
        }
        let mut s = String::new();
        let mut used = 0;
        for c in collapsed.chars() {
            if used + c.len_utf16() > 117 {
                break;
            }
            s.push(c);
            used += c.len_utf16();
        }
        format!("{}...", s.trim_end_matches(js_whitespace))
    }

    enum Message {
        Output(bool, Result<Vec<u8>, String>),
    }
    fn reader<R: Read + Send + 'static>(
        mut pipe: R,
        err: bool,
        tx: mpsc::Sender<Message>,
        limit: usize,
    ) {
        thread::spawn(move || {
            let mut out = Vec::new();
            let mut buf = [0; 8192];
            let result = loop {
                match pipe.read(&mut buf) {
                    Ok(0) => break Ok(out),
                    Ok(n) if out.len() + n > limit => {
                        break Err(format!(
                            "verification output exceeds {} MiB per stream",
                            limit / (1024 * 1024)
                        ))
                    }
                    Ok(n) => out.extend_from_slice(&buf[..n]),
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(e) => break Err(format!("verification output read failed: {e}")),
                }
            };
            let _ = tx.send(Message::Output(err, result));
        });
    }
    #[cfg(unix)]
    fn terminate(child: &mut Child, running: bool) {
        if running {
            // Best effort only: descendants may leave the shell's process group.
            unsafe extern "C" {
                fn kill(pid: i32, sig: i32) -> i32;
            }
            if let Ok(pid) = i32::try_from(child.id()) {
                // SAFETY: kill has no pointer arguments; a negative PID addresses the child's group.
                unsafe {
                    kill(-pid, 9);
                }
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    #[cfg(windows)]
    fn terminate(child: &mut Child, running: bool) {
        if running {
            let system_root = std::env::var_os("SystemRoot")
                .or_else(|| std::env::var_os("SYSTEMROOT"))
                .map(PathBuf::from);
            let taskkill = system_root.map_or_else(
                || PathBuf::from("taskkill.exe"),
                |root| root.join("System32").join("taskkill.exe"),
            );
            let pid = child.id().to_string();
            if let Ok(mut killer) = Command::new(taskkill)
                .args(["/PID", &pid, "/T", "/F"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                let started = Instant::now();
                loop {
                    match killer.try_wait() {
                        Ok(Some(_)) => break,
                        Ok(None) if started.elapsed() < Duration::from_secs(2) => {
                            thread::sleep(Duration::from_millis(10));
                        }
                        Ok(None) => {
                            let _ = killer.kill();
                            let _ = killer.wait();
                            break;
                        }
                        Err(_) => break,
                    }
                }
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    pub(crate) struct CommandOutput {
        pub code: i32,
        pub stdout: Vec<u8>,
        pub stderr: Vec<u8>,
        pub elapsed: u64,
        pub signaled: bool,
    }
    pub(crate) fn command(cmd: &str, root: &Path, timeout: u64) -> Result<CommandOutput, String> {
        command_with_limit(cmd, root, timeout, MAX_OUTPUT)
    }
    pub(crate) fn command_with_limit(
        cmd: &str,
        root: &Path,
        timeout: u64,
        output_limit: usize,
    ) -> Result<CommandOutput, String> {
        let started = Instant::now();
        #[cfg(unix)]
        let mut shell = Command::new("/bin/sh");
        #[cfg(unix)]
        shell.args(["-c", cmd]).process_group(0);
        #[cfg(windows)]
        let shell_path = std::env::var_os("ComSpec")
            .or_else(|| std::env::var_os("COMSPEC"))
            .unwrap_or_else(|| "cmd.exe".into());
        #[cfg(windows)]
        let cmd_shell = Path::new(&shell_path)
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.eq_ignore_ascii_case("cmd") || name.eq_ignore_ascii_case("cmd.exe")
            });
        #[cfg(windows)]
        let mut shell = Command::new(shell_path);
        #[cfg(windows)]
        if cmd_shell {
            shell.args(["/d", "/s", "/c"]).raw_arg(format!("\"{cmd}\""));
        } else {
            shell.args(["-c", cmd]);
        }
        let mut child = shell
            .current_dir(root)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("cannot start shell: {e}"))?;
        let (tx, rx) = mpsc::channel();
        reader(
            child.stdout.take().ok_or("stdout unavailable")?,
            false,
            tx.clone(),
            output_limit,
        );
        reader(
            child.stderr.take().ok_or("stderr unavailable")?,
            true,
            tx,
            output_limit,
        );
        let mut stdout = None;
        let mut stderr = None;
        let mut status = None;
        loop {
            if status.is_none() {
                match child.try_wait() {
                    Ok(s) => status = s,
                    Err(e) => {
                        terminate(&mut child, true);
                        return Err(e.to_string());
                    }
                }
            }
            if status.is_some() && stdout.is_some() && stderr.is_some() {
                break;
            }
            let elapsed = started.elapsed();
            if elapsed >= Duration::from_millis(timeout) {
                terminate(&mut child, status.is_none());
                return Err("verification command timed out".into());
            }
            match rx.recv_timeout(
                (Duration::from_millis(timeout) - elapsed).min(Duration::from_millis(10)),
            ) {
                Ok(Message::Output(is_err, Ok(bytes))) => {
                    if is_err {
                        stderr = Some(bytes);
                    } else {
                        stdout = Some(bytes);
                    }
                }
                Ok(Message::Output(_, Err(e))) => {
                    terminate(&mut child, status.is_none());
                    return Err(e);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => (),
                Err(mpsc::RecvTimeoutError::Disconnected)
                    if stdout.is_some() && stderr.is_some() =>
                {
                    thread::sleep(
                        (Duration::from_millis(timeout) - elapsed).min(Duration::from_millis(10)),
                    );
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    terminate(&mut child, status.is_none());
                    return Err("verification output reader disconnected".into());
                }
            }
        }
        let code = status.ok_or("missing command status")?.code();
        let signaled = code.is_none();
        let code = code.unwrap_or(1);
        let elapsed = u64::try_from(started.elapsed().as_millis()).map_err(|e| e.to_string())?;
        Ok(CommandOutput {
            code,
            stdout: stdout.unwrap(),
            stderr: stderr.unwrap(),
            elapsed,
            signaled,
        })
    }
    fn execute(options: &Options) -> Result<u8, String> {
        if options.format != "text" {
            return Err("--verify supports text output only".into());
        }
        let root = safe_root()?;
        let config = Config::load(&root)?;
        let path = target(&root, options.receipt_path.as_deref())?;
        let cmd = options
            .verify_cmd
            .as_deref()
            .ok_or("--verify requires --cmd")?;
        if cmd.len() > 64 * 1024 || js_trim(cmd).is_empty() {
            return Err("verification command is empty or too long".into());
        }
        check_dir(&root, true)?;
        let previous = snapshot(&path)?;
        let default = root.join(".stop-ai-slop/receipt.json");
        let old_default = if path != default {
            Some(snapshot(&default)?)
        } else {
            None
        };
        if let Some(previous) = old_default {
            safe_write::replace(&default, PENDING, previous)?;
        }
        safe_write::replace(&path, PENDING, previous)?;
        receipt::tree(&root, &config)?;
        let CommandOutput {
            code,
            stdout,
            stderr,
            elapsed,
            ..
        } = command(cmd, &root, options.verify_timeout_ms.unwrap_or(120_000))?;
        io::stdout().write_all(&stdout).map_err(|e| e.to_string())?;
        io::stderr().write_all(&stderr).map_err(|e| e.to_string())?;
        check_dir(&root, false)?;
        if safe_root()? != root {
            return Err("workspace root changed during verification".into());
        }
        check_pending(&root, &path, &default)?;
        let config = Config::load(&root)?;
        let (tree_hash, file_count) = receipt::tree(&root, &config)?;
        let previous = check_pending(&root, &path, &default)?;
        let created = timestamp()?;
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&stdout),
            String::from_utf8_lossy(&stderr)
        );
        let lines: Vec<_> = js_trim(&combined).split('\n').collect();
        let tail: Vec<Value> = lines
            .iter()
            .skip(lines.len().saturating_sub(10))
            .map(|line| sanitize(line))
            .filter(|line| !line.is_empty())
            .map(Value::String)
            .collect();
        let mut obj = Map::new();
        obj.insert("version".into(), Value::from(1));
        obj.insert("cmd".into(), Value::from(cmd));
        obj.insert("exitCode".into(), Value::from(code));
        obj.insert("treeHash".into(), Value::from(tree_hash.clone()));
        obj.insert("fileCount".into(), Value::from(file_count as u64));
        obj.insert("createdAt".into(), Value::from(created));
        obj.insert("durationMs".into(), Value::from(elapsed));
        obj.insert("outputTail".into(), Value::Array(tail));
        obj.insert("receiptHash".into(), Value::from(receipt::digest(&obj)?));
        let mut data =
            serde_json::to_string_pretty(&Value::Object(obj)).map_err(|e| e.to_string())?;
        data.push('\n');
        safe_write::replace(&path, data.as_bytes(), Some(previous))?;
        println!(
            "slop-gate: verify receipt {} (exit={code}, tree={}, files={file_count}) -> {}",
            if code == 0 { "PASS" } else { "FAIL" },
            &tree_hash[..12],
            path.display()
        );
        Ok(u8::from(code != 0))
    }
    pub fn run(options: &Options) -> u8 {
        match execute(options) {
            Ok(code) => code,
            Err(e) => {
                eprintln!("slop-gate: {e}");
                2
            }
        }
    }
}
#[cfg(any(unix, windows))]
pub(crate) use self::imp::command_with_limit;
#[cfg(any(unix, windows))]
pub use self::imp::run;
#[cfg(not(any(unix, windows)))]
pub fn run(_options: &crate::Options) -> u8 {
    eprintln!("slop-gate: native --verify is unsupported on this platform; use Node");
    2
}
