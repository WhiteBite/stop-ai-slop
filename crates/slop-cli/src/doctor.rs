use crate::{config::Config, git_process, install};
use serde_json::Value;
use slop_core::{baseline::Baseline, stable_file};
use std::{
    env, fs,
    path::{Path, PathBuf},
};

struct Reporter {
    failed: bool,
}

impl Reporter {
    fn ok(&self, text: impl AsRef<str>) {
        println!("✓ {}", text.as_ref());
    }
    fn bad(&mut self, text: impl AsRef<str>) {
        self.failed = true;
        println!("✗ {}", text.as_ref());
    }
    fn info(&self, text: impl AsRef<str>) {
        println!("! {}", text.as_ref());
    }
}

fn sanitize(text: &str, max: usize) -> String {
    let mut clean = String::new();
    for ch in text.chars() {
        let cp = ch as u32;
        if matches!(cp, 0x09 | 0x0a | 0x0d) {
            clean.push(' ');
            continue;
        }
        if cp < 0x20
            || cp == 0x7f
            || (0x200b..=0x200f).contains(&cp)
            || cp == 0x2060
            || cp == 0xfeff
            || (0x202a..=0x202e).contains(&cp)
            || (0x2066..=0x2069).contains(&cp)
            || (0xe0000..=0xe007f).contains(&cp)
            || (0xe0100..=0xe01ef).contains(&cp)
        {
            continue;
        }
        clean.push(ch);
    }
    let collapsed = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max {
        return collapsed;
    }
    let mut out: String = collapsed
        .chars()
        .take(max.saturating_sub(3).max(1))
        .collect();
    while out.chars().last().is_some_and(char::is_whitespace) {
        out.pop();
    }
    out.push_str("...");
    out
}

fn git(args: &[&str], cwd: &Path) -> Option<String> {
    let out = git_process::run(args, cwd, 1024 * 1024).ok()??;
    out.success
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

fn hooks_dir(root: &Path) -> Option<PathBuf> {
    if !root.join(".git").exists() {
        return None;
    }
    if let Some(configured) = git(&["config", "core.hooksPath"], root).filter(|s| !s.is_empty()) {
        let path = PathBuf::from(configured);
        return Some(if path.is_absolute() {
            path
        } else {
            root.join(path)
        });
    }
    if let Some(path) = git(&["rev-parse", "--git-path", "hooks"], root).filter(|s| !s.is_empty()) {
        let path = PathBuf::from(path);
        return Some(if path.is_absolute() {
            path
        } else {
            root.join(path)
        });
    }
    Some(root.join(".git").join("hooks"))
}

fn read_text(path: &Path) -> Result<Option<String>, String> {
    let Some(snapshot) = stable_file::read_optional(path)? else {
        return Ok(None);
    };
    if snapshot.bytes.contains(&0) {
        return Err("file contains NUL".into());
    }
    String::from_utf8(snapshot.bytes)
        .map(Some)
        .map_err(|_| "file is not valid UTF-8".into())
}

fn marker_block(text: &str) -> Result<Option<String>, String> {
    let open = "# >>> slop-gate >>>";
    let close = "# <<< slop-gate <<<";
    if !text.contains(open) && !text.contains(close) {
        return Ok(None);
    }
    let lines: Vec<_> = text
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect();
    let openings: Vec<_> = lines
        .iter()
        .enumerate()
        .filter(|(_, line)| line.contains(open))
        .collect();
    let closings: Vec<_> = lines
        .iter()
        .enumerate()
        .filter(|(_, line)| line.contains(close))
        .collect();
    if openings.len() != 1
        || closings.len() != 1
        || *openings[0].1 != open
        || *closings[0].1 != close
        || openings[0].0 >= closings[0].0
    {
        return Err("ambiguous stop-ai-slop markers".into());
    }
    let Some(start) = text.find(open) else {
        return Err("ambiguous stop-ai-slop markers".into());
    };
    let Some(end) = text[start..].find(close).map(|i| start + i + close.len()) else {
        return Err("ambiguous stop-ai-slop markers".into());
    };
    Ok(Some(text[start..end].to_owned()))
}

fn command_path(command: &str, root: &Path) -> Option<PathBuf> {
    let invocation = command
        .strip_suffix(" --pre-tool-native")
        .or_else(|| command.strip_suffix(" --stop-check-native"))
        .or_else(|| command.strip_suffix(" --pre-tool"))
        .or_else(|| command.strip_suffix(" --stop-check"))
        .unwrap_or(command);
    if [
        "npx --no-install stop-ai-slop",
        "pnpm exec stop-ai-slop",
        "yarn stop-ai-slop",
    ]
    .contains(&invocation)
    {
        return None;
    }
    let executable = if let Some(rest) = invocation.strip_prefix("node ") {
        install::first_shell_word(rest)
    } else if invocation
        .strip_prefix("sh")
        .is_some_and(|rest| rest.starts_with(char::is_whitespace))
    {
        let rest = invocation[2..].trim_start();
        if let Some(quoted) = rest.strip_prefix('"') {
            quoted.split('"').next().unwrap_or("").to_owned()
        } else {
            install::first_shell_word(rest)
        }
    } else {
        install::first_shell_word(invocation)
    };
    if executable.is_empty() {
        return None;
    }
    let path = PathBuf::from(executable);
    Some(if path.is_absolute() {
        path
    } else {
        root.join(path)
    })
}

fn check_git_hook(path: &Path, label: &str, root: &Path, reporter: &mut Reporter) {
    let text = match read_text(path) {
        Ok(Some(text)) => text,
        Ok(None) => {
            reporter.info(format!("{label}: hook absent"));
            return;
        }
        Err(error) => {
            reporter.bad(format!(
                "{label}: cannot read hook safely: {}",
                sanitize(&error, 160)
            ));
            return;
        }
    };
    let block = match marker_block(&text) {
        Ok(Some(block)) => block,
        Ok(None) => {
            reporter.info(format!("{label}: no stop-ai-slop block"));
            return;
        }
        Err(error) => {
            reporter.bad(format!("{label}: {error}"));
            return;
        }
    };
    let suffixes: &[&str] = if label == "commit-msg" {
        &[
            " --prose --commit-msg --input \"$1\" --strict",
            " --prose --commit-msg --input \"$1\"",
        ]
    } else {
        &[" --staged --strict", " --staged"]
    };
    let invocation = block.lines().find_map(|line| {
        suffixes.iter().find_map(|suffix| {
            if let Some(command) = line.strip_suffix(suffix) {
                return Some(command.to_owned());
            }
            line.strip_prefix("out=$(")
                .and_then(|tail| tail.strip_suffix(&format!("{suffix} 2>&1)")))
                .map(str::to_owned)
        })
    });
    let owned = invocation
        .as_deref()
        .is_some_and(install::command_body_owned);
    if !owned {
        reporter.bad(format!(
            "{label}: stop-ai-slop block does not parse as a known scanner invocation"
        ));
        return;
    }
    if let Some(command) = invocation {
        if let Some(path) = command_path(&command, root) {
            if path.exists() {
                reporter.ok(format!(
                    "{label}: scanner path exists ({})",
                    sanitize(&path.display().to_string(), 160)
                ));
            } else {
                reporter.bad(format!(
                    "{label}: scanner path is stale ({})",
                    sanitize(&path.display().to_string(), 160)
                ));
            }
        } else {
            reporter.ok(format!("{label}: portable scanner command installed"));
        }
    }
}

fn hook_config_commands(doc: &Value) -> Vec<String> {
    let mut out = Vec::new();
    fn walk(value: &Value, out: &mut Vec<String>) {
        if let Some(items) = value.as_array() {
            for item in items {
                if let Some(command) = item.get("command").and_then(Value::as_str) {
                    out.push(command.to_owned());
                }
                if let Some(nested) = item.get("hooks") {
                    walk(nested, out);
                }
            }
        } else if let Some(map) = value.as_object() {
            for child in map.values() {
                if child.is_array() {
                    walk(child, out);
                }
            }
        }
    }
    if let Some(hooks) = doc.get("hooks") {
        walk(hooks, &mut out);
    }
    out
}

fn check_claude(root: &Path, reporter: &mut Reporter) {
    let path = root.join(".claude").join("settings.json");
    let text = match read_text(&path) {
        Ok(Some(text)) => text,
        Ok(None) => {
            reporter.info("claude: hook config absent");
            return;
        }
        Err(error) => {
            reporter.bad(format!(
                "claude: cannot read settings safely: {}",
                sanitize(&error, 160)
            ));
            return;
        }
    };
    let doc: Value =
        match slop_hook::strict_json::parse_value(text.strip_prefix('\u{feff}').unwrap_or(&text)) {
            Ok(doc) => doc,
            Err(error) => {
                reporter.bad(format!(
                    "claude: invalid JSON: {}",
                    sanitize(&error.to_string(), 160)
                ));
                return;
            }
        };
    let ours: Vec<_> = hook_config_commands(&doc)
        .into_iter()
        .filter(|command| install::native_hook_mode(command).is_some())
        .collect();
    if ours.is_empty() {
        reporter.info("claude: no stop-ai-slop hooks installed");
        return;
    }
    let mut stale = Vec::new();
    for command in &ours {
        if let Some(path) = command_path(command, root) {
            if !path.exists() {
                stale.push(path.display().to_string());
            }
        }
    }
    if stale.is_empty() {
        reporter.ok(format!(
            "claude: {} stop-ai-slop hook commands resolve",
            ours.len()
        ));
    } else {
        reporter.bad(format!(
            "claude: stale scanner path {}",
            sanitize(&stale.join(", "), 160)
        ));
    }
}

fn plugin_health(path: &Path) -> Option<Result<&'static str, String>> {
    if !path.is_file() {
        return None;
    }
    Some(match read_text(path) {
        Ok(Some(text)) => {
            if text.contains("comment-gate") || text.contains("stop-ai-slop") {
                Ok("plugin references stop-ai-slop")
            } else {
                Err("plugin file does not reference stop-ai-slop".into())
            }
        }
        Ok(None) => Err("plugin disappeared during read".into()),
        Err(error) => Err(error),
    })
}

fn check_opencode(root: &Path, reporter: &mut Reporter) {
    let project = root
        .join(".opencode")
        .join("plugin")
        .join("stop-ai-slop.ts");
    if let Some(result) = plugin_health(&project) {
        match result {
            Ok(detail) => reporter.ok(format!("opencode: project plugin ({detail})")),
            Err(error) => reporter.bad(format!(
                "opencode: project plugin broken: {}",
                sanitize(&error, 160)
            )),
        }
        return;
    }
    let home = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE"));
    let Some(home) = home else {
        reporter.info("opencode: no project plugin; home directory unknown");
        return;
    };
    let mut found = false;
    for dirname in ["plugins", "plugin"] {
        let dir = PathBuf::from(&home)
            .join(".config")
            .join("opencode")
            .join(dirname);
        let meta = match fs::symlink_metadata(&dir) {
            Ok(meta) => meta,
            Err(_) => continue,
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            reporter.bad(format!(
                "opencode: {} is not a regular directory",
                dir.display()
            ));
            continue;
        }
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(error) => {
                reporter.bad(format!(
                    "opencode: cannot enumerate {}: {}",
                    dir.display(),
                    error
                ));
                continue;
            }
        };
        for entry in entries.take(256).flatten() {
            let path = entry.path();
            if !matches!(path.extension().and_then(|s| s.to_str()), Some("ts" | "js")) {
                continue;
            }
            if let Some(Ok(detail)) = plugin_health(&path) {
                reporter.ok(format!(
                    "opencode: user plugin {} ({detail})",
                    sanitize(&path.display().to_string(), 160)
                ));
                found = true;
                break;
            }
        }
        if found {
            break;
        }
    }
    if !found {
        reporter.info("opencode: no stop-ai-slop plugin found");
    }
}

fn check_package(root: &Path, reporter: &mut Reporter) {
    let path = root.join("package.json");
    let text = match read_text(&path) {
        Ok(Some(text)) => text,
        Ok(None) => return,
        Err(error) => {
            reporter.bad(format!(
                "package.json: cannot read safely: {}",
                sanitize(&error, 160)
            ));
            return;
        }
    };
    let doc: Value =
        match slop_hook::strict_json::parse_value(text.strip_prefix('\u{feff}').unwrap_or(&text)) {
            Ok(doc) => doc,
            Err(error) => {
                reporter.bad(format!(
                    "package.json: invalid JSON: {}",
                    sanitize(&error.to_string(), 160)
                ));
                return;
            }
        };
    let scripts = doc.get("scripts").and_then(Value::as_object);
    if scripts.is_some_and(|scripts| {
        scripts.get("stop-ai-slop").is_some_and(Value::is_string)
            && scripts
                .get("stop-ai-slop:all")
                .is_some_and(Value::is_string)
    }) {
        reporter.ok("package.json: stop-ai-slop scripts present");
    } else {
        reporter.bad("package.json: stop-ai-slop scripts missing");
    }
}

pub(crate) fn run() -> u8 {
    let mut reporter = Reporter { failed: false };
    match env::current_exe() {
        Ok(exe) if exe.is_file() => reporter.ok(format!(
            "native binary: {} exists",
            sanitize(&exe.display().to_string(), 160)
        )),
        Ok(exe) => reporter.bad(format!(
            "native binary: {} is not a file",
            sanitize(&exe.display().to_string(), 160)
        )),
        Err(error) => reporter.bad(format!(
            "native binary: current executable unknown: {error}"
        )),
    }
    let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    match git(&["--version"], &cwd) {
        Some(version) => reporter.ok(format!(
            "git: {}",
            sanitize(version.trim_start_matches("git version "), 120)
        )),
        None => reporter.bad("git: missing or not executable"),
    }
    let root = match install::install_root() {
        Ok(root) => {
            if root.join(".git").exists() {
                reporter.ok(format!(
                    "repository: {}",
                    sanitize(&root.display().to_string(), 160)
                ));
            } else {
                reporter.info("repository: none; using current directory");
            }
            root
        }
        Err(error) => {
            reporter.bad(format!(
                "repository: root lookup failed: {}",
                sanitize(&error, 160)
            ));
            cwd.clone()
        }
    };
    if root.join(".git").exists() {
        if let Some(hooks) = hooks_dir(&root) {
            check_git_hook(
                &hooks.join("pre-commit"),
                "pre-commit",
                &root,
                &mut reporter,
            );
            check_git_hook(
                &hooks.join("commit-msg"),
                "commit-msg",
                &root,
                &mut reporter,
            );
        } else {
            reporter.info("git hooks: no hooks directory in this worktree");
        }
    }
    check_claude(&root, &mut reporter);
    check_opencode(&root, &mut reporter);
    check_package(&root, &mut reporter);
    match Config::load(&root) {
        Ok(_) => {
            if root.join(".stop-ai-slop.yaml").exists() {
                reporter.ok("config: .stop-ai-slop.yaml is valid");
            }
        }
        Err(error) => reporter.bad(format!("config: {}", sanitize(&error.to_string(), 200))),
    }
    match Baseline::load(&root) {
        Ok(baseline) => {
            if root.join("stop-ai-slop.baseline.txt").exists() {
                let count = if baseline.fingerprints.is_empty() {
                    baseline.legacy.len()
                } else {
                    baseline.fingerprints.len()
                };
                reporter.info(format!("baseline: {count} entries"));
            }
        }
        Err(error) => reporter.bad(format!("baseline: {}", sanitize(&error.to_string(), 200))),
    }
    if reporter.failed {
        1
    } else {
        0
    }
}
