//! Node-compatible tsconfig/jsconfig aliases and Go module discovery.
use crate::imports::capture;
use crate::resolve::{Alias, Context};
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
pub fn build_context(root: &Path, files: &[String]) -> Context {
    let mut paths = TsPaths {
        base_url: ".".into(),
        entries: Vec::new(),
    };
    for name in ["tsconfig.json", "jsconfig.json"] {
        let file = root.join(name);
        if file.exists() {
            paths = fs::read(file)
                .ok()
                .map(|bytes| parse_ts_paths(&String::from_utf8_lossy(&bytes)))
                .unwrap_or(paths);
            break;
        }
    }
    context_with_paths(root, files, paths)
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
    for name in ["tsconfig.json", "jsconfig.json"] {
        let file = root.join(name);
        if file.exists() {
            let bytes = fs::read(&file).map_err(|e| format!("{}: {e}", file.display()))?;
            let text = String::from_utf8_lossy(&bytes);
            serde_json::from_str::<Value>(&strip_json_comments(&text)).map_err(|e| {
                format!(
                    "{}: unsupported or malformed configuration ({e}); use the Node CLI",
                    file.display()
                )
            })?;
            return Ok(context_with_paths(root, files, parse_ts_paths(&text)));
        }
    }
    Ok(context_with_paths(
        root,
        files,
        TsPaths {
            base_url: ".".into(),
            entries: Vec::new(),
        },
    ))
}
