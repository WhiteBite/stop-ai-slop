//! Unresolved-import findings; traversal and document checks are separate.
use crate::{manifests, stdlib};
use slop_arch::{
    analysis::Record,
    imports::extract_raw_imports,
    resolve::{resolve_local_import, Context},
};
use slop_core::{baseline::js_trim, Finding, Severity};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

fn builtin(names: &str, name: &str) -> bool {
    names.split_whitespace().any(|item| item == name)
}

// Import names that diverge from their PEP 503-normalized distribution names (PIL/pillow, yaml/pyyaml, …).
fn py_dist_names(import: &str) -> &'static [&'static str] {
    match import {
        "pil" => &["pillow"],
        "yaml" => &["pyyaml"],
        "cv2" => &[
            "opencv_python",
            "opencv_contrib_python",
            "opencv_python_headless",
            "opencv_contrib_python_headless",
        ],
        "sklearn" => &["scikit_learn"],
        "bs4" => &["beautifulsoup4"],
        "dateutil" => &["python_dateutil"],
        _ => &[],
    }
}
fn dir(rel: &str) -> &str {
    rel.rsplit_once('/')
        .map_or(".", |(p, _)| if p.is_empty() { "." } else { p })
}
fn finding(rel: &str, line: usize, token: &str, reason: String, hint: String) -> Finding {
    finding_severity(rel, line, token, reason, hint, Severity::Error)
}
fn finding_severity(
    rel: &str,
    line: usize,
    token: &str,
    reason: String,
    hint: String,
    severity: Severity,
) -> Finding {
    let mut result = Finding::new(
        rel,
        "drift/unresolved-import",
        severity,
        line,
        vec![token.into()],
    );
    result.reason = Some(reason);
    result.fix_hint = Some(hint);
    result
}
/// Records and context must use Node's traversal order and file set, respectively.
pub fn check_imports(
    root: &Path,
    records: &[Record<'_>],
    ctx: &Context,
    changed: Option<&HashSet<String>>,
) -> std::io::Result<Vec<Finding>> {
    let python = manifests::load_python_deps(root)?;
    let go = manifests::load_go_requires(root);
    let mut cargo = HashMap::new();
    let mut packages = HashMap::new();
    let mut out = Vec::new();
    for r in records {
        if changed.is_some_and(|c| !c.contains(r.rel)) {
            continue;
        }
        let raw = extract_raw_imports(r.rel, r.text);
        let Some(lang) = raw.lang else { continue };
        for imp in raw.imports {
            let spec = js_trim(&imp.spec);
            if spec.is_empty() {
                continue;
            }
            match lang {
                "js" => {
                    if [
                        "node:",
                        "virtual:",
                        "bun:",
                        "cloudflare:",
                        "astro:",
                        "deno:",
                        "jsr:",
                        "npm:",
                        "http://",
                        "https://",
                        "data:",
                        "#",
                    ]
                    .iter()
                    .any(|p| spec.starts_with(p))
                    {
                        continue;
                    }
                    if spec.starts_with("./")
                        || spec.starts_with("../")
                        || spec == "."
                        || spec == ".."
                    {
                        let clean = spec.split(['?', '#']).next().unwrap_or(spec);
                        if resolve_local_import(r.rel, lang, clean, ctx).is_none()
                            && !root.join(dir(r.rel)).join(clean).exists()
                        {
                            out.push(finding(r.rel, imp.line_no, spec, format!("relative import \"{spec}\" does not resolve to an existing file"), format!("fix the import path \"{spec}\" to point to a real file in {}", dir(r.rel))));
                        }
                    } else if manifests::matches_ts_alias(spec, &ctx.aliases) {
                        if resolve_local_import(r.rel, lang, spec, ctx).is_none() {
                            out.push(finding(r.rel, imp.line_no, spec, format!("tsconfig path alias \"{spec}\" does not resolve to an existing file"), format!("verify \"{spec}\" against tsconfig.json paths and existing files")));
                        }
                    } else {
                        let name = manifests::bare_package_name(spec);
                        if builtin(stdlib::NODE_BUILTINS, spec)
                            || builtin(stdlib::NODE_BUILTINS, name)
                        {
                            continue;
                        }
                        let (pkgs, names) =
                            packages.entry(dir(r.rel).to_owned()).or_insert_with(|| {
                                let pkgs = manifests::nearest_js_packages(root, r.rel);
                                let values: Vec<_> = pkgs.iter().map(|(_, v)| v.clone()).collect();
                                let names = manifests::declared_js_packages(&values);
                                (pkgs, names)
                            });
                        if pkgs.is_empty() || names.contains(name) {
                            continue;
                        }
                        // Split invariant: manifest declaration and physical resolvability are independent facts with distinct severity classes.
                        if pkgs
                            .iter()
                            .any(|(p, _)| p.join("node_modules").join(name).exists())
                        {
                            out.push(finding_severity(r.rel, imp.line_no, spec, format!("package \"{name}\" is not declared in package.json but is present in node_modules; resolution depends on the local install layout, so clean/CI builds are not guaranteed to provide it"), format!("declare \"{name}\" explicitly in package.json or replace it with a declared dependency"), Severity::Warning));
                            continue;
                        }
                        out.push(finding(r.rel, imp.line_no, spec, format!("package \"{name}\" is not declared in package.json and cannot be resolved locally"), format!("replace \"{name}\" with an installed dependency or ask the user before adding it to package.json")));
                    }
                }
                "py" => {
                    if spec.starts_with('.') {
                        if resolve_local_import(r.rel, lang, spec, ctx).is_none() {
                            out.push(finding(
                                r.rel,
                                imp.line_no,
                                spec,
                                format!("relative Python import \"{spec}\" does not resolve"),
                                format!(
                                    "fix relative import \"{spec}\" to match an existing module"
                                ),
                            ));
                        }
                    } else {
                        let top = spec.split('.').next().unwrap_or(spec);
                        if builtin(stdlib::PY_STDLIB, top)
                            || resolve_local_import(r.rel, lang, spec, ctx).is_some()
                            || resolve_local_import(r.rel, lang, top, ctx).is_some()
                            || root.join(top).exists()
                            || root.join("src").join(top).exists()
                        {
                            continue;
                        }
                        let declared = python.deps.contains(&top.to_lowercase())
                            || py_dist_names(&top.to_lowercase())
                                .iter()
                                .any(|d| python.deps.contains(*d));
                        if python.has_manifest && !declared {
                            out.push(finding(r.rel, imp.line_no, spec, format!("Python package \"{top}\" is not in stdlib, local modules, or pyproject.toml/requirements.txt"), format!("verify \"{top}\" is installed or ask the user before adding a new dependency")));
                        }
                    }
                }
                "rs" => {
                    let deps = cargo
                        .entry(dir(r.rel).to_owned())
                        .or_insert_with(|| manifests::nearest_cargo_deps(root, r.rel));
                    if let Some(name) = spec.strip_prefix("mod::") {
                        if resolve_local_import(r.rel, lang, spec, ctx).is_none() {
                            out.push(finding(
                                r.rel,
                                imp.line_no,
                                spec,
                                format!(
                                    "Rust module \"{name}\" has no matching .rs or mod.rs file"
                                ),
                                format!("create or fix the module path for `mod {name};`"),
                            ));
                        }
                    } else if let Some(name) = spec.strip_prefix("ext::") {
                        if deps.has_manifest
                            && !["std", "core", "alloc", "proc_macro", "test"].contains(&name)
                            && !deps.crates.contains(name)
                        {
                            out.push(finding(r.rel, imp.line_no, name, format!("Rust crate \"{name}\" is not declared in Cargo.toml"), format!("replace \"{name}\" with a declared crate or ask the user before adding it to Cargo.toml")));
                        }
                    }
                }
                "go" => {
                    if let Some(module) = ctx.go_module.as_ref().filter(|m| {
                        spec == *m
                            || spec
                                .strip_prefix(m.as_str())
                                .is_some_and(|s| s.starts_with('/'))
                    }) {
                        let sub = if spec == module {
                            "."
                        } else {
                            &spec[module.len() + 1..]
                        };
                        if sub != "." && !root.join(sub).exists() {
                            out.push(finding(
                                r.rel,
                                imp.line_no,
                                spec,
                                format!(
                                    "Go intra-module package \"{spec}\" directory does not exist"
                                ),
                                format!("fix the Go import path \"{spec}\""),
                            ));
                        }
                    } else if go.has_manifest
                        && spec.split('/').next().unwrap_or("").contains('.')
                        && !go.requires.iter().any(|req| {
                            spec == req
                                || spec.strip_prefix(req).is_some_and(|s| s.starts_with('/'))
                        })
                    {
                        out.push(finding(
                            r.rel,
                            imp.line_no,
                            spec,
                            format!("Go module \"{spec}\" is not listed in go.mod require"),
                            format!(
                                "use a module from go.mod or ask the user before adding \"{spec}\""
                            ),
                        ));
                    }
                }
                _ => (),
            }
        }
    }
    Ok(out)
}
