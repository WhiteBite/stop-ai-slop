//! File-size and directory-width architecture checks on collected source records.
use crate::analysis::Record;
use regress::Regex;
use slop_core::{
    baseline::{js_trim, js_whitespace},
    classify::{LineClassifier, LineKind},
    cmp_js_strings,
    profiles::{by_name, profile_for, Profile},
    Finding, Severity,
};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

pub struct StructureOptions<'a> {
    pub max_file_lines: usize,
    pub max_dir_entries: usize,
    pub max_function_lines: usize,
    /// Root-relative normalized requested paths, using "." for the repository root.
    pub scope_prefixes: &'a [String],
    pub changed_files: Option<&'a HashSet<String>>,
}
fn dirname(s: &str) -> &str {
    s.rsplit_once('/')
        .map_or(".", |(dir, _)| if dir.is_empty() { "/" } else { dir })
}
fn basename(s: &str) -> &str {
    s.rsplit('/').next().unwrap_or(s)
}
pub fn count_sloc(text: &str, rel: &str) -> usize {
    let profile = profile_for(rel).unwrap_or_else(|| by_name("legacy").expect("legacy profile"));
    let mut classify = LineClassifier::new(profile);
    text.replace("\r\n", "\n")
        .split('\n')
        .filter(|line| classify.classify(line) == LineKind::Code && !js_trim(line).is_empty())
        .count()
}
macro_rules! local {
    ($name:ident, $source:literal $(, $flags:literal)?) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| {
                Regex::with_flags($source, concat!($($flags)?)).expect("invalid local regex")
            })
        }
    };
}
local!(
    py_function_start,
    r"^\s*(?:async\s+)?def\s+[A-Za-z_]\w*\s*\("
);
local!(js_function, r"\bfunction\s*(?:[A-Za-z_$][\w$]*\s*)?\(");
local!(js_arrow, r"=>\s*\{");
local!(
    method_tail,
    r"([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\s*\([^;]*\)\s*(?:(?::|->)\s*[^{};]+)?\{\s*$"
);
local!(go_function, r"\bfunc\s*(?:\(|[A-Za-z_])");
local!(rust_function, r"\bfn\s+[A-Za-z_]\w*\s*(?:<[^>]*>)?\s*\(");
local!(kotlin_function, r"\bfun\s+[A-Za-z_]\w*");
local!(swift_function, r"\bfunc\s+[A-Za-z_]\w*");
local!(scala_function, r"\bdef\s+[A-Za-z_]\w*");

fn strip_quoted(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut quote = None;
    let mut esc = false;
    for ch in line.chars() {
        if let Some(q) = quote {
            if esc {
                esc = false;
            } else if ch == '\\' {
                esc = true;
            } else if ch == q {
                quote = None;
                out.push(' ');
            }
            continue;
        }
        if matches!(ch, '"' | '\'' | '`') {
            quote = Some(ch);
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    out
}

// per-line stripping cannot see multi-line template literals; track quote state across lines
fn clean_js_code_lines(lines: &[&str], kinds: &[LineKind], profile: &Profile) -> Vec<String> {
    let has_line_comment = profile.prefixes.contains(&"//");
    let has_block_comment = profile.prefixes.contains(&"/*");
    let mut out = vec![String::new(); lines.len()];
    let mut state: Option<char> = None;
    let mut esc = false;
    for i in 0..lines.len() {
        if kinds[i] != LineKind::Code {
            continue;
        }
        let raw = lines[i];
        let chars: Vec<char> = raw.chars().collect();
        let mut buf = String::with_capacity(raw.len());
        let mut j = 0;
        while j < chars.len() {
            let ch = chars[j];
            if let Some(q) = state {
                buf.push(' ');
                if esc {
                    esc = false;
                } else if ch == '\\' {
                    esc = true;
                } else if ch == q {
                    state = None;
                }
                j += 1;
                continue;
            }
            if ch == '\'' || ch == '"' || ch == '`' {
                state = Some(ch);
                buf.push(' ');
                j += 1;
                continue;
            }
            if has_line_comment && ch == '/' && chars.get(j + 1) == Some(&'/') {
                break;
            }
            if has_block_comment && ch == '/' && chars.get(j + 1) == Some(&'*') {
                break;
            }
            buf.push(ch);
            j += 1;
        }
        if state == Some('\'') || state == Some('"') {
            state = None;
        }
        out[i] = buf;
    }
    out
}

fn cut_comment<'a>(code: &'a str, profile: &Profile) -> &'a str {
    let mut cut = code.len();
    if profile.prefixes.contains(&"/*") {
        if let Some(i) = code.find("/*") {
            cut = i;
        }
    }
    for marker in ["//", "#", "--"] {
        if !profile.prefixes.contains(&marker) {
            continue;
        }
        if let Some(i) = code.find(marker) {
            if i < cut {
                cut = i;
            }
        }
    }
    &code[..cut]
}

fn indent(s: &str) -> usize {
    s.chars()
        .take_while(|c| js_whitespace(*c))
        .map(char::len_utf16)
        .sum()
}

fn bracket_delta(text: &str) -> i64 {
    text.chars()
        .map(|ch| match ch {
            '(' | '[' | '{' => 1,
            ')' | ']' | '}' => -1,
            _ => 0,
        })
        .sum()
}

fn function_group(profile: &Profile) -> Option<&'static str> {
    match profile.name {
        "py" => Some("py"),
        "jsfamily" | "vue" | "php" => Some("js"),
        "golang" => Some("go"),
        "cfamily" => Some("cfamily"),
        _ => None,
    }
}

fn is_control_name(name: &str) -> bool {
    matches!(
        name,
        "if" | "for"
            | "while"
            | "switch"
            | "catch"
            | "return"
            | "else"
            | "do"
            | "try"
            | "finally"
            | "new"
            | "typeof"
            | "sizeof"
            | "delete"
            | "void"
            | "throw"
            | "case"
            | "default"
            | "break"
            | "continue"
            | "yield"
            | "await"
            | "match"
            | "loop"
            | "unsafe"
            | "impl"
            | "trait"
            | "struct"
            | "enum"
            | "class"
            | "interface"
            | "object"
            | "namespace"
            | "mod"
            | "use"
            | "let"
            | "const"
            | "var"
            | "val"
            | "fun"
            | "def"
            | "fn"
            | "func"
            | "function"
            | "import"
            | "export"
            | "from"
            | "as"
            | "in"
            | "of"
            | "is"
            | "when"
            | "go"
            | "defer"
            | "select"
            | "package"
            | "type"
            | "typealias"
            | "extension"
            | "protocol"
            | "where"
            | "some"
            | "any"
            | "nil"
            | "self"
            | "this"
            | "super"
            | "true"
            | "false"
            | "null"
            | "none"
            | "lambda"
            | "with"
            | "by"
            | "it"
            | "end"
            | "begin"
            | "then"
            | "elsif"
            | "unless"
            | "until"
            | "repeat"
            | "rescue"
            | "ensure"
            | "module"
            | "require"
            | "include"
            | "quote"
            | "unquote"
            | "macro_rules"
            | "asm"
            | "mut"
            | "ref"
            | "move"
            | "async"
            | "dyn"
            | "box"
            | "abstract"
            | "final"
            | "sealed"
            | "open"
            | "internal"
            | "private"
            | "protected"
            | "public"
            | "inline"
            | "extern"
            | "suspend"
            | "tailrec"
            | "infix"
            | "operator"
            | "data"
            | "annotation"
            | "companion"
            | "init"
            | "constructor"
            | "get"
            | "set"
            | "out"
            | "params"
            | "base"
            | "readonly"
            | "declare"
            | "keyof"
            | "override"
            | "virtual"
            | "friend"
            | "constexpr"
            | "explicit"
            | "static"
            | "union"
            | "crate"
            | "instanceof"
    )
}

fn brace_function_end(
    units: &[Vec<u16>],
    kinds: &[LineKind],
    start: usize,
    from: usize,
) -> Option<usize> {
    let mut paren = 0i64;
    let mut brace = 0i64;
    let mut opened = false;
    for i in start..units.len() {
        if kinds[i] != LineKind::Code {
            continue;
        }
        let line = &units[i];
        let c0 = if i == start { from } else { 0 };
        for &unit in line.iter().skip(c0) {
            match unit {
                0x28 | 0x5b => paren += 1,
                0x29 | 0x5d => paren -= 1,
                0x7b => {
                    if paren == 0 {
                        opened = true;
                        brace += 1;
                    }
                }
                0x7d => {
                    if paren == 0 && opened {
                        brace -= 1;
                        if brace == 0 {
                            return Some(i);
                        }
                    }
                }
                _ => {}
            }
        }
    }
    None
}

fn py_function_end(cleaned: &[String], kinds: &[LineKind], start: usize) -> usize {
    let def_indent = indent(&cleaned[start]);
    let mut depth = bracket_delta(&cleaned[start]);
    let mut end = start;
    for j in start + 1..cleaned.len() {
        if kinds[j] != LineKind::Code {
            continue;
        }
        let ind = indent(&cleaned[j]);
        if ind <= def_indent && depth == 0 {
            break;
        }
        depth += bracket_delta(&cleaned[j]);
        end = j;
    }
    end
}

fn count_code_sloc(kinds: &[LineKind], from: usize, to: usize) -> usize {
    kinds[from..=to]
        .iter()
        .filter(|k| **k == LineKind::Code)
        .count()
}

fn re_start(re: &Regex, units: &[u16]) -> Option<usize> {
    re.find_from_ucs2(units, 0).next().map(|m| m.range.start)
}

fn method_tail_match(re: &Regex, units: &[u16]) -> Option<(usize, String)> {
    let m = re.find_from_ucs2(units, 0).next()?;
    let name = m
        .captures
        .first()
        .and_then(|r| r.as_ref())
        .map(|r| String::from_utf16_lossy(&units[r.clone()]))
        .unwrap_or_default();
    Some((m.range.start, name))
}

fn find_long_functions(text: &str, rel: &str, max_function_lines: usize) -> Vec<(usize, usize)> {
    let profile = profile_for(rel).unwrap_or_else(|| by_name("legacy").expect("legacy profile"));
    let group = match function_group(profile) {
        Some(g) => g,
        None => return Vec::new(),
    };
    let normalized = text.replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    let mut classifier = LineClassifier::new(profile);
    let kinds: Vec<LineKind> = lines.iter().map(|l| classifier.classify(l)).collect();
    let cleaned: Vec<String> = if group == "js" {
        clean_js_code_lines(&lines, &kinds, profile)
    } else {
        lines
            .iter()
            .enumerate()
            .map(|(i, raw)| {
                if kinds[i] == LineKind::Code {
                    let stripped = strip_quoted(raw);
                    cut_comment(&stripped, profile).to_owned()
                } else {
                    String::new()
                }
            })
            .collect()
    };
    let units: Vec<Vec<u16>> = cleaned.iter().map(|l| l.encode_utf16().collect()).collect();
    let mut hits = Vec::new();
    for i in 0..lines.len() {
        if kinds[i] != LineKind::Code {
            continue;
        }
        let line_units = &units[i];
        let end = if group == "py" {
            if re_start(py_function_start(), line_units).is_none() {
                continue;
            }
            py_function_end(&cleaned, &kinds, i)
        } else {
            let mut start_idx = None;
            let res: &[&Regex] = match group {
                "js" => &[js_function(), js_arrow()],
                "go" => &[go_function()],
                _ => &[
                    rust_function(),
                    kotlin_function(),
                    swift_function(),
                    scala_function(),
                ],
            };
            for re in res {
                if let Some(idx) = re_start(re, line_units) {
                    start_idx = Some(idx);
                    break;
                }
            }
            if start_idx.is_none() && group != "go" {
                if let Some((idx, name)) = method_tail_match(method_tail(), line_units) {
                    if !is_control_name(&name.to_lowercase()) {
                        start_idx = Some(idx);
                    }
                }
            }
            let Some(from) = start_idx else { continue };
            match brace_function_end(&units, &kinds, i, from) {
                Some(e) => e,
                None => continue,
            }
        };
        let sloc = count_code_sloc(&kinds, i, end);
        if sloc > max_function_lines {
            hits.push((i + 1, sloc, end + 1));
        }
    }
    let orig = hits.clone();
    hits.retain(|a| !orig.iter().any(|b| b.0 < a.0 && b.2 >= a.2));
    hits.into_iter()
        .map(|(line, sloc, _)| (line, sloc))
        .collect()
}

fn bar(label: &str, value: usize, limit: usize) -> String {
    let max = limit.max(value).max(1) as f64;
    let scale = if max > 40.0 { 40.0 / max } else { 1.0 };
    let limit_col = ((limit as f64 * scale).round() as usize).clamp(1, 40);
    let filled = ((value as f64 * scale).round() as usize).max(1);
    let clipped = filled.min(40);
    let units: Vec<_> = label.encode_utf16().collect();
    let width = units.len().clamp(6, 28);
    let label = if units.len() > width {
        format!(
            "…{}",
            String::from_utf16_lossy(&units[units.len() - (width - 1)..])
        )
    } else {
        format!("{}{}", label, " ".repeat(width - units.len()))
    };
    let before = "█".repeat(clipped.min(limit_col));
    let after = "█".repeat(clipped.saturating_sub(limit_col));
    let pad = " ".repeat(limit_col.saturating_sub(clipped));
    let overflow = if filled > 40 { "⋯" } else { "" };
    let bar = if value > limit {
        format!("{before}│{after}{overflow}")
    } else {
        format!("{before}{pad}│")
    };
    format!("  {label} {bar} {value}/{limit}")
}
pub fn analyze_structure(records: &[Record<'_>], opts: &StructureOptions<'_>) -> Vec<Finding> {
    let mut findings = Vec::new();
    let mut long = Vec::new();
    for record in records {
        if opts.changed_files.is_some_and(|s| !s.contains(record.rel)) {
            continue;
        }
        let sloc = count_sloc(record.text, record.rel);
        if sloc > opts.max_file_lines {
            long.push((record.rel, sloc));
        }
    }
    long.sort_by_key(|entry| std::cmp::Reverse(entry.1));
    for (rel, sloc) in long {
        let mut f = Finding::new(rel, "arch/long-file", Severity::Warning, 1, vec![])
            .with_reason(format!("{sloc} SLOC (limit {})", opts.max_file_lines));
        f.fix_hint = Some(format!(
            "split {rel} ({sloc} SLOC) into cohesive modules under {} SLOC",
            opts.max_file_lines
        ));
        f.picture = Some(bar(basename(rel), sloc, opts.max_file_lines));
        findings.push(f);
    }
    let mut long_fns = Vec::new();
    for record in records {
        if opts.changed_files.is_some_and(|s| !s.contains(record.rel)) {
            continue;
        }
        for (line_no, sloc) in find_long_functions(record.text, record.rel, opts.max_function_lines)
        {
            long_fns.push((record.rel, line_no, sloc));
        }
    }
    long_fns.sort_by_key(|entry| std::cmp::Reverse(entry.2));
    for (rel, line_no, sloc) in long_fns {
        let label = format!("{}:{}", basename(rel), line_no);
        let mut f = Finding::new(
            rel,
            "arch/long-function",
            Severity::Warning,
            line_no,
            vec![],
        )
        .with_reason(format!(
            "{sloc} SLOC function (limit {})",
            opts.max_function_lines
        ));
        f.fix_hint = Some(format!(
            "split the function at {rel}:{line_no} ({sloc} SLOC) into smaller functions under {} SLOC",
            opts.max_function_lines
        ));
        f.picture = Some(bar(&label, sloc, opts.max_function_lines));
        findings.push(f);
    }
    let mut dirs: HashMap<&str, HashSet<&str>> = HashMap::new();
    let mut subs: HashMap<&str, HashSet<&str>> = HashMap::new();
    for record in records {
        let dir = dirname(record.rel);
        dirs.entry(dir).or_default().insert(basename(record.rel));
        let mut cur = dir;
        while cur != "." && !cur.is_empty() {
            let parent = dirname(cur);
            subs.entry(parent).or_default().insert(basename(cur));
            if parent == cur {
                break;
            }
            cur = parent;
        }
    }
    let changed_dirs: Option<HashSet<&str>> = opts
        .changed_files
        .map(|s| s.iter().map(|f| dirname(f)).collect());
    let mut all: Vec<_> = dirs
        .keys()
        .chain(subs.keys())
        .copied()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    all.sort_by(|a, b| cmp_js_strings(a, b));
    for dir in all {
        if !opts.scope_prefixes.iter().any(|p| {
            p == "."
                || dir == p
                || dir
                    .strip_prefix(p.as_str())
                    .is_some_and(|s| s.starts_with('/'))
        }) {
            continue;
        }
        if changed_dirs.as_ref().is_some_and(|s| !s.contains(dir)) {
            continue;
        }
        let files = dirs.get(dir).map_or(0, HashSet::len);
        let subdirs = subs.get(dir).map_or(0, HashSet::len);
        let total = files + subdirs;
        if total <= opts.max_dir_entries {
            continue;
        }
        let limit = opts.max_dir_entries;
        let mut f = Finding::new(dir, "arch/wide-directory", Severity::Warning, 1, vec![])
            .with_reason(format!(
                "{total} entries ({files} source files, {subdirs} subdirs; limit {limit})"
            ));
        f.fix_hint = Some(format!(
            "group related files in {dir} into domain subdirectories (<= {limit} entries)"
        ));
        f.picture = Some(bar(if dir == "." { "./" } else { dir }, total, limit));
        findings.push(f);
    }
    findings
}
