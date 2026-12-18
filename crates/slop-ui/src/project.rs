//! Project design context for static UI checks.
use crate::{
    checks::{DesignToken, ProjectContext, ProjectProblem},
    patterns,
};
use regress::Regex;
use serde_json::Value;
use slop_core::baseline::js_trim;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::OnceLock,
};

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
    "tailwind.config.cjs",
    "src/styles/tokens.css",
    "src/index.css",
    "src/app/globals.css",
    "app/globals.css",
];

macro_rules! re {
    ($name:ident, $src:literal $(, $flags:literal)?) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| {
                Regex::with_flags($src, concat!($( $flags )?)).expect("invalid project regex")
            })
        }
    };
}

fn css_var() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::with_flags(patterns::CSS_VAR_DEF_RE.0, patterns::CSS_VAR_DEF_RE.1)
            .expect("invalid CSS var regex")
    })
}
re!(md_heading, r"^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$");
re!(md_fence, r"^\s*(```|~~~)");
re!(md_bullet, r"^\s*(?:[-*+]|\d{1,3}[.)])\s+(.+?)\s*$");
re!(
    md_keyval,
    r#"^\s*["'`]{0,2}(--?[A-Za-z_][\w.-]*|[A-Za-z_][\w.-]*)["'`]?\s*[:=]\s*(.+?)\s*$"#
);
re!(
    md_prop,
    r"(--?[A-Za-z_][\w.-]*|[A-Za-z_][\w-]*)\s*:\s*([^;{}()\n]+)"
);
re!(
    md_allow,
    r"^(?:allow|allowed|permit|permitted|approved?|whitelist)\b\s*[:：=]?\s*(.+)$",
    "i"
);
re!(
    md_deny,
    r"^(?:deny|denied|forbid|forbidden|ban|banned|disallow|disallowed|blocklist|blacklist|do\s+not\s+use|don't\s+use|does\s+not\s+use|never\s+use|must\s+not\s+use|should\s+not\s+use|avoid|no)\b\s*[:：=]?\s*(.*)$",
    "i"
);
re!(
    md_negation,
    r"\b(?:do\s+not|don't|does\s+not|doesn't|did\s+not|didn't|never|must\s+not|mustn't|should\s+not|shouldn't|shall\s+not|cannot|can't|can\s+not|won't|would\s+not|avoid|refrain\s+from|steer\s+clear\s+of|forbidden|forbids|banned|denied|disallowed|prohibited|instead\s+of|rather\s+than|without|except|but\s+not|isn't|aren't|wasn't|weren't|not)\b",
    "i"
);
re!(word_re, r"[A-Za-z]+");
re!(
    hex_color,
    r"#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b",
    "i"
);
re!(color_fn, r"\b(?:rgba?|hsla?)\([^)]*\)", "i");
re!(
    any_color,
    r"#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\b(?:rgba?|hsla?)\([^)]*\)",
    "i"
);
fn waiver_word() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let source = format!(r"\b(?:{})\b", patterns::WAIVER_TOKENS.join("|"));
        Regex::with_flags(&source, "i").expect("invalid waiver regex")
    })
}
re!(kv_word, r"^[A-Za-z_][A-Za-z0-9_.-]*$");
re!(unit_sig, r"[\d.]+(?:px|rem|em|%|vh|vw|svh|lvh|dvh|ms|s)\b");
re!(var_sig, r"var\(--|--[A-Za-z]");
re!(color_kv, r"colou?r");
re!(font_kv, r"font|typeface|family");
re!(
    dim_kv,
    r"spacing|space|gap|pad|margin|radius|rounded|size|scale|width|height|dimension"
);
re!(
    dim_val,
    r"^[-+]?\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|svh|lvh|dvh|ms|s)?$"
);
re!(alias_re, r"^\{[^{}]+\}$");
re!(md_semi, r";+\s*$");
re!(extend_re, r"\bextend\s*[:=]\s*\{");
re!(theme_re, r"\btheme\b");
re!(tailwind_name, r"tailwind\.config\.(?:[cm]?[jt]s)$");

fn set_var(vars: &mut Vec<(String, String)>, key: &str, value: &str) {
    if let Some(entry) = vars.iter_mut().find(|(k, _)| k == key) {
        entry.1 = value.to_string();
    } else {
        vars.push((key.to_string(), value.to_string()));
    }
}

// Match.captures excludes group 0: index i is regex capture group i + 1.
fn mgroup<'t>(m: &regress::Match, text: &'t str, i: usize) -> Option<&'t str> {
    m.captures
        .get(i)
        .and_then(|r| r.as_ref())
        .map(|r| &text[r.clone()])
}

fn vocab() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| {
        patterns::NAMED_COLORS
            .iter()
            .chain(patterns::WAIVER_TOKENS.iter())
            .copied()
            .collect()
    })
}
fn named_set() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| patterns::NAMED_COLORS.iter().copied().collect())
}
fn tailwind_sections() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| patterns::TAILWIND_SECTIONS.iter().copied().collect())
}
fn section_type(section: &str) -> Option<String> {
    patterns::TAILWIND_SECTION_TYPES
        .iter()
        .find(|(k, _)| *k == section)
        .map(|(_, v)| (*v).to_string())
}

fn set_token(tokens: &mut Vec<(String, DesignToken)>, name: &str, token: DesignToken) {
    if name.is_empty() {
        return;
    }
    if let Some(entry) = tokens.iter_mut().find(|(k, _)| k == name) {
        entry.1 = token;
    } else {
        tokens.push((name.to_string(), token));
    }
}

fn css_var_pairs(text: &str) -> Vec<(String, String)> {
    let units: Vec<_> = text.encode_utf16().collect();
    let mut out = Vec::new();
    for hit in css_var().find_from_ucs2(&units, 0) {
        let get = |i: usize| {
            hit.captures[i]
                .clone()
                .map(|r| String::from_utf16_lossy(&units[r]))
                .unwrap_or_default()
        };
        let key_raw = get(0);
        let value_raw = get(1);
        let key = js_trim(&key_raw);
        let value = js_trim(&value_raw);
        if !key.is_empty() && !value.is_empty() {
            out.push((key.to_string(), value.to_string()));
        }
    }
    out
}

fn named_colors_in(text: &str) -> Vec<String> {
    word_re()
        .find_iter(text)
        .filter_map(|m| {
            let w = m.as_str(text).to_lowercase();
            named_set().contains(w.as_str()).then_some(w)
        })
        .collect()
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn color_literals_in(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for m in hex_color().find_iter(text) {
        out.push(m.as_str(text).to_lowercase());
    }
    for m in color_fn().find_iter(text) {
        out.push(collapse_ws(&m.as_str(text).to_lowercase()));
    }
    out
}

fn has_color_signal(text: &str) -> bool {
    any_color().find(text).is_some()
        || waiver_word().find(text).is_some()
        || !named_colors_in(text).is_empty()
}

fn is_atom_strip(c: char) -> bool {
    matches!(
        c,
        '`' | '*' | '_' | '\'' | '"' | '(' | ')' | '.' | ',' | '[' | ']' | '#'
    )
}
fn clean_atom(s: &str) -> String {
    s.trim_matches(is_atom_strip).to_string()
}

fn slugify_group(heading: &str) -> Option<String> {
    let mut s = String::new();
    for c in heading.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            s.push(c);
        } else if !s.is_empty() && !s.ends_with('-') {
            s.push('-');
        }
    }
    let s = s.trim_matches('-').to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn directive_names(text: &str) -> Vec<String> {
    let mut names = Vec::new();
    for part in text.split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '|')) {
        let a = clean_atom(part).to_lowercase();
        if !a.is_empty() {
            names.push(a);
        }
    }
    names.extend(color_literals_in(text));
    names
}

// Prose-like values ("purple is nice") yield no waiver atoms.
fn value_waiver_atoms(value: &str) -> Vec<String> {
    let atoms: Vec<String> = value
        .split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '|'))
        .map(clean_atom)
        .filter(|a| !a.is_empty())
        .collect();
    let has_signal = any_color().find(value).is_some()
        || var_sig().find(value).is_some()
        || unit_sig().find(value).is_some()
        || value.contains('"')
        || value.contains('\'')
        || value.contains('`');
    if atoms.len() > 2 && !has_signal {
        return Vec::new();
    }
    atoms
        .into_iter()
        .filter(|a| vocab().contains(a.to_lowercase().as_str()))
        .map(|a| a.to_lowercase())
        .collect()
}

fn infer_token_type(key: &str, value: &str, group: Option<&str>) -> Option<String> {
    let kv = format!("{} {}", key, group.unwrap_or("")).to_lowercase();
    if any_color().find(value).is_some()
        || !named_colors_in(value).is_empty()
        || color_kv().find(&kv).is_some()
    {
        return Some("color".into());
    }
    let trimmed = value.trim();
    if font_kv().find(&kv).is_some() || trimmed.starts_with('"') || trimmed.starts_with('\'') {
        return Some("font".into());
    }
    if dim_kv().find(&kv).is_some() || dim_val().find(trimmed).is_some() {
        return Some("dimension".into());
    }
    None
}

struct MdDecl {
    key: String,
    value: String,
}

fn design_md_decls(line: &str, fenced: bool, was_bullet: bool) -> Vec<MdDecl> {
    let s = line.trim();
    if s.is_empty() {
        return Vec::new();
    }
    let kv_decl = |m: &regress::Match| -> Option<MdDecl> {
        let value = mgroup(m, s, 1)?.trim();
        if value.starts_with('/') {
            return None;
        }
        Some(MdDecl {
            key: mgroup(m, s, 0)?
                .trim_matches(|c| matches!(c, '`' | '"' | '\''))
                .to_string(),
            value: value.to_string(),
        })
    };
    if fenced {
        if let Some(m) = md_keyval().find(s) {
            if let Some(d) = kv_decl(&m) {
                return vec![d];
            }
        }
        let mut out = Vec::new();
        for m in md_prop().find_iter(s) {
            let value = mgroup(&m, s, 1).unwrap_or("").trim();
            if !value.is_empty() && !value.starts_with(['[', '(', '{', '/']) {
                out.push(MdDecl {
                    key: mgroup(&m, s, 0).unwrap_or("").to_string(),
                    value: value.to_string(),
                });
            }
        }
        return out;
    }
    if s.starts_with('|') {
        let cells: Vec<&str> = s
            .split('|')
            .map(|c| c.trim())
            .filter(|c| !c.is_empty())
            .collect();
        if cells.len() >= 2 {
            return vec![MdDecl {
                key: cells[0].to_string(),
                value: cells[1..].join(" "),
            }];
        }
        return Vec::new();
    }
    if let Some(m) = md_keyval().find(s) {
        if let Some(d) = kv_decl(&m) {
            return vec![d];
        }
    }
    if was_bullet && has_color_signal(s) {
        let atoms: Vec<&str> = s.split_whitespace().collect();
        let mut key = atoms
            .first()
            .map(|a| (*a).to_string())
            .unwrap_or_else(|| s.to_string());
        for a in &atoms {
            let c = clean_atom(a);
            if kv_word().find(&c).is_some()
                || any_color().find(&c).is_some()
                || named_set().contains(c.to_lowercase().as_str())
            {
                key = if c.is_empty() { (*a).to_string() } else { c };
                break;
            }
        }
        return vec![MdDecl {
            key,
            value: s.to_string(),
        }];
    }
    Vec::new()
}

fn parse_design_md(
    raw: &str,
    rel: &str,
    tokens: &mut Vec<(String, DesignToken)>,
    css_vars: &mut Vec<(String, String)>,
    allow_tokens: &mut HashSet<String>,
) {
    let mut group: Option<String> = None;
    let mut in_fence = false;
    for raw_line in raw.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if md_fence().find(line).is_some() {
            in_fence = !in_fence;
            continue;
        }
        if !in_fence {
            if let Some(m) = md_heading().find(line) {
                group = mgroup(&m, line, 0).and_then(slugify_group);
                continue;
            }
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let bullet = md_bullet().find(line);
        let body = match &bullet {
            Some(m) => mgroup(m, line, 0).unwrap_or("").trim().to_string(),
            None => trimmed.to_string(),
        };
        if let Some(m) = md_allow().find(&body) {
            if let Some(list) = mgroup(&m, &body, 0) {
                for n in directive_names(list) {
                    allow_tokens.insert(n);
                }
            }
            continue;
        }
        if let Some(m) = md_deny().find(&body) {
            let list = mgroup(&m, &body, 0).unwrap_or("");
            for n in directive_names(list) {
                allow_tokens.remove(&n);
            }
            continue;
        }
        if md_negation().find(&body).is_some() {
            for w in word_re().find_iter(&body) {
                let lw = w.as_str(&body).to_lowercase();
                if vocab().contains(lw.as_str()) {
                    allow_tokens.remove(&lw);
                }
            }
            for lit in color_literals_in(&body) {
                allow_tokens.remove(&lit);
            }
            continue;
        }
        for decl in design_md_decls(&body, in_fence, bullet.is_some()) {
            let name = clean_atom(&decl.key)
                .to_lowercase()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join("-");
            if name.is_empty() {
                continue;
            }
            let collapsed = collapse_ws(&decl.value);
            let no_semi = md_semi().replace(&collapsed, "");
            let value = utf16_take(no_semi.trim(), 300);
            set_token(
                tokens,
                &name,
                DesignToken {
                    value: value.clone(),
                    r#type: infer_token_type(&decl.key, &value, group.as_deref()),
                    group: group.clone(),
                    source: rel.to_string(),
                    kind: "design-md",
                },
            );
            if vocab().contains(name.as_str()) {
                allow_tokens.insert(name.clone());
            }
            for seg in name.split(|c: char| matches!(c, '-' | '_' | '.') || c.is_whitespace()) {
                let ls = seg.to_lowercase();
                if vocab().contains(ls.as_str()) {
                    allow_tokens.insert(ls);
                }
            }
            for a in value_waiver_atoms(&value) {
                allow_tokens.insert(a);
            }
            for lit in color_literals_in(&value) {
                allow_tokens.insert(lit);
            }
            if name.starts_with("--") {
                set_var(css_vars, &name, &value);
            }
        }
    }
}

struct JsonRaw {
    path: Vec<String>,
    value: Value,
    r#type: Option<String>,
    dtcg: bool,
}

fn collect_json_raw(
    node: &Value,
    path: &mut Vec<String>,
    type_ctx: &Option<String>,
    dtcg: bool,
    out: &mut Vec<JsonRaw>,
) {
    match node {
        Value::Null => {}
        Value::String(_) | Value::Number(_) | Value::Bool(_) => {
            if !path.is_empty() {
                out.push(JsonRaw {
                    path: path.clone(),
                    value: node.clone(),
                    r#type: type_ctx.clone(),
                    dtcg,
                });
            }
        }
        Value::Array(items) => {
            for (i, v) in items.iter().enumerate() {
                path.push(i.to_string());
                collect_json_raw(v, path, type_ctx, dtcg, out);
                path.pop();
            }
        }
        Value::Object(map) => {
            let node_dtcg = dtcg || map.keys().any(|k| k.starts_with('$'));
            let own_type = match map.get("$type").and_then(Value::as_str) {
                Some(t) => Some(t.to_string()),
                None => type_ctx.clone(),
            };
            if let Some(v) = map.get("$value") {
                out.push(JsonRaw {
                    path: path.clone(),
                    value: v.clone(),
                    r#type: own_type,
                    dtcg: node_dtcg,
                });
                return;
            }
            for (k, v) in map {
                if k.starts_with('$') {
                    continue;
                }
                path.push(k.clone());
                collect_json_raw(v, path, &own_type, node_dtcg, out);
                path.pop();
            }
        }
    }
}

fn parse_json_tokens(
    parsed: &Value,
    rel: &str,
    tokens: &mut Vec<(String, DesignToken)>,
    css_vars: &mut Vec<(String, String)>,
    allow_tokens: &mut HashSet<String>,
) {
    let mut raw = Vec::new();
    let mut path = Vec::new();
    collect_json_raw(parsed, &mut path, &None, false, &mut raw);
    let by_path: HashMap<String, usize> = raw
        .iter()
        .enumerate()
        .filter(|(_, e)| !e.path.is_empty())
        .map(|(i, e)| (e.path.join("."), i))
        .collect();
    for e in &raw {
        if e.path.is_empty() {
            continue;
        }
        let mut value = e.value.clone();
        let mut alias_type: Option<String> = None;
        let mut seen = HashSet::new();
        for _ in 0..8 {
            let Some(s) = value.as_str() else { break };
            if alias_re().find(s).is_none() {
                break;
            }
            let key = s[1..s.len() - 1].to_string();
            if !seen.insert(key.clone()) {
                break;
            }
            let Some(&ti) = by_path.get(&key) else { break };
            value = raw[ti].value.clone();
            alias_type = raw[ti].r#type.clone();
        }
        let name = e.path.join(".");
        let group = if e.path.len() > 1 {
            Some(e.path[..e.path.len() - 1].join("."))
        } else {
            None
        };
        let str_val = match &value {
            Value::String(s) => s.clone(),
            other => serde_json::to_string(other).unwrap_or_default(),
        };
        set_token(
            tokens,
            &name,
            DesignToken {
                value: str_val,
                r#type: e.r#type.clone().or(alias_type),
                group,
                source: rel.to_string(),
                kind: if e.dtcg { "dtcg" } else { "json" },
            },
        );
        if let Value::String(s) = &value {
            if !s.is_empty() {
                set_var(css_vars, &format!("--{}", e.path.join("-")), s);
            }
        }
        for seg in name.split(|c: char| matches!(c, '.' | '-' | '_') || c.is_whitespace()) {
            let ls = seg.to_lowercase();
            if vocab().contains(ls.as_str()) {
                allow_tokens.insert(ls);
            }
        }
    }
}

fn js_skip_ws_comments(text: &str, mut i: usize) -> usize {
    let b = text.as_bytes();
    loop {
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        if i + 1 < b.len() && b[i] == b'/' && b[i + 1] == b'/' {
            match text[i + 2..].find('\n') {
                Some(nl) => i = i + 2 + nl + 1,
                None => return b.len(),
            }
            continue;
        }
        if i + 1 < b.len() && b[i] == b'/' && b[i + 1] == b'*' {
            match text[i + 2..].find("*/") {
                Some(e) => i = i + 2 + e + 2,
                None => return b.len(),
            }
            continue;
        }
        return i;
    }
}

fn js_skip_string(text: &str, i: usize) -> usize {
    let b = text.as_bytes();
    let quote = b[i];
    let mut j = i + 1;
    while j < b.len() {
        if b[j] == b'\\' {
            j += 2;
        } else if b[j] == quote {
            return j + 1;
        } else {
            j += 1;
        }
    }
    j
}

fn js_object_span(text: &str, open: usize) -> (usize, usize) {
    let b = text.as_bytes();
    let mut i = open + 1;
    let mut depth = 1i32;
    while i < b.len() && depth > 0 {
        let c = b[i];
        if c == b'"' || c == b'\'' || c == b'`' {
            i = js_skip_string(text, i);
            continue;
        }
        if i + 1 < b.len() && b[i] == b'/' && b[i + 1] == b'/' {
            i = match text[i + 2..].find('\n') {
                Some(nl) => i + 2 + nl + 1,
                None => b.len(),
            };
            continue;
        }
        if i + 1 < b.len() && b[i] == b'/' && b[i + 1] == b'*' {
            i = match text[i + 2..].find("*/") {
                Some(e) => i + 2 + e + 2,
                None => b.len(),
            };
            continue;
        }
        if c == b'{' {
            depth += 1;
        } else if c == b'}' {
            depth -= 1;
        }
        i += 1;
    }
    if depth == 0 {
        (open + 1, i - 1)
    } else {
        (open + 1, b.len())
    }
}

fn js_value_end(text: &str, i: usize, limit: usize) -> usize {
    let b = text.as_bytes();
    let mut j = i;
    let mut depth = 0i32;
    while j < limit {
        let c = b[j];
        if c == b'"' || c == b'\'' || c == b'`' {
            j = js_skip_string(text, j);
            continue;
        }
        if j + 1 < b.len() && b[j] == b'/' && b[j + 1] == b'/' {
            j = match text[j + 2..].find('\n') {
                Some(nl) => (j + 2 + nl + 1).min(limit),
                None => limit,
            };
            continue;
        }
        if j + 1 < b.len() && b[j] == b'/' && b[j + 1] == b'*' {
            j = match text[j + 2..].find("*/") {
                Some(e) => (j + 2 + e + 2).min(limit),
                None => limit,
            };
            continue;
        }
        if c == b'{' || c == b'[' || c == b'(' {
            depth += 1;
        } else if c == b'}' || c == b']' || c == b')' {
            if depth == 0 {
                return j;
            }
            depth -= 1;
        } else if c == b',' && depth == 0 {
            return j;
        }
        j += 1;
    }
    limit
}

fn js_key_at(text: &str, i: usize) -> Option<(String, usize)> {
    let b = text.as_bytes();
    let mut j = i;
    if j < b.len() && matches!(b[j], b'"' | b'\'' | b'`') {
        j += 1;
    }
    let ks = j;
    while j < b.len() && (b[j].is_ascii_alphanumeric() || matches!(b[j], b'_' | b'.' | b'-')) {
        j += 1;
    }
    if j == ks {
        return None;
    }
    let key = text[ks..j].to_string();
    if j < b.len() && matches!(b[j], b'"' | b'\'' | b'`') {
        j += 1;
    }
    while j < b.len() && b[j].is_ascii_whitespace() {
        j += 1;
    }
    if j < b.len() && b[j] == b':' {
        Some((key, j + 1))
    } else {
        None
    }
}

fn unwrap_js_string(v: &str) -> String {
    let t = v.trim();
    let b = t.as_bytes();
    if b.len() >= 2 && matches!(b[0], b'"' | b'\'' | b'`') && b[b.len() - 1] == b[0] {
        return t[1..t.len() - 1].to_string();
    }
    t.to_string()
}

struct TailTok {
    name: String,
    value: String,
    r#type: Option<String>,
    group: String,
}

fn collect_tailwind_tokens(
    text: &str,
    open: usize,
    prefix: &mut Vec<String>,
    depth: usize,
    out: &mut Vec<TailTok>,
) {
    let (start, end) = js_object_span(text, open);
    let mut i = js_skip_ws_comments(text, start);
    while i < end {
        i = js_skip_ws_comments(text, i);
        if i >= end {
            break;
        }
        let Some((key, next)) = js_key_at(text, i) else {
            break;
        };
        let v = js_skip_ws_comments(text, next);
        if v >= end {
            break;
        }
        let is_obj = text.as_bytes()[v] == b'{';
        let vend = if is_obj {
            (js_object_span(text, v).1 + 1).min(text.len())
        } else {
            js_value_end(text, v, end)
        };
        let raw_val = text[v..vend].trim();
        if is_obj {
            let allowed = depth > 0 || tailwind_sections().contains(key.as_str());
            if allowed && depth < 3 {
                prefix.push(key);
                collect_tailwind_tokens(text, v, prefix, depth + 1, out);
                prefix.pop();
            }
        } else if depth > 0 {
            let mut name_parts = prefix.clone();
            name_parts.push(key.clone());
            let name = name_parts.join(".");
            let section = if prefix.first().map(String::as_str) == Some("tailwind") {
                prefix.get(1).cloned().unwrap_or_default()
            } else {
                prefix.last().cloned().unwrap_or_default()
            };
            let value = utf16_take(&unwrap_js_string(raw_val), 300);
            if !value.is_empty() {
                out.push(TailTok {
                    name,
                    value,
                    r#type: section_type(&section),
                    group: prefix.join("."),
                });
            }
        }
        i = js_skip_ws_comments(text, vend);
        if i < text.len() && text.as_bytes()[i] == b',' {
            i += 1;
        }
    }
}

fn parse_tailwind_config(
    raw: &str,
    rel: &str,
    tokens: &mut Vec<(String, DesignToken)>,
    allow_tokens: &mut HashSet<String>,
) {
    for m in extend_re().find_iter(raw) {
        let idx = m.range().start;
        let before: String = raw[..idx]
            .chars()
            .rev()
            .take(400)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        if theme_re().find(&before).is_none() {
            continue;
        }
        let open = m.range().end - 1;
        let mut found = Vec::new();
        let mut prefix = vec!["tailwind".to_string()];
        collect_tailwind_tokens(raw, open, &mut prefix, 0, &mut found);
        for t in found {
            set_token(
                tokens,
                &t.name,
                DesignToken {
                    value: t.value,
                    r#type: t.r#type,
                    group: Some(t.group),
                    source: rel.to_string(),
                    kind: "tailwind",
                },
            );
            for seg in t
                .name
                .split(|c: char| matches!(c, '.' | '-' | '_') || c.is_whitespace())
            {
                let ls = seg.to_lowercase();
                if vocab().contains(ls.as_str()) {
                    allow_tokens.insert(ls);
                }
            }
        }
    }
}

fn utf16_take(text: &str, units: usize) -> String {
    let mut out = String::new();
    let mut used = 0usize;
    for ch in text.chars() {
        let width = ch.len_utf16();
        if used + width > units {
            break;
        }
        out.push(ch);
        used += width;
    }
    out
}

/// Loads the same theme sources as the Node UI scanner.
pub fn load_project(root: &Path, ui_allow: &[String]) -> Result<ProjectContext, String> {
    let mut project = ProjectContext::default();
    project
        .allow_tokens
        .extend(ui_allow.iter().map(|s| s.to_lowercase()));
    for path in THEME_CANDIDATES {
        let label = format!("design token {path}");
        let snapshot = match slop_core::stable_file::read_optional(&root.join(path)) {
            Ok(Some(snapshot)) => snapshot,
            Ok(None) => continue,
            Err(error) => return Err(format!("{label}: {error}")),
        };
        let text = match std::str::from_utf8(&snapshot.bytes) {
            Ok(text) => text.to_string(),
            Err(_) => return Err(format!("{label} is not valid UTF-8")),
        };
        if text.contains('\0') {
            return Err(format!("{label} contains NUL"));
        }
        let rel = *path;
        project.sources.push(rel.into());
        if rel.ends_with("DESIGN.md") {
            project.design_md = Some(rel.into());
            parse_design_md(
                &text,
                rel,
                &mut project.tokens,
                &mut project.css_vars,
                &mut project.allow_tokens,
            );
        } else if rel.ends_with(".css") {
            for (key, value) in css_var_pairs(&text) {
                set_var(&mut project.css_vars, &key, &value);
                set_token(
                    &mut project.tokens,
                    &key,
                    DesignToken {
                        value,
                        r#type: None,
                        group: None,
                        source: rel.to_string(),
                        kind: "css-var",
                    },
                );
            }
        } else if rel.ends_with(".json") {
            match slop_core::strict_json::parse_value(&text) {
                Ok(parsed) => parse_json_tokens(
                    &parsed,
                    rel,
                    &mut project.tokens,
                    &mut project.css_vars,
                    &mut project.allow_tokens,
                ),
                Err(error) => project.problems.push(ProjectProblem {
                    rel: rel.into(),
                    detail: error.to_string(),
                }),
            }
        } else if tailwind_name().find(rel).is_some() {
            parse_tailwind_config(&text, rel, &mut project.tokens, &mut project.allow_tokens);
        }
    }
    Ok(project)
}
