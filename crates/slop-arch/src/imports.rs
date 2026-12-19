//! Raw language import extraction. Resolution and architecture checks remain separate.
use regress::Regex;
use slop_core::baseline::{js_trim, js_whitespace};
use std::sync::OnceLock;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Import {
    pub spec: String,
    pub line_no: usize,
    pub kind: String,
    pub weight: usize,
    pub symbols: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Imports {
    pub lang: Option<&'static str>,
    pub imports: Vec<Import>,
}
fn new(spec: &str, line: usize, kind: &str, weight: usize, symbols: Vec<String>) -> Import {
    Import {
        spec: spec.into(),
        line_no: line,
        kind: kind.into(),
        weight,
        symbols,
    }
}
macro_rules! local {
    ($name:ident, $source:literal $(, $flags:literal)?) => {
        fn $name() -> &'static Regex { static RE: OnceLock<Regex> = OnceLock::new(); RE.get_or_init(|| Regex::with_flags($source, concat!($($flags)?)).unwrap()) }
    };
}
local!(py_type, r"^if\s+(?:typing\.)?TYPE_CHECKING\s*:");
local!(
    py_from,
    r"^from\s+(\.+[A-Za-z0-9_.]*|[A-Za-z_][A-Za-z0-9_.]*)\s+import\s+(.+)"
);
local!(py_import, r"^import\s+([A-Za-z_][A-Za-z0-9_.,\s]*)");
local!(as_sep, r"\s+as\s+");
local!(as_sep_i, r"\s+as\s+", "i");
local!(go_single, r#"^import\s+(?:[A-Za-z_.\w]*\s+)?"([^"]+)""#);
local!(go_open, r"^import\s*\($");
local!(go_item, r#"^(?:[A-Za-z_.\w]*\s+)?"([^"]+)""#);
local!(
    rs_mod,
    r"^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*;"
);
local!(
    rs_use,
    r"^(?:pub(?:\([^)]*\))?\s+)?use\s+((?:crate|super|self)(?:::[A-Za-z_]\w*)+)"
);
local!(
    rs_external,
    r"^(?:pub(?:\([^)]*\))?\s+)?use\s+(?:::)?([A-Za-z_]\w*)::"
);
local!(rs_crate, r"^extern\s+crate\s+([A-Za-z_]\w*)\s*;");
pub(crate) fn capture(re: &Regex, text: &str) -> Option<Vec<String>> {
    let units: Vec<_> = text.encode_utf16().collect();
    let m = re.find_from_ucs2(&units, 0).next()?;
    Some(
        m.captures
            .into_iter()
            .map(|r| {
                r.map(|r| String::from_utf16_lossy(&units[r]))
                    .unwrap_or_default()
            })
            .collect(),
    )
}
fn test(re: &Regex, text: &str) -> bool {
    re.find_from_ucs2(&text.encode_utf16().collect::<Vec<_>>(), 0)
        .next()
        .is_some()
}
fn before_as(text: &str, case_insensitive: bool) -> String {
    let re = if case_insensitive {
        as_sep_i()
    } else {
        as_sep()
    };
    let units: Vec<_> = text.encode_utf16().collect();
    re.find_from_ucs2(&units, 0).next().map_or_else(
        || text.into(),
        |m| String::from_utf16_lossy(&units[..m.range.start]),
    )
}
fn py_imports(text: &str) -> Vec<Import> {
    let text = text.replace("\r\n", "\n");
    let mut out = Vec::new();
    let mut type_indent = None;
    for (i, raw) in text.split('\n').enumerate() {
        let trimmed = js_trim(raw);
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent: usize = raw
            .chars()
            .take_while(|c| js_whitespace(*c))
            .map(char::len_utf16)
            .sum();
        if let Some(prev) = type_indent {
            if indent > prev {
                continue;
            }
            type_indent = None;
        }
        if test(py_type(), trimmed) {
            type_indent = Some(indent);
            continue;
        }
        if let Some(m) = capture(py_from(), trimmed) {
            let symbols: Vec<String> = m[1]
                .replace(['(', ')'], "")
                .split(',')
                .map(|s| js_trim(&before_as(js_trim(s), false)).to_owned())
                .filter(|s| !s.is_empty() && !s.starts_with('#'))
                .collect();
            out.push(new(&m[0], i + 1, "from", symbols.len().max(1), symbols));
        } else if let Some(m) = capture(py_import(), trimmed) {
            for part in m[0].split(',') {
                let module = before_as(js_trim(part), false);
                let module = js_trim(&module);
                if !module.is_empty() && !module.starts_with('#') {
                    out.push(new(module, i + 1, "import", 1, vec![module.into()]));
                }
            }
        }
    }
    out
}
/// Node's C-style comment stripper preserves newlines and quoted text.
pub(crate) fn strip_comments(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let (mut i, mut quote, mut escaped, mut prev) = (0, None, false, '\0');
    while i < chars.len() {
        let c = chars[i];
        let nxt = chars.get(i + 1).copied();
        if let Some(q) = quote {
            out.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == q || (q != '`' && c == '\n') {
                quote = None;
            }
            i += 1;
            continue;
        }
        if matches!(c, '\'' | '"' | '`') {
            quote = Some(c);
            out.push(c);
            prev = c;
            i += 1;
        } else if c == '/' && nxt == Some('/') {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
        } else if c == '/' && nxt == Some('*') {
            i += 2;
            while i < chars.len() && !(chars[i] == '*' && chars.get(i + 1) == Some(&'/')) {
                if chars[i] == '\n' {
                    out.push('\n');
                }
                i += 1;
            }
            i += 2;
        } else if c == '/' && "(=,:[!&|?;{}\n".contains(prev) && prev != '\0' {
            out.push(c);
            i += 1;
            let mut in_class = false;
            while i < chars.len() && chars[i] != '\n' {
                let r = chars[i];
                out.push(r);
                if r == '\\' {
                    i += 1;
                    if i < chars.len() {
                        out.push(chars[i]);
                    }
                } else if r == '[' {
                    in_class = true;
                } else if r == ']' {
                    in_class = false;
                } else if r == '/' && !in_class {
                    i += 1;
                    break;
                }
                i += 1;
            }
            prev = '/';
        } else {
            out.push(c);
            if !js_whitespace(c) || c == '\n' {
                prev = c;
            }
            i += 1;
        }
    }
    out
}
fn go_imports(text: &str) -> Vec<Import> {
    let clean = strip_comments(text);
    let mut out = Vec::new();
    let mut block = false;
    for (i, line) in clean.split('\n').enumerate() {
        let s = js_trim(line);
        if !block {
            if let Some(m) = capture(go_single(), s) {
                out.push(new(&m[0], i + 1, "import", 1, vec![]));
            } else if test(go_open(), s) {
                block = true;
            }
        } else if s.starts_with(')') {
            block = false;
        } else if let Some(m) = capture(go_item(), s) {
            out.push(new(&m[0], i + 1, "import", 1, vec![]));
        }
    }
    out
}
fn rust_imports(text: &str) -> Vec<Import> {
    let clean = strip_comments(text);
    let mut out = Vec::new();
    for (i, line) in clean.split('\n').enumerate() {
        let s = js_trim(line);
        if let Some(m) = capture(rs_mod(), s) {
            out.push(new(
                &format!("mod::{}", m[0]),
                i + 1,
                "mod",
                1,
                vec![m[0].clone()],
            ));
        } else if let Some(m) = capture(rs_use(), s) {
            let symbol = m[0].rsplit("::").next().unwrap().to_owned();
            out.push(new(&m[0], i + 1, "use", 1, vec![symbol]));
        } else if let Some(m) = capture(rs_external(), s)
            .filter(|m| !["crate", "super", "self"].contains(&m[0].as_str()))
        {
            out.push(new(
                &format!("ext::{}", m[0]),
                i + 1,
                "ext-use",
                1,
                vec![m[0].clone()],
            ));
        } else if let Some(m) = capture(rs_crate(), s) {
            out.push(new(
                &format!("ext::{}", m[0]),
                i + 1,
                "ext-use",
                1,
                vec![m[0].clone()],
            ));
        }
    }
    out
}
#[derive(Clone)]
struct Token {
    kind: &'static str,
    value: String,
    line: usize,
}
fn js_tokens(text: &str) -> Vec<Token> {
    let clean = strip_comments(text);
    let chars: Vec<char> = clean.chars().collect();
    let (mut tokens, mut i, mut line) = (Vec::<Token>::new(), 0, 1);
    while i < chars.len() {
        let c = chars[i];
        if c == '\n' {
            line += 1;
            i += 1;
            continue;
        }
        if matches!(c, '\'' | '"' | '`') {
            let start = line;
            let mut value = String::new();
            let mut escaped = false;
            i += 1;
            while i < chars.len() {
                let current = chars[i];
                if current == '\n' {
                    line += 1;
                    if c != '`' && !escaped {
                        i += 1;
                        break;
                    }
                }
                if escaped {
                    value.push(current);
                    escaped = false;
                    i += 1;
                    continue;
                }
                if current == '\\' {
                    escaped = true;
                    i += 1;
                    continue;
                }
                if current == c {
                    i += 1;
                    break;
                }
                value.push(current);
                i += 1;
            }
            tokens.push(Token {
                kind: if c == '`' { "tpl" } else { "str" },
                value,
                line: start,
            });
            continue;
        }
        if c == '/' {
            let prev = tokens.last();
            let can_regex = prev.is_none_or(|p| {
                (p.kind == "punc" && "(=,:[!&|?;{".contains(&p.value))
                    || (p.kind == "id" && p.value == "return")
            });
            if can_regex {
                i += 1;
                let mut in_class = false;
                while i < chars.len() && chars[i] != '\n' {
                    if chars[i] == '\\' {
                        i += 2;
                    } else if chars[i] == '[' {
                        in_class = true;
                        i += 1;
                    } else if chars[i] == ']' {
                        in_class = false;
                        i += 1;
                    } else if chars[i] == '/' && !in_class {
                        i += 1;
                        break;
                    } else {
                        i += 1;
                    }
                }
                while i < chars.len() && chars[i].is_ascii_alphabetic() {
                    i += 1;
                }
                tokens.push(Token {
                    kind: "re",
                    value: "/re/".into(),
                    line,
                });
                continue;
            }
        }
        if c.is_ascii_alphabetic() || c == '_' || c == '$' {
            let start = i;
            i += 1;
            while i < chars.len()
                && (chars[i].is_ascii_alphanumeric() || matches!(chars[i], '_' | '$'))
            {
                i += 1;
            }
            tokens.push(Token {
                kind: "id",
                value: chars[start..i].iter().collect(),
                line,
            });
            continue;
        }
        if !js_whitespace(c) {
            tokens.push(Token {
                kind: "punc",
                value: c.to_string(),
                line,
            });
        }
        i += 1;
    }
    tokens
}
// Relative specifiers may legally contain spaces (`./b file.ts`); bare whitespace specs cannot resolve to a package in practice, newlines never legitimate.
fn valid_spec(s: &str) -> bool {
    if s.is_empty() || s.contains(['\r', '\n']) {
        return false;
    }
    if s.chars().any(js_whitespace) {
        return s.starts_with("./") || s.starts_with("../");
    }
    true
}
fn symbols(clause: &str) -> Vec<String> {
    if let Some(open) = clause.find('{') {
        if let Some(close) = clause[open + 1..].find('}') {
            return clause[open + 1..open + 1 + close]
                .split(',')
                .map(js_trim)
                .filter(|s| !s.is_empty() && !s.starts_with("type "))
                .map(|s| js_trim(&before_as(s, true)).into())
                .collect();
        }
    }
    let trimmed = js_trim(clause);
    let mut chars = trimmed.chars();
    if !chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_' || c == '$')
    {
        return vec![];
    }
    vec![trimmed
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '$')
        .collect()]
}
fn js_imports(text: &str) -> Vec<Import> {
    let tokens = js_tokens(text);
    let mut out = Vec::new();
    for (t, tok) in tokens.iter().enumerate() {
        let prev = t.checked_sub(1).and_then(|i| tokens.get(i));
        if tok.kind == "id" && (tok.value == "import" || tok.value == "export") {
            if prev.is_some_and(|p| p.value == "." || p.value == ":") {
                continue;
            }
            let Some(next) = tokens.get(t + 1) else {
                continue;
            };
            if tok.value == "import" && next.kind == "str" {
                if valid_spec(&next.value) {
                    out.push(new(&next.value, tok.line, "import", 1, vec![]));
                }
                continue;
            }
            if tok.value == "import" && next.value == "(" {
                if let Some(arg) = tokens
                    .get(t + 2)
                    .filter(|a| a.kind == "str" && valid_spec(&a.value))
                {
                    out.push(new(&arg.value, tok.line, "dynamic-import", 1, vec![]));
                }
                continue;
            }
            // `import type from`/comma are value imports of a default binding literally named `type` (TS lookahead)
            let is_type = next.kind == "id"
                && next.value == "type"
                && !tokens
                    .get(t + 2)
                    .is_some_and(|v| v.value == "from" || v.value == ",");
            let cursor = t + 1 + usize::from(is_type);
            if tok.value == "export"
                && !tokens
                    .get(cursor)
                    .is_some_and(|v| v.value == "*" || v.value == "{")
            {
                continue;
            }
            let mut parts = Vec::new();
            let mut found = None;
            for k in cursor..tokens.len().min(cursor + 500) {
                let c = &tokens[k];
                if c.value == ";" || c.value == "=" {
                    break;
                }
                if c.kind == "id"
                    && c.value == "from"
                    && tokens.get(k + 1).is_some_and(|n| n.kind == "str")
                {
                    found = Some(k);
                    break;
                }
                parts.push(c.value.as_str());
            }
            if let Some(k) = found.filter(|k| !is_type && valid_spec(&tokens[k + 1].value)) {
                let clause = parts.join(" ");
                let trimmed = js_trim(&clause);
                if trimmed.starts_with('{') && trimmed.ends_with('}') {
                    let items: Vec<_> = trimmed[1..trimmed.len() - 1]
                        .split(',')
                        .map(js_trim)
                        .filter(|s| !s.is_empty())
                        .collect();
                    if !items.is_empty() && items.iter().all(|s| s.starts_with("type ")) {
                        continue;
                    }
                }
                let syms = symbols(&clause);
                let weight = if clause.contains('{') {
                    syms.len().max(1)
                } else {
                    1
                };
                out.push(new(
                    &tokens[k + 1].value,
                    tok.line,
                    &tok.value,
                    weight,
                    syms,
                ));
            }
        } else if tok.kind == "id" && tok.value == "require" && prev.is_none_or(|p| p.value != ".")
        {
            if let (Some(open), Some(arg), Some(close)) =
                (tokens.get(t + 1), tokens.get(t + 2), tokens.get(t + 3))
            {
                if open.value == "("
                    && arg.kind == "str"
                    && close.value == ")"
                    && valid_spec(&arg.value)
                {
                    out.push(new(&arg.value, tok.line, "require", 1, vec![]));
                }
            }
        }
    }
    out
}
pub fn extract_raw_imports(rel: &str, text: &str) -> Imports {
    let base = rel.rsplit('/').next().unwrap_or(rel);
    let ext = base
        .rfind('.')
        .filter(|i| *i > 0)
        .map(|i| base[i..].to_ascii_lowercase())
        .unwrap_or_default();
    let (lang, imports) = match ext.as_str() {
        ".ts" | ".tsx" | ".mts" | ".cts" | ".js" | ".jsx" | ".mjs" | ".cjs" => {
            (Some("js"), js_imports(text))
        }
        ".py" | ".pyi" => (Some("py"), py_imports(text)),
        ".go" => (Some("go"), go_imports(text)),
        ".rs" => (Some("rs"), rust_imports(text)),
        _ => (None, vec![]),
    };
    Imports { lang, imports }
}
