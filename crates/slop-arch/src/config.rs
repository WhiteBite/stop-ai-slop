//! Node-compatible tsconfig/jsconfig aliases and Go module discovery.
use crate::imports::capture;
use crate::resolve::{Alias, Context, TsScope};
use regress::Regex;
use serde_json::Value;
use slop_core::baseline::js_whitespace;
use std::{fs, path::Path, sync::OnceLock};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TsPaths {
    pub base_url: String,
    pub entries: Vec<Alias>,
}
fn strip_json_comments(text: &str) -> String {
    let mut out = String::new();
    let mut chars = text.chars().peekable();
    let mut in_string = false;
    let mut escaped = false;
    while let Some(ch) = chars.next() {
        if in_string {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
        } else if ch == '"' {
            out.push(ch);
            in_string = true;
        } else if ch == '/' && chars.peek() == Some(&'/') {
            chars.next();
            while chars.peek().is_some_and(|c| *c != '\n') {
                chars.next();
            }
        } else if ch == '/' && chars.peek() == Some(&'*') {
            chars.next();
            while let Some(c) = chars.next() {
                if c == '*' && chars.peek() == Some(&'/') {
                    chars.next();
                    break;
                }
            }
        } else {
            out.push(ch);
        }
    }
    let mut result = String::new();
    let mut chars = out.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == ',' {
            let mut lookahead = chars.clone();
            while lookahead.peek().is_some_and(|c| js_whitespace(*c)) {
                lookahead.next();
            }
            if lookahead.peek().is_some_and(|c| *c == '}' || *c == ']') {
                chars = lookahead;
                continue;
            }
        }
        result.push(ch);
    }
    result
}
/// Malformed first config deliberately prevents falling through to jsconfig.
pub fn parse_ts_paths(text: &str) -> TsPaths {
    let default = || TsPaths {
        base_url: ".".into(),
        entries: Vec::new(),
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&strip_json_comments(text)) else {
        return default();
    };
    let opts = &parsed["compilerOptions"];
    let base_url = opts
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or(".")
        .to_owned();
    let mut entries = Vec::new();
    let paths = opts.get("paths");
    let mut pairs: Vec<(String, &Value)> = match paths {
        Some(Value::Object(map)) => map.iter().map(|(k, v)| (k.clone(), v)).collect(),
        Some(Value::Array(array)) => array
            .iter()
            .enumerate()
            .map(|(i, v)| (i.to_string(), v))
            .collect(),
        _ => Vec::new(),
    };
    // Object.entries enumerates canonical array-index keys before other keys.
    pairs.sort_by_key(|(key, _)| {
        key.parse::<u32>()
            .ok()
            .filter(|n| *n < u32::MAX && n.to_string() == *key)
            .map(|n| (0, n))
            .unwrap_or((1, 0))
    });
    for (pattern, targets) in pairs {
        let Some(targets) = targets.as_array().filter(|a| !a.is_empty()) else {
            continue;
        };
        let star = pattern.find('*');
        let (prefix, suffix) = star.map_or((pattern.as_str(), ""), |i| {
            (&pattern[..i], &pattern[i + 1..])
        });
        entries.push(Alias {
            prefix: prefix.into(),
            suffix: suffix.into(),
            wildcard: star.is_some(),
            targets: targets
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect(),
        });
    }
    TsPaths { base_url, entries }
}
pub fn parse_go_module(text: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::with_flags(r"^module\s+(\S+)", "m").unwrap());
    capture(re, text).map(|c| c[0].clone())
}
fn rel_dirname(s: &str) -> String {
    let s = s.trim_end_matches('/');
    match s.rfind('/') {
        Some(0) => "/".into(),
        Some(i) => s[..i].into(),
        None => ".".into(),
    }
}
fn empty_paths() -> TsPaths {
    TsPaths {
        base_url: ".".into(),
        entries: Vec::new(),
    }
}
fn probe_config_dir(root: &Path, dir: &str) -> Option<TsPaths> {
    for name in ["tsconfig.json", "jsconfig.json"] {
        let file = if dir == "." {
            root.join(name)
        } else {
            root.join(dir).join(name)
        };
        if file.exists() {
            return Some(
                fs::read(file)
                    .ok()
                    .map(|bytes| parse_ts_paths(&String::from_utf8_lossy(&bytes)))
                    .unwrap_or_else(empty_paths),
            );
        }
    }
    None
}
// nearest tsconfig wins per file: probe each ancestor chain once, monorepo packages shadow the root config
fn discover_scopes(root: &Path, files: &[String]) -> Vec<TsScope> {
    let mut scopes = Vec::new();
    let mut probed = std::collections::HashSet::new();
    for rel in files {
        let mut dir = rel_dirname(rel);
        while probed.insert(dir.clone()) {
            if let Some(paths) = probe_config_dir(root, &dir) {
                scopes.push(TsScope {
                    dir: dir.clone(),
                    base_url: paths.base_url,
                    entries: paths.entries,
                });
            }
            if dir == "." {
                break;
            }
            dir = rel_dirname(&dir);
        }
    }
    scopes
}
pub fn build_context(root: &Path, files: &[String]) -> Context {
    let mut ctx = context_with_paths(
        root,
        files,
        probe_config_dir(root, ".").unwrap_or_else(empty_paths),
    );
    let scopes = discover_scopes(root, files);
    if !scopes.is_empty() {
        ctx.scopes = scopes;
    }
    ctx
}

fn context_with_paths(root: &Path, files: &[String], paths: TsPaths) -> Context {
    let go_module = fs::read(root.join("go.mod"))
        .ok()
        .and_then(|bytes| parse_go_module(&String::from_utf8_lossy(&bytes)));
    Context::new(
        &root.to_string_lossy().replace('\\', "/"),
        files,
        &paths.base_url,
        paths.entries,
        go_module,
    )
}

/// Reject JSON that Rust cannot decode rather than silently dropping aliases.
/// Node ignores malformed config files, but also accepts some JSON strings Rust cannot represent.
pub fn build_context_checked(root: &Path, files: &[String]) -> Result<Context, String> {
    let mut paths = empty_paths();
    for name in ["tsconfig.json", "jsconfig.json"] {
        let file = root.join(name);
        if file.exists() {
            let bytes = fs::read(&file).map_err(|e| format!("{}: {e}", file.display()))?;
            let text = String::from_utf8_lossy(&bytes);
            serde_json::from_str::<Value>(&strip_json_comments(&text)).map_err(|e| {
                format!(
                    "{}: malformed tsconfig/jsconfig JSON ({e}); fix or delete the file — it is only needed for path-alias resolution",
                    file.display()
                )
            })?;
            paths = parse_ts_paths(&text);
            break;
        }
    }
    let mut ctx = context_with_paths(root, files, paths);
    let scopes = discover_scopes(root, files);
    if !scopes.is_empty() {
        ctx.scopes = scopes;
    }
    Ok(ctx)
}
