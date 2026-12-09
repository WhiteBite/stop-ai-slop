//! Resolution against an explicit set of repository files and TypeScript aliases.
use std::collections::{HashMap, HashSet};

const JS_EXTS: &[&str] = &[".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Alias {
    pub prefix: String,
    pub suffix: String,
    pub wildcard: bool,
    pub targets: Vec<String>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TsScope {
    pub dir: String,
    pub base_url: String,
    pub entries: Vec<Alias>,
}
#[derive(Debug, Default)]
pub struct Context {
    pub root: String,
    pub files: HashSet<String>,
    pub base_url: String,
    pub aliases: Vec<Alias>,
    pub scopes: Vec<TsScope>,
    pub go_module: Option<String>,
    go_entries: HashMap<String, String>,
}
impl Context {
    pub fn new(
        root: &str,
        files: &[String],
        base_url: &str,
        aliases: Vec<Alias>,
        go_module: Option<String>,
    ) -> Self {
        let mut go_entries = HashMap::new();
        for rel in files {
            if rel.ends_with(".go") && !rel.ends_with("_test.go") {
                go_entries
                    .entry(dirname(rel))
                    .or_insert_with(|| rel.clone());
            }
        }
        Self {
            root: normalize(root),
            files: files.iter().cloned().collect(),
            base_url: base_url.into(),
            scopes: vec![TsScope {
                dir: ".".into(),
                base_url: base_url.into(),
                entries: aliases.clone(),
            }],
            aliases,
            go_module,
            go_entries,
        }
    }
    // nearest tsconfig wins per file; a package config shadows the root one even when empty
    fn scope_for(&self, from: &str) -> (String, String, &[Alias]) {
        let mut dir = dirname(from);
        if !self.scopes.is_empty() {
            loop {
                if let Some(scope) = self.scopes.iter().find(|s| s.dir == dir) {
                    return (scope.dir.clone(), scope.base_url.clone(), &scope.entries);
                }
                if dir == "." {
                    break;
                }
                dir = dirname(&dir);
            }
        }
        (".".into(), self.base_url.clone(), &self.aliases)
    }
}
fn dirname(s: &str) -> String {
    let s = s.trim_end_matches('/');
    if let Some(i) = s.rfind('/') {
        if i == 0 {
            "/".into()
        } else {
            s[..i].into()
        }
    } else {
        ".".into()
    }
}
fn normalize(s: &str) -> String {
    let absolute = s.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for p in s.split('/') {
        match p {
            "" | "." => (),
            ".." if parts.last().is_some_and(|p| *p != "..") => {
                parts.pop();
            }
            ".." if !absolute => parts.push(p),
            ".." => (),
            _ => parts.push(p),
        }
    }
    let joined = parts.join("/");
    if absolute {
        format!("/{joined}")
    } else if joined.is_empty() {
        ".".into()
    } else {
        joined
    }
}
fn resolve(parts: &[&str]) -> String {
    let mut result = String::new();
    for part in parts {
        if part.starts_with('/') {
            result = (*part).into();
        } else {
            if !result.is_empty() {
                result.push('/');
            }
            result.push_str(part);
        }
    }
    normalize(&result)
}
fn relative_to_root(root: &str, absolute: &str) -> String {
    let root_parts: Vec<_> = root.split('/').filter(|s| !s.is_empty()).collect();
    let path_parts: Vec<_> = absolute.split('/').filter(|s| !s.is_empty()).collect();
    let common = root_parts
        .iter()
        .zip(&path_parts)
        .take_while(|(a, b)| a == b)
        .count();
    std::iter::repeat_n("..", root_parts.len() - common)
        .chain(path_parts[common..].iter().copied())
        .collect::<Vec<_>>()
        .join("/")
}
fn js_path(parts: &[&str], ctx: &Context) -> String {
    relative_to_root(&ctx.root, &resolve(parts))
}
fn check_js(base: &str, ctx: &Context) -> Option<String> {
    let check = |s: String| ctx.files.contains(&s).then_some(s);
    if let Some(hit) = check(base.into()) {
        return Some(hit);
    }
    let ext = base
        .rsplit('/')
        .next()
        .unwrap_or(base)
        .rfind('.')
        .map(|i| {
            let name = base.rsplit('/').next().unwrap_or(base);
            name[i..].to_ascii_lowercase()
        })
        .unwrap_or_default();
    let alts: &[&str] = match ext.as_str() {
        ".mjs" => &[".mts", ".mjs"],
        ".cjs" => &[".cts", ".cjs"],
        ".jsx" => &[".tsx", ".jsx"],
        ".js" => &[".ts", ".tsx", ".js", ".jsx"],
        _ => &[],
    };
    if !alts.is_empty() {
        let stem = &base[..base.len() - ext.len()];
        for alt in alts {
            if let Some(hit) = check(format!("{stem}{alt}")) {
                return Some(hit);
            }
        }
    }
    for ext in JS_EXTS {
        if let Some(hit) = check(format!("{base}{ext}")) {
            return Some(hit);
        }
    }
    for ext in JS_EXTS {
        if let Some(hit) = check(resolve(&[base, &format!("index{ext}")])) {
            return Some(hit);
        }
    }
    None
}
fn js_import(from: &str, spec: &str, ctx: &Context) -> Option<String> {
    if spec.starts_with("./") || spec.starts_with("../") || spec == "." || spec == ".." {
        return check_js(&js_path(&[&ctx.root, &dirname(from), spec], ctx), ctx);
    }
    let (scope_dir, base_url, entries) = ctx.scope_for(from);
    let base = if scope_dir == "." {
        base_url
    } else {
        normalize(&format!("{scope_dir}/{base_url}"))
    };
    for entry in entries {
        let middle = if entry.wildcard {
            if !spec.starts_with(&entry.prefix) || !spec.ends_with(&entry.suffix) {
                continue;
            }
            let end = spec.len().saturating_sub(entry.suffix.len());
            spec.get(entry.prefix.len()..end).unwrap_or("")
        } else if spec == entry.prefix {
            ""
        } else {
            continue;
        };
        for target in &entry.targets {
            let replaced = if entry.wildcard {
                target.replacen('*', middle, 1)
            } else {
                target.clone()
            };
            if let Some(hit) = check_js(&js_path(&[&ctx.root, &base, &replaced], ctx), ctx) {
                return Some(hit);
            }
        }
    }
    None
}
fn py_import(from: &str, spec: &str, ctx: &Context) -> Option<String> {
    let check = |path: &str| {
        let base = path.trim_start_matches('/');
        [format!("{base}.py"), format!("{base}/__init__.py")]
            .into_iter()
            .find(|p| ctx.files.contains(p))
    };
    if spec.starts_with('.') {
        let dots = spec.bytes().take_while(|b| *b == b'.').count();
        let rest = spec[dots..].replace('.', "/");
        let mut dir = dirname(from);
        for _ in 1..dots {
            dir = dirname(&dir);
        }
        let base = if dir == "." {
            rest
        } else if rest.is_empty() {
            dir
        } else {
            normalize(&format!("{dir}/{rest}"))
        };
        check(&base)
    } else {
        let path = spec.replace('.', "/");
        check(&path).or_else(|| check(&format!("src/{path}")))
    }
}
fn go_import(spec: &str, ctx: &Context) -> Option<String> {
    let module = ctx.go_module.as_ref()?;
    if !spec.starts_with(module) {
        return None;
    }
    let sub = if spec == module {
        "."
    } else {
        spec.get((module.len() + 1)..).unwrap_or("")
    };
    ctx.go_entries.get(sub).cloned()
}
fn rust_import(from: &str, spec: &str, ctx: &Context) -> Option<String> {
    let dir = dirname(from);
    let check = |base: &str| {
        [format!("{base}.rs"), format!("{base}/mod.rs")]
            .into_iter()
            .find(|s| ctx.files.contains(s))
    };
    if let Some(name) = spec.strip_prefix("mod::") {
        let base = from.rsplit('/').next().unwrap_or(from);
        let stem = base.strip_suffix(".rs").unwrap_or(base);
        let parent = if ["mod", "lib", "main"].contains(&stem) {
            dir
        } else {
            normalize(&format!("{dir}/{stem}"))
        };
        return check(&if parent == "." {
            name.into()
        } else {
            normalize(&format!("{parent}/{name}"))
        });
    }
    let parts: Vec<_> = spec.split("::").collect();
    if parts.len() < 2 {
        return None;
    }
    if parts[0] == "crate" {
        let root = if let Some(i) = from.find("/src/") {
            &from[..i + 4]
        } else if from.starts_with("src/") {
            "src"
        } else {
            "."
        };
        for len in (2..=parts.len()).rev() {
            let sub = parts[1..len].join("/");
            let base = if root == "." {
                sub
            } else {
                format!("{root}/{sub}")
            };
            if let Some(hit) = check(&base).filter(|h| h != from) {
                return Some(hit);
            }
        }
    } else if parts[0] == "super" {
        let parent = dirname(&dir);
        let base = if parent == "." {
            parts[1].into()
        } else {
            normalize(&format!("{parent}/{}", parts[1]))
        };
        return check(&base).filter(|h| h != from);
    }
    None
}
pub fn resolve_local_import(from: &str, lang: &str, spec: &str, ctx: &Context) -> Option<String> {
    match lang {
        "js" => js_import(from, spec, ctx),
        "py" => py_import(from, spec, ctx),
        "go" => go_import(spec, ctx),
        "rs" => rust_import(from, spec, ctx),
        _ => None,
    }
}
