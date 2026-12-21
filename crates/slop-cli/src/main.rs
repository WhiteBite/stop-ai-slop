//! Experimental native scan command. Unsupported modes fail closed.

mod baseline_edit;
mod cli_lex;
mod config;
mod detbench;
mod diff_scan;
mod doctor;
mod errors;
mod fix;
mod git_attribute_preflight;
mod git_diff_input;
mod git_process;
mod harness;
mod help;
mod install;
mod mcp_server;
mod mcp_tool;
mod mutation;
mod pre_tool;
mod prose_autofix;
mod receipt;
mod safe_write;
mod staged_consistency;
mod stdin_path;
mod stop_guard;
mod stop_guard_data;
mod stop_transcript;
mod ui_snapshot;
mod unused_ignores;
mod verify;

use slop_core::{
    baseline::Baseline,
    diskio::{read_scannable, read_scannable_snapshot},
    generated::{is_generated_file, load_gitattributes, GeneratedOptions},
    marker_scan::{detect_selected_with_model, MarkerOptions},
    profiles::{is_code_path, profile_for},
    security_scan::{detect_security, SecurityOptions},
    suppression::SuppressionModel,
    Finding,
};
use slop_format::{
    annotations_to_text_with_coverage, explain_rule, fails_gate, findings_to_text_with_coverage,
    known_rule_ids, policy, to_agent_with_coverage, to_rdjson_with_coverage,
    to_sarif_with_coverage, AgentOptions, Language, ScanCoverage,
};
use std::{
    cell::RefCell,
    collections::{BTreeSet, HashSet},
    env, fs,
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    process::ExitCode,
};

thread_local! {
    static CURRENT_COVERAGE: RefCell<Option<ScanCoverage>> = const { RefCell::new(None) };
}

fn set_current_coverage(coverage: ScanCoverage) {
    CURRENT_COVERAGE.with(|slot| *slot.borrow_mut() = Some(coverage));
}

fn current_coverage() -> Option<ScanCoverage> {
    CURRENT_COVERAGE.with(|slot| slot.borrow().clone())
}

const L1_TEST_RULES: &[&str] = &[
    "test/bare-expect",
    "test/fixed-sleep",
    "test/focused-test",
    "test/mocked-subject",
    "test/no-assertion",
    "test/snapshot-only",
    "test/sole-weak-assertion",
    "test/swallowed-assertion",
    "test/tautology",
    "test/unawaited-assertion",
];

fn l1_coverage(config: &config::Config, diff_scope: bool) -> ScanCoverage {
    let mut coverage = ScanCoverage {
        diff_scope,
        ..Default::default()
    };
    for rule in slop_core::RULES {
        if !diff_scope
            && (rule.id == "vend/suppression-added"
                || rule.id == "vend/suppression-used"
                || (rule.id == "vend/self-suppression"
                    && config.suppression_model != SuppressionModel::Strict))
        {
            continue;
        }
        coverage.rules_total += 1;
        if config.rule_configured_active(rule.id, false) {
            coverage.rules_active += 1;
        }
    }
    for id in L1_TEST_RULES {
        coverage.rules_total += 1;
        coverage.experimental_total += 1;
        if config.rule_configured_active(id, true) {
            coverage.rules_active += 1;
            coverage.experimental_active += 1;
        }
    }
    coverage
}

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
    ui_render: Option<String>,
    ui_cdp: Option<String>,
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
    annotations: bool,
    fix_suggestions: bool,
    baseline_force: bool,
    baseline_merge: bool,
    baseline_reset: bool,
    explicit_paths: bool,
    allow_local_paths: bool,
    hook_failure: String,
    epistemic: bool,
    report_unused_ignores: bool,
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
    Help,
    StdinPath,
    BaselineWrite,
    BaselinePrune,
    Fix,
    Detbench,
    CheckReceipt,
    Mcp,
    Verify,
    Mutate,
    MutationPlan,
    Install,
    InstallHooks,
    InstallRules,
    Uninstall,
    UninstallHooks,
    UninstallRules,
    Doctor,
}

fn default_language() -> Language {
    if let Ok(lang) = env::var("STOP_AI_SLOP_LANG") {
        if lang == "en" {
            return Language::En;
        }
        if lang == "ru" {
            return Language::Ru;
        }
        if !lang.is_empty() {
            return Language::En;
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
    Language::En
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
        ui_render: None,
        ui_cdp: None,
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
        annotations: false,
        fix_suggestions: false,
        baseline_force: false,
        baseline_merge: false,
        baseline_reset: false,
        explicit_paths: false,
        allow_local_paths: false,
        hook_failure: "closed".into(),
        epistemic: false,
        report_unused_ignores: false,
    }
}

fn unsupported_native_option(flag: &str) -> String {
    format!(
        "unsupported native option: {flag}; the native binary implements a subset of the CLI — see docs/NATIVE_MODE_MATRIX.md for the supported surface"
    )
}

// Active Node flags the native binary does not implement; rejected before mode dispatch.
const UNSUPPORTED_FLAGS: &[&str] = &[
    "--ecosystem",
    "--pre-tool",
    "--stop-check",
    "--no-receipt-required",
    "--self-test",
    "--bench",
    "--bench-write",
    "--audit",
    "--import",
    "--path-base",
];

fn parse_options() -> Result<Options, String> {
    let raw_args: Vec<String> = env::args().skip(1).collect();
    // --mutation-plan is native-only, outside the Node lexer contract; rewritten to --mutate for validation.
    let mutation_plan = raw_args.iter().any(|arg| arg == "--mutation-plan");
    let raw_args: Vec<String> = raw_args
        .into_iter()
        .map(|arg| {
            if arg == "--mutation-plan" {
                "--mutate".to_owned()
            } else {
                arg
            }
        })
        .collect();
    let cwd = env::current_dir().map_err(|e| e.to_string())?;
    let expanded = cli_lex::expand_subcommand(&raw_args, &cwd)?;
    // Refused flags fail before lexing proper: an unimplemented value flag must not error only because its value is missing.
    let mut end_of_options = false;
    for arg in &expanded {
        if !end_of_options && arg == "--" {
            end_of_options = true;
            continue;
        }
        if end_of_options {
            continue;
        }
        if let Some(flag) = arg.strip_prefix("--") {
            let flag = format!("--{}", flag.split('=').next().unwrap_or(""));
            if UNSUPPORTED_FLAGS.contains(&flag.as_str()) {
                return Err(unsupported_native_option(&flag));
            }
        }
    }
    let tokens = cli_lex::lex_argv(&expanded)?;
    cli_lex::validate_lexed_values(&tokens)?;
    let kind_flag = cli_lex::TokenKind::Flag;
    let has = |flag: &str| tokens.iter().any(|t| t.kind == kind_flag && t.text == flag);
    let value_of = |flag: &str| {
        tokens
            .iter()
            .find(|t| t.kind == kind_flag && t.text == flag)
            .and_then(|t| t.value.clone())
    };
    // --help short-circuits before --version and semantic validation, like Node; refused flags still fail first.
    if has("--help") {
        let mut options = default_options();
        if let Some(lang) = value_of("--lang") {
            options.language = if lang == "en" {
                Language::En
            } else {
                Language::Ru
            };
        }
        options.mode = ScanMode::Help;
        return Ok(options);
    }
    // --version short-circuits semantic validation like Node, but never unsupported flags.
    if has("--version") {
        let mut options = default_options();
        options.mode = ScanMode::Version;
        return Ok(options);
    }
    let semantics = cli_lex::validate_command_semantics(&tokens)?;
    let mut options = default_options();
    if let Some(format) = value_of("--format") {
        options.format = format;
    }
    if let Some(lang) = value_of("--lang") {
        options.language = if lang == "en" {
            Language::En
        } else {
            Language::Ru
        };
    }
    options.strict = has("--strict");
    options.terse = has("--terse");
    options.annotations = has("--annotations");
    options.fix_suggestions = has("--fix-suggestions");
    options.dry_run = has("--dry-run");
    options.baseline_force = has("--force");
    options.baseline_merge = has("--merge");
    options.baseline_reset = has("--reset");
    options.allow_local_paths = has("--allow-local-paths");
    options.epistemic = has("--epistemic");
    if let Some(hook_failure) = value_of("--hook-failure") {
        options.hook_failure = hook_failure;
    }
    options.integrity = has("--integrity");
    options.report_unused_ignores = has("--report-unused-ignores");
    options.harness = has("--harness");
    options.arch = has("--arch");
    options.drift = has("--drift");
    options.ui = has("--ui");
    options.clones = has("--clones");
    options.prose = has("--prose");
    options.hotspots = has("--hotspots");
    options.near_clones = has("--near-clones");
    options.pr_body = has("--pr-body");
    options.commit_message = has("--commit-msg");
    options.input = value_of("--input");
    options.ui_before = value_of("--before");
    options.ui_kept = value_of("--kept");
    options.ui_render = value_of("--render");
    options.ui_cdp = value_of("--cdp");
    options.layers = value_of("--layers");
    options.receipt_path = value_of("--receipt");
    options.verify_cmd = value_of("--cmd");
    options.test_cmd = value_of("--test-cmd");
    if let Some(engine) = value_of("--arch-engine") {
        if engine != "native" {
            return Err("unsupported arch engine: this native binary implements only --arch-engine native; the auto and deslop-please engines are not implemented in Rust — pass native or omit the flag".into());
        }
        options.arch_engine_native = true;
    }
    let positive = |flag: &str| value_of(flag).and_then(|v| v.parse::<usize>().ok());
    options.max_file_lines = positive("--max-file-lines");
    options.max_dir_entries = positive("--max-dir-entries");
    options.max_function_lines = positive("--max-function-lines");
    options.clone_min_lines = positive("--clone-min-lines");
    options.max_mutants = positive("--max-mutants");
    options.verify_timeout_ms = value_of("--verify-timeout-ms").and_then(|v| v.parse::<u64>().ok());
    options.mutation_timeout_ms =
        value_of("--mutation-timeout-ms").and_then(|v| v.parse::<u64>().ok());
    options.max_age = value_of("--max-age").and_then(|v| v.parse::<u64>().ok());
    if has("--rhythm") {
        if !cfg!(feature = "node-deflate") {
            return Err(
                "--rhythm requires prose-rhythm deflate support: this binary was built without the node-deflate feature; rebuild with --features node-deflate or drop --rhythm".into(),
            );
        }
        options.rhythm = true;
    }
    let staged = has("--staged");
    let diff_ref = value_of("--diff");
    if semantics.mode == "--mutate" {
        if staged {
            options.mutation_scope = Some(MutationScope::Staged);
        } else if let Some(reference) = diff_ref.clone() {
            options.mutation_scope = Some(MutationScope::Diff(reference));
        }
    }
    let apply_scope = |options: &mut Options, diff_ref: &Option<String>| {
        if staged {
            options.mode = ScanMode::Staged;
        } else if let Some(reference) = diff_ref.clone() {
            options.mode = ScanMode::Diff(reference);
        }
    };
    match semantics.mode.as_str() {
        "scan" | "scan-diff" => {
            if has("--baseline-write") {
                options.mode = ScanMode::BaselineWrite;
            } else {
                apply_scope(&mut options, &diff_ref);
            }
        }
        "--fix" => options.mode = ScanMode::Fix,
        "--baseline-prune" => options.mode = ScanMode::BaselinePrune,
        "--explain" => {
            options.mode =
                ScanMode::Explain(value_of("--explain").ok_or("--explain requires a rule id")?)
        }
        "--policy" => options.mode = ScanMode::Policy,
        "--detbench" => options.mode = ScanMode::Detbench,
        "--mcp" => options.mode = ScanMode::Mcp,
        "--stdin-path" => options.mode = ScanMode::StdinPath,
        "--verify" => options.mode = ScanMode::Verify,
        "--check-receipt" => options.mode = ScanMode::CheckReceipt,
        "--mutate" => {
            options.mode = if mutation_plan {
                ScanMode::MutationPlan
            } else {
                ScanMode::Mutate
            }
        }
        "--install" => options.mode = ScanMode::Install,
        "--install-hooks" => options.mode = ScanMode::InstallHooks,
        "--install-rules" => options.mode = ScanMode::InstallRules,
        "--uninstall" => options.mode = ScanMode::Uninstall,
        "--uninstall-hooks" => options.mode = ScanMode::UninstallHooks,
        "--uninstall-rules" => options.mode = ScanMode::UninstallRules,
        "--doctor" => options.mode = ScanMode::Doctor,
        // Layer modes keep their boolean layer flag; the scan scope still selects Staged/Diff input.
        _ => apply_scope(&mut options, &diff_ref),
    }
    options.paths = semantics.positionals.clone();
    options.explicit_paths = !options.paths.is_empty();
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
    if matches!(options.mode, ScanMode::Mutate | ScanMode::MutationPlan) {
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
    if matches!(options.mode, ScanMode::Verify) && options.verify_cmd.is_none() {
        return Err("--verify requires --cmd".into());
    }
    if matches!(options.mode, ScanMode::BaselineWrite)
        && options.explicit_paths
        && !options.baseline_merge
    {
        return Err(match options.language {
            Language::En => {
                "slop-gate: scoped --baseline-write with explicit paths requires --merge".into()
            }
            Language::Ru => "slop-gate: --baseline-write с явными путями требует --merge".into(),
        });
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
            // Fall back silently only for a verified non-repo git ran in: no .git marker in any ancestor.
            // A missing git binary proves nothing either way, and a repo whose git failed must not scan unscoped.
            if failure.is_some() {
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
            }
            let reason = match failure {
                Some(out) => format!("git rev-parse exited with code {:?}", out.code),
                None => "git binary not found".to_owned(),
            };
            Err(io::Error::other(format!("root discovery failed: {reason}")))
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
    mut coverage: Option<&mut ScanCoverage>,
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
            } else if let Some(coverage) = coverage.as_deref_mut() {
                coverage.note_skipped("nonCode");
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
    collect_with_policy(root, paths, false, None)
}

fn collect_with_policy(
    root: &Path,
    paths: &[String],
    strict: bool,
    mut coverage: Option<&mut ScanCoverage>,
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
        } else if let Some(coverage) = coverage.as_deref_mut() {
            coverage.note_skipped("nonCode");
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
            if dirs.iter().any(|dir| file.starts_with(dir)) {
                if !is_code_path(rel, true) {
                    if let Some(coverage) = coverage.as_deref_mut() {
                        coverage.note_skipped("nonCode");
                    }
                    continue;
                }
                match fs::symlink_metadata(&file) {
                    Ok(_) => {
                        add_file(&mut files, file)?;
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        if let Some(coverage) = coverage.as_deref_mut() {
                            coverage.note_skipped("deleted");
                        }
                    }
                    Err(error) => return Err(format!("{}: {error}", file.display())),
                }
            }
        }
        for dir in dirs.iter().filter(|dir| !dir.starts_with(root)) {
            if !collect_external_git(root, dir, &mut files) {
                walk(root, dir, &mut files, &mut walked, coverage.as_deref_mut())?;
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
                walk(root, dir, &mut files, &mut walked, coverage.as_deref_mut())?;
            }
        }
    }
    let mut files: Vec<_> = files.into_iter().collect();
    files.sort_by(|a, b| slop_core::cmp_js_strings(&a.to_string_lossy(), &b.to_string_lossy()));
    if files.len() > MAX_SCAN_FILES {
        if let Some(coverage) = coverage {
            for _ in MAX_SCAN_FILES..files.len() {
                coverage.note_skipped("scanLimit");
            }
        }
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
                "slop-gate: skipped binary file (NUL byte in first 8192 chars)",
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
    if options.report_unused_ignores {
        return unused_ignores::scan(&root, options, &config);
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
        let mut coverage = l1_coverage(config, true);
        let scanned = diff_scan::scan_diff_input(&root, input, config, Some(&mut coverage));
        if scanned.is_ok() {
            set_current_coverage(coverage);
        }
        return scanned;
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

fn is_test_coverage_file(rel: &str, text: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    if lower.ends_with("conftest.py") || lower.ends_with("__init__.py") {
        return false;
    }
    if lower.ends_with(".py") {
        if lower
            .split('/')
            .next_back()
            .is_some_and(|name| name.starts_with("test_") || name.ends_with("_test.py"))
        {
            return true;
        }
        let in_test_dir = lower.starts_with("test/")
            || lower.starts_with("tests/")
            || lower.contains("/test/")
            || lower.contains("/tests/")
            || lower.contains("/__tests__/")
            || lower.contains("/spec/");
        return in_test_dir
            && (text.contains("def test_")
                || text.contains("class Test")
                || text.contains("import pytest")
                || text.contains("from pytest")
                || text.contains("import unittest"));
    }
    if !lower.ends_with(".js")
        && !lower.ends_with(".jsx")
        && !lower.ends_with(".ts")
        && !lower.ends_with(".tsx")
        && !lower.ends_with(".mjs")
        && !lower.ends_with(".cjs")
        && !lower.ends_with(".mts")
        && !lower.ends_with(".cts")
    {
        return false;
    }
    lower.starts_with("test/")
        || lower.starts_with("tests/")
        || lower.contains("/test/")
        || lower.contains("/tests/")
        || lower.contains("/__tests__/")
        || lower.contains("/spec/")
        || lower.contains(".test.")
        || lower.contains(".spec.")
        || lower.split('/').next_back().is_some_and(|name| {
            name.starts_with("test-") || name.ends_with("-test.ts") || name.ends_with("_test.ts")
        })
}

fn extracted_test_blocks(text: &str) -> usize {
    let mut count = 0usize;
    for needle in ["test(", "it("] {
        count += text.match_indices(needle).count();
    }
    count
}

fn note_test_coverage(coverage: &mut ScanCoverage, inputs: &[(String, String, bool)]) {
    let mut unextracted = Vec::new();
    for (rel, text, generated) in inputs {
        if *generated || !is_test_coverage_file(rel, text) {
            continue;
        }
        coverage.test_files += 1;
        let extracted = extracted_test_blocks(text);
        coverage.extracted_blocks += extracted;
        if extracted == 0 {
            coverage.unextracted_files += 1;
            unextracted.push(rel.clone());
        }
    }
    if !unextracted.is_empty() {
        let n = unextracted.len();
        let sample = unextracted
            .iter()
            .take(5)
            .cloned()
            .collect::<Vec<_>>()
            .join(", ");
        slop_core::warn::emit_warning(
            "test-unextracted",
            &format!(
                "slop-gate: test-layer extraction found 0 test blocks in {n} runner-collected test file(s) ({sample}) — coverage degrades by file naming, content censorship cannot hide it"
            ),
            Some(n.to_string()),
        );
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
    let mut coverage = l1_coverage(config, false);
    let mut test_inputs = Vec::new();
    for path in collect_with_policy(&root, &options.paths, strict, Some(&mut coverage))? {
        let rel = relative(&root, &path);
        if config.excluded(&rel) {
            coverage.note_skipped("excluded");
            continue;
        }
        let (text, size, skipped_oversize) =
            read_scannable_snapshot(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        if skipped_oversize {
            oversize += 1;
            coverage.note_skipped("oversize");
        } else if text.is_none() {
            nul_binary += 1;
            coverage.note_skipped("binary");
        }
        total = total.checked_add(size).ok_or("scan size overflow")?;
        if total > MAX_SCAN_BYTES {
            return Err(errors::tagged(
                errors::SCAN_SCOPE_EXCEEDED,
                "scan scope exceeds 256 MiB",
            ));
        }
        let Some(text) = text else {
            continue;
        };
        let profile = profile_for(&rel).expect("collected only supported files");
        let normalized = text.replace("\r\n", "\n");
        let lines: Vec<_> = normalized.split('\n').collect();
        let generated = is_generated_file(&rel, &text, &gen)?;
        if generated {
            coverage.note_skipped("generatedExempt");
        } else {
            coverage.note_scanned();
        }
        test_inputs.push((rel.clone(), text.clone(), generated));
        let found = if generated {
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
            &format!(
                "slop-gate: skipped {nul_binary} binary file(s) (NUL byte in first 8192 chars)"
            ),
            None,
        );
    }
    note_test_coverage(&mut coverage, &test_inputs);
    set_current_coverage(coverage);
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

fn collect_ui_route_sources(
    root: &Path,
    path: &Path,
    config: &config::Config,
    out: &mut BTreeSet<PathBuf>,
) {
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
                    collect_ui_route_sources(root, &path, config, out);
                }
            } else if slop_ui::routes::is_route_source_file(&rel) && !config.excluded(&rel) {
                out.insert(path);
            }
        }
    } else if path.exists() && slop_ui::routes::is_route_source_file(&rel) {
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
    let mut route_files = BTreeSet::new();
    collect_ui_route_sources(root, root, config, &mut route_files);
    let route_inputs: Vec<_> = route_files
        .iter()
        .map(|path| {
            let rel = relative(root, path);
            let text = if slop_ui::routes::is_route_declaration_file(&rel) {
                read_layer_scannable(path, &rel)
            } else {
                None
            };
            (rel, text)
        })
        .collect();
    let route_scan = slop_ui::routes::build_ui_route_index(
        route_inputs
            .iter()
            .map(|(rel, text)| (rel.as_str(), text.as_deref())),
    );
    let route_index = route_scan.reliable.then_some(route_scan.index);
    let mut findings = slop_ui::checks::token_problem_findings(&project);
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
        findings.extend(slop_ui::checks::check_ui_file_with_options(
            &rel,
            &text,
            slop_ui::checks::UiScanOptions {
                project: Some(&project),
                route_index: route_index.as_ref(),
            },
        ));
    }
    if let Some(snapshot_path) = &options.ui_kept {
        let (before, after) = ui_snapshot::load_and_capture(root, snapshot_path, options, config)?;
        findings.extend(slop_ui::snapshot::compare(&before, &after)?);
    }
    if let Some(render_url) = &options.ui_render {
        let widths = [375, 1280];
        let render_options = slop_ui::render::RenderOptions {
            endpoint: options.ui_cdp.as_deref().unwrap_or("http://127.0.0.1:9222"),
            widths: &widths,
            timeout_ms: 15000,
            english: matches!(options.language, Language::En),
        };
        findings.extend(slop_ui::render::run_cdp_render_audit(
            render_url,
            &render_options,
        )?);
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
        let meta_kind = if options.commit_message {
            Some("commit")
        } else if options.pr_body {
            Some("pr")
        } else {
            None
        };
        if let Some(path) = &options.input {
            let data = fs::read(root.join(path)).map_err(|e| e.to_string())?;
            let text = String::from_utf8_lossy(&data);
            let mut findings = prose_text(
                path,
                &text,
                &prose_options,
                options.rhythm || config.prose_rhythm,
            )?;
            if let Some(kind) = meta_kind {
                findings.extend(slop_drift::meta::check_meta_artifact_text(
                    path,
                    &text,
                    Some(kind),
                ));
            }
            return Ok(Some(config.apply(findings)));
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
            let text = String::from_utf8_lossy(&bytes);
            let mut findings = prose_text(
                name,
                &text,
                &prose_options,
                options.rhythm || config.prose_rhythm,
            )?;
            if let Some(kind) = meta_kind {
                findings.extend(slop_drift::meta::check_meta_artifact_text(
                    name,
                    &text,
                    Some(kind),
                ));
            }
            return Ok(Some(config.apply(findings)));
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
    // Direct invocation has no Node fallback; delegation blocks loudly instead of a silent-pass 75.
    if args == ["--pre-tool-native"] {
        return ExitCode::from(pre_tool::run().unwrap_or_else(|| {
            eprintln!(
                "slop-gate: native pre-tool could not evaluate this payload; blocking because direct invocation has no Node fallback"
            );
            2
        }));
    }
    if args == ["--native-stop-protocol"] {
        println!("stop-ai-slop-stop-guard-v1");
        return ExitCode::SUCCESS;
    }
    if args == ["--stop-check-native"] {
        return ExitCode::from(stop_guard::run(default_language()).unwrap_or_else(|| {
            eprintln!(
                "slop-gate: native stop guard could not evaluate this payload; blocking because direct invocation has no Node fallback"
            );
            2
        }));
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
            println!(
                "{}+rules.{}",
                env!("CARGO_PKG_VERSION"),
                slop_format::RULES_VERSION
            );
            return ExitCode::SUCCESS;
        }
        ScanMode::Help => {
            println!("{}", help::render(opts.language));
            return ExitCode::SUCCESS;
        }
        ScanMode::Mcp => return ExitCode::from(mcp_server::run(opts.language)),
        ScanMode::StdinPath => {
            return ExitCode::from(stdin_path::run(opts.language, opts.fix_suggestions))
        }
        ScanMode::BaselineWrite => return ExitCode::from(baseline_edit::run(&opts, false)),
        ScanMode::BaselinePrune => return ExitCode::from(baseline_edit::run(&opts, true)),
        ScanMode::Fix => return ExitCode::from(fix::run(&opts)),
        ScanMode::Detbench => return ExitCode::from(detbench::run()),
        ScanMode::Verify => return ExitCode::from(verify::run(&opts)),
        ScanMode::Mutate | ScanMode::MutationPlan => return ExitCode::from(mutation::run(&opts)),
        ScanMode::Install => {
            return ExitCode::from(install::install(&install::InstallOptions {
                strict: opts.strict,
                allow_local_paths: opts.allow_local_paths,
                hook_failure: opts.hook_failure.clone(),
                epistemic: opts.epistemic,
            }))
        }
        ScanMode::InstallHooks => {
            return ExitCode::from(install::install_agent_hooks(&install::InstallOptions {
                strict: opts.strict,
                allow_local_paths: opts.allow_local_paths,
                hook_failure: opts.hook_failure.clone(),
                epistemic: opts.epistemic,
            }))
        }
        ScanMode::Uninstall => return ExitCode::from(install::uninstall()),
        ScanMode::UninstallHooks => {
            return ExitCode::from(install::uninstall_agent_hooks(opts.epistemic))
        }
        ScanMode::InstallRules => return ExitCode::from(install::refuse_rules(true)),
        ScanMode::UninstallRules => return ExitCode::from(install::refuse_rules(false)),
        ScanMode::Doctor => return ExitCode::from(doctor::run()),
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
            // Node harness.mjs infra errors are stderr-only; cli.mjs scan/staged/diff own the stdout object.
            let harness_family = opts.integrity
                || opts.harness
                || opts.arch
                || opts.drift
                || opts.prose
                || opts.ui
                || opts.clones
                || opts.report_unused_ignores
                || matches!(
                    opts.mode,
                    ScanMode::CheckReceipt | ScanMode::Verify | ScanMode::Mutate
                );
            let format = if harness_family { "text" } else { &opts.format };
            errors::emit_error(&message, format);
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
    // Scan-degradation warnings reach stderr neutralized here rather than verbatim at emit time;
    // repo-controlled message text must never hit the terminal raw.
    for warning in slop_core::warn::scan_warnings() {
        eprintln!(
            "{}",
            slop_format::sanitize_untrusted_fragment(&warning.message, 200)
        );
    }
    let coverage = current_coverage();
    let coverage_ref = coverage.as_ref();
    if opts.format == "text"
        && opts.annotations
        && (!findings.is_empty()
            || coverage_ref.is_some()
            || !slop_core::warn::scan_warnings().is_empty())
    {
        println!(
            "{}",
            annotations_to_text_with_coverage(&findings, opts.language, coverage_ref)
        );
    }
    let output = match opts.format.as_str() {
        "json" => to_rdjson_with_coverage(&findings, coverage_ref, opts.language),
        "sarif" => pretty_json(&to_sarif_with_coverage(&findings, coverage_ref, opts.language)),
        "agent" => to_agent_with_coverage(
            &findings,
            AgentOptions {
                strict: opts.strict,
                terse: opts.terse,
                language: opts.language,
                ..Default::default()
            },
            coverage_ref,
        ),
        _ => findings_to_text_with_coverage(&findings, opts.strict, opts.language, coverage_ref),
    };
    println!("{output}");
    if opts.fix_suggestions {
        if let Ok(root) = root_dir() {
            fix::print_fix_suggestions(&root, &findings, &opts.format);
        }
    }
    ExitCode::from(u8::from(fails_gate(&findings, opts.strict)))
}
