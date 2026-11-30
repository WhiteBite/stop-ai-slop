//! Experimental native scan command. Unsupported modes fail closed.

mod config;
mod diff_scan;

use slop_core::{
    baseline::Baseline,
    diskio::read_scannable,
    generated::{is_generated_file, load_gitattributes, GeneratedOptions},
    is_security_rule,
    marker_scan::{detect_selected, MarkerOptions},
    profiles::{is_code_path, profile_for},
    Finding,
};
use slop_format::{
    explain_rule, fails_gate, findings_to_text, known_rule_ids, policy, to_agent, to_rdjson,
    to_sarif, AgentOptions, Language,
};
use std::{
    collections::BTreeSet,
    env, fs, io,
    path::{Component, Path, PathBuf},
    process::{Command, ExitCode, Stdio},
};

struct Options {
    paths: Vec<String>,
    format: String,
    strict: bool,
    terse: bool,
    language: Language,
    mode: ScanMode,
}

enum ScanMode {
    Files,
    Staged,
    Diff(String),
    Explain(String),
    Policy,
    Version,
}

fn default_language() -> Language {
    if let Ok(lang) = env::var("STOP_AI_SLOP_LANG") {
        if lang == "en" {
            return Language::En;
        }
        if lang == "ru" {
            return Language::Ru;
        }
    }
    if let Ok(locale) = env::var("LC_ALL").or_else(|_| env::var("LANG")) {
        let locale = locale.to_ascii_lowercase();
        if !locale.is_empty()
            && locale != "c"
            && locale != "posix"
            && !locale.starts_with("c.")
            && !locale.starts_with("ru")
        {
            return Language::En;
        }
    }
    Language::Ru
}

fn parse_options() -> Result<Options, String> {
    let mut args = env::args().skip(1).peekable();
    if args.peek().is_some_and(|arg| arg == "scan") {
        args.next();
    }
    let mut options = Options {
        paths: Vec::new(),
        format: "text".into(),
        strict: false,
        terse: false,
        language: default_language(),
        mode: ScanMode::Files,
    };
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--format" => options.format = args.next().ok_or("--format requires a value")?,
            "--lang" => {
                options.language = match args.next().as_deref() {
                    Some("en") => Language::En,
                    Some("ru") => Language::Ru,
                    _ => return Err("--lang must be en or ru".into()),
                }
            }
            "--explain" => {
                options.mode = ScanMode::Explain(
                    args.next()
                        .filter(|s| !s.starts_with("--"))
                        .ok_or("--explain requires a rule id")?,
                )
            }
            "--policy" => options.mode = ScanMode::Policy,
            "--version" | "-V" => options.mode = ScanMode::Version,
            "--staged" => options.mode = ScanMode::Staged,
            "--diff" => {
                let reference = args
                    .next()
                    .filter(|v| !v.starts_with("--"))
                    .ok_or("--diff requires a ref")?;
                options.mode = ScanMode::Diff(reference);
            }
            _ if arg.starts_with("--diff=") => options.mode = ScanMode::Diff(arg[7..].to_owned()),
            "--strict" => options.strict = true,
            "--terse" => options.terse = true,
            _ if arg.starts_with("--format=") => options.format = arg[9..].to_owned(),
            _ if arg.starts_with('-') => return Err(format!("unsupported native option: {arg}")),
            _ => options.paths.push(arg),
        }
    }
    if !["text", "json", "sarif", "agent"].contains(&options.format.as_str()) {
        return Err(format!("unsupported format: {}", options.format));
    }
    if options.paths.is_empty() {
        options.paths.push(".".into());
    }
    Ok(options)
}

fn root_dir() -> io::Result<PathBuf> {
    let cwd = env::current_dir()?;
    let output = Command::new("git")
        .args(["rev-parse", "--show-toplevel"])
        .current_dir(&cwd)
        .stderr(Stdio::null())
        .output();
    match output {
        Ok(out) if out.status.success() => {
            Ok(PathBuf::from(String::from_utf8_lossy(&out.stdout).trim()))
        }
        _ => Ok(cwd),
    }
}

fn relative(root: &Path, path: &Path) -> String {
    let root_parts: Vec<_> = root.components().collect();
    let path_parts: Vec<_> = path.components().collect();
    let common = root_parts
        .iter()
        .zip(&path_parts)
        .take_while(|(a, b)| a == b)
        .count();
    let mut parts = vec!["..".to_owned(); root_parts.len() - common];
    parts.extend(
        path_parts[common..]
            .iter()
            .map(|part| part.as_os_str().to_string_lossy().into_owned()),
    );
    parts.join("/")
}

fn normalize(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => (),
            Component::ParentDir => {
                result.pop();
            }
            _ => result.push(part.as_os_str()),
        }
    }
    result
}

fn walk(root: &Path, path: &Path, files: &mut BTreeSet<PathBuf>) -> io::Result<()> {
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let file = entry.path();
        let rel = relative(root, &file);
        if entry.file_type()?.is_dir() {
            // Reject skipped segments before descending, even if the directory has no extension.
            if is_code_path(&format!("{rel}/placeholder.ts"), true) {
                walk(root, &file, files)?;
            }
        } else if is_code_path(&rel, true) {
            files.insert(file);
        }
    }
    Ok(())
}

fn collect(root: &Path, paths: &[String]) -> Result<Vec<PathBuf>, String> {
    let mut files = BTreeSet::new();
    let mut dirs = Vec::new();
    for path in paths {
        let abs = normalize(&root.join(path));
        let meta = fs::metadata(&abs).map_err(|e| format!("{path}: {e}"))?;
        if meta.is_dir() {
            dirs.push(abs);
        } else if profile_for(&relative(root, &abs)).is_some() {
            files.insert(abs);
        }
    }
    let git = Command::new("git")
        .args([
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ])
        .current_dir(root)
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|out| out.status.success());
    if let Some(out) = git {
        for raw in out.stdout.split(|b| *b == 0).filter(|s| !s.is_empty()) {
            let rel = std::str::from_utf8(raw).map_err(|_| "non-UTF-8 paths are not supported")?;
            let file = root.join(rel);
            if is_code_path(rel, true)
                && file.is_file()
                && dirs.iter().any(|dir| file.starts_with(dir))
            {
                files.insert(file);
            }
        }
        for dir in dirs.iter().filter(|dir| !dir.starts_with(root)) {
            walk(root, dir, &mut files).map_err(|e| e.to_string())?;
        }
    } else {
        for dir in &dirs {
            walk(root, dir, &mut files).map_err(|e| e.to_string())?;
        }
    }
    let mut files: Vec<_> = files.into_iter().collect();
    files.sort_by(|a, b| slop_core::cmp_js_strings(&a.to_string_lossy(), &b.to_string_lossy()));
    Ok(files)
}

fn scan(options: &Options) -> Result<Option<Vec<Finding>>, String> {
    let root = root_dir().map_err(|e| e.to_string())?;
    let config = config::Config::load(&root)?;
    match &options.mode {
        ScanMode::Staged => return diff_scan::scan_diff(&root, None, &config),
        ScanMode::Diff(reference) => return diff_scan::scan_diff(&root, Some(reference), &config),
        ScanMode::Files => (),
        _ => unreachable!("non-scan modes are handled before scanning"),
    }
    let attributes = load_gitattributes(&root).map_err(|e| e.to_string())?;
    let gen = GeneratedOptions {
        git_attributes: &attributes,
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
    };
    let mut findings = Vec::new();
    for path in collect(&root, &options.paths)? {
        let Some(text) = read_scannable(&path).map_err(|e| format!("{}: {e}", path.display()))?
        else {
            continue;
        };
        let rel = relative(&root, &path);
        if config.excluded(&rel) {
            continue;
        }
        let profile = profile_for(&rel).expect("collected only supported files");
        let normalized = text.replace("\r\n", "\n");
        let lines: Vec<_> = normalized.split('\n').collect();
        let mut found = detect_selected(
            &rel,
            &lines,
            profile,
            &MarkerOptions {
                max_length: config.max_length,
                ticket_pattern: config.ticket_pattern.as_ref(),
                ..Default::default()
            },
        );
        if is_generated_file(&rel, &text, &gen) {
            found.retain(|finding| is_security_rule(&finding.rule));
        }
        findings.extend(found);
    }
    let baseline = Baseline::load(&root).map_err(|e| e.to_string())?;
    Ok(Some(baseline.mask(config.apply(findings))))
}

fn pretty_json(compact: &str) -> String {
    let chars: Vec<_> = compact.chars().collect();
    let mut out = String::new();
    let mut depth = 0;
    let mut quoted = false;
    let mut escaped = false;
    for (i, &ch) in chars.iter().enumerate() {
        if quoted {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                quoted = false;
            }
            continue;
        }
        match ch {
            '"' => {
                quoted = true;
                out.push(ch);
            }
            '{' | '[' => {
                out.push(ch);
                if !matches!((ch, chars.get(i + 1)), ('{', Some('}')) | ('[', Some(']'))) {
                    depth += 1;
                    out.push('\n');
                    out.push_str(&"  ".repeat(depth));
                }
            }
            '}' | ']' => {
                if !matches!(
                    (chars.get(i.wrapping_sub(1)), ch),
                    (Some('{'), '}') | (Some('['), ']')
                ) {
                    depth -= 1;
                    out.push('\n');
                    out.push_str(&"  ".repeat(depth));
                }
                out.push(ch);
            }
            ',' => {
                out.push_str(",\n");
                out.push_str(&"  ".repeat(depth));
            }
            ':' => out.push_str(": "),
            _ => out.push(ch),
        }
    }
    out
}

fn main() -> ExitCode {
    let opts = match parse_options() {
        Ok(options) => options,
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::from(2);
        }
    };
    match &opts.mode {
        ScanMode::Explain(id) => {
            if let Some(text) = explain_rule(id, opts.language) {
                println!("{text}");
                return ExitCode::SUCCESS;
            }
            match opts.language {
                Language::En => eprintln!(
                    "slop-gate: unknown rule \"{id}\". Known: {}",
                    known_rule_ids()
                ),
                Language::Ru => eprintln!(
                    "slop-gate: неизвестное правило \"{id}\". Известные: {}",
                    known_rule_ids()
                ),
            }
            return ExitCode::from(2);
        }
        ScanMode::Policy => {
            println!("{}", policy(opts.language));
            return ExitCode::SUCCESS;
        }
        ScanMode::Version => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            return ExitCode::SUCCESS;
        }
        _ => (),
    }
    let findings = match scan(&opts) {
        Ok(findings) => findings,
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::from(2);
        }
    };
    let Some(findings) = findings else {
        let message = match (&opts.mode, opts.language) {
            (ScanMode::Staged, Language::En) => {
                "slop-gate: not a git repository — staged check skipped"
            }
            (ScanMode::Staged, Language::Ru) => {
                "slop-gate: не git-репозиторий — staged-проверка пропущена"
            }
            (_, Language::En) => "slop-gate: not a git repository — diff check skipped",
            (_, Language::Ru) => "slop-gate: не git-репозиторий — diff-проверка пропущена",
        };
        println!("{message}");
        return ExitCode::SUCCESS;
    };
    let output = match opts.format.as_str() {
        "json" => to_rdjson(&findings),
        "sarif" => pretty_json(&to_sarif(&findings)),
        "agent" => to_agent(
            &findings,
            AgentOptions {
                strict: opts.strict,
                terse: opts.terse,
                language: opts.language,
                ..Default::default()
            },
        ),
        _ => findings_to_text(&findings, opts.strict, opts.language),
    };
    println!("{output}");
    ExitCode::from(u8::from(fails_gate(&findings, opts.strict)))
}
