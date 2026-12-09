//! Experimental native scan command. Unsupported modes fail closed.

mod baseline_edit;
mod config;
mod detbench;
mod errors;
mod diff_scan;
mod fix;
mod git_attribute_preflight;
mod git_diff_input;
mod git_process;
mod harness;
mod mcp_server;
mod mcp_tool;
mod mutation;
mod pre_tool;
mod receipt;
mod safe_write;
mod staged_consistency;
mod stdin_path;
mod stop_guard;
mod stop_guard_data;
mod stop_transcript;
mod ui_snapshot;
mod verify;

use slop_core::{
    baseline::Baseline,
    diskio::{read_scannable, read_scannable_snapshot},
    generated::{is_generated_file, load_gitattributes, GeneratedOptions},
    marker_scan::{detect_selected_with_model, MarkerOptions},
    profiles::{is_code_path, profile_for},
    security_scan::{detect_security, SecurityOptions},
    Finding,
};
use slop_format::{
    explain_rule, fails_gate, findings_to_text, known_rule_ids, policy, to_agent, to_rdjson,
    to_sarif, AgentOptions, Language,
};
use std::{
    collections::{BTreeSet, HashSet},
    env, fs,
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    process::ExitCode,
};

struct Options {
    paths: Vec<String>,
    format: String,
    strict: bool,
    integrity: bool,
    harness: bool,
    arch: bool,
    drift: bool,
    hotspots: bool,
    arch_engine_native: bool,
    max_file_lines: Option<usize>,
    max_dir_entries: Option<usize>,
    max_function_lines: Option<usize>,
    layers: Option<String>,
    prose: bool,
    rhythm: bool,
    ui: bool,
    ui_before: Option<String>,
    ui_kept: Option<String>,
    clones: bool,
    near_clones: bool,
    clone_min_lines: Option<usize>,
    pr_body: bool,
    commit_message: bool,
    input: Option<String>,
    terse: bool,
    dry_run: bool,
    language: Language,
    receipt_path: Option<String>,
    max_age: Option<u64>,
    verify_cmd: Option<String>,
    verify_timeout_ms: Option<u64>,
    test_cmd: Option<String>,
    max_mutants: Option<usize>,
    mutation_timeout_ms: Option<u64>,
    mutation_scope: Option<MutationScope>,
    mode: ScanMode,
    baseline_file_scope: bool,
}

enum MutationScope {
    Staged,
    Diff(String),
}

enum ScanMode {
    Files,
    Staged,
    Diff(String),
    Explain(String),
    Policy,
    Version,
    StdinPath,
    BaselineWrite,
    BaselinePrune,
    Fix,
    Detbench,
    CheckReceipt,
    Verify,
    Mutate,
    MutationPlan,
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

fn default_options() -> Options {
    Options {
        paths: Vec::new(),
        format: "text".into(),
        strict: false,
        integrity: false,
        harness: false,
        arch: false,
        drift: false,
        hotspots: false,
        arch_engine_native: false,
        max_file_lines: None,
        max_dir_entries: None,
        max_function_lines: None,
        layers: None,
        prose: false,
        rhythm: false,
        ui: false,
        ui_before: None,
        ui_kept: None,
        clones: false,
        near_clones: false,
        clone_min_lines: None,
        pr_body: false,
        commit_message: false,
        input: None,
        terse: false,
        dry_run: false,
        language: default_language(),
        receipt_path: None,
        max_age: None,
        verify_cmd: None,
        verify_timeout_ms: None,
        test_cmd: None,
        max_mutants: None,
        mutation_timeout_ms: None,
        mutation_scope: None,
        mode: ScanMode::Files,
        baseline_file_scope: false,
    }
}

fn parse_options() -> Result<Options, String> {
    let raw_args: Vec<_> = env::args().skip(1).collect();
    let fix = raw_args.iter().any(|arg| arg == "--fix");
    let detbench = raw_args.iter().any(|arg| arg == "--detbench");
    let check_receipt = raw_args.iter().any(|arg| arg == "--check-receipt");
    let verify = raw_args.iter().any(|arg| arg == "--verify");
    let mutate = raw_args.iter().any(|arg| arg == "--mutate");
    let mutation_plan = raw_args.iter().any(|arg| arg == "--mutation-plan");
    let edits = raw_args
        .iter()
        .filter(|arg| ["--baseline-write", "--baseline-prune"].contains(&arg.as_str()))
        .count();
    let other_mode = raw_args.iter().any(|arg| {
        [
            "--staged",
            "--diff",
            "--explain",
            "--policy",
            "--version",
            "-V",
            "--stdin-path",
        ]
        .contains(&arg.as_str())
            || arg.starts_with("--diff=")
    });
    let mutation_other_mode = raw_args.iter().any(|arg| {
        ["--explain", "--policy", "--version", "-V", "--stdin-path"].contains(&arg.as_str())
    });
    if (mutate || mutation_plan)
        && (mutate && mutation_plan
            || verify
            || check_receipt
            || detbench
            || fix
            || edits > 0
            || mutation_other_mode)
    {
        return Err("mutation modes cannot be combined with other command modes".into());
    }
    if verify && (check_receipt || detbench || fix || edits > 0 || other_mode) {
        return Err("--verify cannot be combined with other command modes".into());
    }
    if check_receipt && (detbench || fix || edits > 0 || other_mode) {
        return Err("--check-receipt cannot be combined with other command modes".into());
    }
    if detbench && (fix || edits > 0 || other_mode) {
        return Err("--detbench cannot be combined with other command modes".into());
    }
    if fix && (edits > 0 || other_mode) {
        return Err("--fix cannot be combined with other command modes".into());
    }
    if edits > 1 || edits > 0 && other_mode {
        return Err("baseline editing cannot be combined with other command modes".into());
    }
    let mut args = raw_args.into_iter().peekable();
    if args.peek().is_some_and(|arg| arg == "scan") {
        args.next();
    }
    let mut options = default_options();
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
            "--stdin-path" => options.mode = ScanMode::StdinPath,
            "--baseline-write" => options.mode = ScanMode::BaselineWrite,
            "--baseline-prune" => options.mode = ScanMode::BaselinePrune,
            "--fix" => options.mode = ScanMode::Fix,
            "--detbench" => options.mode = ScanMode::Detbench,
            "--check-receipt" => options.mode = ScanMode::CheckReceipt,
            "--verify" => options.mode = ScanMode::Verify,
            "--mutate" => options.mode = ScanMode::Mutate,
            "--mutation-plan" => options.mode = ScanMode::MutationPlan,
            "--test-cmd" => {
                options.test_cmd = Some(
                    args.next()
                        .filter(|s| !s.is_empty())
                        .ok_or("--test-cmd requires a command")?,
                )
            }
            "--max-mutants" => {
                options.max_mutants = Some(
                    args.next()
                        .ok_or("--max-mutants requires an integer")?
                        .parse::<usize>()
                        .ok()
                        .filter(|n| (1..=1000).contains(n))
                        .ok_or("--max-mutants must be between 1 and 1000")?,
                )
            }
            "--mutation-timeout-ms" => {
                options.mutation_timeout_ms = Some(
                    args.next()
                        .ok_or("--mutation-timeout-ms requires milliseconds")?
                        .parse::<u64>()
                        .ok()
                        .filter(|n| (1..=1_200_000).contains(n))
                        .ok_or("--mutation-timeout-ms must be between 1 and 1200000")?,
                )
            }
            "--cmd" => {
                options.verify_cmd = Some(
                    args.next()
                        .filter(|s| !s.is_empty())
                        .ok_or("--cmd requires a command")?,
                )
            }
            "--verify-timeout-ms" => {
                options.verify_timeout_ms = Some(
                    args.next()
                        .ok_or("--verify-timeout-ms requires a number")?
                        .parse::<u64>()
                        .ok()
                        .filter(|n| (1..=1_200_000).contains(n))
                        .ok_or("--verify-timeout-ms must be between 1 and 1200000")?,
                )
            }
            "--receipt" => {
                options.receipt_path = Some(
                    args.next()
                        .filter(|s| !s.starts_with('-') && !s.is_empty())
                        .ok_or("--receipt requires a path")?,
                )
            }
            "--max-age" => {
                options.max_age = Some(
                    args.next()
                        .ok_or("--max-age requires seconds")?
                        .parse::<u64>()
                        .ok()
                        .filter(|n| *n > 0)
                        .ok_or("--max-age must be positive integer seconds")?,
                )
            }
            "--dry-run" => options.dry_run = true,
            "--staged" => {
                if mutate || mutation_plan {
                    if options.mutation_scope.is_some() {
                        return Err("only one mutation diff scope is allowed".into());
                    }
                    options.mutation_scope = Some(MutationScope::Staged);
                } else {
                    options.mode = ScanMode::Staged;
                }
            }
            "--diff" => {
                let reference = args
                    .next()
                    .filter(|v| !v.starts_with("--"))
                    .ok_or("--diff requires a ref")?;
                if mutate || mutation_plan {
                    if options.mutation_scope.is_some() {
                        return Err("only one mutation diff scope is allowed".into());
                    }
                    options.mutation_scope = Some(MutationScope::Diff(reference));
                } else {
                    options.mode = ScanMode::Diff(reference);
                }
            }
            _ if arg.starts_with("--diff=") => {
                let reference = arg[7..].to_owned();
                if reference.is_empty() || reference.starts_with('-') {
                    return Err("invalid diff reference".into());
                }
                if mutate || mutation_plan {
                    if options.mutation_scope.is_some() {
                        return Err("only one mutation diff scope is allowed".into());
                    }
                    options.mutation_scope = Some(MutationScope::Diff(reference));
                } else {
                    options.mode = ScanMode::Diff(reference);
                }
            }
            "--integrity" => options.integrity = true,
            "--harness" => options.harness = true,
            "--arch" => options.arch = true,
            "--drift" => options.drift = true,
            "--hotspots" => options.hotspots = true,
            "--arch-engine" => {
                if args.next().as_deref() != Some("native") {
                    return Err("unsupported arch engine: this native binary implements only --arch-engine native; the auto and deslop-please engines are not implemented in Rust — pass native or omit the flag".into());
                }
                options.arch_engine_native = true;
            }
            "--layers" => {
                options.layers = Some(args.next().ok_or("--layers requires JSON or a file")?)
            }
            "--max-file-lines" | "--max-dir-entries" | "--max-function-lines" => {
                let n = args
                    .next()
                    .ok_or_else(|| format!("{arg} requires an integer"))?
                    .parse::<usize>()
                    .ok()
                    .filter(|n| *n > 0)
                    .ok_or_else(|| format!("{arg} must be a positive integer"))?;
                if arg == "--max-file-lines" {
                    options.max_file_lines = Some(n)
                } else if arg == "--max-dir-entries" {
                    options.max_dir_entries = Some(n)
                } else {
                    options.max_function_lines = Some(n)
                }
            }
            "--prose" => options.prose = true,
            "--rhythm" => {
                if !cfg!(feature = "node-deflate") {
                    return Err(
                        "--rhythm requires prose-rhythm deflate support: this binary was built without the node-deflate feature; rebuild with --features node-deflate or drop --rhythm".into(),
                    );
                }
                options.rhythm = true;
            }
            "--ui" => options.ui = true,
            "--before" => {
                options.ui_before = Some(args.next().ok_or("--before requires a snapshot path")?)
            }
            "--kept" => {
                options.ui_kept = Some(args.next().ok_or("--kept requires a snapshot path")?)
            }
            "--clones" => options.clones = true,
            "--near-clones" => options.near_clones = true,
            "--clone-min-lines" => {
                options.clone_min_lines = Some(
                    args.next()
                        .ok_or("--clone-min-lines requires an integer")?
                        .parse::<usize>()
                        .ok()
                        .filter(|n| *n >= 4)
                        .ok_or("--clone-min-lines must be an integer >= 4")?,
                );
            }
            "--pr-body" => options.pr_body = true,
            "--commit-msg" => options.commit_message = true,
            "--input" => options.input = Some(args.next().ok_or("--input requires a value")?),
            "--strict" => options.strict = true,
            "--terse" => options.terse = true,
            _ if arg.starts_with("--format=") => options.format = arg[9..].to_owned(),
            _ if arg.starts_with('-') => {
                return Err(format!(
                    "unsupported native option: {arg}; the native binary implements a subset of the CLI — see docs/NATIVE_MODE_MATRIX.md for the supported surface"
                ))
            }
            _ => options.paths.push(arg),
        }
    }
    if options.ui_before.is_some() || options.ui_kept.is_some() {
        if !options.ui
            || !matches!(options.mode, ScanMode::Files)
            || options.ui_before.is_some() && options.ui_kept.is_some()
        {
            return Err("native UI snapshots require --ui, ordinary file scope and only one of --before/--kept".into());
        }
        if options.ui_before.is_some()
            && (options.strict || options.terse || options.format != "text")
        {
            return Err(
                "native --before supports text output only, without --strict or --terse".into(),
            );
        }
    }
    if !matches!(options.mode, ScanMode::Mutate | ScanMode::MutationPlan)
        && (options.test_cmd.is_some()
            || options.max_mutants.is_some()
            || options.mutation_timeout_ms.is_some())
    {
        return Err("mutation options require --mutate or --mutation-plan".into());
    }
    if matches!(options.mode, ScanMode::Mutate | ScanMode::MutationPlan) {
        if options.harness
            || options.prose
            || options.integrity
            || options.ui
            || options.clones
            || options.arch
            || options.drift
        {
            return Err("mutation modes cannot be combined with scan layers".into());
        }
        if options.mutation_scope.is_some() && !options.paths.is_empty() {
            return Err("mutation diff scope does not accept paths".into());
        }
        if matches!(options.mode, ScanMode::Mutate) && options.test_cmd.is_none() {
            return Err("--mutate requires --test-cmd".into());
        }
        if matches!(options.mode, ScanMode::MutationPlan)
            && (options.test_cmd.is_some()
                || options.mutation_timeout_ms.is_some()
                || options.strict
                || options.terse
                || !["text", "json"].contains(&options.format.as_str()))
        {
            return Err(
                "--mutation-plan only supports paths, --max-mutants and text/json output".into(),
            );
        }
    }
    if !matches!(options.mode, ScanMode::CheckReceipt | ScanMode::Verify)
        && options.receipt_path.is_some()
    {
        return Err("--receipt requires --verify or --check-receipt".into());
    }
    if !matches!(options.mode, ScanMode::CheckReceipt) && options.max_age.is_some() {
        return Err("--max-age requires --check-receipt".into());
    }
    if !matches!(options.mode, ScanMode::Verify)
        && (options.verify_cmd.is_some() || options.verify_timeout_ms.is_some())
    {
        return Err("--cmd and --verify-timeout-ms require --verify".into());
    }
    if matches!(options.mode, ScanMode::Verify) {
        if options.verify_cmd.is_none() {
            return Err("--verify requires --cmd".into());
        }
        if options.harness
            || options.prose
            || options.integrity
            || options.ui
            || options.clones
            || options.arch
            || options.drift
            || options.strict
            || options.terse
            || options.format != "text"
            || !options.paths.is_empty()
        {
            return Err("--verify cannot be combined with scan options or paths".into());
        }
    }
    if matches!(options.mode, ScanMode::CheckReceipt)
        && (options.harness
            || options.prose
            || options.integrity
            || options.ui
            || options.clones
            || options.arch
            || options.drift
            || !options.paths.is_empty())
    {
        return Err("--check-receipt cannot be combined with scan options or paths".into());
    }
    if matches!(options.mode, ScanMode::Detbench)
        && (options.harness
            || options.prose
            || options.integrity
            || options.ui
            || options.clones
            || options.arch
            || options.drift
            || options.strict
            || options.terse
            || options.format != "text"
            || !options.paths.is_empty())
    {
        return Err("--detbench cannot be combined with scan options or paths".into());
    }
    if options.dry_run && !matches!(options.mode, ScanMode::Fix) {
        return Err("--dry-run requires --fix".into());
    }
    if matches!(options.mode, ScanMode::Fix)
        && (options.harness
            || options.prose
            || options.integrity
            || options.ui
            || options.clones
            || options.arch
            || options.drift
            || options.terse
            || options.format != "text")
    {
        return Err("--fix cannot be combined with other scan modes or output formats".into());
    }
    if matches!(
        options.mode,
        ScanMode::BaselineWrite | ScanMode::BaselinePrune
    ) && (options.harness
        || options.prose
        || options.integrity
        || options.ui
        || options.clones
        || options.arch
        || options.drift
        || options.strict
        || options.terse
        || options.format != "text"
        || options.paths.iter().any(|path| path != ".")
        || options.paths.len() > 1)
    {
        return Err("baseline editing requires a full-root scan and no other scan options".into());
    }
    if matches!(options.mode, ScanMode::StdinPath)
        && (options.harness
            || options.prose
            || options.integrity
            || options.ui
            || options.clones
            || options.arch
            || options.drift
            || options.strict
            || options.terse
            || options.format != "text"
            || !options.paths.is_empty())
    {
        return Err("--stdin-path cannot be combined with scan options or paths".into());
    }
    if !["text", "json", "sarif", "agent"].contains(&options.format.as_str()) {
        return Err(format!("unsupported format: {}", options.format));
    }
    if [
        options.prose,
        options.integrity,
        options.ui,
        options.clones,
        options.arch,
        options.drift,
    ]
    .into_iter()
    .filter(|v| *v)
    .count()
        > 1
    {
        return Err("combining scan layers in one run is not implemented in the native binary; run one layer per invocation (e.g. --integrity, then --clones)".into());
    }
    if options.harness
        && [
            options.prose,
            options.integrity,
            options.ui,
            options.clones,
            options.arch,
            options.drift,
        ]
        .into_iter()
        .any(|v| v)
    {
        return Err("--harness cannot be combined with individual scan modes".into());
    }
    if !(options.arch || options.harness)
        && (options.max_file_lines.is_some()
            || options.max_dir_entries.is_some()
            || options.max_function_lines.is_some()
            || options.layers.is_some()
            || options.hotspots
            || options.arch_engine_native)
    {
        return Err("architecture options require --arch".into());
    }
    if (!(options.clones || options.harness) && options.near_clones)
        || (!(options.clones || options.harness || options.arch && options.hotspots)
            && options.clone_min_lines.is_some())
    {
        return Err("clone options require --clones or --arch --hotspots".into());
    }
    if !options.prose
        && (options.pr_body || options.commit_message || options.input.is_some() || options.rhythm)
    {
        return Err("prose options require --prose".into());
    }
    if options.paths.is_empty() {
        options.paths.push(".".into());
    }
    Ok(options)
}

fn root_dir() -> io::Result<PathBuf> {
    root_dir_at(&env::current_dir()?)
}

// Hook hosts do not pin the process cwd; the payload cwd is the session project dir.
fn root_dir_at(start: &Path) -> io::Result<PathBuf> {
    let output = git_process::run(&["rev-parse", "--show-toplevel"], start, 65536)
        .map_err(io::Error::other)?;
    match output {
        Some(out) if out.success => {
            let text = std::str::from_utf8(&out.stdout).map_err(io::Error::other)?;
            let path = PathBuf::from(text.trim());
            if !path.is_absolute() {
                return Err(io::Error::other("git returned a non-absolute root"));
            }
            Ok(path)
        }
        failure => {
            // Fall back silently only for a verified non-repo: no .git marker in any ancestor.
            // A repo whose git binary is missing, timed out or failed must not scan unscoped.
            let mut verified_non_repo = true;
            for ancestor in start.ancestors() {
                if ancestor.join(".git").exists() {
                    verified_non_repo = false;
                    break;
                }
            }
            if verified_non_repo {
                return Ok(start.to_path_buf());
            }
            let reason = match failure {
                Some(out) => format!("git rev-parse exited with code {:?}", out.code),
                None => "git binary not found".to_owned(),
            };
            Err(io::Error::other(format!(
                "root discovery failed inside a git worktree: {reason}"
            )))
        }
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

const MAX_SCAN_FILES: usize = 10_000;
const MAX_WALK_ENTRIES: usize = 100_000;
const MAX_WALK_DEPTH: usize = 64;
const MAX_GIT_OUTPUT: usize = 32 * 1024 * 1024;
const MAX_SCAN_BYTES: usize = 256 * 1024 * 1024;

// Inserts without a count cap; the bounded walk caps growth and the final sorted output truncates deterministically.
fn add_file(files: &mut BTreeSet<PathBuf>, path: PathBuf) -> Result<(), String> {
    files.insert(path);
    Ok(())
}

fn walk(
    root: &Path,
    path: &Path,
    files: &mut BTreeSet<PathBuf>,
    count: &mut usize,
) -> Result<(), String> {
    let mut pending = vec![(path.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = pending.pop() {
        if depth > MAX_WALK_DEPTH {
            return Err("directory traversal exceeds depth 64".into());
        }
        slop_core::stable_file::require_existing_path(&dir)?;
        for entry in fs::read_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))? {
            let entry = entry.map_err(|e| e.to_string())?;
            *count += 1;
            if *count > MAX_WALK_ENTRIES {
                return Err("directory traversal exceeds 100000 entries".into());
            }
            let file = entry.path();
            if file.to_str().is_none() {
                return Err("non-UTF-8 paths are not supported".into());
            }
            let rel = relative(root, &file);
            if rel.encode_utf16().count() > 4096 {
                return Err("path exceeds 4096 UTF-16 units".into());
            }
            if entry.file_type().map_err(|e| e.to_string())?.is_dir() {
                if is_code_path(&format!("{rel}/placeholder.ts"), true) {
                    pending.push((file, depth + 1));
                }
            } else if is_code_path(&rel, true) {
                add_file(files, file)?;
            }
        }
    }
    Ok(())
}

// External directories inside a git worktree list through that repo so its .gitignore applies; failure means walking.
fn collect_external_git(root: &Path, dir: &Path, files: &mut BTreeSet<PathBuf>) -> bool {
    let top = match git_process::run(&["rev-parse", "--show-toplevel"], dir, 4096) {
        Ok(Some(out)) if out.success => match std::str::from_utf8(&out.stdout) {
            Ok(text) if !text.trim().is_empty() => PathBuf::from(text.trim()),
            _ => return false,
        },
        _ => return false,
    };
    if !top.is_absolute() {
        return false;
    }
    let rel = relative(&top, dir);
    if rel == ".." || rel.starts_with("../") {
        return false;
    }
    let pathspec = if rel.is_empty() {
        ".".to_owned()
    } else {
        format!(":(literal){rel}")
    };
    let out = match git_process::run(
        &[
            "-c",
            "core.fsmonitor=false",
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
            &pathspec,
        ],
        &top,
        MAX_GIT_OUTPUT,
    ) {
        Ok(Some(out)) if out.success => out,
        failure => {
            // The directory is a verified worktree, so ls-files failing is git breakage, not a non-repo.
            let reason = match failure {
                Ok(Some(out)) => format!("git ls-files exited with code {:?}", out.code),
                Ok(None) => "git binary not found".to_owned(),
                Err(error) => error,
            };
            slop_core::warn::emit_warning(
                "walk-fallback",
                &format!("slop-gate: git ls-files unavailable ({reason}) — falling back to directory walk without .gitignore"),
                None,
            );
            return false;
        }
    };
    if out.stdout.len() > MAX_GIT_OUTPUT || (!out.stdout.is_empty() && !out.stdout.ends_with(&[0]))
    {
        return false;
    }
    let mut count = 0usize;
    for raw in out.stdout.split(|b| *b == 0).filter(|s| !s.is_empty()) {
        count += 1;
        if count > MAX_WALK_ENTRIES {
            return false;
        }
        let rel = match std::str::from_utf8(raw) {
            Ok(rel) => rel,
            Err(_) => return false,
        };
        if rel.ends_with('/') {
            continue;
        }
        if !valid_git_path(rel) {
            return false;
        }
        let file = top.join(rel);
        let scan_rel = relative(root, &file);
        if !is_code_path(&scan_rel, true) {
            continue;
        }
        match fs::symlink_metadata(&file) {
            Ok(_) => {
                if add_file(files, file).is_err() {
                    return false;
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(_) => return false,
        }
    }
    true
}

fn valid_git_path(path: &str) -> bool {
    !path.is_empty()
        && path.encode_utf16().count() <= 4096
        && !path.starts_with('/')
        && !path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
        && (!cfg!(windows) || !path.contains('\\'))
}

fn collect(root: &Path, paths: &[String]) -> Result<Vec<PathBuf>, String> {
    collect_with_policy(root, paths, false)
}

fn collect_with_policy(
    root: &Path,
    paths: &[String],
    strict: bool,
) -> Result<Vec<PathBuf>, String> {
    if paths.len() > MAX_SCAN_FILES {
        return Err("selection exceeds 10000 paths".into());
    }
    let mut files = BTreeSet::new();
    let mut dirs = Vec::new();
    let mut walked = 0usize;
    for path in paths {
        let abs = normalize(&root.join(path));
        slop_core::stable_file::require_existing_path(&abs).map_err(|e| format!("{path}: {e}"))?;
        let meta = fs::symlink_metadata(&abs).map_err(|e| format!("{path}: {e}"))?;
        if !meta.is_dir() && !meta.is_file() {
            return Err(format!("{path}: not a regular file or directory"));
        }
        if meta.is_dir() {
            dirs.push(abs);
        } else if profile_for(&relative(root, &abs)).is_some() {
            add_file(&mut files, abs)?;
        }
    }
    let git = git_process::run(
        &[
            "-c",
            "core.fsmonitor=false",
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ],
        root,
        MAX_GIT_OUTPUT,
    )?
    .filter(|out| out.success);
    if let Some(out) = git {
        if out.stdout.len() > MAX_GIT_OUTPUT
            || (!out.stdout.is_empty() && !out.stdout.ends_with(&[0]))
        {
            return Err("invalid or oversized git file listing".into());
        }
        let mut git_count = 0usize;
        for raw in out.stdout.split(|b| *b == 0).filter(|s| !s.is_empty()) {
            git_count += 1;
            if git_count > MAX_WALK_ENTRIES {
                return Err("git file listing exceeds 100000 paths".into());
            }
            let rel = std::str::from_utf8(raw).map_err(|_| "non-UTF-8 paths are not supported")?;
            // Embedded git repos surface as trailing-slash directory entries, never scannable files.
            if rel.ends_with('/') {
                continue;
            }
            if !valid_git_path(rel) {
                return Err("git file listing contains unsafe path".into());
            }
            let file = root.join(rel);
            if is_code_path(rel, true) && dirs.iter().any(|dir| file.starts_with(dir)) {
                match fs::symlink_metadata(&file) {
                    Ok(_) => {
                        add_file(&mut files, file)?;
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => (),
                    Err(error) => return Err(format!("{}: {error}", file.display())),
                }
            }
        }
        for dir in dirs.iter().filter(|dir| !dir.starts_with(root)) {
            if !collect_external_git(root, dir, &mut files) {
                walk(root, dir, &mut files, &mut walked)?;
            }
        }
    } else {
        let in_repo = root.join(".git").exists() || env::var_os("GIT_DIR").is_some();
        if strict && in_repo {
            return Err("git file listing failed; refusing to replace baseline".into());
        }
        // Inside a worktree a failed listing means git breakage, not a non-repo: the walk ignores .gitignore.
        if in_repo {
            slop_core::warn::emit_warning(
                "walk-fallback",
                "slop-gate: git ls-files unavailable — falling back to directory walk without .gitignore",
                None,
            );
        }
        for dir in &dirs {
            if !collect_external_git(root, dir, &mut files) {
                walk(root, dir, &mut files, &mut walked)?;
            }
        }
    }
    let mut files: Vec<_> = files.into_iter().collect();
    files.sort_by(|a, b| slop_core::cmp_js_strings(&a.to_string_lossy(), &b.to_string_lossy()));
    if files.len() > MAX_SCAN_FILES {
        slop_core::warn::emit_warning(
            "scan-scope-truncated",
            &format!(
                "slop-gate: scan scope truncated to the first {} of {} files (sorted order)",
                MAX_SCAN_FILES,
                files.len()
            ),
            None,
        );
        files.truncate(MAX_SCAN_FILES);
    }
    Ok(files)
}


/// Layer scans degrade per-file: unreadable or binary inputs are skipped with a warnings-channel entry.
fn read_layer_scannable(path: &Path, rel: &str) -> Option<String> {
    match read_scannable(path) {
        Ok(Some(text)) => Some(text),
        Ok(None) => {
            slop_core::warn::emit_warning(
                "file-nul-skipped",
                &format!("slop-gate: skipped binary file (NUL byte in first 8192 chars)"),
                Some(rel.to_owned()),
            );
            None
        }
        Err(error) => {
            slop_core::warn::emit_warning(
                "file-unreadable-skipped",
                &format!("slop-gate: skipped unreadable file: {error}"),
                Some(rel.to_owned()),
            );
            None
        }
    }
}

fn scan(options: &Options) -> Result<Option<Vec<Finding>>, String> {
    let root = root_dir().map_err(|e| e.to_string())?;
    scan_in(&root, options)
}

fn config_load_error(error: config::ConfigError) -> String {
    let code = match error.kind {
        config::ConfigErrorKind::UnknownKey => errors::CONFIG_KEY_UNKNOWN,
        config::ConfigErrorKind::Invalid => errors::CONFIG_INVALID,
    };
    let message = error.to_string();
    if message.starts_with("slop-gate:") {
        format!("{message} [{code}]")
    } else {
        errors::tagged(code, &message)
    }
}

fn scan_in(root: &Path, options: &Options) -> Result<Option<Vec<Finding>>, String> {
    let root = root.to_path_buf();
    let config = config::Config::load(&root).map_err(config_load_error)?;
    let diff_input = match &options.mode {
        ScanMode::Staged => git_diff_input::read_shared(&root, None)?,
        ScanMode::Diff(reference) => git_diff_input::read_shared(&root, Some(reference))?,
        _ => None,
    };
    if matches!(options.mode, ScanMode::Staged | ScanMode::Diff(_)) && diff_input.is_none() {
        return Ok(None);
    }
    let input = diff_input.as_ref();
    if options.harness {
        return harness::scan_with_input(&root, options, &config, "all", true, input);
    }
    if options.drift {
        return drift_scan(&root, options, &config, input);
    }
    if options.arch {
        return arch_scan(&root, options, &config, input);
    }
    if options.clones {
        return clone_scan(&root, options, &config, input);
    }
    if options.ui {
        return ui_scan(&root, options, &config, input);
    }
    if options.prose {
        return prose_scan(&root, options, &config, input);
    }
    if options.integrity {
        return integrity_scan(&root, options, &config, input);
    }
    scan_l1(&root, options, &config, input)
}

fn scan_l1(
    root: &Path,
    options: &Options,
    config: &config::Config,
    input: Option<&git_diff_input::Input>,
) -> Result<Option<Vec<Finding>>, String> {
    let root = root.to_path_buf();
    if matches!(options.mode, ScanMode::Staged | ScanMode::Diff(_)) {
        let Some(input) = input else {
            return Ok(None);
        };
        return diff_scan::scan_diff_input(&root, input, config);
    }
    let findings = scan_l1_unmasked(&root, options, config)?;
    let baseline = Baseline::load(&root)
        .map_err(|e| errors::tagged(errors::BASELINE_INVALID, &e.to_string()))?;
    if options.baseline_file_scope {
        Ok(Some(baseline.mask_file_scoped(findings)))
    } else {
        Ok(Some(baseline.mask(findings)))
    }
}

fn scan_l1_unmasked(
    root: &Path,
    options: &Options,
    config: &config::Config,
) -> Result<Vec<Finding>, String> {
    let root = root.to_path_buf();
    match &options.mode {
        ScanMode::Files | ScanMode::BaselineWrite | ScanMode::BaselinePrune => (),
        _ => unreachable!("non-scan modes are handled before scanning"),
    }
    let attributes = load_gitattributes(&root).map_err(|e| e.to_string())?;
    let gen = GeneratedOptions {
        git_attributes: &attributes,
        root: Some(&root),
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
        ..Default::default()
    };
    let mut findings = Vec::new();
    let strict = matches!(
        options.mode,
        ScanMode::BaselineWrite | ScanMode::BaselinePrune
    );
    let mut total = 0usize;
    let mut oversize = 0usize;
    let mut nul_binary = 0usize;
    for path in collect_with_policy(&root, &options.paths, strict)? {
        let rel = relative(&root, &path);
        if config.excluded(&rel) {
            continue;
        }
        let (text, size, skipped_oversize) =
            read_scannable_snapshot(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        if skipped_oversize {
            oversize += 1;
        } else if text.is_none() {
            nul_binary += 1;
        }
        total = total.checked_add(size).ok_or("scan size overflow")?;
        if total > MAX_SCAN_BYTES {
            return Err(errors::tagged(errors::SCAN_SCOPE_EXCEEDED, "scan scope exceeds 256 MiB"));
        }
        let Some(text) = text else {
            continue;
        };
        let profile = profile_for(&rel).expect("collected only supported files");
        let normalized = text.replace("\r\n", "\n");
        let lines: Vec<_> = normalized.split('\n').collect();
        let found = if is_generated_file(&rel, &text, &gen)? {
            detect_security(&rel, &lines, profile, &SecurityOptions::default())
        } else {
            detect_selected_with_model(
                &rel,
                &lines,
                profile,
                &MarkerOptions {
                    max_length: config.max_length,
                    ticket_pattern: config.ticket_pattern.as_ref(),
                    ..Default::default()
                },
                config.suppression_model,
            )
        };
        findings.extend(found);
    }
    if oversize > 0 {
        slop_core::warn::emit_warning(
            "file-oversize-skipped",
            &format!("slop-gate: skipped {oversize} file(s) exceeding 4 MiB"),
            None,
        );
    }
    if nul_binary > 0 {
        slop_core::warn::emit_warning(
            "file-nul-skipped",
            &format!("slop-gate: skipped {nul_binary} binary file(s) (NUL byte in first 8192 chars)"),
            None,
        );
    }
    Ok(config.apply(findings))
}

fn collect_supply(
    root: &Path,
    path: &Path,
    config: &config::Config,
    out: &mut BTreeSet<PathBuf>,
) -> io::Result<()> {
    let rel = relative(root, path);
    if config.excluded(&rel) {
        return Ok(());
    }
    if path.is_dir() {
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if entry.file_type()?.is_dir() {
                let special = [".claude", ".cursor", ".gemini", ".vscode", ".github"]
                    .contains(&name.as_str());
                let child_rel = relative(root, &entry.path());
                if (!name.starts_with('.')
                    && is_code_path(&format!("{child_rel}/placeholder.ts"), true))
                    || special
                {
                    collect_supply(root, &entry.path(), config, out)?;
                }
            } else if slop_integrity::is_supply_chain_target(&relative(root, &entry.path()))
                && !config.excluded(&relative(root, &entry.path()))
            {
                out.insert(entry.path());
            }
        }
    } else if slop_integrity::is_supply_chain_target(&rel) {
        out.insert(path.to_path_buf());
    }
    Ok(())
}

fn collect_trust(
    root: &Path,
    path: &Path,
    config: &config::Config,
    out: &mut BTreeSet<PathBuf>,
) -> io::Result<()> {
    let rel = relative(root, path);
    if config.excluded(&rel) {
        return Ok(());
    }
    if path.is_dir() {
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            let child_rel = relative(root, &entry.path());
            if entry.file_type()?.is_dir() {
                if is_code_path(&format!("{child_rel}/placeholder.ts"), true) {
                    collect_trust(root, &entry.path(), config, out)?;
                }
            } else if slop_integrity::trust::is_trust_target(&child_rel)
                && !config.excluded(&child_rel)
            {
                out.insert(entry.path());
            }
        }
    } else if slop_integrity::trust::is_trust_target(&rel) {
        out.insert(path.to_path_buf());
    }
    Ok(())
}

fn integrity_scan(
    root: &Path,
    options: &Options,
    config: &config::Config,
    input: Option<&git_diff_input::Input>,
) -> Result<Option<Vec<Finding>>, String> {
    let attributes = load_gitattributes(root).map_err(|e| e.to_string())?;
    let generated = GeneratedOptions {
        git_attributes: &attributes,
        root: Some(root),
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
        ..Default::default()
    };
    if matches!(options.mode, ScanMode::Staged | ScanMode::Diff(_)) {
        let Some(input) = input else {
            return Ok(None);
        };
        let findings = slop_integrity::diff::check_integrity_diff(
            &input.diff,
            Some(root),
            &generated,
            &|rel| config.excluded(rel),
        )?;
        return Ok(Some(config.apply(findings)));
    }
    let mut files: BTreeSet<_> = collect(root, &options.paths)?.into_iter().collect();
    for path in &options.paths {
        collect_supply(root, &normalize(&root.join(path)), config, &mut files)
            .map_err(|e| e.to_string())?;
        collect_trust(root, &normalize(&root.join(path)), config, &mut files)
            .map_err(|e| e.to_string())?;
    }
    let mut files: Vec<_> = files.into_iter().collect();
    files.sort_by(|a, b| slop_core::cmp_js_strings(&a.to_string_lossy(), &b.to_string_lossy()));
    let mut findings = Vec::new();
    for path in files {
        let rel = relative(root, &path);
        if config.excluded(&rel) {
            continue;
        }
        let Some(text) = read_scannable(&path).map_err(|e| e.to_string())? else {
            continue;
        };
        if !slop_integrity::is_supply_chain_target(&rel)
            && is_generated_file(&rel, &text, &generated)?
        {
            continue;
        }
        let text = text.replace("\r\n", "\n");
        let lines: Vec<_> = text.split('\n').collect();
        findings.extend(
            slop_integrity::file::check_integrity_file(&rel, &lines, &Default::default())
                .into_iter()
                .filter(|f| !slop_integrity::is_diff_only_rule(&f.rule)),
        );
    }
    Ok(Some(config.apply(findings)))
}

fn collect_prose(root: &Path, path: &Path, config: &config::Config, out: &mut BTreeSet<PathBuf>) {
    let rel = relative(root, path);
    if config.excluded(&rel) {
        return;
    }
    if path.is_dir() {
        let Ok(entries) = fs::read_dir(path) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let rel = relative(root, &path);
            if entry.file_type().is_ok_and(|f| f.is_dir()) {
                if is_code_path(&format!("{rel}/placeholder.ts"), true) {
                    collect_prose(root, &path, config, out);
                }
            } else if slop_prose::is_prose_file(&rel) && !config.excluded(&rel) {
                out.insert(path);
            }
        }
    } else if path.exists() && slop_prose::is_prose_file(&rel) {
        out.insert(path.to_path_buf());
    }
}

fn changed_for_mode(
    mode: &ScanMode,
    input: Option<&git_diff_input::Input>,
) -> Result<Option<Option<HashSet<String>>>, String> {
    if !matches!(mode, ScanMode::Staged | ScanMode::Diff(_)) {
        return Ok(Some(None));
    }
    let Some(input) = input else {
        return Ok(None);
    };
    Ok(Some(Some(input.changed.clone())))
}

fn drift_scan(
    root: &Path,
    options: &Options,
    config: &config::Config,
    input: Option<&git_diff_input::Input>,
) -> Result<Option<Vec<Finding>>, String> {
    let Some(changed) = changed_for_mode(&options.mode, input)? else {
        return Ok(None);
    };
    let attributes = load_gitattributes(root).map_err(|e| e.to_string())?;
    let generated = GeneratedOptions {
        git_attributes: &attributes,
        root: Some(root),
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
        ..Default::default()
    };
    let mut paths = Vec::new();
    let mut files = Vec::new();
    for path in collect(root, &options.paths)? {
        let rel = relative(root, &path);
        if config.excluded(&rel) {
            continue;
        }
        paths.push(rel.clone());
        let Some(text) = read_layer_scannable(&path, &rel) else {
            continue;
        };
        if !is_generated_file(&rel, &text, &generated)? {
            files.push((rel, text));
        }
    }
    let records: Vec<_> = files
        .iter()
        .map(|(rel, text)| slop_arch::analysis::Record { rel, text })
        .collect();
    let ctx = slop_arch::config::build_context_checked(root, &paths)?;
    let mut findings = slop_drift::imports::check_imports(root, &records, &ctx, changed.as_ref())
        .map_err(|e| e.to_string())?;
    let flags: HashSet<String> = slop_drift::flags::KNOWN_FLAGS
        .iter()
        .map(|f| (*f).to_owned())
        .collect();
    findings.extend(slop_drift::docs::check_doc_refs(
        root,
        changed.as_ref(),
        Some(&flags),
    )?);
    findings.extend(slop_drift::context::check_context_files(
        root,
        changed.as_ref(),
        &generated,
        &|rel| config.excluded(rel),
        config
            .context_token_warn
            .unwrap_or(slop_drift::context::CONTEXT_TOKEN_WARN_DEFAULT),
        config
            .context_token_error
            .unwrap_or(slop_drift::context::CONTEXT_TOKEN_ERROR_DEFAULT),
    )?);
    findings.extend(slop_drift::meta::check_meta_files(
        root,
        &options.paths,
        changed.as_ref(),
        &generated,
        &|rel| config.excluded(rel),
        &config.meta_artifact_paths,
    )?);
    Ok(Some(config.apply(findings)))
}

fn parse_arch_layers(root: &Path, input: &str) -> Result<Vec<slop_arch::analysis::Layer>, String> {
    let input = slop_core::baseline::js_trim(input);
    let json = if input.starts_with('[') {
        input.to_owned()
    } else {
        fs::read_to_string(root.join(input)).map_err(|e| format!("{input}: {e}"))?
    };
    let parsed: serde_json::Value =
        serde_json::from_str(&json).map_err(|e| format!("invalid layers JSON: {e}"))?;
    let arr = parsed
        .as_array()
        .ok_or("--layers must contain a JSON array")?;
    let mut layers = Vec::new();
    for layer in arr {
        let Some(name) = layer.get("name").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let patterns = match layer.get("match") {
            Some(serde_json::Value::String(value)) => vec![value.clone()],
            Some(serde_json::Value::Array(values)) => values
                .iter()
                .map(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .ok_or("non-string layer patterns are unsupported by native CLI")
                })
                .collect::<Result<Vec<_>, _>>()?,
            _ => continue,
        };
        let allow = match layer.get("allow") {
            Some(serde_json::Value::Array(values)) => values
                .iter()
                .map(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .ok_or("non-string allowed layers are unsupported by native CLI")
                })
                .collect::<Result<Vec<_>, _>>()?,
            _ => Vec::new(),
        };
        layers.push(slop_arch::analysis::Layer {
            name: name.into(),
            patterns,
            allow,
        });
    }
    Ok(layers)
}

fn arch_scan(
    root: &Path,
    options: &Options,
    config: &config::Config,
    input: Option<&git_diff_input::Input>,
) -> Result<Option<Vec<Finding>>, String> {
    let Some(changed) = changed_for_mode(&options.mode, input)? else {
        return Ok(None);
    };
    let attributes = load_gitattributes(root).map_err(|e| e.to_string())?;
    let generated = GeneratedOptions {
        git_attributes: &attributes,
        root: Some(root),
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
        ..Default::default()
    };
    let mut files = Vec::new();
    for path in collect(root, &options.paths)? {
        let rel = relative(root, &path);
        if config.excluded(&rel) {
            continue;
        }
        let Some(text) = read_layer_scannable(&path, &rel) else {
            continue;
        };
        if is_generated_file(&rel, &text, &generated)? {
            continue;
        }
        files.push((rel, text));
    }
    let paths: Vec<_> = files.iter().map(|(rel, _)| rel.clone()).collect();
    let records: Vec<_> = files
        .iter()
        .map(|(rel, text)| slop_arch::analysis::Record { rel, text })
        .collect();
    let ctx = slop_arch::config::build_context_checked(root, &paths)?;
    let layers = if let Some(argument) = &options.layers {
        parse_arch_layers(root, argument)?
    } else {
        config.arch_layers.clone()
    };
    let graph_opts = slop_arch::analysis::GraphOptions {
        layers: &layers,
        allow_cycles: &config.arch_allow_cycles,
        changed_files: changed.as_ref(),
    };
    let mut findings = slop_arch::analysis::analyze_graph(&records, &ctx, &graph_opts);
    let scopes: Vec<_> = options
        .paths
        .iter()
        .map(|p| {
            let rel = relative(root, &normalize(&root.join(p)));
            if rel.is_empty() {
                ".".into()
            } else {
                rel
            }
        })
        .collect();
    let structure_opts = slop_arch::structure::StructureOptions {
        max_file_lines: options
            .max_file_lines
            .or(config.arch_max_file_lines)
            .unwrap_or(1000),
        max_dir_entries: options
            .max_dir_entries
            .or(config.arch_max_dir_entries)
            .unwrap_or(15),
        max_function_lines: options
            .max_function_lines
            .or(config.arch_max_function_lines)
            .unwrap_or(150),
        scope_prefixes: &scopes,
        changed_files: changed.as_ref(),
    };
    findings.extend(slop_arch::structure::analyze_structure(
        &records,
        &structure_opts,
    ));
    findings.extend(slop_arch::advanced::check_forbidden_capabilities(
        &records,
        &config.arch_forbidden_capabilities,
        changed.as_ref(),
    ));
    if options.hotspots {
        let sources: Vec<_> = files
            .iter()
            .filter_map(|(rel, text)| {
                if slop_integrity::file::is_test_file(rel) {
                    return None;
                }
                let profile = profile_for(rel)?;
                if !slop_clone::eligible_profile(profile) {
                    return None;
                }
                Some(slop_clone::Source { rel, text, profile })
            })
            .collect();
        let min = options
            .clone_min_lines
            .or(config.clone_min_lines)
            .unwrap_or(10);
        let density = slop_clone::compute(&sources, min, None, false).clone_density_pct;
        let churn = slop_arch::advanced::collect_git_churn(root);
        let hotspot_opts = slop_arch::advanced::HotspotOptions {
            churn: &churn,
            min_churn: 8,
            min_sloc: 300,
            min_depth: 6,
            clone_density_pct: Some(density),
        };
        findings.extend(slop_arch::advanced::check_hotspot_rot(
            &records,
            &hotspot_opts,
        ));
    }
    Ok(Some(config.apply(findings)))
}

fn clone_scan(
    root: &Path,
    options: &Options,
    config: &config::Config,
    input: Option<&git_diff_input::Input>,
) -> Result<Option<Vec<Finding>>, String> {
    let Some(changed) = changed_for_mode(&options.mode, input)? else {
        return Ok(None);
    };
    let attributes = load_gitattributes(root).map_err(|e| e.to_string())?;
    let generated = GeneratedOptions {
        git_attributes: &attributes,
        root: Some(root),
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
        ..Default::default()
    };
    let mut files = Vec::new();
    for path in collect(root, &options.paths)? {
        let rel = relative(root, &path);
        if config.excluded(&rel) || slop_integrity::file::is_test_file(&rel) {
            continue;
        }
        let Some(profile) = profile_for(&rel) else {
            continue;
        };
        if !slop_clone::eligible_profile(profile) {
            continue;
        }
        let Some(text) = read_layer_scannable(&path, &rel) else {
            continue;
        };
        if is_generated_file(&rel, &text, &generated)? {
            continue;
        }
        files.push((rel, text, profile));
    }
    let sources: Vec<_> = files
        .iter()
        .map(|(rel, text, profile)| slop_clone::Source { rel, text, profile })
        .collect();
    let min = options
        .clone_min_lines
        .or(config.clone_min_lines)
        .unwrap_or(10);
    let metrics = slop_clone::compute(&sources, min, changed.as_ref(), options.near_clones);
    let mut findings = metrics.findings;
    findings.extend(metrics.near_findings);
    Ok(Some(config.apply(findings)))
}

fn collect_ui(root: &Path, path: &Path, config: &config::Config, out: &mut BTreeSet<PathBuf>) {
    let rel = relative(root, path);
    if config.excluded(&rel) {
        return;
    }
    if path.is_dir() {
        let Ok(entries) = fs::read_dir(path) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let rel = relative(root, &path);
            if entry.file_type().is_ok_and(|f| f.is_dir()) {
                if is_code_path(&format!("{rel}/placeholder.ts"), true) {
                    collect_ui(root, &path, config, out);
                }
            } else if slop_ui::checks::is_ui_file(&rel) && !config.excluded(&rel) {
                out.insert(path);
            }
        }
    } else if path.exists() && slop_ui::checks::is_ui_file(&rel) {
        out.insert(path.to_path_buf());
    }
}

fn ui_scan(
    root: &Path,
    options: &Options,
    config: &config::Config,
    input: Option<&git_diff_input::Input>,
) -> Result<Option<Vec<Finding>>, String> {
    let Some(changed) = changed_for_mode(&options.mode, input)? else {
        return Ok(None);
    };
    let project = slop_ui::project::load_project(root, &config.ui_allow_tokens)?;
    let attributes = load_gitattributes(root).map_err(|e| e.to_string())?;
    let generated = GeneratedOptions {
        git_attributes: &attributes,
        root: Some(root),
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
        ..Default::default()
    };
    let mut files = BTreeSet::new();
    for path in &options.paths {
        collect_ui(root, &normalize(&root.join(path)), config, &mut files);
    }
    let mut files: Vec<_> = files.into_iter().collect();
    files.sort_by(|a, b| slop_core::cmp_js_strings(&a.to_string_lossy(), &b.to_string_lossy()));
    let mut findings = Vec::new();
    for path in files {
        let rel = relative(root, &path);
        if changed.as_ref().is_some_and(|paths| !paths.contains(&rel)) {
            continue;
        }
        let Some(text) = read_layer_scannable(&path, &rel) else {
            continue;
        };
        if is_generated_file(&rel, &text, &generated)? {
            continue;
        }
        findings.extend(slop_ui::checks::check_ui_file(&rel, &text, Some(&project)));
    }
    if let Some(snapshot_path) = &options.ui_kept {
        let (before, after) = ui_snapshot::load_and_capture(root, snapshot_path, options, config)?;
        findings.extend(slop_ui::snapshot::compare(&before, &after)?);
    }
    Ok(Some(config.apply(findings)))
}

fn prose_text(
    rel: &str,
    text: &str,
    opts: &slop_prose::Options<'_>,
    rhythm: bool,
) -> Result<Vec<Finding>, String> {
    let findings = slop_prose::check_prose_text(rel, text, opts);
    if rhythm {
        #[cfg(feature = "node-deflate")]
        {
            let mut findings = findings;
            findings.extend(slop_prose::rhythm::check_with_compressor(
                rel,
                text,
                opts.protect_terms,
                slop_prose::node_deflate::compressed_length,
            )?);
            return Ok(findings);
        }
        #[cfg(not(feature = "node-deflate"))]
        return Err("--rhythm requires prose-rhythm deflate support: this binary was built without the node-deflate feature; rebuild with --features node-deflate or drop --rhythm".into());
    }
    Ok(findings)
}

fn prose_scan(
    root: &Path,
    options: &Options,
    config: &config::Config,
    input: Option<&git_diff_input::Input>,
) -> Result<Option<Vec<Finding>>, String> {
    let attributes = load_gitattributes(root).map_err(|e| e.to_string())?;
    let generated = GeneratedOptions {
        git_attributes: &attributes,
        root: Some(root),
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
        ..Default::default()
    };
    let Some(changed) = changed_for_mode(&options.mode, input)? else {
        return Ok(None);
    };
    let prose_options = slop_prose::Options {
        protect_terms: &config.prose_protect_terms,
        pr_body: options.pr_body,
        commit_message: options.commit_message,
    };
    if options.pr_body || options.commit_message {
        if let Some(path) = &options.input {
            let data = fs::read(root.join(path)).map_err(|e| e.to_string())?;
            let text = String::from_utf8_lossy(&data);
            return Ok(Some(config.apply(prose_text(
                path,
                &text,
                &prose_options,
                options.rhythm || config.prose_rhythm,
            )?)));
        }
        if options.paths.len() == 1 && options.paths[0] == "." {
            let mut bytes = Vec::new();
            io::stdin()
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            let name = if options.pr_body {
                "<pr-body>"
            } else {
                "<commit-msg>"
            };
            return Ok(Some(config.apply(prose_text(
                name,
                &String::from_utf8_lossy(&bytes),
                &prose_options,
                options.rhythm || config.prose_rhythm,
            )?)));
        }
    }
    let mut files = BTreeSet::new();
    for path in &options.paths {
        collect_prose(root, &normalize(&root.join(path)), config, &mut files);
    }
    let mut files: Vec<_> = files.into_iter().collect();
    files.sort_by(|a, b| slop_core::cmp_js_strings(&a.to_string_lossy(), &b.to_string_lossy()));
    let mut findings = Vec::new();
    for path in files {
        let rel = relative(root, &path);
        if changed.as_ref().is_some_and(|paths| !paths.contains(&rel)) {
            continue;
        }
        let Some(text) = read_layer_scannable(&path, &rel) else {
            continue;
        };
        if is_generated_file(&rel, &text, &generated)? {
            continue;
        }
        findings.extend(prose_text(
            &rel,
            &text,
            &prose_options,
            options.rhythm || config.prose_rhythm,
        )?);
    }
    Ok(Some(config.apply(findings)))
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
    // Exit 75 delegates the opt-in hook to Node without authorizing the edit.
    let args: Vec<_> = env::args_os().skip(1).collect();
    // The launcher buffers this frame and accepts it only for a completed supported event.
    let framed = if args == ["--pre-tool-native-framed"] {
        Some(("stop-ai-slop-pre-tool-frame-v1", 0))
    } else if args == ["--stop-check-native-framed"] {
        Some(("stop-ai-slop-stop-guard-frame-v1", 2))
    } else {
        None
    };
    if let Some((protocol, mode)) = framed {
        let mut stdout = io::stdout().lock();
        if writeln!(stdout, "{protocol}")
            .and_then(|_| stdout.flush())
            .is_err()
        {
            return ExitCode::from(75);
        }
        drop(stdout);
        return ExitCode::from(
            match mode {
                0 => pre_tool::run(),
                _ => stop_guard::run(default_language()),
            }
            .unwrap_or(75),
        );
    }
    if args == ["--native-hook-protocol"] {
        println!("stop-ai-slop-pre-tool-v1");
        return ExitCode::SUCCESS;
    }
    if args == ["--pre-tool-native"] {
        return ExitCode::from(pre_tool::run().unwrap_or(75));
    }
    if args == ["--native-stop-protocol"] {
        println!("stop-ai-slop-stop-guard-v1");
        return ExitCode::SUCCESS;
    }
    if args == ["--stop-check-native"] {
        return ExitCode::from(stop_guard::run(default_language()).unwrap_or(75));
    }
    if args == ["--mcp"] {
        return ExitCode::from(mcp_server::run(default_language()));
    }
    if args == ["--mcp-tool-native"] {
        return ExitCode::from(mcp_tool::run(default_language()).unwrap_or(75));
    }
    let opts = match parse_options() {
        Ok(options) => options,
        Err(message) => {
            errors::emit_error(&message, "text");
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
        ScanMode::StdinPath => return ExitCode::from(stdin_path::run(opts.language)),
        ScanMode::BaselineWrite => return ExitCode::from(baseline_edit::run(&opts, false)),
        ScanMode::BaselinePrune => return ExitCode::from(baseline_edit::run(&opts, true)),
        ScanMode::Fix => return ExitCode::from(fix::run(&opts)),
        ScanMode::Detbench => return ExitCode::from(detbench::run()),
        ScanMode::Verify => return ExitCode::from(verify::run(&opts)),
        ScanMode::Mutate | ScanMode::MutationPlan => return ExitCode::from(mutation::run(&opts)),
        _ => (),
    }
    if let Some(path) = &opts.ui_before {
        return ExitCode::from(ui_snapshot::write(&opts, path));
    }
    let findings = match if matches!(opts.mode, ScanMode::CheckReceipt) {
        receipt::check(&opts).map(Some)
    } else {
        scan(&opts)
    } {
        Ok(findings) => findings,
        Err(message) => {
            errors::emit_error(&message, &opts.format);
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
