//! Secrets/IaC trust-shape integrity checks; mirrors src/integrity/trust.mjs.

use crate::{captures, js_whitespace, regex_match, trust_patterns as patterns};
use regress::Regex;
use slop_core::{profiles::profile_for, Finding, Severity};
use std::{collections::HashSet, sync::OnceLock};

macro_rules! pattern {
    ($name:ident, $data:ident) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| {
                Regex::with_flags(patterns::$data.0, patterns::$data.1)
                    .expect("invalid generated regex")
            })
        }
    };
}
pattern!(secret_exempt, SECRET_EXEMPT_RE);
pattern!(env_file, ENV_FILE_RE);
pattern!(env_example, ENV_EXAMPLE_RE);
pattern!(gha_workflow, GHA_WORKFLOW_RE);
pattern!(dockerfile_name, DOCKERFILE_RE);
pattern!(trust_target, TRUST_TARGET_RE);
pattern!(cargo_manifest, CARGO_MANIFEST_RE);
pattern!(pyproject, PYPROJECT_RE);
pattern!(gha_uses, GHA_USES_RE);
pattern!(gha_sha, GHA_SHA_RE);
pattern!(gha_perms, GHA_PERMS_RE);
pattern!(env_assign, ENV_ASSIGN_RE);
pattern!(env_secret_key, ENV_SECRET_KEY_RE);
pattern!(env_placeholder, ENV_PLACEHOLDER_RE);
pattern!(env_cred_url, ENV_CRED_URL_RE);
pattern!(docker_user, DOCKER_USER_RE);
pattern!(docker_from, DOCKER_FROM_RE);
pattern!(docker_shell_pipe, DOCKER_SHELL_PIPE_RE);
pattern!(npm_section, NPM_SECTION_RE);
pattern!(npm_kv, NPM_KV_RE);
pattern!(git_url, GIT_URL_RE);
pattern!(remote_tarball, REMOTE_TARBALL_RE);
pattern!(git_sha, GIT_SHA_RE);
pattern!(toml_section, TOML_SECTION_RE);
pattern!(toml_dep_section, TOML_DEP_SECTION_RE);
pattern!(toml_target_dep, TOML_TARGET_DEP_RE);
pattern!(toml_kv, TOML_KV_RE);
pattern!(py_deps_array, PY_DEPS_ARRAY_RE);
pattern!(req_file, REQ_FILE_RE);
pattern!(npm_manifest, NPM_MANIFEST_RE);
pattern!(pipfile, PIPFILE_RE);
pattern!(pipfile_kv, PIPFILE_KV_RE);

fn placeholder_skip_path() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let (p, f) = crate::reward_patterns::PLACEHOLDER_SKIP_PATH_RE;
        Regex::with_flags(p, f).expect("invalid generated regex")
    })
}

macro_rules! local_pattern {
    ($name:ident, $source:literal) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| Regex::new($source).expect("invalid local regex"))
        }
    };
    ($name:ident, $source:literal, $flags:literal) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| Regex::with_flags($source, $flags).expect("invalid local regex"))
        }
    };
}
local_pattern!(wildcard_version, r"^(?:\*|x|X|latest)$");
local_pattern!(py_wildcard_version, r"^(?:\*|latest|x)$", "i");
local_pattern!(git_plus, r"git\+", "i");
local_pattern!(git_plus_https, r"git\+https?://", "i");
local_pattern!(at_ref_scheme, r"(?:git\+|https?://)", "i");
local_pattern!(toml_git_key, r"\bgit\s*=");
local_pattern!(
    toml_git_sha,
    r#"(?:rev|commit)\s*=\s*["'][0-9a-f]{40}["']"#,
    "i"
);
local_pattern!(toml_version_star, r#"version\s*=\s*["']\*["']"#);
local_pattern!(cargo_star, r"^\*$");
local_pattern!(cargo_git_key, r"\bgit\s*=");
local_pattern!(cargo_git_rev, r#"\brev\s*=\s*"[0-9a-f]{40}""#, "i");
local_pattern!(k8s_api_version, r"^apiVersion\s*:");
local_pattern!(k8s_kind, r"^kind\s*:");
local_pattern!(quoted_item, r#""([^"]+)"|'([^']+)'"#);
local_pattern!(yaml_ext, r"\.ya?ml$", "i");
local_pattern!(digest_pin, r"@[0-9a-f]{7,64}$", "i");
local_pattern!(editable_prefix, r"^(?:-e|--editable)\s+");

fn trim(s: &str) -> &str {
    s.trim_matches(js_whitespace)
}
fn snippet(s: &str) -> String {
    String::from_utf16_lossy(&trim(s).encode_utf16().take(60).collect::<Vec<_>>())
}

fn first_match(re: &Regex, text: &str) -> Option<String> {
    let units: Vec<_> = text.encode_utf16().collect();
    let m = re.find_from_ucs2(&units, 0).next()?;
    Some(String::from_utf16_lossy(&units[m.range()]))
}

fn secret_shape_res() -> &'static [(Regex, &'static str)] {
    static RES: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    RES.get_or_init(|| {
        patterns::SECRET_SHAPE_RES
            .iter()
            .map(|(p, f, l)| {
                (
                    Regex::with_flags(p, *f).expect("invalid generated regex"),
                    *l,
                )
            })
            .collect()
    })
}

fn k8s_key_res() -> &'static [(Regex, &'static str)] {
    static RES: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    RES.get_or_init(|| {
        patterns::K8S_KEY_RES
            .iter()
            .map(|(p, f, l)| {
                (
                    Regex::with_flags(p, *f).expect("invalid generated regex"),
                    *l,
                )
            })
            .collect()
    })
}

fn secret_token_exempt(token: &str) -> bool {
    let t = trim(token);
    if t.encode_utf16().count() < 12 {
        return true;
    }
    if regex_match(secret_exempt(), t) {
        return true;
    }
    let alnum: Vec<char> = t.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    alnum.len() >= 8 && alnum.iter().all(|c| *c == alnum[0])
}

// PEM headers in string/regex literals are detector patterns, not keys; a real key carries base64 after the header
fn has_base64_payload(text: &str) -> bool {
    let mut run = 0;
    for c in text.chars() {
        if c.is_ascii_alphanumeric() || c == '+' || c == '/' {
            run += 1;
            if run >= 32 {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

fn pem_is_pattern_context(raw: &str) -> bool {
    let Some(idx) = raw.find("-----BEGIN") else {
        return false;
    };
    if idx == 0 {
        return false;
    }
    if !raw[..idx].contains(['"', '\'', '`', '/']) {
        return false;
    }
    !has_base64_payload(&raw[idx..])
}

fn secret_context_exempt_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::with_flags(
            r"\b(?:examples?|samples?|dummy|fake|placeholders?|redacted|not[-_ ]?real|test[-_ ]?keys?|documentation|docs?)\b",
            "i",
        )
        .expect("invalid context regex")
    })
}

fn secret_shape_in_line(raw: &str) -> Option<&'static str> {
    if regex_match(secret_context_exempt_re(), raw) {
        return None;
    }
    for (re, label) in secret_shape_res() {
        if let Some(m) = first_match(re, raw) {
            let pattern_context = m.starts_with("-----BEGIN") && pem_is_pattern_context(raw);
            if !secret_token_exempt(&m) && !pattern_context {
                return Some(label);
            }
        }
    }
    None
}

fn is_env_example(rel: &str) -> bool {
    regex_match(env_example(), rel)
}

fn strip_affix_quotes(s: &str) -> String {
    let mut out = s;
    if out.starts_with('"') || out.starts_with('\'') {
        out = &out[1..];
    }
    if out.ends_with('"') || out.ends_with('\'') {
        out = &out[..out.len() - 1];
    }
    out.to_owned()
}

fn strip_env_value(v: &str) -> String {
    let mut out = v;
    if out.starts_with('"') || out.starts_with('\'') {
        out = &out[1..];
    }
    if out.ends_with('"') || out.ends_with('\'') {
        out = &out[..out.len() - 1];
    }
    out.to_owned()
}

fn strip_item(s: &str) -> String {
    let t = trim(s);
    let t = t
        .strip_prefix('"')
        .or_else(|| t.strip_prefix('\''))
        .unwrap_or(t);
    let t = t.strip_suffix(',').unwrap_or(t);
    t.strip_suffix('"')
        .or_else(|| t.strip_suffix('\''))
        .unwrap_or(t)
        .to_owned()
}

fn dep_spec_mutable(spec: &str, kind: &str) -> Option<String> {
    let s = strip_affix_quotes(trim(spec));
    if s.is_empty() {
        return None;
    }
    match kind {
        "npm" => {
            if regex_match(wildcard_version(), &s) {
                return Some(format!("mutable version \"{s}\""));
            }
            if regex_match(remote_tarball(), &s) {
                return Some(format!("remote tarball dependency \"{s}\""));
            }
            if regex_match(git_url(), &s) {
                if regex_match(git_sha(), &s) {
                    return None;
                }
                return Some(format!("git dependency without commit SHA \"{s}\""));
            }
            None
        }
        "python" => {
            if regex_match(git_plus_https(), &s) && !regex_match(git_sha(), &s) {
                return Some(format!("mutable git dependency \"{s}\""));
            }
            if regex_match(remote_tarball(), &s) {
                return Some(format!("remote tarball dependency \"{s}\""));
            }
            if let Some(at) = s.find(" @ ") {
                let rest = &s[at + 3..];
                if regex_match(at_ref_scheme(), rest) && !regex_match(git_sha(), &s) {
                    return Some(format!("mutable direct reference \"{s}\""));
                }
            }
            if regex_match(toml_git_key(), &s) && !regex_match(toml_git_sha(), &s) {
                return Some("git dependency without commit SHA".into());
            }
            if regex_match(toml_version_star(), &s) {
                return Some("mutable version \"*\"".into());
            }
            if regex_match(py_wildcard_version(), &s) {
                return Some(format!("mutable version \"{s}\""));
            }
            None
        }
        "cargo" => {
            if regex_match(cargo_star(), &s) {
                return Some("mutable version \"*\"".into());
            }
            if regex_match(cargo_git_key(), &s) {
                if regex_match(cargo_git_rev(), &s) {
                    return None;
                }
                return Some("git dependency without rev commit SHA".into());
            }
            None
        }
        _ => None,
    }
}

fn check_package_json<F: FnMut(usize, String)>(lines: &[&str], mut push: F) {
    let mut in_section = false;
    let mut depth = 0i32;
    let mut section_open_depth = -1i32;
    for (i, raw) in lines.iter().enumerate() {
        let t = trim(raw);
        if !in_section {
            let m = captures(npm_section(), t);
            let open_depth = depth;
            for ch in raw.chars() {
                if ch == '{' {
                    depth += 1;
                } else if ch == '}' {
                    depth -= 1;
                }
            }
            if let Some(groups) = m {
                if [
                    "dependencies",
                    "devDependencies",
                    "optionalDependencies",
                    "peerDependencies",
                ]
                .contains(&groups[0].as_str())
                {
                    in_section = true;
                    section_open_depth = open_depth;
                }
            }
            continue;
        }
        if let Some(kv) = captures(npm_kv(), t) {
            if let Some(why) = dep_spec_mutable(&kv[1], "npm") {
                push(i, format!("{why} ({})", kv[0]));
            }
        }
        for ch in raw.chars() {
            if ch == '{' {
                depth += 1;
            } else if ch == '}' {
                depth -= 1;
            }
        }
        if depth <= section_open_depth {
            in_section = false;
        }
    }
}

fn quoted_items(text: &str) -> Vec<String> {
    let units: Vec<_> = text.encode_utf16().collect();
    quoted_item()
        .find_from_ucs2(&units, 0)
        .filter_map(|m| {
            m.captures
                .into_iter()
                .find_map(|r| r.map(|range| String::from_utf16_lossy(&units[range])))
        })
        .collect()
}

fn check_toml_deps<F: FnMut(usize, String)>(lines: &[&str], kind: &str, mut push: F) {
    let mut section = String::new();
    let mut in_deps = false;
    let mut in_array = false;
    for (i, raw) in lines.iter().enumerate() {
        let t = trim(raw);
        if let Some(sec) = captures(toml_section(), t) {
            section = strip_affix_quotes(&sec[0]);
            in_deps = regex_match(toml_dep_section(), &section)
                || regex_match(toml_target_dep(), &section);
            in_array = false;
            continue;
        }
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if in_array {
            for item in quoted_items(t) {
                let s = strip_item(&item);
                if !s.is_empty() {
                    if let Some(why) = dep_spec_mutable(&s, kind) {
                        push(i, why);
                    }
                }
            }
            if t.contains(']') {
                in_array = false;
            }
            continue;
        }
        if kind == "python" && section == "project" && regex_match(py_deps_array(), t) {
            let inner = &t[t.find('[').map(|p| p + 1).unwrap_or(t.len())..];
            let closed = inner.contains(']');
            let body = if closed {
                &inner[..inner.find(']').unwrap()]
            } else {
                inner
            };
            for item in quoted_items(body) {
                let s = strip_item(&item);
                if !s.is_empty() {
                    if let Some(why) = dep_spec_mutable(&s, kind) {
                        push(i, why);
                    }
                }
            }
            in_array = !closed;
            continue;
        }
        if !in_deps {
            continue;
        }
        if let Some(kv) = captures(toml_kv(), t) {
            let name = t.split('=').next().unwrap_or("").trim().to_owned();
            if let Some(why) = dep_spec_mutable(&kv[0], kind) {
                push(i, format!("{why} ({name})"));
            }
        }
    }
}

fn check_requirements<F: FnMut(usize, String)>(lines: &[&str], mut push: F) {
    for (i, raw) in lines.iter().enumerate() {
        let t = trim(raw);
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        let mut spec = t.to_owned();
        if regex_match(editable_prefix(), &spec) {
            let units: Vec<_> = spec.encode_utf16().collect();
            if let Some(m) = editable_prefix().find_from_ucs2(&units, 0).next() {
                spec = String::from_utf16_lossy(&units[m.end()..]);
            }
        } else if spec.starts_with('-') {
            continue;
        }
        if regex_match(git_plus(), &spec) && !regex_match(git_sha(), &spec) {
            push(i, format!("mutable git dependency \"{}\"", snippet(&spec)));
        } else if regex_match(remote_tarball(), &spec) {
            push(
                i,
                format!("remote tarball dependency \"{}\"", snippet(&spec)),
            );
        }
    }
}

fn docker_image_ref(rest: &str) -> String {
    rest.split_whitespace()
        .find(|t| !t.starts_with("--"))
        .unwrap_or("")
        .to_owned()
}

fn docker_image_mutable(image: &str) -> Option<String> {
    if image.is_empty() || image.contains('$') || image == "scratch" {
        return None;
    }
    if regex_match(digest_pin(), image) {
        return None;
    }
    let last_seg = &image[image.rfind('/').map(|p| p + 1).unwrap_or(0)..];
    match last_seg.rfind(':') {
        None => Some(format!("untagged base image \"{image}\"")),
        Some(p) if &last_seg[p + 1..] == "latest" => {
            Some(format!("base image \"{image}\" uses :latest"))
        }
        _ => None,
    }
}

pub fn is_trust_target(rel: &str) -> bool {
    regex_match(trust_target(), &rel.replace('\\', "/"))
}

/// Secrets/IaC trust findings for one file; mirrors checkTrustFile in trust.mjs.
pub fn check_trust_file(
    rel: &str,
    lines: &[&str],
    only_lines: Option<&HashSet<usize>>,
    is_suppressed: &impl Fn(usize, &str) -> bool,
) -> Vec<Finding> {
    let rel = rel.replace('\\', "/");
    let base = rel.rsplit('/').next().unwrap_or(rel.as_str());
    let mut findings = Vec::new();
    let mut push = |rule: &str, severity: Severity, line_idx: usize, reason: String| {
        let line_no = line_idx + 1;
        if only_lines.is_some_and(|set| !set.contains(&line_no)) || is_suppressed(line_idx, rule) {
            return;
        }
        findings.push(
            Finding::new(
                &rel,
                rule,
                severity,
                line_no,
                vec![lines[line_idx].to_owned()],
            )
            .with_reason(reason),
        );
    };

    let profile = profile_for(&rel);
    let is_env_file = regex_match(env_file(), &rel);
    let scan_secrets = profile.is_none_or(|p| !p.prose)
        && !is_env_example(&rel)
        && !regex_match(placeholder_skip_path(), &rel)
        && !is_env_file;
    let is_env = is_env_file && !is_env_example(&rel);
    let is_gha = regex_match(gha_workflow(), &rel);
    let is_docker = regex_match(dockerfile_name(), base);
    let is_cargo = regex_match(cargo_manifest(), &rel);
    let is_pyproject = regex_match(pyproject(), &rel);
    let is_requirements = regex_match(req_file(), &rel);
    let is_npm = regex_match(npm_manifest(), &rel);
    let is_pipfile = regex_match(pipfile(), &rel);

    let looks_k8s = regex_match(yaml_ext(), &rel)
        && lines.iter().any(|l| regex_match(k8s_api_version(), l))
        && lines.iter().any(|l| regex_match(k8s_kind(), l));

    let mut last_from = None::<usize>;
    let mut user_root_line = None::<usize>;
    let mut user_any_after_from = false;
    if is_docker {
        for (i, raw) in lines.iter().enumerate() {
            if captures(docker_from(), raw).is_some() {
                last_from = Some(i);
                user_any_after_from = false;
            } else if last_from.is_some() {
                if let Some(u) = captures(docker_user(), raw) {
                    user_any_after_from = true;
                    if u[0] == "root" {
                        user_root_line = Some(i);
                    }
                }
            }
        }
    }

    let mut env_flagged = false;
    for (i, raw) in lines.iter().enumerate() {
        let t = trim(raw);
        if t.is_empty() {
            continue;
        }
        if scan_secrets {
            if let Some(label) = secret_shape_in_line(raw) {
                push(
                    "integrity/secret-shape",
                    Severity::Error,
                    i,
                    format!("possible {label} committed to source"),
                );
            }
        }
        if is_env && !env_flagged {
            if let Some(m) = captures(env_assign(), raw) {
                let v = strip_env_value(m[1].trim());
                if !v.is_empty()
                    && !regex_match(env_placeholder(), &v)
                    && (regex_match(env_cred_url(), &v) || regex_match(env_secret_key(), &m[0]))
                {
                    env_flagged = true;
                    push(
                        "integrity/committed-env",
                        Severity::Error,
                        i,
                        "committed env file contains secret-looking assignment(s)".into(),
                    );
                }
            }
        }
        if is_gha {
            if let Some(u) = captures(gha_uses(), raw) {
                let refr = &u[0];
                if !refr.starts_with("./") && !refr.starts_with("docker://") {
                    let pinned = refr
                        .rfind('@')
                        .map(|at| regex_match(gha_sha(), &refr[at + 1..]))
                        .unwrap_or(false);
                    if !pinned {
                        push(
                            "integrity/gha-unpinned",
                            Severity::Warning,
                            i,
                            format!("action ref \"{refr}\" is not pinned to a 40-char commit SHA"),
                        );
                    }
                }
            } else if regex_match(gha_perms(), raw) {
                push(
                    "integrity/gha-unpinned",
                    Severity::Error,
                    i,
                    "workflow grants write-all permissions".into(),
                );
            }
        }
        if is_docker {
            if regex_match(docker_shell_pipe(), raw) {
                push(
                    "integrity/dockerfile-root",
                    Severity::Error,
                    i,
                    "curl/wget piped to shell in Dockerfile".into(),
                );
            }
            if let Some(f) = captures(docker_from(), raw) {
                if let Some(why) = docker_image_mutable(&docker_image_ref(&f[0])) {
                    push("integrity/dockerfile-root", Severity::Warning, i, why);
                }
            }
            if let Some(usr) = captures(docker_user(), raw) {
                if usr[0] == "root" {
                    push(
                        "integrity/dockerfile-root",
                        Severity::Warning,
                        i,
                        "explicit USER root in Dockerfile".into(),
                    );
                }
            }
        }
        if looks_k8s {
            for (re, label) in k8s_key_res() {
                if regex_match(re, t) {
                    push(
                        "integrity/k8s-privileged",
                        if *label == "runAsUser: 0" {
                            Severity::Warning
                        } else {
                            Severity::Error
                        },
                        i,
                        format!("Kubernetes manifest sets {label}"),
                    );
                    break;
                }
            }
        }
    }

    if is_docker {
        if let Some(from) = last_from {
            if user_root_line.is_none() && !user_any_after_from {
                push(
                    "integrity/dockerfile-root",
                    Severity::Warning,
                    from,
                    "no USER instruction in final stage (runs as root)".into(),
                );
            }
        }
    }

    if is_npm {
        check_package_json(lines, |i, reason| {
            push("integrity/dep-mutable", Severity::Warning, i, reason)
        });
    } else if is_cargo || is_pyproject {
        check_toml_deps(
            lines,
            if is_cargo { "cargo" } else { "python" },
            |i, reason| push("integrity/dep-mutable", Severity::Warning, i, reason),
        );
    } else if is_requirements {
        check_requirements(lines, |i, reason| {
            push("integrity/dep-mutable", Severity::Warning, i, reason)
        });
    } else if is_pipfile {
        for (i, raw) in lines.iter().enumerate() {
            let t = trim(raw);
            if t.is_empty() || t.starts_with('#') || t.starts_with('[') {
                continue;
            }
            if let Some(m) = captures(pipfile_kv(), t) {
                if let Some(why) = dep_spec_mutable(&m[0], "python") {
                    let name = t.split('=').next().unwrap_or("").trim().to_owned();
                    push(
                        "integrity/dep-mutable",
                        Severity::Warning,
                        i,
                        format!("{why} ({name})"),
                    );
                }
            }
        }
    }

    findings
}
