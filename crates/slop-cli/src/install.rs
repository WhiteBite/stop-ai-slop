use crate::git_process;
use serde_json::{Map, Value};
use slop_core::stable_file::{self, Snapshot};
use std::{
    env, fs,
    path::{Path, PathBuf},
};

pub(crate) struct InstallOptions {
    pub strict: bool,
    pub allow_local_paths: bool,
    pub hook_failure: String,
    pub epistemic: bool,
}

const OPEN: &str = "# >>> slop-gate >>>";
const CLOSE: &str = "# <<< slop-gate <<<";
const MATCHER: &str = "Write|Edit|MultiEdit|write_file|replace|apply_patch";

struct Plan {
    path: PathBuf,
    snapshot_bytes: Option<Vec<u8>>,
    write: Option<Vec<u8>>,
    delete_expect: Option<Vec<u8>>,
    restore_mode: Option<u32>,
    executable: bool,
    message: String,
}

fn git_output(args: &[&str], cwd: &Path) -> Result<Option<(String, bool)>, String> {
    let Some(out) = git_process::run(args, cwd, 1024 * 1024)? else {
        return Ok(None);
    };
    let text =
        String::from_utf8(out.stdout).map_err(|_| "git emitted non-UTF-8 output".to_owned())?;
    Ok(Some((text, out.success)))
}

pub(crate) fn install_root() -> Result<PathBuf, String> {
    let cwd = env::current_dir().map_err(|e| e.to_string())?;
    match git_output(&["rev-parse", "--show-toplevel"], &cwd)? {
        Some((text, true)) if !text.trim().is_empty() => {
            let path = PathBuf::from(text.trim());
            if path.is_absolute() {
                Ok(path)
            } else {
                Err("git returned a non-absolute root".into())
            }
        }
        result => {
            if result.is_none() {
                return Err("git binary not found".into());
            }
            let mut repo_marker = false;
            for ancestor in cwd.ancestors() {
                if ancestor.join(".git").exists() {
                    repo_marker = true;
                    break;
                }
            }
            if !repo_marker {
                return Ok(cwd);
            }
            Err(match result {
                Some((_, false)) => "git rev-parse failed".into(),
                Some((_, true)) => "git returned an empty root".into(),
                None => unreachable!(),
            })
        }
    }
}

fn hooks_dir_for(root: &Path) -> Result<Option<PathBuf>, String> {
    if !root.join(".git").exists() {
        return Ok(None);
    }
    let configured_result = git_output(&["config", "core.hooksPath"], root)?;
    if configured_result.is_none() {
        return Err("git binary not found".into());
    }
    if let Some((text, true)) = configured_result {
        let configured = text.trim();
        if !configured.is_empty() {
            let path = Path::new(configured);
            return Ok(Some(if path.is_absolute() {
                path.to_path_buf()
            } else {
                root.join(path)
            }));
        }
    }
    let hooks_result = git_output(&["rev-parse", "--git-path", "hooks"], root)?;
    if hooks_result.is_none() {
        return Err("git binary not found".into());
    }
    if let Some((text, true)) = hooks_result {
        let value = text.trim();
        if !value.is_empty() {
            let path = Path::new(value);
            return Ok(Some(if path.is_absolute() {
                path.to_path_buf()
            } else {
                root.join(path)
            }));
        }
    }
    Ok(Some(root.join(".git").join("hooks")))
}

fn ensure_target(path: &Path) -> Result<Option<Snapshot>, String> {
    stable_file::read_optional(path)
}

fn snapshot_restore_mode(snapshot: &Snapshot) -> Option<u32> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        Some(snapshot.permissions().mode() & 0o7777)
    }
    #[cfg(not(unix))]
    {
        let _ = snapshot;
        None
    }
}

fn restore_file_mode(path: &Path, mode: Option<u32>) -> Result<(), String> {
    #[cfg(unix)]
    if let Some(mode) = mode {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = (path, mode);
    Ok(())
}

fn executable_mode(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let meta = fs::metadata(path).map_err(|e| e.to_string())?;
        let mode = meta.permissions().mode() | 0o100;
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn apply_plans(plans: &[Plan]) -> Result<(), String> {
    let mut applied = Vec::new();
    for (index, plan) in plans.iter().enumerate() {
        let result = (|| {
            if let Some(parent) = plan.path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            if let Some(expect) = &plan.delete_expect {
                let current = stable_file::read_optional(&plan.path)?;
                match current {
                    None => return Ok(()),
                    Some(snapshot) if snapshot.bytes == *expect => {
                        fs::remove_file(&plan.path).map_err(|e| e.to_string())?;
                    }
                    _ => return Err(format!("{} changed after read", plan.path.display())),
                }
            } else if let Some(bytes) = &plan.write {
                let current = stable_file::read_optional(&plan.path)?;
                if current.as_ref().map(|s| &s.bytes) != plan.snapshot_bytes.as_ref() {
                    return Err(format!(
                        "{} changed before replacement",
                        plan.path.display()
                    ));
                }
                stable_file::replace(&plan.path, current, bytes)?;
                if plan.executable {
                    executable_mode(&plan.path)?;
                }
            }
            applied.push(index);
            println!("{}: {}", plan.path.display(), plan.message);
            Ok(())
        })();
        if let Err(error) = result {
            let mut unrestored = Vec::new();
            for applied_index in applied.iter().rev() {
                let old = &plans[*applied_index];
                let restore = if let Some(expect) = &old.delete_expect {
                    if old.path.exists() {
                        Err(format!("{} reappeared during rollback", old.path.display()))
                    } else {
                        stable_file::replace(&old.path, None, expect)
                            .and_then(|()| restore_file_mode(&old.path, old.restore_mode))
                    }
                } else if let Some(original) = &old.snapshot_bytes {
                    match stable_file::read_optional(&old.path) {
                        Ok(Some(current))
                            if old.write.as_ref().is_some_and(|w| *w == current.bytes) =>
                        {
                            stable_file::replace(&old.path, Some(current), original)
                        }
                        Ok(None) => Ok(()),
                        _ => Err(format!("{} changed during rollback", old.path.display())),
                    }
                } else {
                    match stable_file::read_optional(&old.path) {
                        Ok(Some(current))
                            if old.write.as_ref().is_some_and(|w| *w == current.bytes) =>
                        {
                            fs::remove_file(&old.path).map_err(|e| e.to_string())
                        }
                        Ok(None) => Ok(()),
                        _ => Err(format!("{} changed during rollback", old.path.display())),
                    }
                };
                if restore.is_err() {
                    unrestored.push(old.path.display().to_string());
                }
            }
            if unrestored.is_empty() {
                return Err(format!("{error}; rolled back"));
            }
            return Err(format!(
                "{error}; rollback incomplete: {}",
                unrestored.join(", ")
            ));
        }
    }
    Ok(())
}

fn shell_quote(word: &str) -> Result<String, String> {
    if word.is_empty() || word.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err("binary path is not safe for shell quotation".into());
    }
    let normalized = word.replace('\\', "/");
    if normalized
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"_./:@%+=,-".contains(&b))
    {
        return Ok(normalized);
    }
    let mut out = String::from("\"");
    for ch in normalized.chars() {
        if ch == '\n' || ch == '\r' {
            return Err("binary path is not safe for shell quotation".into());
        }
        if matches!(ch, '"' | '$' | '`' | '\\') {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('"');
    Ok(out)
}

fn native_binary_command() -> Result<String, String> {
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    let text = exe.to_str().ok_or("non-UTF-8 binary path")?;
    shell_quote(text)
}

fn package_manager_command(root: &Path) -> Option<&'static str> {
    let package = root.join("package.json");
    if let Ok(text) = stable_file::read_optional(&package).and_then(|snapshot| {
        snapshot
            .map(|snapshot| String::from_utf8(snapshot.bytes).map_err(|e| e.to_string()))
            .unwrap_or_else(|| Err("missing package.json".into()))
    }) {
        if let Some(manager) = text.split("\"packageManager\"").nth(1).and_then(|tail| {
            let quoted = tail.split(':').nth(1)?.trim_start();
            let end = quoted.strip_prefix('"')?.find('"')?;
            Some(quoted.strip_prefix('"')?[..end].to_owned())
        }) {
            return match manager.split('@').next() {
                Some("pnpm") => Some("pnpm exec stop-ai-slop"),
                Some("yarn") => Some("yarn stop-ai-slop"),
                Some("npm") => Some("npx --no-install stop-ai-slop"),
                _ => None,
            };
        }
    }
    if root.join("package-lock.json").exists() || root.join("npm-shrinkwrap.json").exists() {
        return Some("npx --no-install stop-ai-slop");
    }
    if root.join("pnpm-lock.yaml").exists() {
        return Some("pnpm exec stop-ai-slop");
    }
    if root.join("yarn.lock").exists() {
        return Some("yarn stop-ai-slop");
    }
    if root.join("package.json").exists() {
        return Some("npx --no-install stop-ai-slop");
    }
    None
}

fn tracked_scanner_command(root: &Path) -> Option<&'static str> {
    matches!(
        git_output(
            [
                "ls-files",
                "--error-unmatch",
                "--",
                "skill/scripts/scan.mjs"
            ]
            .as_slice(),
            root
        ),
        Ok(Some((_, true)))
    )
    .then_some("node ./skill/scripts/scan.mjs")
}

fn scanner_command(root: &Path, allow_local_paths: bool) -> Result<String, String> {
    if let Some(command) = tracked_scanner_command(root) {
        return Ok(command.to_owned());
    }
    if let Some(command) = package_manager_command(root) {
        return Ok(command.to_owned());
    }
    if allow_local_paths {
        return native_binary_command();
    }
    Err("no portable stop-ai-slop command found; use --allow-local-paths to embed this native binary path".into())
}

fn hook_execution_lines(command: &str, args: &str, hook_failure: &str) -> String {
    if hook_failure != "open" {
        return format!("{command} {args}\nstatus=$?\nif [ \"$status\" -ne 0 ]; then\n  exit \"$status\"\nfi\nexit 0\n");
    }
    format!("out=$({command} {args} 2>&1)\nstatus=$?\nif [ -n \"$out\" ]; then\n  printf '%s\\n' \"$out\"\nfi\nif [ \"$status\" -eq 0 ]; then\n  exit 0\nfi\nif [ \"$status\" -eq 1 ]; then\n  case \"$out\" in\n    *\"slop-gate:\"*) exit 1 ;;\n  esac\n  echo \"slop-gate: scanner exited 1 without findings output; commit allowed because hook-failure=open\" >&2\n  exit 0\nfi\nif [ \"$status\" -eq 2 ]; then\n  echo \"slop-gate: scanner operational failure (exit 2) blocks even in open mode\" >&2\n  exit 2\nfi\necho \"slop-gate: scanner unavailable (exit $status); commit allowed because hook-failure=open\" >&2\nexit 0\n")
}

fn precommit_block(strict: bool, command: &str, hook_failure: &str) -> String {
    let args = format!("--staged{}", if strict { " --strict" } else { "" });
    format!(
        "{OPEN}\n{}{CLOSE}\n",
        hook_execution_lines(command, &args, hook_failure)
    )
}

fn commit_msg_block(strict: bool, command: &str, hook_failure: &str) -> String {
    let args = format!(
        "--prose --commit-msg --input \"$1\"{}",
        if strict { " --strict" } else { "" }
    );
    format!(
        "{OPEN}\n{}{CLOSE}\n",
        hook_execution_lines(command, &args, hook_failure)
    )
}

fn ambiguous_markers(text: &str) -> bool {
    let lines: Vec<_> = text
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect();
    let openings: Vec<_> = lines
        .iter()
        .enumerate()
        .filter(|(_, line)| line.contains(OPEN))
        .collect();
    let closings: Vec<_> = lines
        .iter()
        .enumerate()
        .filter(|(_, line)| line.contains(CLOSE))
        .collect();
    if openings.is_empty() && closings.is_empty() {
        return false;
    }
    if openings.len() != 1 || closings.len() != 1 {
        return true;
    }
    *openings[0].1 != OPEN || *closings[0].1 != CLOSE || openings[0].0 >= closings[0].0
}

pub(crate) fn first_shell_word(command: &str) -> String {
    let trimmed = command.trim_start();
    if !trimmed.starts_with('"') {
        return trimmed.split_whitespace().next().unwrap_or("").to_owned();
    }
    let mut out = String::new();
    let mut escaped = false;
    for ch in trimmed[1..].chars() {
        if escaped {
            out.push(ch);
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == '"' {
            break;
        } else {
            out.push(ch);
        }
    }
    out
}

fn node_invocation_parts(command: &str) -> Option<(String, String)> {
    let rest = command.strip_prefix("node")?;
    if !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let rest = rest.trim_start();
    if rest.is_empty() {
        return None;
    }
    if let Some(quoted) = rest.strip_prefix('"') {
        let mut path = String::new();
        let mut escaped = false;
        for (index, ch) in quoted.char_indices() {
            if escaped {
                path.push(ch);
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                return Some((path, quoted[index + 1..].trim().to_owned()));
            } else {
                path.push(ch);
            }
        }
        return None;
    }
    let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
    Some((rest[..end].to_owned(), rest[end..].trim().to_owned()))
}

fn owned_node_scan_path(path: &str) -> bool {
    let normalized = path.replace(char::from(92), "/");
    normalized == "./skill/scripts/scan.mjs"
        || normalized.ends_with("/stop-ai-slop/skill/scripts/scan.mjs")
        || normalized.ends_with("/stop-ai-slop/scripts/scan.mjs")
        || normalized == "stop-ai-slop/skill/scripts/scan.mjs"
        || normalized == "stop-ai-slop/scripts/scan.mjs"
}

pub(crate) fn command_body_owned(command: &str) -> bool {
    for prefix in [
        "npx --no-install stop-ai-slop",
        "pnpm exec stop-ai-slop",
        "yarn stop-ai-slop",
    ] {
        if command == prefix {
            return true;
        }
    }
    if let Some((path, rest)) = node_invocation_parts(command) {
        return rest.is_empty() && owned_node_scan_path(&path);
    }
    let first = first_shell_word(command);
    let name = Path::new(&first)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    name == "stop-ai-slop" || name == "stop-ai-slop.exe"
}

fn legacy_npm_scan_path(path: &str) -> bool {
    let normalized = path.replace(char::from(92), "/");
    normalized.ends_with("/stop-ai-slop/skill/scripts/scan.mjs")
        || normalized.ends_with("/stop-ai-slop/scripts/scan.mjs")
        || normalized == "stop-ai-slop/skill/scripts/scan.mjs"
        || normalized == "stop-ai-slop/scripts/scan.mjs"
}

fn legacy_npm_script_value(value: &str) -> bool {
    let Some((path, rest)) = node_invocation_parts(value) else {
        return false;
    };
    matches!(rest.as_str(), "--staged" | "--staged --strict" | "scan")
        && legacy_npm_scan_path(&path)
}

fn hook_args(kind: &str, strict: bool) -> String {
    if kind == "commit-msg" {
        format!(
            "--prose --commit-msg --input \"$1\"{}",
            if strict { " --strict" } else { "" }
        )
    } else {
        format!("--staged{}", if strict { " --strict" } else { "" })
    }
}

fn legacy_open_execution(command: &str, args: &str) -> String {
    format!("out=$({command} {args} 2>&1)\nstatus=$?\nif [ -n \"$out\" ]; then\n  printf '%s\\n' \"$out\"\nfi\nif [ \"$status\" -eq 0 ]; then\n  exit 0\nfi\nif [ \"$status\" -eq 1 ]; then\n  case \"$out\" in\n    *\"slop-gate:\"*) exit 1 ;;\n  esac\nfi\nif [ \"$status\" -eq 2 ]; then\n  exit 2\nfi\nexit 0\n")
}

fn legacy_hook_execution(body: &str, kind: &str, args: &str) -> bool {
    let Some(rest) = body.strip_prefix("if [ ! -f \"") else {
        return false;
    };
    let Some(end) = rest.find("\" ]; then") else {
        return false;
    };
    let path = &rest[..end];
    if !owned_node_scan_path(path) {
        return false;
    }
    if kind == "commit-msg" {
        let expected = format!(
            "if [ ! -f \"{path}\" ]; then
  echo \"slop-gate: сканер не найден: {path} — commit-msg проверка пропущена\" >&2
  exit 0
fi
if ! command -v node >/dev/null 2>&1; then
  echo \"slop-gate: node не найден — commit-msg проверка пропущена\" >&2
  exit 0
fi
out=$(node \"{path}\" {args} 2>&1)
status=$?
if [ -n \"$out\" ]; then
  printf '%s\\n' \"$out\"
fi
if [ \"$status\" -eq 0 ]; then
  exit 0
fi
if [ \"$status\" -eq 1 ]; then
  case \"$out\" in
    *\"slop-gate:\"*) exit 1 ;;
  esac
fi
echo \"slop-gate: commit-msg проверка недоступна — коммит разрешён\" >&2
exit 0
"
        );
        return body == expected;
    }
    let expected = format!(
        "if [ ! -f \"{path}\" ]; then
  echo \"slop-gate: сканер не найден: {path} — запустите --install заново\" >&2
  exit 2
fi
node \"{path}\" {args}
"
    );
    body == expected
}

fn recognized_hook_block(block: &str, kind: &str) -> bool {
    let trimmed = block.trim_end_matches(['\r', '\n']);
    if !trimmed.starts_with(&format!("{OPEN}\n")) || !trimmed.ends_with(CLOSE) {
        return false;
    }
    let body = &trimmed[OPEN.len() + 1..trimmed.len() - CLOSE.len()];
    for strict in [false, true] {
        let args = hook_args(kind, strict);
        if legacy_hook_execution(body, kind, &args) {
            return true;
        }
        if let Some(line) = body.lines().next() {
            let direct = line
                .strip_suffix(&format!(" {args}"))
                .map(|command| (command, "closed"));
            let wrapped = line
                .strip_prefix("out=$(")
                .and_then(|tail| tail.strip_suffix(&format!(" {args} 2>&1)")))
                .map(|command| (command, "open"));
            if let Some((command, style)) = direct.or(wrapped) {
                if command_body_owned(command)
                    && (body == hook_execution_lines(command, &args, "closed")
                        || body == hook_execution_lines(command, &args, "open")
                        || (style == "open" && body == legacy_open_execution(command, &args)))
                {
                    return true;
                }
            }
        }
    }
    false
}

fn prepare_git_hook(path: &Path, block: &str, label: &str) -> Result<Option<Plan>, String> {
    let snapshot = ensure_target(path)?;
    let snapshot_bytes = snapshot.as_ref().map(|s| s.bytes.clone());
    let text = match &snapshot {
        None => None,
        Some(snapshot) => {
            let text = String::from_utf8(snapshot.bytes.clone())
                .map_err(|_| format!("{label} is not valid UTF-8"))?;
            if text.contains('\0') {
                return Err(format!("{label} contains NUL"));
            }
            Some(text)
        }
    };
    let has_markers = text
        .as_ref()
        .is_some_and(|t| t.contains(OPEN) || t.contains(CLOSE));
    if let Some(existing) = &text {
        if has_markers && ambiguous_markers(existing) {
            return Err(format!("{label} contains ambiguous stop-ai-slop markers"));
        }
    }
    let (next, message) = match text {
        None => (format!("#!/bin/sh\n{block}"), "created"),
        Some(existing) if has_markers => {
            let start = existing.find(OPEN).ok_or("missing opening marker")?;
            let close = existing[start..]
                .find(CLOSE)
                .ok_or("missing closing marker")?
                + start;
            let end = close + CLOSE.len();
            let old = &existing[start..end];
            if !recognized_hook_block(old, label) {
                return Err(format!(
                    "{label} contains a modified or foreign stop-ai-slop block"
                ));
            }
            let newline = if existing[end..].starts_with("\r\n") {
                2
            } else if existing[end..].starts_with('\n') {
                1
            } else {
                0
            };
            (
                format!(
                    "{}{}{}",
                    &existing[..start],
                    block,
                    &existing[end + newline..]
                ),
                "updated",
            )
        }
        Some(existing) => {
            let mut next = existing;
            if !next.ends_with('\n') {
                next.push('\n');
            }
            next.push_str(block);
            (next, "appended")
        }
    };
    if next.len() > 4 * 1024 * 1024 {
        return Err(format!("updated {label} exceeds 4 MiB"));
    }
    let executable_ok = snapshot.as_ref().is_none_or(|snapshot| {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            snapshot.permissions().mode() & 0o100 != 0
        }
        #[cfg(not(unix))]
        {
            let _ = snapshot;
            true
        }
    });
    if snapshot_bytes
        .as_ref()
        .is_some_and(|bytes| *bytes == next.as_bytes())
        && executable_ok
    {
        println!("{}: hook already in desired state", path.display());
        return Ok(None);
    }
    Ok(Some(Plan {
        path: path.to_path_buf(),
        snapshot_bytes,
        write: Some(next.into_bytes()),
        delete_expect: None,
        restore_mode: None,
        executable: true,
        message: message.into(),
    }))
}

fn parse_json(text: &str) -> Result<Value, String> {
    let value = slop_hook::strict_json::parse_value(text)?;
    fn visit(value: &Value) -> Result<(), String> {
        match value {
            Value::Number(number) => {
                let unsafe_integer = number.as_u64().is_some_and(|n| n >= (1u64 << 53))
                    || number
                        .as_i64()
                        .is_some_and(|n| n.unsigned_abs() >= (1u64 << 53))
                    || number
                        .as_f64()
                        .is_some_and(|n| n.fract() == 0.0 && n.abs() >= 9_007_199_254_740_992.0);
                if unsafe_integer {
                    return Err("unsafe JSON integer".into());
                }
            }
            Value::Array(items) => {
                for item in items {
                    visit(item)?;
                }
            }
            Value::Object(items) => {
                for item in items.values() {
                    visit(item)?;
                }
            }
            _ => (),
        }
        Ok(())
    }
    visit(&value)?;
    Ok(value)
}

fn json_scalar(value: &Value) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "null".into())
}

fn write_json_value(value: &Value, indent: Option<&str>, depth: usize, out: &mut String) {
    match value {
        Value::Object(map) if !map.is_empty() => {
            out.push('{');
            if let Some(unit) = indent {
                let mut first = true;
                for (key, child) in map {
                    if !first {
                        out.push(',');
                    }
                    first = false;
                    out.push('\n');
                    out.push_str(&unit.repeat(depth + 1));
                    out.push_str(&serde_json::to_string(key).unwrap_or_else(|_| "\"\"".into()));
                    out.push_str(": ");
                    write_json_value(child, indent, depth + 1, out);
                }
                out.push('\n');
                out.push_str(&unit.repeat(depth));
            } else {
                let mut first = true;
                for (key, child) in map {
                    if !first {
                        out.push(',');
                    }
                    first = false;
                    out.push_str(&serde_json::to_string(key).unwrap_or_else(|_| "\"\"".into()));
                    out.push(':');
                    write_json_value(child, indent, depth + 1, out);
                }
            }
            out.push('}');
        }
        Value::Array(items) if !items.is_empty() => {
            out.push('[');
            if let Some(unit) = indent {
                for (index, child) in items.iter().enumerate() {
                    if index != 0 {
                        out.push(',');
                    }
                    out.push('\n');
                    out.push_str(&unit.repeat(depth + 1));
                    write_json_value(child, indent, depth + 1, out);
                }
                out.push('\n');
                out.push_str(&unit.repeat(depth));
            } else {
                for (index, child) in items.iter().enumerate() {
                    if index != 0 {
                        out.push(',');
                    }
                    write_json_value(child, indent, depth + 1, out);
                }
            }
            out.push(']');
        }
        _ => out.push_str(&json_scalar(value)),
    }
}

fn serialize_installer_json(raw: &str, value: &Value) -> String {
    let bom = raw.starts_with('\u{feff}');
    let no_bom = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let eol = if no_bom.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let indent = no_bom.lines().find_map(|line| {
        let prefix: String = line
            .chars()
            .take_while(|c| *c == ' ' || *c == '\t')
            .collect();
        (!prefix.is_empty() && line[prefix.len()..].starts_with('"')).then_some(prefix)
    });
    let mut out = String::new();
    write_json_value(value, indent.as_deref(), 0, &mut out);
    if eol == "\r\n" {
        out = out.replace('\n', "\r\n");
    }
    if no_bom.ends_with('\n') {
        out.push_str(eol);
    }
    if bom {
        out.insert(0, '\u{feff}');
    }
    out
}

fn package_plan(root: &Path, strict: bool, uninstall: bool) -> Result<Option<Plan>, String> {
    let path = root.join("package.json");
    let Some(snapshot) = ensure_target(&path)? else {
        println!("{}: missing; package scripts skipped", path.display());
        return Ok(None);
    };
    let raw = String::from_utf8(snapshot.bytes.clone())
        .map_err(|_| "package.json is not valid UTF-8".to_owned())?;
    let no_bom = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let mut doc = if no_bom.trim().is_empty() {
        Value::Object(Map::new())
    } else {
        parse_json(no_bom).map_err(|e| format!("package.json: {e}"))?
    };
    let Some(obj) = doc.as_object_mut() else {
        return Err("package.json is not a JSON object".into());
    };
    if !obj.contains_key("scripts") && !uninstall {
        obj.insert("scripts".into(), Value::Object(Map::new()));
    }
    let scripts_value = obj
        .entry("scripts")
        .or_insert_with(|| Value::Object(Map::new()));
    let Some(scripts) = scripts_value.as_object_mut() else {
        return Err("package.json scripts must be an object".into());
    };
    let staged = format!(
        "stop-ai-slop --staged{}",
        if strict { " --strict" } else { "" }
    );
    let all = "stop-ai-slop scan";
    let mut changed = false;
    if uninstall {
        for key in ["stop-ai-slop", "stop-ai-slop:all"] {
            let remove = scripts
                .get(key)
                .and_then(Value::as_str)
                .is_some_and(|value| {
                    value == "stop-ai-slop --staged"
                        || value == "stop-ai-slop --staged --strict"
                        || value == "stop-ai-slop scan"
                        || legacy_npm_script_value(value)
                });
            if remove {
                scripts.remove(key);
                changed = true;
            }
        }
    } else {
        for (key, value) in [("stop-ai-slop", staged.as_str()), ("stop-ai-slop:all", all)] {
            match scripts.get(key) {
                None => {
                    scripts.insert(key.into(), Value::String(value.into()));
                    changed = true;
                }
                Some(Value::String(existing))
                    if existing == value || legacy_npm_script_value(existing) =>
                {
                    if existing != value {
                        let replacement = value.to_owned();
                        scripts.insert(key.into(), Value::String(replacement));
                        changed = true;
                    }
                }
                Some(_) => return Err(format!("package.json script conflict: {key}")),
            }
        }
    }
    if !changed {
        println!(
            "{}: package scripts already in desired state",
            path.display()
        );
        return Ok(None);
    }
    let next = serialize_installer_json(&raw, &doc);
    if next.len() > 4 * 1024 * 1024 {
        return Err("updated package.json exceeds 4 MiB".into());
    }
    Ok(Some(Plan {
        path,
        snapshot_bytes: Some(snapshot.bytes.clone()),
        write: Some(next.into_bytes()),
        delete_expect: None,
        restore_mode: None,
        executable: false,
        message: if uninstall {
            "package scripts removed".into()
        } else {
            "package scripts updated".into()
        },
    }))
}

fn install_git(opts: &InstallOptions) -> Result<(), String> {
    let root = install_root()?;
    let command = scanner_command(&root, opts.allow_local_paths)?;
    let mut plans = Vec::new();
    if let Some(plan) = package_plan(&root, opts.strict, false)? {
        plans.push(plan);
    }
    let Some(hooks) = hooks_dir_for(&root)? else {
        if !plans.is_empty() {
            apply_plans(&plans)?;
        }
        println!("not a git repository; git hooks skipped");
        return Ok(());
    };
    let precommit = precommit_block(opts.strict, &command, &opts.hook_failure);
    let commit_msg = commit_msg_block(opts.strict, &command, &opts.hook_failure);
    if let Some(plan) = prepare_git_hook(&hooks.join("pre-commit"), &precommit, "pre-commit")? {
        plans.push(plan);
    }
    if let Some(plan) = prepare_git_hook(&hooks.join("commit-msg"), &commit_msg, "commit-msg")? {
        plans.push(plan);
    }
    if plans.is_empty() {
        return Ok(());
    }
    apply_plans(&plans)
}

fn uninstall_git_hook(path: &Path, label: &str) -> Result<Option<Plan>, String> {
    let Some(snapshot) = ensure_target(path)? else {
        println!("{}: hook not found", path.display());
        return Ok(None);
    };
    let text = String::from_utf8(snapshot.bytes.clone())
        .map_err(|_| format!("{label} is not valid UTF-8"))?;
    if text.contains('\0') {
        return Err(format!("{label} contains NUL"));
    }
    let has_markers = text.contains(OPEN) || text.contains(CLOSE);
    if !has_markers {
        println!("{}: no stop-ai-slop block", path.display());
        return Ok(None);
    }
    if ambiguous_markers(&text) {
        return Err(format!("{label} contains ambiguous stop-ai-slop markers"));
    }
    let start = text.find(OPEN).ok_or("missing opening marker")?;
    let close = text[start..].find(CLOSE).ok_or("missing closing marker")? + start;
    let end = close + CLOSE.len();
    if !recognized_hook_block(&text[start..end], label) {
        println!("{}: modified stop-ai-slop block kept", path.display());
        return Ok(None);
    }
    let newline = if text[end..].starts_with("\r\n") {
        2
    } else if text[end..].starts_with('\n') {
        1
    } else {
        0
    };
    let next = format!("{}{}", &text[..start], &text[end + newline..]);
    if next.trim().is_empty() || next.trim() == "#!/bin/sh" {
        Ok(Some(Plan {
            path: path.to_path_buf(),
            snapshot_bytes: Some(snapshot.bytes.clone()),
            write: None,
            delete_expect: Some(snapshot.bytes.clone()),
            restore_mode: snapshot_restore_mode(&snapshot),
            executable: false,
            message: "deleted because only our hook remained".into(),
        }))
    } else {
        Ok(Some(Plan {
            path: path.to_path_buf(),
            snapshot_bytes: Some(snapshot.bytes.clone()),
            write: Some(next.into_bytes()),
            delete_expect: None,
            restore_mode: None,
            executable: false,
            message: "stop-ai-slop block removed".into(),
        }))
    }
}

fn uninstall_git() -> Result<(), String> {
    let root = install_root()?;
    let mut plans = Vec::new();
    if let Some(plan) = package_plan(&root, false, true)? {
        plans.push(plan);
    }
    let Some(hooks) = hooks_dir_for(&root)? else {
        if !plans.is_empty() {
            apply_plans(&plans)?;
        }
        println!("not a git repository; git hooks skipped");
        return Ok(());
    };
    if let Some(plan) = uninstall_git_hook(&hooks.join("pre-commit"), "pre-commit")? {
        plans.push(plan);
    }
    if let Some(plan) = uninstall_git_hook(&hooks.join("commit-msg"), "commit-msg")? {
        plans.push(plan);
    }
    if plans.is_empty() {
        return Ok(());
    }
    apply_plans(&plans)
}

fn owned_launcher_path(path: &str) -> bool {
    let normalized = path.replace(char::from(92), "/");
    normalized.ends_with("/stop-ai-slop/skill/scripts/pre-tool-native.sh")
        || normalized.ends_with("/stop-ai-slop/scripts/pre-tool-native.sh")
        || normalized == "stop-ai-slop/skill/scripts/pre-tool-native.sh"
        || normalized == "stop-ai-slop/scripts/pre-tool-native.sh"
}

fn launcher_hook_mode(command: &str) -> Option<&'static str> {
    let rest = command.strip_prefix("sh")?;
    if !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let rest = rest.trim_start().strip_prefix('"')?;
    let end = rest.find('"')?;
    let path = &rest[..end];
    if !owned_launcher_path(path) {
        return None;
    }
    match rest[end + 1..].trim() {
        "" => Some("pre"),
        "--stop-check" => Some("stop"),
        _ => None,
    }
}

pub(crate) fn native_hook_mode(command: &str) -> Option<&'static str> {
    if let Some(mode) = launcher_hook_mode(command) {
        return Some(mode);
    }
    for (suffix, mode) in [
        (" --pre-tool-native", "pre"),
        (" --stop-check-native", "stop"),
        (" --pre-tool", "pre"),
        (" --stop-check", "stop"),
    ] {
        if let Some(invocation) = command.strip_suffix(suffix) {
            if command_body_owned(invocation) {
                return Some(mode);
            }
        }
    }
    None
}

fn hook_entry_owned(value: &Value) -> bool {
    value.get("type").and_then(Value::as_str) == Some("command")
        && value
            .get("command")
            .and_then(Value::as_str)
            .is_some_and(|command| native_hook_mode(command).is_some())
}

fn append_claude_hooks(
    existing: Option<Value>,
    pre_command: &str,
    stop_command: &str,
) -> Result<(Value, bool), String> {
    let mut doc = existing.unwrap_or_else(|| Value::Object(Map::new()));
    let Some(root) = doc.as_object_mut() else {
        return Err(".claude/settings.json is not a JSON object".into());
    };
    if !root.contains_key("hooks") {
        root.insert("hooks".into(), Value::Object(Map::new()));
    }
    let Some(hooks) = root.get_mut("hooks").and_then(Value::as_object_mut) else {
        return Err(".claude/settings.json hooks must be an object".into());
    };
    let pre_action =
        serde_json::json!({"type":"command","command":pre_command,"onFailure":"block"});
    let stop_action =
        serde_json::json!({"type":"command","command":stop_command,"onFailure":"block"});
    let pre_group = serde_json::json!({"matcher":MATCHER,"hooks":[pre_action]});
    let stop_group = serde_json::json!({"hooks":[stop_action]});
    for (event, group) in [("PreToolUse", pre_group), ("Stop", stop_group)] {
        match hooks.get_mut(event) {
            None => {
                hooks.insert(event.into(), Value::Array(vec![group]));
            }
            Some(Value::Array(entries)) => entries.push(group),
            Some(_) => {
                return Err(format!(
                    ".claude/settings.json hook event {event} is not an array"
                ))
            }
        }
    }
    Ok((doc, true))
}

fn collect_hook_commands(value: &Value, out: &mut Vec<String>) {
    if let Some(entries) = value.as_array() {
        for entry in entries {
            if let Some(command) = entry.get("command").and_then(Value::as_str) {
                out.push(command.to_owned());
            }
            if let Some(nested) = entry.get("hooks") {
                collect_hook_commands(nested, out);
            }
        }
    } else if let Some(map) = value.as_object() {
        for child in map.values() {
            if child.is_array() {
                collect_hook_commands(child, out);
            }
        }
    }
}

fn claude_plan(
    root: &Path,
    pre_command: &str,
    stop_command: &str,
    uninstall: bool,
) -> Result<Option<Plan>, String> {
    let path = root.join(".claude").join("settings.json");
    let snapshot = ensure_target(&path)?;
    if uninstall {
        let Some(snapshot) = snapshot else {
            println!("{}: file missing", path.display());
            return Ok(None);
        };
        let raw = match String::from_utf8(snapshot.bytes.clone()) {
            Ok(raw) => raw,
            Err(_) => {
                println!("{}: skipped (not UTF-8)", path.display());
                return Ok(None);
            }
        };
        let mut doc = match parse_json(raw.strip_prefix('\u{feff}').unwrap_or(&raw)) {
            Ok(doc) if doc.is_object() => doc,
            Ok(_) => {
                println!("{}: skipped (not a JSON object)", path.display());
                return Ok(None);
            }
            Err(error) => {
                println!("{}: skipped ({error})", path.display());
                return Ok(None);
            }
        };
        let mut removed = 0usize;
        fn clean_array(items: &mut Vec<Value>, removed: &mut usize) {
            let mut next = Vec::new();
            for mut entry in items.drain(..) {
                if hook_entry_owned(&entry) {
                    *removed += 1;
                    continue;
                }
                if let Some(nested) = entry.get_mut("hooks").and_then(Value::as_array_mut) {
                    clean_array(nested, removed);
                    if nested.is_empty() {
                        let foreign_keys = entry
                            .as_object()
                            .is_some_and(|obj| obj.keys().any(|k| k != "matcher" && k != "hooks"));
                        if !foreign_keys {
                            continue;
                        }
                    }
                }
                next.push(entry);
            }
            *items = next;
        }
        let remove_empty_hooks =
            if let Some(hooks) = doc.get_mut("hooks").and_then(Value::as_object_mut) {
                let events: Vec<String> = hooks.keys().cloned().collect();
                for event in events {
                    if let Some(entries) = hooks.get_mut(&event).and_then(Value::as_array_mut) {
                        clean_array(entries, &mut removed);
                        if entries.is_empty() {
                            hooks.remove(&event);
                        }
                    }
                }
                removed > 0 && hooks.is_empty()
            } else {
                false
            };
        if remove_empty_hooks {
            if let Some(obj) = doc.as_object_mut() {
                obj.remove("hooks");
            }
        }
        if removed == 0 {
            println!("{}: no stop-ai-slop hooks", path.display());
            return Ok(None);
        }
        fn is_husk_value(value: &Value) -> bool {
            if let Some(items) = value.as_array() {
                return items.iter().all(is_husk_value);
            }
            value
                .as_object()
                .is_some_and(|obj| obj.values().all(is_husk_value))
        }
        let only_husk = doc.as_object().is_some_and(|obj| {
            obj.keys().all(|key| key == "hooks") && obj.get("hooks").is_none_or(is_husk_value)
        });
        if only_husk {
            return Ok(Some(Plan {
                path,
                snapshot_bytes: Some(snapshot.bytes.clone()),
                write: None,
                delete_expect: Some(snapshot.bytes.clone()),
                restore_mode: snapshot_restore_mode(&snapshot),
                executable: false,
                message: "deleted because only our hooks remained".into(),
            }));
        }
        let mut out = String::new();
        write_json_value(&doc, Some("  "), 0, &mut out);
        out.push('\n');
        if out.len() > 4 * 1024 * 1024 {
            return Err("updated .claude/settings.json exceeds 4 MiB".into());
        }
        return Ok(Some(Plan {
            path,
            snapshot_bytes: Some(snapshot.bytes.clone()),
            write: Some(out.into_bytes()),
            delete_expect: None,
            restore_mode: None,
            executable: false,
            message: format!("removed {removed} stop-ai-slop hook entries"),
        }));
    }
    let mut existing = None;
    if let Some(snapshot) = &snapshot {
        let raw = match String::from_utf8(snapshot.bytes.clone()) {
            Ok(raw) => raw,
            Err(_) => {
                println!("{}: skipped (not UTF-8)", path.display());
                return Ok(None);
            }
        };
        existing = Some(
            match parse_json(raw.strip_prefix('\u{feff}').unwrap_or(&raw)) {
                Ok(doc) if doc.is_object() => doc,
                Ok(_) => {
                    println!("{}: skipped (not a JSON object)", path.display());
                    return Ok(None);
                }
                Err(error) => {
                    println!("{}: skipped ({error})", path.display());
                    return Ok(None);
                }
            },
        );
    }
    let mut commands = Vec::new();
    if let Some(doc) = &existing {
        if let Some(hooks) = doc.get("hooks") {
            collect_hook_commands(hooks, &mut commands);
        }
    }
    if commands
        .iter()
        .any(|command| native_hook_mode(command).is_some())
    {
        println!(
            "{}: existing stop-ai-slop hook entries kept without guessing ownership scope",
            path.display()
        );
        return Ok(None);
    }
    let (doc, _) = match append_claude_hooks(existing, pre_command, stop_command) {
        Ok(result) => result,
        Err(error) => {
            println!("{}: skipped ({error})", path.display());
            return Ok(None);
        }
    };
    let mut out = String::new();
    write_json_value(&doc, Some("  "), 0, &mut out);
    out.push('\n');
    if out.len() > 4 * 1024 * 1024 {
        return Err("updated .claude/settings.json exceeds 4 MiB".into());
    }
    Ok(Some(Plan {
        path,
        snapshot_bytes: snapshot.map(|s| s.bytes),
        write: Some(out.into_bytes()),
        delete_expect: None,
        restore_mode: None,
        executable: false,
        message: "Claude hooks installed".into(),
    }))
}

fn json_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".into())
}

fn opencode_template(binary: &str) -> String {
    let binary_json = json_string(&binary.replace('\\', "/"));
    format!(
        r#"import {{ spawnSync }} from "node:child_process"

const binary = {binary_json}

function guard(tool, args) {{
  if (typeof tool !== "string" || args === null || typeof args !== "object") return
  const payload = JSON.stringify({{ tool_name: tool, tool_input: args, cwd: process.cwd() }})
  const result = spawnSync(binary, ["--pre-tool-native"], {{ input: payload, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }})
  if (result.error) throw new Error(`slop-gate: native scanner failed: ${{result.error.message}}`)
  if (result.status === 0) return
  const detail = String(result.stderr || result.stdout || "").trim()
  throw new Error(detail || `slop-gate: native scanner exited ${{result.status}}`)
}}

export const CommentGate = async () => ({{
  "tool.execute.before": async (input, output) => guard(input?.tool, output?.args ?? input?.input ?? {{}}),
}})

async function setup(ctx) {{
  await ctx.tool.hook("execute.before", (event) => guard(event?.tool, event?.input ?? {{}}))
}}

export default {{ id: "stop-ai-slop", server: CommentGate, setup }}
"#
    )
}

fn opencode_template_owned(text: &str) -> bool {
    let Some(line) = text
        .lines()
        .find(|line| line.starts_with("const binary = "))
    else {
        return false;
    };
    let encoded = line.trim_start_matches("const binary = ");
    let Ok(Value::String(binary)) = serde_json::from_str::<Value>(encoded) else {
        return false;
    };
    let name = Path::new(&binary)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    (name == "stop-ai-slop" || name == "stop-ai-slop.exe") && text == opencode_template(&binary)
}

fn opencode_plan(root: &Path, binary: &str, uninstall: bool) -> Result<Option<Plan>, String> {
    let path = root
        .join(".opencode")
        .join("plugin")
        .join("stop-ai-slop.ts");
    let snapshot = ensure_target(&path)?;
    let expected = opencode_template(binary);
    if uninstall {
        let Some(snapshot) = snapshot else {
            println!("{}: file missing", path.display());
            return Ok(None);
        };
        let owned = snapshot.bytes == expected.as_bytes()
            || String::from_utf8(snapshot.bytes.clone())
                .is_ok_and(|text| opencode_template_owned(&text));
        if !owned {
            println!(
                "{}: modified or foreign OpenCode plugin kept",
                path.display()
            );
            return Ok(None);
        }
        return Ok(Some(Plan {
            path,
            snapshot_bytes: Some(snapshot.bytes.clone()),
            write: None,
            delete_expect: Some(snapshot.bytes.clone()),
            restore_mode: snapshot_restore_mode(&snapshot),
            executable: false,
            message: "OpenCode plugin removed".into(),
        }));
    }
    if let Some(snapshot) = &snapshot {
        let owned = snapshot.bytes == expected.as_bytes()
            || String::from_utf8(snapshot.bytes.clone())
                .is_ok_and(|text| opencode_template_owned(&text));
        if snapshot.bytes == expected.as_bytes() {
            println!("{}: OpenCode plugin already in place", path.display());
            return Ok(None);
        }
        if owned {
            println!(
                "{}: existing generated OpenCode plugin kept without rewriting its binary path",
                path.display()
            );
            return Ok(None);
        }
        return Err(".opencode/plugin/stop-ai-slop.ts exists and is not the byte-exact native plugin; refusing to overwrite foreign content".into());
    }
    Ok(Some(Plan {
        path,
        snapshot_bytes: None,
        write: Some(expected.into_bytes()),
        delete_expect: None,
        restore_mode: None,
        executable: false,
        message: "OpenCode plugin installed".into(),
    }))
}

fn install_hooks(opts: &InstallOptions) -> Result<(), String> {
    let root = install_root()?;
    let command = native_binary_command()?;
    let pre = format!("{command} --pre-tool-native");
    let stop = format!("{command} --stop-check-native");
    let mut plans = Vec::new();
    if opts.epistemic {
        if let Some(plan) = claude_plan(&root, &pre, &stop, false)? {
            plans.push(plan);
        }
    } else {
        println!(".claude/settings.json: optional Claude hooks skipped; pass --epistemic");
    }
    if let Some(plan) = opencode_plan(
        &root,
        &env::current_exe()
            .map_err(|e| e.to_string())?
            .to_string_lossy(),
        false,
    )? {
        plans.push(plan);
    }
    if plans.is_empty() {
        println!("agent hooks already installed");
        return Ok(());
    }
    apply_plans(&plans)
}

fn uninstall_hooks(epistemic: bool) -> Result<(), String> {
    let root = install_root()?;
    let command = native_binary_command()?;
    let pre = format!("{command} --pre-tool-native");
    let stop = format!("{command} --stop-check-native");
    let mut plans = Vec::new();
    if epistemic {
        if let Some(plan) = claude_plan(&root, &pre, &stop, true)? {
            plans.push(plan);
        }
    } else {
        println!(".claude/settings.json: optional Claude hooks skipped; pass --epistemic");
    }
    if let Some(plan) = opencode_plan(
        &root,
        &env::current_exe()
            .map_err(|e| e.to_string())?
            .to_string_lossy(),
        true,
    )? {
        plans.push(plan);
    }
    if plans.is_empty() {
        return Ok(());
    }
    apply_plans(&plans)
}

fn run(action: Result<(), String>) -> u8 {
    match action {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("slop-gate: install/uninstall failed: {error}");
            2
        }
    }
}

pub(crate) fn install(opts: &InstallOptions) -> u8 {
    run(install_git(opts))
}

pub(crate) fn uninstall() -> u8 {
    run(uninstall_git())
}

pub(crate) fn install_agent_hooks(opts: &InstallOptions) -> u8 {
    run(install_hooks(opts))
}

pub(crate) fn uninstall_agent_hooks(epistemic: bool) -> u8 {
    run(uninstall_hooks(epistemic))
}

pub(crate) fn refuse_rules(installing: bool) -> u8 {
    eprintln!(
        "slop-gate: --{} is not implemented in the native installer; rules surfaces outside git hooks, Claude Code hooks and the OpenCode plugin remain Node-only",
        if installing { "install-rules" } else { "uninstall-rules" }
    );
    2
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_quoting_escapes_shell_expansion() {
        assert_eq!(
            shell_quote("D:/plain/stop-ai-slop.exe").unwrap(),
            "D:/plain/stop-ai-slop.exe"
        );
        assert_eq!(
            shell_quote("D:/a b/$x`y\"/stop-ai-slop.exe").unwrap(),
            "\"D:/a b/\\$x\\`y\\\"/stop-ai-slop.exe\""
        );
        assert!(shell_quote("bad\npath").is_err());
    }

    #[test]
    fn recognizes_generated_git_block() {
        let command = "\"D:/a b/stop-ai-slop.exe\"";
        let block = precommit_block(false, command, "closed");
        assert!(recognized_hook_block(block.trim_end(), "pre-commit"));
        let msg = commit_msg_block(true, command, "open");
        assert!(recognized_hook_block(msg.trim_end(), "commit-msg"));
    }

    #[test]
    fn recognizes_legacy_node_git_blocks() {
        let path = "/x/stop-ai-slop/skill/scripts/scan.mjs";
        let pre = format!(
            "{OPEN}
if [ ! -f \"{path}\" ]; then
  echo \"slop-gate: сканер не найден: {path} — запустите --install заново\" >&2
  exit 2
fi
node \"{path}\" --staged
{CLOSE}"
        );
        assert!(recognized_hook_block(&pre, "pre-commit"));
        let foreign = pre.replace("/x/stop-ai-slop/", "/x/other-tool/");
        assert!(!recognized_hook_block(&foreign, "pre-commit"));
    }

    #[test]
    fn ownership_distinguishes_node_scanner_paths_and_launcher() {
        assert!(command_body_owned(
            "node \"/x/stop-ai-slop/skill/scripts/scan.mjs\""
        ));
        assert!(!command_body_owned("node \"/x/other/scripts/scan.mjs\""));
        assert_eq!(
            native_hook_mode(
                "sh \"/x/stop-ai-slop/skill/scripts/pre-tool-native.sh\" --stop-check"
            ),
            Some("stop")
        );
        assert_eq!(
            native_hook_mode("sh \"/x/other/skill/scripts/pre-tool-native.sh\""),
            None
        );
        assert!(legacy_npm_script_value(
            "node \"/x/stop-ai-slop/skill/scripts/scan.mjs\" --staged"
        ));
        assert!(!legacy_npm_script_value(
            "node \"/x/other/scripts/scan.mjs\" --staged"
        ));
    }

    #[test]
    fn failed_apply_rolls_back_prior_writes() {
        let base = env::temp_dir().join(format!(
            "slop-install-test-{}-{}",
            std::process::id(),
            stable_file::temp_random_hex()
        ));
        fs::create_dir_all(&base).unwrap();
        let first = base.join("first");
        let second = base.join("second");
        let plans = vec![
            Plan {
                path: first.clone(),
                snapshot_bytes: None,
                write: Some(b"new".to_vec()),
                delete_expect: None,
                restore_mode: None,
                executable: false,
                message: "created".into(),
            },
            Plan {
                path: second.clone(),
                snapshot_bytes: None,
                write: Some(b"new".to_vec()),
                delete_expect: None,
                restore_mode: None,
                executable: false,
                message: "created".into(),
            },
        ];
        fs::create_dir(&second).unwrap();
        let error = apply_plans(&plans).unwrap_err();
        assert!(error.contains("rolled back"), "{error}");
        assert!(!first.exists());
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn json_writer_preserves_order_and_indent_shape() {
        let mut map = Map::new();
        map.insert("a".into(), Value::from(1));
        map.insert("nested".into(), serde_json::json!({"b": [1, 2]}));
        let mut out = String::new();
        write_json_value(&Value::Object(map), Some("  "), 0, &mut out);
        assert_eq!(
            out,
            "{\n  \"a\": 1,\n  \"nested\": {\n    \"b\": [\n      1,\n      2\n    ]\n  }\n}"
        );
    }
}
