//! Conservative mutation planning and isolated-workspace execution.
use crate::{
    baseline_edit::safe_root, collect_with_policy, config::Config, fix::no_symlinks, normalize,
    receipt::read_stable, relative, MutationScope, Options, ScanMode,
};
use regress::Regex;
use serde_json::{json, Value};
use slop_core::{baseline::js_trim, Finding, Severity};
use slop_format::{
    fails_gate, findings_to_text, sanitize_snippet, to_agent, to_rdjson, to_sarif, AgentOptions,
};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    process::Command,
};

struct Op {
    name: String,
    regex: Regex,
    replace: String,
}
struct Mutant {
    rel: String,
    line: usize,
    op: String,
    before: String,
    after: String,
    mutated_line: String,
    source_hash: String,
}
fn operators() -> Result<Vec<Op>, String> {
    let data: Vec<Value> =
        serde_json::from_str(include_str!("mutation_data.json")).map_err(|e| e.to_string())?;
    data.iter()
        .map(|v| {
            let field = |name: &str| {
                v.get(name)
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("invalid mutation data: {name}"))
            };
            Ok(Op {
                name: field("name")?.into(),
                regex: Regex::with_flags(field("pattern")?, field("flags")?)
                    .map_err(|e| e.to_string())?,
                replace: field("replace")?.into(),
            })
        })
        .collect()
}
fn eligible(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    if lower
        .split('/')
        .any(|p| ["test", "tests", "__tests__", "selftest"].contains(&p))
    {
        return false;
    }
    let base = lower.rsplit('/').next().unwrap_or("");
    let stem = base.rsplit_once('.').map(|(s, _)| s).unwrap_or("");
    if stem.ends_with(".test") || stem.ends_with(".spec") || stem.ends_with("_test") {
        return false;
    }
    let ext = base.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    [
        "js", "jsx", "ts", "tsx", "cjs", "cjsx", "cts", "ctsx", "mjs", "mjsx", "mts", "mtsx", "py",
    ]
    .contains(&ext)
}
fn skippable(line: &str, imports: &Regex) -> bool {
    let t = js_trim(line);
    t.is_empty()
        || ["//", "/*", "*", "#"].iter().any(|v| t.starts_with(v))
        || imports.find(t).is_some()
}
fn generate(
    rel: &str,
    text: &str,
    source_hash: &str,
    ops: &[Op],
    remaining: usize,
    selected: Option<&HashSet<usize>>,
) -> Vec<Mutant> {
    let py = rel.to_ascii_lowercase().ends_with(".py");
    let normalized = text.replace("\r\n", "\n");
    let mut result = Vec::new();
    let imports = Regex::new(r"^(?:import|export\s+\{|from\s+\S+\s+import)\b")
        .expect("static mutation regex");
    for (index, line) in normalized.split('\n').enumerate() {
        if selected.is_some_and(|numbers| !numbers.contains(&(index + 1)))
            || skippable(line, &imports)
        {
            continue;
        }
        for op in ops {
            if op.name.starts_with("py-") && !py
                || py
                    && ["strict-eq", "strict-neq", "and-to-or", "or-to-and"]
                        .contains(&op.name.as_str())
            {
                continue;
            }
            let Some(m) = op.regex.find(line) else {
                continue;
            };
            if !line.is_char_boundary(m.start()) || !line.is_char_boundary(m.end()) {
                continue;
            }
            let changed = format!("{}{}{}", &line[..m.start()], op.replace, &line[m.end()..]);
            if line == changed {
                continue;
            }
            result.push(Mutant {
                rel: rel.into(),
                line: index + 1,
                op: op.name.clone(),
                before: js_trim(line).into(),
                after: js_trim(&changed).into(),
                mutated_line: changed,
                source_hash: source_hash.to_owned(),
            });
            if result.len() == remaining {
                return result;
            }
        }
    }
    result
}
fn git_output(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let out = Command::new("git")
        .current_dir(root)
        .args(args)
        .output()
        .map_err(|e| format!("git: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "git failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(out.stdout)
}

fn diff_selection(
    root: &Path,
    scope: &MutationScope,
) -> Result<HashMap<String, Vec<crate::diff_scan::AddedLine>>, String> {
    if !git_output(root, &["ls-files", "--unmerged", "-z"])?.is_empty() {
        return Err("unmerged Git index is unsupported for mutation diff".into());
    }
    let resolved = match scope {
        MutationScope::Staged => None,
        MutationScope::Diff(reference) => {
            let spec = format!("{reference}^{{commit}}");
            let bytes = git_output(root, &["rev-parse", "--verify", "--end-of-options", &spec])?;
            let hash = std::str::from_utf8(&bytes)
                .map_err(|_| "git returned non-UTF-8 revision")?
                .trim();
            if ![40, 64].contains(&hash.len()) || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("invalid resolved revision".into());
            }
            Some(hash.to_owned())
        }
    };
    let mut args = vec![
        "-c",
        "core.quotepath=false",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "-U0",
        "--no-color",
    ];
    match &resolved {
        None => args.push("--cached"),
        Some(commit) => args.push(commit),
    }
    args.push("--");
    let bytes = git_output(root, &args)?;
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("mutation diff exceeds 16 MiB".into());
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| "mutation diff is not UTF-8")?;
    let mut result = HashMap::new();
    for (rel, lines) in crate::diff_scan::parse_diff(text) {
        if rel.contains('�')
            || Path::new(&rel)
                .components()
                .any(|c| !matches!(c, std::path::Component::Normal(_)))
        {
            return Err("unsafe path in mutation diff".into());
        }
        result.insert(rel, lines);
    }
    Ok(result)
}

fn plan(root: &Path, options: &Options, config: &Config) -> Result<Vec<Mutant>, String> {
    let selection = options
        .mutation_scope
        .as_ref()
        .map(|scope| diff_selection(root, scope))
        .transpose()?;
    let files = if let Some(selection) = &selection {
        let mut names: Vec<_> = selection.keys().cloned().collect();
        names.sort_by(|a, b| slop_core::cmp_js_strings(a, b));
        names.into_iter().map(|name| root.join(name)).collect()
    } else {
        for path in &options.paths {
            let path = normalize(&root.join(path));
            no_symlinks(root, &path)?;
        }
        collect_with_policy(root, &options.paths, true)?
    };
    let ops = operators()?;
    let max = options.max_mutants.unwrap_or(25);
    let mut result = Vec::new();
    for path in files {
        let rel = relative(root, &path);
        if config.excluded(&rel) || !eligible(&rel) {
            continue;
        }
        no_symlinks(root, &path)?;
        let bytes = read_stable(&path, &rel)?;
        if matches!(options.mutation_scope, Some(MutationScope::Staged)) {
            let spec = format!(":{rel}");
            let size = git_output(root, &["cat-file", "-s", &spec])?;
            let size = std::str::from_utf8(&size)
                .ok()
                .and_then(|s| s.trim().parse::<u64>().ok())
                .ok_or("invalid git object size")?;
            if size > 4 * 1024 * 1024 {
                return Err(format!("{rel}: staged file exceeds 4 MiB"));
            }
            if git_output(root, &["cat-file", "blob", &spec])? != bytes {
                return Err(format!("{rel}: working file differs from staged version"));
            }
        }
        let text =
            std::str::from_utf8(&bytes).map_err(|_| format!("{rel}: non-UTF-8 mutation source"))?;
        let normalized = text.replace("\r\n", "\n");
        if normalized.contains('\r')
            || text.contains("\r\n")
                && normalized.matches('\n').count() != text.matches("\r\n").count()
        {
            return Err(format!("{rel}: mixed line endings unsupported"));
        }
        let selected = if let Some(selection) = &selection {
            let current: Vec<_> = normalized.split('\n').collect();
            let mut numbers = HashSet::new();
            for added in &selection[&rel] {
                if added.number == 0
                    || current.get(added.number - 1).copied() != Some(added.text.as_str())
                {
                    return Err(format!("{rel}: working file differs from diff"));
                }
                numbers.insert(added.number);
            }
            Some(numbers)
        } else {
            None
        };
        let hash = slop_core::sha256::hex(&slop_core::sha256::digest(&bytes));
        result.extend(generate(
            &rel,
            text,
            &hash,
            &ops,
            max - result.len(),
            selected.as_ref(),
        ));
        if result.len() == max {
            break;
        }
    }
    Ok(result)
}
fn plan_output(items: &[Mutant], options: &Options) {
    if options.format == "json" {
        let out: Vec<_> = items.iter().map(|m| json!({"rel":m.rel,"lineNo":m.line,"op":m.op,"before":m.before,"after":m.after})).collect();
        println!("{}", serde_json::to_string_pretty(&out).unwrap());
    } else {
        for m in items {
            println!(
                "{}:{} {}: {} -> {}",
                sanitize_snippet(&m.rel, 180),
                m.line,
                m.op,
                sanitize_snippet(&m.before, 120),
                sanitize_snippet(&m.after, 120)
            );
        }
        println!("slop-gate: mutation plan: {} candidates", items.len());
    }
}
fn findings_output(findings: &[Finding], options: &Options) {
    let out = match options.format.as_str() {
        "json" => to_rdjson(findings),
        "sarif" => crate::pretty_json(&to_sarif(findings)),
        "agent" => to_agent(
            findings,
            AgentOptions {
                strict: options.strict,
                terse: options.terse,
                language: options.language,
                ..Default::default()
            },
        ),
        _ => findings_to_text(findings, options.strict, options.language),
    };
    println!("{out}");
}

#[cfg(unix)]
mod workspace {
    use super::*;
    use std::{
        env,
        os::unix::fs::DirBuilderExt,
        time::{SystemTime, UNIX_EPOCH},
    };
    const SKIP: &[&str] = &[
        ".git",
        "node_modules",
        ".stop-ai-slop",
        ".next",
        "dist",
        "build",
        "target",
        ".venv",
    ];
    const MAX_BYTES: u64 = 256 * 1024 * 1024;
    const MAX_FILES: usize = 10_000;
    struct Temp(PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn make_temp(root: &Path) -> Result<Temp, String> {
        let parent = fs::canonicalize(env::temp_dir()).map_err(|e| e.to_string())?;
        if parent.starts_with(root) {
            return Err("temporary directory must be outside workspace".into());
        }
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        for index in 0..128 {
            let path = parent.join(format!(
                "slop-mutation-{}-{stamp}-{index}",
                std::process::id()
            ));
            match fs::DirBuilder::new().mode(0o700).create(&path) {
                Ok(()) => return Ok(Temp(path)),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
                Err(e) => return Err(e.to_string()),
            }
        }
        Err("cannot allocate temporary directory".into())
    }
    fn copy_tree(
        src: &Path,
        dst: &Path,
        totals: &mut (usize, u64),
        depth: usize,
    ) -> Result<(), String> {
        if depth > 64 {
            return Err("workspace nesting exceeds mutation copy limit".into());
        }
        fs::create_dir(dst).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(src).map_err(|e| format!("{}: {e}", src.display()))? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name();
            let name = name.to_str().ok_or("non-UTF-8 workspace path")?;
            if SKIP.contains(&name) {
                continue;
            }
            totals.0 += 1;
            if totals.0 > MAX_FILES {
                return Err("workspace exceeds mutation copy limits".into());
            }
            let source = entry.path();
            let dest = dst.join(name);
            let meta = fs::symlink_metadata(&source).map_err(|e| e.to_string())?;
            if meta.file_type().is_symlink() {
                return Err(format!("symlink in workspace: {}", source.display()));
            }
            if meta.is_dir() {
                copy_tree(&source, &dest, totals, depth + 1)?;
            } else if meta.is_file() {
                totals.1 = totals
                    .1
                    .checked_add(meta.len())
                    .ok_or("workspace too large")?;
                if totals.0 > MAX_FILES || totals.1 > MAX_BYTES || meta.len() > 4 * 1024 * 1024 {
                    return Err("workspace exceeds mutation copy limits".into());
                }
                let bytes = read_stable(&source, name)?;
                if bytes.len() as u64 != meta.len() {
                    return Err(format!("file changed while copying: {}", source.display()));
                }
                fs::write(&dest, &bytes).map_err(|e| format!("{}: {e}", dest.display()))?;
                fs::set_permissions(&dest, meta.permissions()).map_err(|e| e.to_string())?;
            } else {
                return Err(format!("non-regular workspace entry: {}", source.display()));
            }
        }
        Ok(())
    }
    fn copy(src: &Path, dst: &Path) -> Result<(), String> {
        copy_tree(src, dst, &mut (0, 0), 0)
    }
    fn mutate_file(path: &Path, m: &Mutant) -> Result<(), String> {
        let bytes = fs::read(path).map_err(|e| e.to_string())?;
        let original =
            std::str::from_utf8(&bytes).map_err(|_| "copied mutation source is not UTF-8")?;
        let eol = if original.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let normalized = original.replace("\r\n", "\n");
        let mut lines: Vec<&str> = normalized.split('\n').collect();
        let line = lines
            .get_mut(m.line - 1)
            .ok_or("mutation line missing in copy")?;
        if js_trim(line) != m.before {
            return Err("mutation source changed during copy".into());
        }
        *line = &m.mutated_line;
        fs::write(path, lines.join(eol)).map_err(|e| e.to_string())
    }
    pub fn execute(
        root: &Path,
        options: &Options,
        items: &[Mutant],
        config: &Config,
    ) -> Result<u8, String> {
        let cmd = options
            .test_cmd
            .as_deref()
            .ok_or("--mutate requires --test-cmd")?;
        if js_trim(cmd).is_empty() || cmd.len() > 64 * 1024 {
            return Err("test command is empty or too long".into());
        }
        if items.is_empty() {
            return Err("no mutation candidates; test effectiveness not measured".into());
        }
        let temp = make_temp(root)?;
        let seed = temp.0.join("seed");
        copy(root, &seed)?;
        for m in items {
            let bytes = fs::read(seed.join(&m.rel)).map_err(|e| format!("{}: {e}", m.rel))?;
            if slop_core::sha256::hex(&slop_core::sha256::digest(&bytes)) != m.source_hash {
                return Err(format!(
                    "{}: mutation source changed while preparing workspace",
                    m.rel
                ));
            }
        }
        let baseline = temp.0.join("baseline");
        copy(&seed, &baseline)?;
        let timeout = options.mutation_timeout_ms.unwrap_or(30_000);
        let baseline_out = crate::verify::command(cmd, &baseline, timeout)
            .map_err(|e| format!("baseline: {e}"))?;
        if baseline_out.signaled {
            return Err("mutation baseline shell was terminated by a signal".into());
        }
        if baseline_out.code != 0 {
            return Err(format!(
                "mutation baseline test failed (exit {})",
                baseline_out.code
            ));
        }
        fs::remove_dir_all(&baseline).map_err(|e| e.to_string())?;
        let mut killed = 0;
        let mut findings = Vec::new();
        for (index, m) in items.iter().enumerate() {
            let dir = temp.0.join(format!("run-{index}"));
            copy(&seed, &dir)?;
            let path = dir.join(&m.rel);
            mutate_file(&path, m)?;
            let result = crate::verify::command(cmd, &dir, timeout)
                .map_err(|e| format!("{}:{} {}: {e}", m.rel, m.line, m.op))?;
            fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
            if result.signaled {
                return Err(format!(
                    "{}:{} {}: test shell was terminated by a signal",
                    m.rel, m.line, m.op
                ));
            }
            if result.code != 0 {
                killed += 1;
            } else {
                let mut finding = Finding::new(
                    &m.rel,
                    "verify/mutant-survived",
                    Severity::Warning,
                    m.line,
                    vec![m.before.clone()],
                );
                finding.reason = Some(format!(
                    "mutant survived ({}): \"{}\" -> \"{}\"",
                    m.op,
                    m.before.chars().take(45).collect::<String>(),
                    m.after.chars().take(45).collect::<String>()
                ));
                findings.push(finding);
            }
        }
        let findings = config.apply(findings);
        let survived = items.len() - killed;
        let score = ((killed * 100) as f64 / items.len() as f64).round() as usize;
        if options.format == "text" {
            println!(
                "slop-gate: mutate: killed {killed}/{} ({score}%), survived {survived}",
                items.len()
            );
        }
        findings_output(&findings, options);
        Ok(u8::from(fails_gate(&findings, options.strict)))
    }
}
fn execute(options: &Options) -> Result<u8, String> {
    let root = safe_root()?;
    let config = Config::load(&root)?;
    let items = plan(&root, options, &config)?;
    if matches!(options.mode, ScanMode::MutationPlan) {
        plan_output(&items, options);
        return Ok(0);
    }
    #[cfg(unix)]
    {
        workspace::execute(&root, options, &items, &config)
    }
    #[cfg(not(unix))]
    {
        let _ = items;
        Err("native --mutate is POSIX-only; use Node".into())
    }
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
