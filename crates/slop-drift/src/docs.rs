//! Documentation reference checks matching the Node drift scanner.
use regress::Regex;
use serde_json::Value;
use slop_core::{baseline::js_trim, diskio::read_scannable, Finding, Severity};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::OnceLock,
};

macro_rules! pattern {
    ($name:ident, $source:literal $(, $flags:literal)?) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| Regex::with_flags($source, concat!($($flags)?)).unwrap())
        }
    };
}
pattern!(fence, r"^\s*```");
pattern!(heading, r"^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$");
pattern!(inline, r"`([^`\n]+)`");
pattern!(link, r"\[([^\]]+)\]\(([^)\s]+)\)");
pattern!(slug_link, r"\[([^\]]+)\]\([^)]*\)");
pattern!(slug_invalid, r"[^\p{L}\p{N}\s-]", "u");
pattern!(spaces, r"\s+");
pattern!(
    cli,
    r"(?:^|\s)(?:npx\s+)?(?:stop-ai-slop|node\s+skill/scripts/scan\.mjs)\s+--[a-z0-9-]+"
);
pattern!(shell_lang, r"^(?:bash|sh|shell|console|zsh)?$", "i");
pattern!(prompt, r"^\s*[$>]\s+");
pattern!(placeholder, r"<|\.\.\.|YOUR_");
pattern!(fence_lang, r"^\s*```([A-Za-z]*)");
pattern!(flag, r"(?:^|\s)(--[a-z][a-z0-9-]*)(?==|\s|$)");
pattern!(npm, r"\bnpm\s+run\s+([A-Za-z0-9:_-]+)");
pattern!(invalid_path, r"[*?{}<>\[\]$~]|\.\.\.|://");
pattern!(path_suffix, r":\d+(?::\d+)?$");
pattern!(
    extension,
    r"\.(?:m?js|c?js|m?ts|c?ts|tsx|jsx|json|ya?ml|md|py|go|rs|kt|kts|java|sh|toml|html|css|txt|sql)$",
    "i"
);
pattern!(symbol, r"^[A-Za-z_$][A-Za-z0-9_$-]*$");
pattern!(fn_call, r"^([A-Za-z_$][A-Za-z0-9_$]*)\(\)$");

struct Match {
    start: usize,
    end: usize,
    groups: Vec<String>,
}
fn matches(re: &Regex, text: &str, unicode: bool) -> Vec<Match> {
    let units: Vec<u16> = text.encode_utf16().collect();
    let collect = |m: regress::Match| Match {
        start: m.range.start,
        end: m.range.end,
        groups: m
            .captures
            .iter()
            .map(|r| {
                r.clone()
                    .map(|r| String::from_utf16_lossy(&units[r]))
                    .unwrap_or_default()
            })
            .collect(),
    };
    if unicode {
        re.find_from_utf16(&units, 0).map(collect).collect()
    } else {
        re.find_from_ucs2(&units, 0).map(collect).collect()
    }
}
fn test(re: &Regex, text: &str) -> bool {
    !matches(re, text, false).is_empty()
}
fn replace(re: &Regex, text: &str, unicode: bool, f: impl Fn(&Match) -> String) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut out = String::new();
    let mut start = 0;
    for m in matches(re, text, unicode) {
        out.push_str(&String::from_utf16_lossy(&units[start..m.start]));
        out.push_str(&f(&m));
        start = m.end;
    }
    out.push_str(&String::from_utf16_lossy(&units[start..]));
    out
}
fn slug(title: &str) -> String {
    let lower = title.to_lowercase();
    let unquoted = replace(inline(), &lower, false, |m| m.groups[0].clone());
    let unlinked = replace(slug_link(), &unquoted, false, |m| m.groups[0].clone());
    let clean = replace(slug_invalid(), &unlinked, true, |_| String::new());
    replace(spaces(), js_trim(&clean), false, |_| "-".into())
}
fn read(path: &Path) -> Option<String> {
    read_scannable(path).ok().flatten()
}
fn anchors(path: &Path, cache: &mut HashMap<PathBuf, HashSet<String>>) -> HashSet<String> {
    if let Some(cached) = cache.get(path) {
        return cached.clone();
    }
    let mut result = HashSet::new();
    let mut counts = HashMap::new();
    let mut in_fence = false;
    if let Some(text) = read(path) {
        let text = text.replace("\r\n", "\n");
        for raw in text.split('\n') {
            if test(fence(), raw) {
                in_fence = !in_fence;
                continue;
            }
            if in_fence {
                continue;
            }
            if let Some(h) = matches(heading(), raw, false).first() {
                let base = slug(&h.groups[0]);
                if base.is_empty() {
                    continue;
                }
                let n = counts.entry(base.clone()).or_insert(0);
                result.insert(if *n == 0 {
                    base.clone()
                } else {
                    format!("{base}-{n}")
                });
                *n += 1;
            }
        }
    }
    cache.insert(path.to_owned(), result.clone());
    result
}
fn percent_decode(s: &str) -> Result<String, String> {
    let bytes = s.as_bytes();
    let mut result = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes
                .get(i + 1..i + 3)
                .filter(|b| b.iter().all(u8::is_ascii_hexdigit))
                .and_then(|b| std::str::from_utf8(b).ok())
                .and_then(|s| u8::from_str_radix(s, 16).ok())
                .ok_or("URI malformed")?;
            result.push(hex);
            i += 3;
        } else {
            result.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(result).map_err(|_| "URI malformed".into())
}
fn finding(rel: &str, line: usize, token: &str, reason: String, hint: String) -> Finding {
    let mut f = Finding::new(
        rel,
        "drift/broken-doc-ref",
        Severity::Warning,
        line,
        vec![token.into()],
    );
    f.reason = Some(reason);
    f.fix_hint = Some(hint);
    f
}
fn scripts(root: &Path) -> Option<HashSet<String>> {
    let v: Value = serde_json::from_slice(&fs::read(root.join("package.json")).ok()?).ok()?;
    match v.get("scripts")? {
        Value::Object(map) => Some(map.keys().cloned().collect()),
        Value::Array(items) => Some(
            (0..items.len())
                .map(|n| n.to_string())
                .chain(["length".into()])
                .collect(),
        ),
        _ => None,
    }
}
fn doc_targets(root: &Path) -> Vec<(PathBuf, String)> {
    let mut out = Vec::new();
    for rel in ["AGENTS.md", "CLAUDE.md", "SKILL.md", "skill/SKILL.md"] {
        let abs = root.join(rel);
        if abs.is_file() {
            out.push((abs, rel.into()));
        }
    }
    if let Ok(entries) = fs::read_dir(root.join("docs")) {
        let mut names: Vec<_> = entries
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|name| name.ends_with(".md"))
            .collect();
        names.sort_by(|a, b| slop_core::cmp_js_strings(a, b));
        out.extend(
            names
                .into_iter()
                .map(|name| (root.join("docs").join(&name), format!("docs/{name}"))),
        );
    }
    out
}
fn has_symbol(body: &str, name: &str) -> bool {
    let escaped = name.replace('$', "\\$");
    let re = Regex::new(&format!(r"\b{escaped}\b")).expect("valid symbol");
    test(&re, body)
}
fn ext_kind(path: &str) -> Option<&'static str> {
    let lower = path.to_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or("");
    match ext {
        "js" | "mjs" | "cjs" | "ts" | "mts" | "cts" | "tsx" | "jsx" => Some("js"),
        "py" => Some("py"),
        "rs" => Some("rs"),
        "go" => Some("go"),
        _ => None,
    }
}
pattern!(
    js_fn,
    r"(?:^|[^\w$])(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)"
);
pattern!(
    js_class,
    r"(?:^|[^\w$])(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)"
);
pattern!(
    js_var,
    r"(?:^|[^\w$])(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)"
);
pattern!(js_type, "(?:^|\\n)\\s*(?:export\\s+)?(?:declare\\s+)?(?:interface|type|enum|namespace)\\s+([A-Za-z_$][\\w$]*)");
pattern!(js_exports, r"\bexports\.([A-Za-z_$][\w$]*)\s*=");
pattern!(js_export_list, r"\bexport\s*\{([^}]*)\}");
pattern!(js_export_default, r"\bexport\s+default\s*\{([\s\S]*?)\}");
pattern!(js_obj_key, r"([A-Za-z_$][\w$]*)\s*[,:=}]");
pattern!(js_as_alias, r"\bas\s+([A-Za-z_$][\w$]*)\s*$");
pattern!(js_plain, r"^([A-Za-z_$][\w$]*)\s*$");
pattern!(py_def, r"^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)", "m");
pattern!(py_class, r"^\s*class\s+([A-Za-z_]\w*)", "m");
pattern!(py_assign, r"^([A-Za-z_]\w*)\s*=(?!=)", "m");
pattern!(rs_fn, r"\bfn\s+([A-Za-z_]\w*)");
pattern!(
    rs_type,
    r"\b(?:struct|enum|trait|union|type|mod)\s+([A-Za-z_]\w*)"
);
pattern!(rs_const, r"\b(?:const|static)\s+([A-Za-z_]\w*)");
pattern!(rs_macro, r"\bmacro_rules!\s*([A-Za-z_]\w*)");
pattern!(go_func, r"^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)", "m");
pattern!(go_type, r"^\s*type\s+([A-Za-z_]\w*)", "m");
fn add_group(set: &mut HashSet<String>, re: &Regex, body: &str) {
    for m in matches(re, body, false) {
        if let Some(name) = m.groups.first() {
            if !name.is_empty() {
                set.insert(name.clone());
            }
        }
    }
}
fn defined_symbols(body: &str, kind: &str) -> HashSet<String> {
    let mut names = HashSet::new();
    match kind {
        "js" => {
            add_group(&mut names, js_fn(), body);
            add_group(&mut names, js_class(), body);
            add_group(&mut names, js_var(), body);
            add_group(&mut names, js_type(), body);
            add_group(&mut names, js_exports(), body);
            for m in matches(js_export_list(), body, false) {
                for part in m.groups[0].split(',') {
                    let piece = js_trim(part);
                    if piece.is_empty() {
                        continue;
                    }
                    if let Some(alias) = matches(js_as_alias(), piece, false).first() {
                        names.insert(alias.groups[0].clone());
                    } else if let Some(plain) = matches(js_plain(), piece, false).first() {
                        names.insert(plain.groups[0].clone());
                    }
                }
            }
            for m in matches(js_export_default(), body, false) {
                for key in matches(js_obj_key(), &m.groups[0], false) {
                    names.insert(key.groups[0].clone());
                }
            }
        }
        "py" => {
            add_group(&mut names, py_def(), body);
            add_group(&mut names, py_class(), body);
            add_group(&mut names, py_assign(), body);
        }
        "rs" => {
            add_group(&mut names, rs_fn(), body);
            add_group(&mut names, rs_type(), body);
            add_group(&mut names, rs_const(), body);
            add_group(&mut names, rs_macro(), body);
        }
        "go" => {
            add_group(&mut names, go_func(), body);
            add_group(&mut names, go_type(), body);
        }
        _ => {}
    }
    names
}
fn check_command(
    out: &mut Vec<Finding>,
    rel: &str,
    line_no: usize,
    token: &str,
    scripts: &Option<HashSet<String>>,
    known_flags: Option<&HashSet<String>>,
) {
    if let Some(known) = known_flags.filter(|_| test(cli(), token)) {
        for flag_match in matches(flag(), token, false) {
            let f = &flag_match.groups[0];
            if !known.contains(f) {
                out.push(finding(
                    rel,
                    line_no,
                    token,
                    format!("documented CLI flag \"{f}\" is not recognized by CLI"),
                    format!("update or remove stale CLI flag \"{f}\" in {rel}"),
                ));
            }
        }
    }
    if let (Some(scripts), Some(run)) = (scripts, matches(npm(), token, false).first()) {
        let name = &run.groups[0];
        if !scripts.contains(name) {
            out.push(finding(
                rel,
                line_no,
                token,
                format!("script \"npm run {name}\" does not exist in package.json"),
                format!("update or remove \"npm run {name}\" in {rel}"),
            ));
        }
    }
}

fn check_fence_line(
    out: &mut Vec<Finding>,
    rel: &str,
    line_no: usize,
    raw: &str,
    scripts: &Option<HashSet<String>>,
    known_flags: Option<&HashSet<String>>,
) {
    let stripped = replace(prompt(), raw, false, |_| String::new());
    let line = js_trim(&stripped);
    if line.is_empty() || line.starts_with('#') || test(placeholder(), line) {
        return;
    }
    check_command(out, rel, line_no, line, scripts, known_flags);
}

/// `known_flags=None` disables CLI flag checking just as in the Node API.
pub fn check_doc_refs(
    root: &Path,
    changed: Option<&HashSet<String>>,
    known_flags: Option<&HashSet<String>>,
) -> Result<Vec<Finding>, String> {
    let docs = doc_targets(root);
    let dirs: HashSet<String> = fs::read_dir(root)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n != ".git" && n != "node_modules")
        .collect();
    let scripts = scripts(root);
    let mut anchor_cache = HashMap::new();
    let mut symbol_cache = HashMap::new();
    let mut defined_cache: HashMap<PathBuf, HashSet<String>> = HashMap::new();
    let mut out = Vec::new();
    for (abs, rel) in docs {
        if changed.is_some_and(|c| !c.contains(&rel)) {
            continue;
        }
        let Some(text) = read(&abs) else {
            continue;
        };
        let text = text.replace("\r\n", "\n");
        let mut in_fence = false;
        let mut fence_shell = false;
        for (i, raw) in text.split('\n').enumerate() {
            let fence_match = matches(fence_lang(), raw, false);
            if let Some(fm) = fence_match.first() {
                in_fence = !in_fence;
                fence_shell = in_fence && test(shell_lang(), &fm.groups[0]);
                continue;
            }
            if in_fence {
                if fence_shell && !raw.to_lowercase().contains("stop-ai-slop-ignore-line") {
                    check_fence_line(&mut out, &rel, i + 1, raw, &scripts, known_flags);
                }
                continue;
            }
            if raw.to_lowercase().contains("stop-ai-slop-ignore-line") {
                continue;
            }
            for m in matches(link(), raw, false) {
                let href = &m.groups[1];
                if href.starts_with("http://")
                    || href.starts_with("https://")
                    || href.starts_with("mailto:")
                {
                    continue;
                }
                let Some((target, anchor)) = href.split_once('#') else {
                    continue;
                };
                let anchor = percent_decode(anchor)?.to_lowercase();
                if anchor.is_empty() {
                    continue;
                }
                let target_abs = if target.is_empty() {
                    abs.clone()
                } else {
                    abs.parent().unwrap_or(root).join(target)
                };
                if !target_abs.exists() || !target_abs.to_string_lossy().ends_with(".md") {
                    continue;
                }
                if !anchors(&target_abs, &mut anchor_cache).contains(&anchor) {
                    let display = if target.is_empty() { &rel } else { target };
                    out.push(finding(
                        &rel,
                        i + 1,
                        href,
                        format!("markdown anchor \"#{anchor}\" not found in {display}"),
                        format!("update or remove broken heading anchor \"{href}\" in {rel}"),
                    ));
                }
            }
            let tokens: Vec<String> = matches(inline(), raw, false)
                .iter()
                .map(|m| js_trim(&m.groups[0]).to_string())
                .collect();
            for token in &tokens {
                let token = token.as_str();
                check_command(&mut out, &rel, i + 1, token, &scripts, known_flags);
                if token.is_empty() || token.contains(' ') {
                    continue;
                }
                if !token.contains('/')
                    || token.contains(' ')
                    || test(invalid_path(), token)
                    || token.starts_with('/')
                    || token.starts_with("./")
                    || token.starts_with("../")
                {
                    continue;
                }
                let (path, sym) = token
                    .split_once('#')
                    .map_or((token, None), |(p, s)| (p, Some(s)));
                let clean = replace(path_suffix(), path, false, |_| String::new());
                if !test(extension(), &clean)
                    || !dirs.contains(clean.split('/').next().unwrap_or(""))
                {
                    continue;
                }
                let target = root.join(&clean);
                if !target.exists() {
                    out.push(finding(
                        &rel,
                        i + 1,
                        &clean,
                        format!("referenced path \"{clean}\" does not exist"),
                        format!("update or remove stale path \"{clean}\" in {rel}"),
                    ));
                } else if let Some(sym) = sym.filter(|s| !s.is_empty() && test(symbol(), s)) {
                    if clean.ends_with(".md") {
                        if !anchors(&target, &mut anchor_cache).contains(&sym.to_lowercase()) {
                            out.push(finding(
                                &rel,
                                i + 1,
                                token,
                                format!("markdown anchor \"#{sym}\" not found in {clean}"),
                                format!("update or remove stale anchor \"{token}\" in {rel}"),
                            ));
                        }
                    } else {
                        let missing = match ext_kind(&clean) {
                            Some(kind) => {
                                let body = symbol_cache
                                    .entry(target.clone())
                                    .or_insert_with(|| read(&target).unwrap_or_default())
                                    .clone();
                                !defined_cache
                                    .entry(target.clone())
                                    .or_insert_with(|| defined_symbols(&body, kind))
                                    .contains(sym)
                            }
                            None => {
                                let body = symbol_cache
                                    .entry(target.clone())
                                    .or_insert_with(|| read(&target).unwrap_or_default());
                                !has_symbol(body, sym)
                            }
                        };
                        if missing {
                            out.push(finding(
                                &rel,
                                i + 1,
                                token,
                                format!("symbol \"{sym}\" not found in {clean}"),
                                format!("update spec reference \"{token}\" in {rel}"),
                            ));
                        }
                    }
                }
            }
            // Unambiguous symbol inference: exactly one existing source file on the line anchors bare `name()` tokens
            let mut source_targets: Vec<(String, PathBuf)> = Vec::new();
            for token in &tokens {
                if token.is_empty()
                    || token.contains(' ')
                    || !token.contains('/')
                    || test(invalid_path(), token)
                    || token.starts_with('/')
                    || token.starts_with("./")
                    || token.starts_with("../")
                {
                    continue;
                }
                let path = token.split_once('#').map_or(token.as_str(), |(p, _)| p);
                let clean = replace(path_suffix(), path, false, |_| String::new());
                if !test(extension(), &clean)
                    || !dirs.contains(clean.split('/').next().unwrap_or(""))
                {
                    continue;
                }
                let target_abs = root.join(&clean);
                if !target_abs.exists() || ext_kind(&clean).is_none() {
                    continue;
                }
                if !source_targets.iter().any(|(p, _)| *p == clean) {
                    source_targets.push((clean, target_abs));
                }
            }
            if source_targets.len() == 1 {
                let (clean, target_abs) = &source_targets[0];
                let body = symbol_cache
                    .entry(target_abs.clone())
                    .or_insert_with(|| read(target_abs).unwrap_or_default())
                    .clone();
                let mut seen = HashSet::new();
                for token in &tokens {
                    let call_matches = matches(fn_call(), token, false);
                    let Some(call) = call_matches.first() else {
                        continue;
                    };
                    let name = &call.groups[0];
                    if !seen.insert(name.clone()) {
                        continue;
                    }
                    if !has_symbol(&body, name) {
                        out.push(finding(
                            &rel,
                            i + 1,
                            token,
                            format!("referenced function \"{name}\" not found in {clean}"),
                            format!("update or remove stale reference \"{token}\" in {rel}"),
                        ));
                    }
                }
            }
        }
    }
    Ok(out)
}
