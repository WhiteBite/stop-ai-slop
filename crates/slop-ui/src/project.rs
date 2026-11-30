//! Project design context for static UI checks.
use crate::{checks::ProjectContext, patterns};
use regress::Regex;
use serde_json::Value;
use slop_core::baseline::js_trim;
use std::{fs, path::Path, sync::OnceLock};

const THEME_CANDIDATES: &[&str] = &[
    "DESIGN.md",
    "docs/DESIGN.md",
    "design.json",
    "tokens.json",
    "tokens.css",
    "styles/tokens.css",
    "tailwind.config.ts",
    "tailwind.config.js",
    "tailwind.config.mjs",
    "src/styles/tokens.css",
    "src/index.css",
    "src/app/globals.css",
    "app/globals.css",
];
fn css_var() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::with_flags(patterns::CSS_VAR_DEF_RE.0, patterns::CSS_VAR_DEF_RE.1).unwrap()
    })
}
fn design_tokens() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::with_flags(r"#[0-9a-f]{3,8}\b|`(--[A-Za-z0-9_-]+)`|\b(purple|indigo|violet|gradient-text|dark-glow|bounce)\b", "i").unwrap())
}
fn set_var(project: &mut ProjectContext, key: &str, value: &str) {
    if let Some(entry) = project.css_vars.iter_mut().find(|(k, _)| k == key) {
        entry.1 = value.into();
    } else {
        project.css_vars.push((key.into(), value.into()));
    }
}

fn css_variables(raw: &str, project: &mut ProjectContext) {
    let units: Vec<_> = raw.encode_utf16().collect();
    for hit in css_var().find_from_ucs2(&units, 0) {
        let get = |i: usize| {
            hit.captures[i]
                .clone()
                .map(|r| String::from_utf16_lossy(&units[r]))
                .unwrap_or_default()
        };
        let key = get(0);
        let value = get(1);
        let key = js_trim(&key);
        let value = js_trim(&value);
        if key.is_empty() || value.is_empty() {
            continue;
        }
        set_var(project, key, value);
    }
}

fn array_index(key: &str) -> Option<u32> {
    let n: u32 = key.parse().ok()?;
    (n != u32::MAX && n.to_string() == key).then_some(n)
}
fn walk_json(value: &Value, prefix: &str, project: &mut ProjectContext) {
    let entries: Vec<(String, &Value)> = match value {
        Value::Object(map) => {
            let mut numeric: Vec<_> = map
                .iter()
                .filter_map(|(key, value)| array_index(key).map(|i| (i, key, value)))
                .collect();
            numeric.sort_by_key(|(i, _, _)| *i);
            numeric
                .into_iter()
                .map(|(_, key, value)| (key.clone(), value))
                .chain(
                    map.iter()
                        .filter(|(key, _)| array_index(key).is_none())
                        .map(|(key, value)| (key.clone(), value)),
                )
                .collect()
        }
        Value::Array(items) => items
            .iter()
            .enumerate()
            .map(|(i, v)| (i.to_string(), v))
            .collect(),
        _ => return,
    };
    for (key, value) in entries {
        let name = format!("--{prefix}{key}");
        if let Some(value) = value.as_str() {
            set_var(project, &name, value);
        } else if let Some(value) = value.get("$value").and_then(Value::as_str) {
            set_var(project, &name, value);
        } else if value.is_object() || value.is_array() {
            walk_json(value, &format!("{prefix}{key}-"), project);
        }
    }
}

/// Loads the same theme sources as the Node UI scanner.
pub fn load_project(root: &Path, ui_allow: &[String]) -> Result<ProjectContext, String> {
    let mut project = ProjectContext::default();
    project
        .allow_tokens
        .extend(ui_allow.iter().map(|s| s.to_lowercase()));
    for path in THEME_CANDIDATES {
        let bytes = match fs::read(root.join(path)) {
            Ok(data) => data,
            Err(_) => continue,
        };
        let text = String::from_utf8_lossy(&bytes);
        project.sources.push((*path).into());
        if path.ends_with("DESIGN.md") {
            project.design_md = Some((*path).into());
            let units: Vec<_> = text.encode_utf16().collect();
            for hit in design_tokens().find_from_ucs2(&units, 0) {
                let r = hit.captures[0].clone().unwrap_or(hit.range);
                project
                    .allow_tokens
                    .insert(String::from_utf16_lossy(&units[r]).to_lowercase());
            }
        } else if path.ends_with(".css") {
            css_variables(&text, &mut project);
        } else if path.ends_with(".json") {
            match serde_json::from_str::<Value>(&text) {
                Ok(value) => walk_json(&value, "", &mut project),
                Err(error) => {
                    return Err(format!(
                        "native UI cannot safely parse {path}: {error}; use the Node CLI"
                    ))
                }
            }
        }
    }
    Ok(project)
}
