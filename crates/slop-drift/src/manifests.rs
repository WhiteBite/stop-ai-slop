//! Extract declarations with the same lightweight semantics as the Node scanner.
use regress::Regex;
use serde_json::Value;
use slop_core::baseline::js_trim;
use std::{collections::HashSet, sync::OnceLock};

macro_rules! re {
    ($fn:ident, $pattern:literal) => {
        fn $fn() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| Regex::new($pattern).unwrap())
        }
    };
}
re!(
    pyproject_dep,
    r#"["']([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*(?:[><=!~;]|["'])"#
);
re!(requirement, r"^([A-Za-z0-9_.-]+)");
re!(section_re, r"^\[([^\]]+)\]$");
re!(name_re, r#"^name\s*=\s*"([^"]+)""#);
re!(cargo_dep, r"^([A-Za-z0-9_-]+)(?:\.workspace)?\s*=");
re!(go_start, r"^require\s*\($");
re!(go_single, r"^require\s+(\S+)\s+\S+");
re!(go_entry, r"^(\S+)\s+\S+");
fn captures(regex: &Regex, text: &str) -> Vec<Vec<String>> {
    let units: Vec<_> = text.encode_utf16().collect();
    regex
        .find_from_ucs2(&units, 0)
        .map(|m| {
            m.captures
                .into_iter()
                .map(|r| {
                    r.map(|r| String::from_utf16_lossy(&units[r]))
                        .unwrap_or_default()
                })
                .collect()
        })
        .collect()
}
fn first(regex: &Regex, text: &str) -> Option<String> {
    captures(regex, text)
        .into_iter()
        .next()
        .map(|c| c[0].clone())
}
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PythonDeps {
    pub has_manifest: bool,
    pub deps: HashSet<String>,
}
pub fn python_deps(pyproject: Option<&str>, requirements: Option<&str>) -> PythonDeps {
    let mut deps = HashSet::new();
    if let Some(text) = pyproject {
        for c in captures(pyproject_dep(), text) {
            deps.insert(c[0].to_ascii_lowercase().replace('-', "_"));
        }
    }
    if let Some(text) = requirements {
        for line in text.split('\n') {
            let clean = js_trim(line.split('#').next().unwrap_or(""));
            if let Some(name) = first(requirement(), clean) {
                deps.insert(name.to_ascii_lowercase().replace('-', "_"));
            }
        }
    }
    PythonDeps {
        has_manifest: pyproject.is_some() || requirements.is_some(),
        deps,
    }
}
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CargoDeps {
    pub has_manifest: bool,
    pub crates: HashSet<String>,
}
pub fn cargo_deps(text: Option<&str>) -> CargoDeps {
    let mut crates = HashSet::new();
    if let Some(text) = text {
        let mut section = String::new();
        for raw in text.split('\n') {
            let line = js_trim(raw.split('#').next().unwrap_or(""));
            if line.is_empty() {
                continue;
            }
            if let Some(s) = first(section_re(), line) {
                section = js_trim(&s).to_owned();
                continue;
            }
            if section == "package" || section == "lib" {
                if let Some(name) = first(name_re(), line) {
                    crates.insert(name.replace('-', "_"));
                }
            } else if ["dependencies", "dev-dependencies", "build-dependencies"]
                .iter()
                .any(|dep| {
                    section == *dep
                        || section
                            .strip_suffix(dep)
                            .is_some_and(|prefix| prefix.ends_with('.'))
                })
            {
                if let Some(name) = first(cargo_dep(), line) {
                    crates.insert(name.replace('-', "_"));
                }
            }
        }
    }
    CargoDeps {
        has_manifest: text.is_some(),
        crates,
    }
}
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GoRequires {
    pub has_manifest: bool,
    pub requires: Vec<String>,
}
pub fn go_requires(text: Option<&str>) -> GoRequires {
    let mut requires = Vec::new();
    if let Some(text) = text {
        let mut in_block = false;
        for raw in text.split('\n') {
            let line = js_trim(raw.split("//").next().unwrap_or(""));
            if line.is_empty() {
                continue;
            }
            if !in_block {
                if go_start()
                    .find_from_ucs2(&line.encode_utf16().collect::<Vec<_>>(), 0)
                    .next()
                    .is_some()
                {
                    in_block = true;
                    continue;
                }
                if let Some(name) = first(go_single(), line) {
                    requires.push(name);
                }
            } else {
                if line.starts_with(')') {
                    in_block = false;
                    continue;
                }
                if let Some(name) = first(go_entry(), line) {
                    requires.push(name);
                }
            }
        }
    }
    GoRequires {
        has_manifest: text.is_some(),
        requires,
    }
}
/// Collect names from already parsed package.json files, closest package first.
pub fn declared_js_packages(packages: &[Value]) -> HashSet<String> {
    let mut names = HashSet::new();
    for pkg in packages {
        if let Some(name) = pkg.get("name").and_then(Value::as_str) {
            names.insert(name.to_owned());
        }
        if pkg
            .get("engines")
            .and_then(|v| v.get("vscode"))
            .and_then(Value::as_str)
            .is_some()
        {
            names.insert("vscode".into());
        }
        for field in [
            "dependencies",
            "devDependencies",
            "peerDependencies",
            "optionalDependencies",
        ] {
            if let Some(value) = pkg.get(field) {
                match value {
                    Value::Object(obj) => names.extend(obj.keys().cloned()),
                    Value::Array(array) => names.extend((0..array.len()).map(|i| i.to_string())),
                    _ => (),
                }
            }
        }
    }
    names
}
pub fn bare_package_name(spec: &str) -> &str {
    if spec.starts_with('@') {
        let mut indexes = spec.match_indices('/');
        indexes.next();
        if let Some((i, _)) = indexes.next() {
            &spec[..i]
        } else {
            spec
        }
    } else {
        spec.split('/').next().unwrap_or(spec)
    }
}

fn normalize(path: &std::path::Path) -> std::path::PathBuf {
    use std::path::Component;
    let mut out = std::path::PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => (),
            Component::ParentDir => {
                out.pop();
            }
            _ => out.push(part.as_os_str()),
        }
    }
    out
}
fn read_text(path: &std::path::Path) -> Option<String> {
    std::fs::read(path)
        .ok()
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}
fn js_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(v) => *v,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}
/// Returns parsed package.json files from the source's directory to the root.
pub fn nearest_js_packages(
    root: &std::path::Path,
    rel_file: &str,
) -> Vec<(std::path::PathBuf, Value)> {
    let root = normalize(root);
    let parent = std::path::Path::new(rel_file)
        .parent()
        .unwrap_or(std::path::Path::new(""));
    let mut dir = normalize(&root.join(parent));
    let mut packages = Vec::new();
    loop {
        let path = dir.join("package.json");
        if let Some(pkg) = read_text(&path)
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .filter(js_truthy)
        {
            packages.push((dir.clone(), pkg));
        }
        if dir == root {
            break;
        }
        let Some(parent) = dir.parent() else {
            break;
        };
        if parent == dir {
            break;
        }
        dir = parent.to_path_buf();
    }
    packages
}
/// The closest Cargo.toml inside root wins, even when it cannot be read.
pub fn nearest_cargo_deps(root: &std::path::Path, rel_file: &str) -> CargoDeps {
    let root = normalize(root);
    let parent = std::path::Path::new(rel_file)
        .parent()
        .unwrap_or(std::path::Path::new(""));
    let mut dir = normalize(&root.join(parent));
    while dir.starts_with(&root) {
        let path = dir.join("Cargo.toml");
        if path.exists() {
            let text = read_text(&path);
            let mut deps = cargo_deps(text.as_deref());
            deps.has_manifest = true;
            return deps;
        }
        if dir == root {
            break;
        }
        let Some(parent) = dir.parent() else {
            break;
        };
        dir = parent.to_path_buf();
    }
    CargoDeps::default()
}

pub fn matches_ts_alias(spec: &str, entries: &[slop_arch::resolve::Alias]) -> bool {
    entries.iter().any(|entry| {
        if entry.wildcard {
            spec.starts_with(&entry.prefix) && spec.ends_with(&entry.suffix)
        } else {
            spec == entry.prefix
        }
    })
}
/// Python manifest read failures propagate, as they do in the Node implementation.
pub fn load_python_deps(root: &std::path::Path) -> std::io::Result<PythonDeps> {
    let pyproject = root.join("pyproject.toml");
    let requirements = root.join("requirements.txt");
    let read = |p: &std::path::Path| -> std::io::Result<Option<String>> {
        if !p.exists() {
            return Ok(None);
        }
        std::fs::read(p).map(|b| Some(String::from_utf8_lossy(&b).into_owned()))
    };
    let py = read(&pyproject)?;
    let req = read(&requirements)?;
    Ok(python_deps(py.as_deref(), req.as_deref()))
}
pub fn load_go_requires(root: &std::path::Path) -> GoRequires {
    let path = root.join("go.mod");
    if !path.exists() {
        return GoRequires::default();
    }
    let text = read_text(&path);
    let mut result = go_requires(text.as_deref());
    result.has_manifest = true;
    result
}
