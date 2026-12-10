//! File-local static UI checks, excluding project discovery, snapshots and browser rendering.
use crate::{
    color::{contrast_ratio, parse_color},
    patterns,
};
use regress::Regex;
use slop_core::{
    baseline::{js_trim, js_whitespace},
    Finding, Severity,
};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::OnceLock,
};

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
macro_rules! local {
    ($name:ident, $source:literal $(, $flags:literal)?) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| Regex::with_flags($source, concat!($( $flags )?)).expect("invalid UI regex"))
        }
    };
}
pattern!(extension, UI_EXT_RE);
pattern!(allow, ALLOW_DIRECTIVE_RE);
pattern!(override_re, REFLEX_OVERRIDE_RE);
pattern!(placeholder, PLACEHOLDER_RE);
pattern!(placeholder_name, PLACEHOLDER_NAME_RE);
pattern!(todo_word, TODO_WORD_RE);
pattern!(todo_line_comment, TODO_LINE_COMMENT_RE);
pattern!(todo_text, TODO_TEXT_RE);
pattern!(line_todo, LINE_TODO_RE);
pattern!(html_doc, HTML_DOC_RE);
pattern!(meta_tag, META_TAG_RE);
pattern!(meta_name_attr, META_NAME_ATTR_RE);
pattern!(meta_content_attr, META_CONTENT_ATTR_RE);
pattern!(vp_user_scalable, VP_USER_SCALABLE_RE);
pattern!(vp_max_scale, VP_MAX_SCALE_RE);
pattern!(dead_link, DEAD_LINK_RE);
pattern!(href_value, HREF_VALUE_RE);
pattern!(input_tag, INPUT_TAG_RE);
pattern!(input_placeholder, INPUT_PLACEHOLDER_RE);
pattern!(input_name, INPUT_NAME_RE);
pattern!(input_id, INPUT_ID_RE);
pattern!(input_type_hidden, INPUT_TYPE_HIDDEN_RE);
pattern!(label_tag, LABEL_TAG_RE);
pattern!(label_for, LABEL_FOR_RE);
pattern!(motion_all, MOTION_ALL_RE);
pattern!(motion_layout, MOTION_LAYOUT_RE);
pattern!(gradient, GRADIENT_TEXT_RE);
pattern!(purple, PURPLE_WASH_RE);
pattern!(stripe, CARD_STRIPE_RE);
pattern!(bounce, BOUNCE_BEZIER_RE);
pattern!(glow, NEON_GLOW_RE);
pattern!(radius, BIG_RADIUS_RE);
pattern!(emoji, EMOJI_ICON_RE);
pattern!(oops, COPY_OOPS_RE);
pattern!(clock, COPY_LIVE_CLOCK_RE);
pattern!(benefit, COPY_BENEFIT_RE);
pattern!(fake_stat, COPY_FAKE_STAT_RE);
pattern!(script_style_block, SCRIPT_STYLE_BLOCK_RE);
pattern!(copy_text, COPY_TEXT_RE);
pattern!(cta_element, CTA_ELEMENT_RE);
pattern!(html_tag_strip, HTML_TAG_STRIP_RE);
pattern!(stock_image, STOCK_IMAGE_RE);
pattern!(heading_element, HEADING_ELEMENT_RE);
pattern!(heading_emoji, HEADING_EMOJI_RE);
pattern!(filler_copy, FILLER_COPY_RE);
pattern!(testimonial_template, TESTIMONIAL_TEMPLATE_RE);
pattern!(prop_bool_name, PROP_BOOL_NAME_RE);
pattern!(token_var_ref, TOKEN_VAR_REF_RE);
pattern!(token_var_use, TOKEN_VAR_USE_RE);
pattern!(token_hex, TOKEN_HEX_RE);
pattern!(token_colorfn, TOKEN_COLORFN_RE);
pattern!(token_px, TOKEN_PX_RE);
pattern!(token_class, TOKEN_CLASS_RE);
pattern!(token_quoted, TOKEN_QUOTED_RE);
pattern!(token_arb, TOKEN_ARBITRARY_RE);
pattern!(token_arb_dim, TOKEN_ARB_DIM_RE);
pattern!(token_scale_prop, TOKEN_SCALE_PROP_RE);
pattern!(token_dim_prop, TOKEN_DIM_PROP_RE);
pattern!(token_scale_util, TOKEN_SCALE_UTIL_RE);
pattern!(token_dim_util, TOKEN_DIM_UTIL_RE);
pattern!(token_color_util, TOKEN_COLOR_UTIL_RE);
pattern!(token_radius_util, TOKEN_RADIUS_UTIL_RE);
pattern!(token_css_comment, TOKEN_CSS_COMMENT_RE);
pattern!(token_url_strip, TOKEN_URL_STRIP_RE);
pattern!(token_js_comment, TOKEN_JS_COMMENT_RE);
pattern!(token_style_attr, TOKEN_STYLE_ATTR_RE);
pattern!(token_style_obj, TOKEN_STYLE_OBJ_RE);
pattern!(token_style_pair, TOKEN_STYLE_PAIR_RE);
pattern!(token_camel_prop, TOKEN_CAMEL_PROP_RE);
pattern!(css_var, CSS_VAR_DEF_RE);
local!(css_ext, r"\.(?:css|scss)$", "i");
local!(markup_ext, r"\.(?:html|htm|jsx|tsx|vue|svelte|astro)$", "i");
local!(props_ext, r"\.(?:jsx|tsx|vue|svelte)$", "i");
local!(focus, r":focus-visible\b|focus-visible:");
local!(style_blocks, r"<style\b[^>]*>([\s\S]*?)</style>", "i");
local!(images, r"<img\b([^>]*)>", "i");
local!(alt, r"\balt\s*=");
local!(spread, r"\{\s*\.\.\.");
local!(aria_hidden, r#"\baria-hidden\s*=\s*["']true["']"#, "i");
local!(
    root_selector,
    r"(?:^|[\s,])(?:html|body|:root)(?:[\s,]|$)",
    "i"
);
local!(
    button_selector,
    r#"(?:^|[\s,])(?:button|a|\.btn|\[role=["']?button["']?\])(?:[\s,.:]|$)"#,
    "i"
);
local!(px, r"^(\d+(?:\.\d+)?)px$", "i");
local!(outline, r"\boutline\s*:\s*(?:none|0)\b", "i");
local!(html_full, r#"<html\b((?:"[^"]*"|'[^']*'|[^>"'])*)>"#, "i");
local!(lang, r"\blang\s*=");
local!(style_inline, r#"\bstyle\s*=\s*"([^"]+)""#, "i");
local!(
    jsx_style,
    r#"color\s*:\s*["']([^"']+)["'][^}\n]*backgroundColor\s*:\s*["']([^"']+)["']|backgroundColor\s*:\s*["']([^"']+)["'][^}\n]*color\s*:\s*["']([^"']+)["']"#,
    "i"
);
local!(
    radius_exempt,
    r"(?:pill|badge|avatar|circle|chip|toggle|switch|rounded-full)",
    "i"
);
local!(
    props_block,
    r"(?:interface\s+\w*Props\b[^{]*\{|type\s+\w*Props\b[^=]*=\s*\{)([\s\S]{0,1500}?)\}"
);
local!(prop_bool_type, r"(\w+)\??\s*:\s*boolean\b");
local!(at_container, r"^@(?:media|supports|layer|container)\b", "i");
local!(label_open, r"<label", "i");
local!(label_close, r"</label", "i");
local!(color_key, r"(?:color|text|fg|bg|surface|accent|brand)", "i");
local!(radius_key, r"radius", "i");
local!(token_dim_val, r"^(-?\d+(?:\.\d+)?)(px|rem)$", "i");

#[derive(Debug)]
struct Hit {
    offset: usize,
    whole: String,
    groups: Vec<Option<String>>,
}
fn all(re: &Regex, text: &str) -> Vec<Hit> {
    let units: Vec<_> = text.encode_utf16().collect();
    re.find_from_ucs2(&units, 0)
        .map(|m| Hit {
            offset: m.range.start,
            whole: String::from_utf16_lossy(&units[m.range]),
            groups: m
                .captures
                .into_iter()
                .map(|r| r.map(|r| String::from_utf16_lossy(&units[r])))
                .collect(),
        })
        .collect()
}
fn first(re: &Regex, text: &str) -> Option<Hit> {
    all(re, text).into_iter().next()
}
fn test(re: &Regex, text: &str) -> bool {
    re.find_from_ucs2(&text.encode_utf16().collect::<Vec<_>>(), 0)
        .next()
        .is_some()
}
fn test_unicode(re: &Regex, text: &str) -> bool {
    re.find_from_utf16(&text.encode_utf16().collect::<Vec<_>>(), 0)
        .next()
        .is_some()
}
fn line_at(text: &str, offset: usize) -> usize {
    text.encode_utf16()
        .take(offset)
        .filter(|c| *c == 10)
        .count()
}
fn js_snippet(s: &str, len: usize) -> String {
    String::from_utf16_lossy(&js_trim(s).encode_utf16().take(len).collect::<Vec<_>>())
}
fn tokens(s: &str) -> HashSet<String> {
    js_trim(s)
        .split(|c| js_whitespace(c) || c == ',')
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}
fn allowed_tokens(line: &str) -> Option<HashSet<String>> {
    let hit = first(allow(), line)?;
    let body = hit.groups.into_iter().flatten().next().unwrap_or_default();
    let body = js_trim(&body);
    Some(if body.is_empty() {
        HashSet::from(["*".into()])
    } else {
        tokens(body)
    })
}
fn is_allowed(lines: &[&str], index: usize, rule: &str, file: &HashSet<String>) -> bool {
    let has = |set: &HashSet<String>| set.contains("*") || set.contains(rule);
    if has(file) || allowed_tokens(lines[index]).is_some_and(|s| has(&s)) {
        return true;
    }
    index > 0
        && (lines[index - 1]
            .to_ascii_lowercase()
            .contains("ignore-next-line")
            || lines[index - 1].to_ascii_lowercase().contains("slop-allow"))
        && allowed_tokens(lines[index - 1]).is_some_and(|s| has(&s))
}

/// A discovered design token with provenance (DESIGN.md, DTCG JSON, Tailwind, CSS var).
#[derive(Clone, Debug)]
pub struct DesignToken {
    pub value: String,
    pub r#type: Option<String>,
    pub group: Option<String>,
    pub source: String,
    pub kind: &'static str,
}

/// Ordered variables retain the project hint order used by the Node scanner.
#[derive(Default)]
pub struct ProjectContext {
    pub css_vars: Vec<(String, String)>,
    pub allow_tokens: HashSet<String>,
    pub sources: Vec<String>,
    pub design_md: Option<String>,
    pub tokens: Vec<(String, DesignToken)>,
}
fn fix_hint(rule: &str, project: Option<&ProjectContext>) -> Option<String> {
    let project = project?;
    let colors: Vec<_> = project
        .css_vars
        .iter()
        .filter(|(key, _)| test(color_key(), key))
        .take(3)
        .map(|(key, _)| key.as_str())
        .collect();
    let radii: Vec<_> = project
        .css_vars
        .iter()
        .filter(|(key, _)| test(radius_key(), key))
        .take(2)
        .map(|(key, _)| key.as_str())
        .collect();
    let src = project
        .sources
        .first()
        .map_or(String::new(), |s| format!(" ({s})"));
    if rule == "ui/wcag-contrast" && !colors.is_empty() {
        return Some(format!(
            "replace low-contrast pair with project tokens {}{src} to meet WCAG AA",
            colors.join(", ")
        ));
    }
    if rule == "ui/ai-visual-tells" {
        let vars: Vec<_> = colors.iter().chain(radii.iter()).take(3).copied().collect();
        if !vars.is_empty() {
            return Some(format!(
                "use project design tokens {}{src} instead of generic AI styling",
                vars.join(", ")
            ));
        }
        if let Some(path) = &project.design_md {
            return Some(format!("follow palette & typography defined in {path}"));
        }
    }
    let src = project
        .sources
        .first()
        .map_or(String::new(), |s| format!(" ({s})"));
    if rule == "ui/token-broken-ref" {
        return Some(format!(
            "define the custom property in the theme or fix the var() name{src}"
        ));
    }
    if rule.starts_with("ui/token-") {
        let names: Vec<_> = project.tokens.iter().take(3).map(|(k, _)| k.as_str()).collect();
        if !names.is_empty() {
            return Some(format!(
                "replace the raw value with a declared token ({}){src}",
                names.join(", ")
            ));
        }
        return Some(format!(
            "replace the raw value with a token declared in the project theme{src}"
        ));
    }
    None
}
fn extract_vars(text: &str, vars: &mut HashMap<String, String>) {
    for hit in all(css_var(), text) {
        let key = js_trim(hit.groups[0].as_deref().unwrap_or(""));
        let val = js_trim(hit.groups[1].as_deref().unwrap_or(""));
        if !key.is_empty() && !val.is_empty() {
            vars.insert(key.into(), val.into());
        }
    }
}
struct Block {
    selector: String,
    body: String,
    line_no: usize,
}
fn css_blocks(text: &str, base: usize) -> Vec<Block> {
    let bytes = text.as_bytes();
    let (mut depth, mut header, mut start, mut selector, mut comment, mut i) =
        (0_i32, 0, 0, String::new(), false, 0);
    let mut blocks = Vec::new();
    while i < bytes.len() {
        if comment {
            if bytes[i..].starts_with(b"*/") {
                comment = false;
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if bytes[i..].starts_with(b"/*") {
            comment = true;
            i += 2;
            continue;
        }
        if bytes[i] == b'{' {
            if depth == 0 {
                selector = js_trim(&text[header..i]).into();
                start = i + 1;
            }
            depth += 1;
        } else if bytes[i] == b'}' {
            depth -= 1;
            if depth == 0 {
                let line = base + text[..start].bytes().filter(|b| *b == b'\n').count() + 1;
                let body = &text[start..i];
                if test(at_container(), &selector) {
                    blocks.extend(css_blocks(body, line - 1));
                } else if !selector.starts_with('@') {
                    blocks.push(Block {
                        selector: selector.clone(),
                        body: body.into(),
                        line_no: line,
                    });
                }
                header = i + 1;
            } else if depth < 0 {
                depth = 0;
            }
        }
        i += 1;
    }
    blocks
}
fn declarations(body: &str) -> HashMap<String, String> {
    let mut props = HashMap::new();
    for part in body.split(';') {
        if let Some((key, val)) = part.split_once(':') {
            let key = js_trim(key).to_lowercase();
            let val = js_trim(val);
            if !key.is_empty() && !val.is_empty() {
                props.insert(key, val.into());
            }
        }
    }
    props
}
fn px_value(s: Option<&String>) -> Option<f64> {
    let hit = first(px(), js_trim(s?.as_str()))?;
    hit.groups[0].as_ref()?.parse().ok()
}
fn first_color(raw: &str, vars: &HashMap<String, String>) -> Option<crate::color::Color> {
    parse_color(raw, vars).or_else(|| raw.split(js_whitespace).find_map(|s| parse_color(s, vars)))
}
struct Scanner<'a> {
    rel: &'a str,
    lines: &'a [&'a str],
    file: HashSet<String>,
    project: Option<&'a ProjectContext>,
    findings: Vec<Finding>,
}
impl Scanner<'_> {
    fn push(
        &mut self,
        rule: &str,
        severity: Severity,
        idx: usize,
        reason: String,
        hint: Option<String>,
    ) {
        let idx = idx.min(self.lines.len() - 1);
        if is_allowed(self.lines, idx, rule, &self.file) {
            return;
        }
        let mut finding = Finding::new(
            self.rel,
            rule,
            severity,
            idx + 1,
            vec![self.lines[idx].into()],
        )
        .with_reason(reason);
        finding.fix_hint = hint;
        self.findings.push(finding);
    }
    fn contrast(
        &mut self,
        props: &HashMap<String, String>,
        idx: usize,
        vars: &HashMap<String, String>,
    ) {
        let Some(fg) = props.get("color") else {
            return;
        };
        let Some(bg) = props
            .get("background-color")
            .or_else(|| props.get("background"))
        else {
            return;
        };
        let Some(ratio) = contrast_ratio(first_color(fg, vars), first_color(bg, vars)) else {
            return;
        };
        let size = px_value(props.get("font-size")).unwrap_or(16.0);
        let weight = props.get("font-weight").map_or("400", String::as_str);
        let bold = weight == "bold" || weight.parse::<f64>().is_ok_and(|w| w >= 700.0);
        let threshold = if size >= 24.0 || (size >= 18.66 && bold) {
            3.0
        } else {
            4.5
        };
        if ratio < threshold {
            self.push(
                "ui/wcag-contrast",
                Severity::Error,
                idx,
                format!("contrast {ratio:.2}:1 < {threshold}:1 ({fg} on {bg})"),
                fix_hint("ui/wcag-contrast", self.project),
            );
        }
    }
}

/// Blanks `<!-- -->`, `/* */` and `{/* */}` comment spans so visible-text checks skip them.
fn blank_markup_comments(lines: &[&str]) -> Vec<String> {
    let mut out = vec![String::new(); lines.len()];
    let mut close_tok: Option<&str> = None;
    for (i, raw) in lines.iter().enumerate() {
        let raw = *raw;
        let (mut res, mut pos) = (String::new(), 0usize);
        loop {
            if let Some(tok) = close_tok {
                match raw[pos..].find(tok) {
                    None => break,
                    Some(end) => {
                        res.push_str(&" ".repeat(end + tok.len()));
                        pos += end + tok.len();
                        close_tok = None;
                    }
                }
                continue;
            }
            let c1 = raw[pos..].find("<!--");
            let c2 = raw[pos..].find("/*");
            let open = match (c1, c2) {
                (None, None) => {
                    res.push_str(&raw[pos..]);
                    break;
                }
                (Some(a), None) | (None, Some(a)) => a,
                (Some(a), Some(b)) => a.min(b),
            };
            let is_html = c1 == Some(open);
            let (opener_len, tok) = if is_html { (4usize, "-->") } else { (2usize, "*/") };
            res.push_str(&raw[pos..pos + open]);
            res.push_str(&" ".repeat(opener_len));
            pos += open + opener_len;
            match raw[pos..].find(tok) {
                None => {
                    close_tok = Some(tok);
                    break;
                }
                Some(end) => {
                    res.push_str(&" ".repeat(end + tok.len()));
                    pos += end + tok.len();
                }
            }
        }
        out[i] = res;
    }
    out
}

fn regex_replace_all(re: &Regex, text: &str, replacement: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let repl: Vec<u16> = replacement.encode_utf16().collect();
    let mut out: Vec<u16> = Vec::with_capacity(units.len());
    let mut pos = 0usize;
    for m in re.find_from_ucs2(&units, 0) {
        out.extend_from_slice(&units[pos..m.range.start]);
        out.extend_from_slice(&repl);
        pos = m.range.end;
    }
    out.extend_from_slice(&units[pos..]);
    String::from_utf16_lossy(&out)
}

fn blank_script_style_blocks(text: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut out = units.clone();
    for m in script_style_block().find_from_ucs2(&units, 0) {
        for i in m.range.clone() {
            if units[i] != 0x0A {
                out[i] = 0x20;
            }
        }
    }
    String::from_utf16_lossy(&out)
}

fn blank_js_string_contents(text: &str) -> String {
    let mut out: Vec<u16> = text.encode_utf16().collect();
    let mut quote: Option<u16> = None;
    let mut escaped = false;
    for unit in &mut out {
        let ch = *unit;
        match quote {
            None => {
                if ch == b'"' as u16 || ch == b'\'' as u16 || ch == b'`' as u16 {
                    quote = Some(ch);
                }
            }
            Some(q) => {
                if escaped {
                    escaped = false;
                    if ch != 0x0A {
                        *unit = 0x20;
                    }
                } else if ch == b'\\' as u16 {
                    escaped = true;
                    *unit = 0x20;
                } else if ch == q {
                    quote = None;
                } else if ch != 0x0A {
                    *unit = 0x20;
                }
            }
        }
    }
    String::from_utf16_lossy(&out)
}

fn replace_nbsp(value: &str) -> String {
    let lower = value.to_ascii_lowercase();
    let mut out = String::with_capacity(value.len());
    let mut pos = 0usize;
    while let Some(found) = lower[pos..].find("&nbsp;") {
        let at = pos + found;
        out.push_str(&value[pos..at]);
        out.push(' ');
        pos = at + 6;
    }
    out.push_str(&value[pos..]);
    out
}

fn normalize_visible_copy(value: &str) -> String {
    let mut out = String::new();
    let mut whitespace = false;
    for ch in replace_nbsp(value).chars() {
        if js_whitespace(ch) {
            whitespace = true;
        } else {
            if whitespace && !out.is_empty() {
                out.push(' ');
            }
            out.push(ch);
            whitespace = false;
        }
    }
    out
}

struct CopySegment {
    lower: String,
    line: usize,
}

fn visible_copy_segments(text: &str) -> Vec<CopySegment> {
    let cleaned = blank_script_style_blocks(text);
    let mut out = Vec::new();
    for hit in all(copy_text(), &cleaned) {
        let copy = normalize_visible_copy(hit.groups[0].as_deref().unwrap_or(""));
        if copy.is_empty() {
            continue;
        }
        out.push(CopySegment {
            lower: copy.to_lowercase(),
            line: line_at(&cleaned, hit.offset + 1),
        });
    }
    out
}

fn trim_cta_noise(value: &str) -> &str {
    value.trim_matches(|ch| {
        matches!(
            ch,
            ' ' | '\t' | '\n' | '\r' | '\u{000b}' | '\u{000c}' | '.' | '!' | '…' | '?' | '→' | '›' | '»'
        )
    })
}

fn normalize_cta_text(inner: &str) -> String {
    let stripped = regex_replace_all(html_tag_strip(), inner, " ");
    trim_cta_noise(&normalize_visible_copy(&stripped).to_lowercase()).to_owned()
}

const VAGUE_CTA_WORDS: &[&str] = &[
    "learn more",
    "read more",
    "see more",
    "get started",
    "click here",
    "try now",
    "start now",
    "подробнее",
    "узнать больше",
    "читать далее",
    "нажмите сюда",
    "приступить",
];

fn blank_css_comments(text: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut out = units.clone();
    for m in token_css_comment().find_from_ucs2(&units, 0) {
        for i in m.range.clone() {
            if units[i] != 0x0A {
                out[i] = 0x20;
            }
        }
    }
    String::from_utf16_lossy(&out)
}

fn strip_url_quotes(text: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut out: Vec<u16> = Vec::with_capacity(units.len());
    let mut pos = 0usize;
    for m in token_url_strip().find_from_ucs2(&units, 0) {
        out.extend_from_slice(&units[pos..m.range.start]);
        out.push(0x20);
        pos = m.range.end;
    }
    out.extend_from_slice(&units[pos..]);
    String::from_utf16_lossy(&out)
}

fn ui_color_literals(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for m in all(token_hex(), text) {
        out.push(m.whole.to_lowercase());
    }
    for m in all(token_colorfn(), text) {
        out.push(
            m.whole
                .to_lowercase()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" "),
        );
    }
    out
}

struct UiDecl {
    prop: String,
    value: String,
    off: usize,
}

fn iter_decls(body: &str) -> Vec<UiDecl> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    loop {
        let semi = body[pos..].find(';').map(|i| pos + i);
        let end = semi.unwrap_or(body.len());
        let part = &body[pos..end];
        if let Some(colon) = part.find(':') {
            let prop = js_trim(&part[..colon]).to_lowercase();
            let value = js_trim(&part[colon + 1..]);
            if !prop.is_empty() && !value.is_empty() {
                out.push(UiDecl {
                    prop,
                    value: value.to_string(),
                    off: pos + colon + 1,
                });
            }
        }
        match semi {
            None => break,
            Some(s) => pos = s + 1,
        }
    }
    out
}

fn camel_to_kebab(prop: &str) -> String {
    let units: Vec<u16> = prop.encode_utf16().collect();
    let mut out: Vec<u16> = Vec::with_capacity(units.len() + 4);
    let mut pos = 0usize;
    for m in token_camel_prop().find_from_ucs2(&units, 0) {
        out.extend_from_slice(&units[pos..m.range.start]);
        if let Some(g) = &m.captures[0] {
            out.extend_from_slice(&units[g.clone()]);
        }
        out.push(b'-' as u16);
        if let Some(g) = &m.captures[1] {
            out.extend_from_slice(&units[g.clone()]);
        }
        pos = m.range.end;
    }
    out.extend_from_slice(&units[pos..]);
    String::from_utf16_lossy(&out).to_lowercase()
}

fn strip_class_variants(cls: &str) -> &str {
    let cls = cls.strip_prefix('!').unwrap_or(cls);
    let lb = cls.find('[');
    let colon = cls.rfind(':');
    match (colon, lb) {
        (Some(c), Some(b)) if c < b => &cls[c + 1..],
        (Some(c), None) => &cls[c + 1..],
        _ => cls,
    }
}

fn class_has_leaf(base: &str, leaf: &str) -> bool {
    if base == leaf || base.ends_with(&format!("-{leaf}")) {
        return true;
    }
    if leaf.chars().count() <= 3
        && base.chars().count() > leaf.chars().count()
        && base.ends_with(leaf)
    {
        let before = base[..base.len() - leaf.len()].chars().next_back();
        return before.is_some_and(|c| !c.is_ascii_alphanumeric());
    }
    false
}

fn js_comment_before(text: &str, offset: usize) -> bool {
    let units: Vec<u16> = text.encode_utf16().collect();
    let end = offset.min(units.len());
    let mut start = end;
    while start > 0 && units[start - 1] != 0x0A {
        start -= 1;
    }
    let prefix = String::from_utf16_lossy(&units[start..end]);
    test(token_js_comment(), &prefix)
}

struct TokenCtx {
    is_theme: bool,
    infra: bool,
    token_count: usize,
    tok_names: HashSet<String>,
    color_keys: HashSet<String>,
    dims: HashSet<i64>,
    leaves: Vec<String>,
}

fn token_ctx(project: Option<&ProjectContext>, vars: &HashMap<String, String>, rel: &str) -> Option<TokenCtx> {
    let project = project?;
    let is_theme = project.sources.iter().any(|s| s.as_str() == rel);
    let mut tok_names: HashSet<String> = project
        .tokens
        .iter()
        .map(|(k, _)| k.clone())
        .collect();
    tok_names.extend(project.css_vars.iter().map(|(k, _)| k.clone()));
    let mut color_keys = HashSet::new();
    let mut dims = HashSet::new();
    let mut values: Vec<&str> = project
        .tokens
        .iter()
        .map(|(_, t)| t.value.as_str())
        .collect();
    values.extend(project.css_vars.iter().map(|(_, v)| v.as_str()));
    for v in values {
        if let Some(c) = parse_color(v, vars) {
            color_keys.insert(format!("{},{},{}", c.r, c.g, c.b));
        }
        if let Some(m) = first(token_dim_val(), js_trim(v)) {
            let num = m.groups[0].as_deref().unwrap_or("").parse::<f64>().unwrap_or(f64::NAN);
            let unit = m.groups[1].as_deref().unwrap_or("").to_lowercase();
            let n = num.abs() * if unit == "rem" { 16.0 } else { 1.0 };
            dims.insert((n * 100.0).round() as i64);
        }
    }
    let mut leaves = Vec::new();
    for (name, t) in &project.tokens {
        if t.kind != "tailwind" {
            continue;
        }
        let parts: Vec<&str> = name.split('.').collect();
        if parts.len() > 2 && parts[0] == "tailwind" {
            leaves.push(parts[2..].join("-"));
        }
    }
    let infra = !project.sources.is_empty() || !tok_names.is_empty();
    Some(TokenCtx {
        is_theme,
        infra,
        token_count: tok_names.len(),
        tok_names,
        color_keys,
        dims,
        leaves,
    })
}

#[derive(Default)]
struct TokenLineEvents {
    colors: Vec<String>,
    dims: Vec<(String, bool, i64)>,
}

fn add_token_decl_lits(
    prop: &str,
    value: &str,
    idx: usize,
    events: &mut BTreeMap<usize, TokenLineEvents>,
) {
    let p = js_trim(prop).to_lowercase();
    if p.is_empty() || p.starts_with("--") {
        return;
    }
    let clean = strip_url_quotes(value);
    for lit in ui_color_literals(&clean) {
        events.entry(idx).or_default().colors.push(lit);
    }
    if !test(token_dim_prop(), &p) {
        return;
    }
    for m in all(token_px(), &clean) {
        let num = m.groups[0].as_deref().unwrap_or("").parse::<f64>().unwrap_or(f64::NAN);
        let unit = m.groups[1].as_deref().unwrap_or("").to_lowercase();
        let px = num.abs() * if unit == "rem" { 16.0 } else { 1.0 };
        if px >= 4.0 {
            events.entry(idx).or_default().dims.push((
                m.whole.clone(),
                test(token_scale_prop(), &p),
                (px * 100.0).round() as i64,
            ));
        }
    }
}

pub fn is_ui_file(rel: &str) -> bool {
    test(extension(), &rel.replace('\\', "/"))
}

/// Runs static checks on one file. Callers supply any project-wide design context.
pub fn check_ui_file(rel: &str, text: &str, project: Option<&ProjectContext>) -> Vec<Finding> {
    let rel = rel.replace('\\', "/");
    let normalized = text.replace("\r\n", "\n");
    let lines: Vec<_> = normalized.split('\n').collect();
    let mut file = HashSet::new();
    for raw in lines.iter().take(20) {
        if let Some(hit) = first(override_re(), raw) {
            if js_trim(hit.groups[1].as_deref().unwrap_or(""))
                .encode_utf16()
                .count()
                >= 3
            {
                for id in tokens(hit.groups[0].as_deref().unwrap_or("")) {
                    if ["ui/ai-visual-tells", "ui/copy-slop", "ui/boolean-prop-hell"]
                        .contains(&id.as_str())
                    {
                        file.insert(id);
                    }
                }
            }
        }
        if raw
            .to_ascii_lowercase()
            .contains("stop-ai-slop-ignore-file")
        {
            if let Some(t) = allowed_tokens(raw) {
                file.extend(t);
            }
        }
    }
    let mut vars: HashMap<String, String> =
        project.map_or_else(HashMap::new, |p| p.css_vars.iter().cloned().collect());
    extract_vars(text, &mut vars);
    let focus_visible = test(focus(), text);
    let css = test(css_ext(), &rel);
    let markup = test(markup_ext(), &rel);
    let mut scan = Scanner {
        rel: &rel,
        lines: &lines,
        file,
        project,
        findings: Vec::new(),
    };
    let segments: Vec<(usize, String)> = if css {
        vec![(0, text.to_owned())]
    } else if markup {
        all(style_blocks(), text)
            .into_iter()
            .map(|h| {
                (
                    line_at(text, h.offset),
                    h.groups[0].clone().unwrap_or_default(),
                )
            })
            .collect()
    } else {
        vec![]
    };
    for (offset, segment) in segments.iter() {
        let offset = *offset;
        for block in css_blocks(segment, 0) {
            let props = declarations(&block.body);
            let idx = offset + block.line_no - 1;
            scan.contrast(&props, idx, &vars);
            if test(root_selector(), &block.selector) {
                if let Some(size) = px_value(props.get("font-size")).filter(|v| *v < 11.0) {
                    scan.push(
                        "ui/a11y-basics",
                        Severity::Error,
                        idx,
                        format!("root/body font-size {size}px < 11px"),
                        None,
                    );
                }
            }
            if test(button_selector(), &block.selector) {
                if let (Some(w), Some(h)) =
                    (px_value(props.get("width")), px_value(props.get("height")))
                {
                    let min_w = px_value(props.get("min-width")).unwrap_or(0.0);
                    let min_h = px_value(props.get("min-height")).unwrap_or(0.0);
                    if w < 44.0 && h < 44.0 && min_w < 44.0 && min_h < 44.0 {
                        scan.push(
                            "ui/a11y-basics",
                            Severity::Error,
                            idx,
                            format!("interactive target {w}x{h}px < 44px ({})", block.selector),
                            None,
                        );
                    }
                }
            }
        }
    }
    let visible_lines: Vec<String> = if markup {
        blank_markup_comments(&lines)
    } else {
        Vec::new()
    };
    let taste_scan_text = if markup {
        blank_script_style_blocks(&visible_lines.join("\n"))
    } else {
        String::new()
    };
    let jsx_like = {
        let lower = rel.to_lowercase();
        lower.ends_with(".jsx") || lower.ends_with(".tsx")
    };
    let tag_scan_text = if markup && jsx_like {
        blank_js_string_contents(&taste_scan_text)
    } else {
        taste_scan_text.clone()
    };
    let copy_segments = if markup {
        visible_copy_segments(&taste_scan_text)
    } else {
        Vec::new()
    };
    let stock_scan_lines: Vec<String> = if css {
        blank_css_comments(text)
            .split('\n')
            .map(str::to_owned)
            .collect()
    } else if markup {
        visible_lines.clone()
    } else {
        lines.iter().map(|line| (*line).to_owned()).collect()
    };
    if markup {
        for hit in all(cta_element(), &taste_scan_text) {
            let cta_text = normalize_cta_text(hit.groups[0].as_deref().unwrap_or(""));
            if VAGUE_CTA_WORDS.contains(&cta_text.as_str()) {
                scan.push(
                    "ui/vague-cta",
                    Severity::Advisory,
                    line_at(&taste_scan_text, hit.offset),
                    format!("bare CTA text \"{cta_text}\""),
                    None,
                );
            }
        }
        for hit in all(heading_element(), &taste_scan_text) {
            if test_unicode(heading_emoji(), hit.groups[0].as_deref().unwrap_or("")) {
                scan.push(
                    "ui/emoji-heading",
                    Severity::Advisory,
                    line_at(&taste_scan_text, hit.offset),
                    "emoji inside heading text".into(),
                    None,
                );
            }
        }
        let mut exclamation_lines = Vec::new();
        for segment in &copy_segments {
            if segment.lower.contains('!') || segment.lower.contains('！') {
                exclamation_lines.push(segment.line);
            }
            if test_unicode(filler_copy(), &segment.lower) {
                scan.push(
                    "ui/filler-words",
                    Severity::Advisory,
                    segment.line,
                    "marketing filler wording in visible copy".into(),
                    None,
                );
            }
            if test_unicode(testimonial_template(), &segment.lower) {
                scan.push(
                    "ui/testimonial-template",
                    Severity::Advisory,
                    segment.line,
                    "canned testimonial praise template".into(),
                    None,
                );
            }
        }
        if exclamation_lines.len() >= 2 {
            scan.push(
                "ui/exclamation-density",
                Severity::Advisory,
                exclamation_lines[0],
                format!(
                    "{} exclamation-marked copy fragments",
                    exclamation_lines.len()
                ),
                None,
            );
        }
    }
    if markup {
        for hit in all(images(), &tag_scan_text) {
            let attrs = hit.groups[0].as_deref().unwrap_or("");
            if !test(alt(), attrs) && !test(spread(), attrs) && !test(aria_hidden(), attrs) {
                scan.push(
                    "ui/a11y-basics",
                    Severity::Error,
                    line_at(text, hit.offset),
                    "<img> missing alt attribute".into(),
                    None,
                );
            }
        }
        if let Some(doc) = first(html_doc(), &tag_scan_text) {
            let mut viewport_seen = false;
            for hit in all(meta_tag(), &tag_scan_text) {
                let Some(nm) = first(meta_name_attr(), &hit.whole) else {
                    continue;
                };
                if js_trim(nm.groups[0].as_deref().unwrap_or("")).to_lowercase() != "viewport" {
                    continue;
                }
                viewport_seen = true;
                let content = first(meta_content_attr(), &hit.whole)
                    .and_then(|c| {
                        c.groups
                            .iter()
                            .flatten()
                            .next()
                            .cloned()
                    })
                    .unwrap_or_default();
                let idx = line_at(text, hit.offset);
                if test(vp_user_scalable(), &content) {
                    scan.push(
                        "ui/viewport-meta",
                        Severity::Error,
                        idx,
                        "viewport meta disables pinch zoom (user-scalable=no)".into(),
                        None,
                    );
                } else if let Some(ms) = first(vp_max_scale(), &content) {
                    let value = ms.groups[0].as_deref().unwrap_or("");
                    if value.parse::<f64>().is_ok_and(|v| v <= 1.0) {
                        scan.push(
                            "ui/viewport-meta",
                            Severity::Error,
                            idx,
                            format!("viewport meta caps zoom at maximum-scale={value}"),
                            None,
                        );
                    }
                }
            }
            if !viewport_seen {
                scan.push(
                    "ui/viewport-meta",
                    Severity::Error,
                    line_at(text, doc.offset),
                    "full HTML document missing <meta name=\"viewport\">".into(),
                    None,
                );
            }
        }
        for hit in all(dead_link(), &tag_scan_text) {
            let href = first(href_value(), &hit.whole)
                .and_then(|h| h.groups[0].clone())
                .unwrap_or_default();
            let href_units: Vec<u16> = js_trim(&href).encode_utf16().take(60).collect();
            let href = String::from_utf16_lossy(&href_units);
            scan.push(
                "ui/dead-link",
                Severity::Warning,
                line_at(text, hit.offset),
                format!("dead link href=\"{href}\""),
                None,
            );
        }
        let label_fors: HashSet<String> = all(label_tag(), &tag_scan_text)
            .iter()
            .filter_map(|lm| first(label_for(), &lm.whole))
            .flat_map(|fm| fm.groups.into_iter().flatten())
            .collect();
        let label_opens: Vec<usize> = all(label_open(), &tag_scan_text)
            .into_iter()
            .map(|h| h.offset)
            .collect();
        let label_closes: Vec<usize> = all(label_close(), &tag_scan_text)
            .into_iter()
            .map(|h| h.offset)
            .collect();
        let last_before = |v: &[usize], off: usize| -> i64 {
            v.partition_point(|o| *o < off) as i64 - 1
        };
        for hit in all(input_tag(), &tag_scan_text) {
            let tag = &hit.whole;
            if !test(input_placeholder(), tag)
                || test(input_type_hidden(), tag)
                || test(input_name(), tag)
            {
                continue;
            }
            let input_id = first(input_id(), tag).and_then(|h| {
                h.groups
                    .into_iter()
                    .flatten()
                    .next()
            });
            if let Some(id) = input_id {
                if label_fors.contains(&id) {
                    continue;
                }
            }
            if last_before(&label_opens, hit.offset) > last_before(&label_closes, hit.offset) {
                continue;
            }
            scan.push(
                "ui/placeholder-as-label",
                Severity::Error,
                line_at(text, hit.offset),
                "<input> relies on placeholder as its only label".into(),
                None,
            );
        }
        for hit in all(html_full(), &tag_scan_text) {
            if !test(lang(), hit.groups[0].as_deref().unwrap_or("")) {
                scan.push(
                    "ui/a11y-basics",
                    Severity::Error,
                    line_at(&tag_scan_text, hit.offset),
                    "<html> missing lang attribute".into(),
                    None,
                );
            }
        }
    }
    let mut fake = Vec::new();
    for (i, raw) in lines.iter().enumerate() {
        let stock_line = stock_scan_lines.get(i).map(String::as_str).unwrap_or("");
        if let Some(hit) = first(stock_image(), stock_line) {
            let prefix_units: Vec<u16> = stock_line.encode_utf16().take(hit.offset).collect();
            if !test(token_js_comment(), &String::from_utf16_lossy(&prefix_units)) {
                scan.push(
                    "ui/generic-imagery",
                    Severity::Advisory,
                    i,
                    format!(
                        "stock imagery CDN reference {}",
                        hit.groups[0].as_deref().unwrap_or(&hit.whole)
                    ),
                    None,
                );
            }
        }
        let vraw_line = if markup {
            visible_lines.get(i).map(String::as_str).unwrap_or("")
        } else {
            raw
        };
        if test(placeholder(), vraw_line) {
            scan.push(
                "ui/placeholder-asset",
                Severity::Error,
                i,
                js_snippet(raw, 80),
                None,
            );
        }
        if test(motion_all(), raw) {
            scan.push(
                "ui/motion-perf",
                Severity::Error,
                i,
                "avoid `all` in transition / will-change".into(),
                None,
            );
        } else if test(motion_layout(), raw) {
            scan.push(
                "ui/motion-perf",
                Severity::Error,
                i,
                "layout-thrashing property animated in transition".into(),
                None,
            );
        }
        if !focus_visible && test(outline(), raw) {
            scan.push(
                "ui/a11y-basics",
                Severity::Error,
                i,
                "outline removed without :focus-visible fallback".into(),
                None,
            );
        }
        if markup {
            if let Some(h) = first(style_inline(), raw) {
                scan.contrast(
                    &declarations(h.groups[0].as_deref().unwrap_or("")),
                    i,
                    &vars,
                );
            }
            if let Some(h) = first(jsx_style(), raw) {
                let fg = h.groups[0].as_ref().or(h.groups[3].as_ref()).unwrap();
                let bg = h.groups[1].as_ref().or(h.groups[2].as_ref()).unwrap();
                scan.contrast(
                    &HashMap::from([
                        ("color".into(), fg.clone()),
                        ("background-color".into(), bg.clone()),
                    ]),
                    i,
                    &vars,
                );
            }
        }
        let has = |s| project.is_some_and(|p| p.allow_tokens.contains(s));
        let reason = if !has("gradient-text") && test(gradient(), raw) {
            Some("gradient text cliché")
        } else if !has("purple") && !has("indigo") && !has("violet") && test(purple(), raw) {
            Some("purple/indigo default AI gradient wash")
        } else if test(stripe(), raw) {
            Some("generic card border-left accent stripe")
        } else if !has("bounce") && test(bounce(), raw) {
            Some("overshoot bounce cubic-bezier")
        } else if !has("dark-glow") && test(glow(), raw) {
            Some("heavy neon dark-glow box-shadow")
        } else if test(radius(), raw) && !test(radius_exempt(), raw) {
            Some("excessive border-radius >= 40px on container")
        } else if markup && test_unicode(emoji(), raw) {
            Some("raw emoji used inside icon container")
        } else {
            None
        };
        if let Some(reason) = reason {
            scan.push(
                "ui/ai-visual-tells",
                Severity::Warning,
                i,
                reason.into(),
                fix_hint("ui/ai-visual-tells", project),
            );
        }
        if markup {
            let vraw = visible_lines.get(i).map(String::as_str).unwrap_or("");
            let reason = if test(oops(), vraw) {
                Some("generic 'Oops!' error copy")
            } else if test(clock(), vraw) {
                Some("fake 'LIVE 09:41' status badge")
            } else if test(benefit(), vraw) {
                Some("generic AI benefit-speak copy")
            } else {
                None
            };
            if let Some(reason) = reason {
                scan.push("ui/copy-slop", Severity::Warning, i, reason.into(), None);
            }
            if test(fake_stat(), vraw) {
                fake.push(i);
            }
            if test(todo_word(), vraw) {
                let text_todo = first(todo_text(), vraw).is_some_and(|tm| {
                    let prefix_units: Vec<u16> = match first(todo_word(), &tm.whole) {
                        Some(tw) => tm
                            .whole
                            .encode_utf16()
                            .take(tw.offset)
                            .collect(),
                        None => Vec::new(),
                    };
                    !test(todo_line_comment(), &String::from_utf16_lossy(&prefix_units))
                });
                if text_todo || test(line_todo(), vraw) {
                    scan.push(
                        "ui/placeholder-asset",
                        Severity::Warning,
                        i,
                        "visible TODO/FIXME left in rendered text".into(),
                        None,
                    );
                }
            }
            if let Some(nm) = first(placeholder_name(), vraw) {
                let prefix_units: Vec<u16> = vraw.encode_utf16().take(nm.offset).collect();
                if !test(todo_line_comment(), &String::from_utf16_lossy(&prefix_units)) {
                    scan.push(
                        "ui/placeholder-asset",
                        Severity::Warning,
                        i,
                        "placeholder persona name (John/Jane Doe)".into(),
                        None,
                    );
                }
            }
        }
    }
    if fake.len() >= 2 {
        scan.push(
            "ui/copy-slop",
            Severity::Warning,
            fake[0],
            format!(
                "{} cliché KPI/stat callouts (99.9% / 10x / 10,000+)",
                fake.len()
            ),
            None,
        );
    }
    if test(props_ext(), &rel) {
        for hit in all(props_block(), text) {
            let body = hit.groups[0].as_deref().unwrap_or("");
            let mut seen = HashSet::new();
            let mut distinct = Vec::new();
            for name in all(prop_bool_type(), body)
                .into_iter()
                .filter_map(|h| h.groups[0].clone())
                .chain(all(prop_bool_name(), body).into_iter().map(|h| h.whole))
            {
                if seen.insert(name.clone()) {
                    distinct.push(name);
                }
            }
            if distinct.len() >= 5 {
                scan.push(
                    "ui/boolean-prop-hell",
                    Severity::Warning,
                    line_at(text, hit.offset),
                    format!(
                        "{} boolean props ({})",
                        distinct.len(),
                        distinct
                            .iter()
                            .take(5)
                            .cloned()
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                    None,
                );
            }
        }
    }
    if let Some(tok) = token_ctx(project, &vars, &rel) {
        let svg = rel
            .get(rel.len().saturating_sub(4)..)
            .is_some_and(|suffix| suffix.eq_ignore_ascii_case(".svg"));
        let scan_text = if css {
            blank_css_comments(text)
        } else if markup || svg {
            blank_markup_comments(&lines).join("\n")
        } else {
            text.to_string()
        };
        let mut file_has_token_ref = test(token_var_use(), &scan_text);
        let mut events: BTreeMap<usize, TokenLineEvents> = BTreeMap::new();

        for (offset, segment) in segments.iter() {
            for block in css_blocks(segment, 0) {
                let body = blank_css_comments(&block.body);
                let base = *offset + block.line_no - 1;
                for d in iter_decls(&body) {
                    let idx =
                        base + body[..d.off.min(body.len())].bytes().filter(|b| *b == b'\n').count();
                    add_token_decl_lits(&d.prop, &d.value, idx, &mut events);
                }
            }
        }

        if markup {
            for h in all(token_style_attr(), &scan_text) {
                if js_comment_before(&scan_text, h.offset) {
                    continue;
                }
                let idx = line_at(&scan_text, h.offset);
                let val = h
                    .groups
                    .iter()
                    .take(2)
                    .flatten()
                    .next()
                    .cloned()
                    .unwrap_or_default();
                for d in iter_decls(&val) {
                    add_token_decl_lits(&d.prop, &d.value, idx, &mut events);
                }
            }
            for h in all(token_style_obj(), &scan_text) {
                if js_comment_before(&scan_text, h.offset) {
                    continue;
                }
                let idx = line_at(&scan_text, h.offset);
                let inner = h.groups[0].clone().unwrap_or_default();
                for pm in all(token_style_pair(), &inner) {
                    let prop = camel_to_kebab(pm.groups[0].as_deref().unwrap_or(""));
                    let raw = match pm
                        .groups
                        .iter()
                        .skip(1)
                        .take(3)
                        .flatten()
                        .next()
                    {
                        Some(v) => v.clone(),
                        None => match &pm.groups[4] {
                            Some(n) => format!("{n}px"),
                            None => String::new(),
                        },
                    };
                    add_token_decl_lits(&prop, &raw, idx, &mut events);
                }
            }
            for h in all(token_class(), &scan_text) {
                if js_comment_before(&scan_text, h.offset) {
                    continue;
                }
                let idx = line_at(&scan_text, h.offset);
                let attr = h
                    .groups
                    .iter()
                    .flatten()
                    .next()
                    .cloned()
                    .unwrap_or_default();
                let strings: Vec<String> = if h.groups[3].is_some() {
                    all(token_quoted(), &attr)
                        .iter()
                        .map(|q| {
                            q.groups
                                .iter()
                                .flatten()
                                .next()
                                .cloned()
                                .unwrap_or_default()
                        })
                        .collect()
                } else {
                    vec![attr]
                };
                for s in &strings {
                    for raw_cls in s.split(|c: char| js_whitespace(c)) {
                        if raw_cls.is_empty() {
                            continue;
                        }
                        let cls = strip_class_variants(raw_cls);
                        if cls.is_empty() {
                            continue;
                        }
                        if let Some(arb) = first(token_arb(), cls) {
                            let prefix = arb.groups[0].clone().unwrap_or_default();
                            let inner = js_trim(arb.groups[1].as_deref().unwrap_or(""));
                            for lit in ui_color_literals(inner) {
                                if test(token_color_util(), &prefix) {
                                    events.entry(idx).or_default().colors.push(lit);
                                }
                            }
                            if let Some(dm) = first(token_arb_dim(), inner) {
                                let num = dm
                                    .groups
                                    .first()
                                    .and_then(|g| g.as_deref())
                                    .unwrap_or("")
                                    .parse::<f64>()
                                    .unwrap_or(f64::NAN);
                                let unit = dm
                                    .groups
                                    .get(1)
                                    .and_then(|g| g.as_deref())
                                    .unwrap_or("")
                                    .to_lowercase();
                                let px = num.abs() * if unit == "rem" { 16.0 } else { 1.0 };
                                if px >= 4.0 && test(token_dim_util(), &prefix) {
                                    let scale = test(token_scale_util(), &prefix)
                                        || test(token_radius_util(), &prefix);
                                    events.entry(idx).or_default().dims.push((
                                        dm.whole.clone(),
                                        scale,
                                        (px * 100.0).round() as i64,
                                    ));
                                }
                            }
                            continue;
                        }
                        let base = cls.split('/').next().unwrap_or("");
                        if !tok.leaves.is_empty()
                            && tok
                                .leaves
                                .iter()
                                .any(|leaf| class_has_leaf(base, leaf))
                        {
                            file_has_token_ref = true;
                        }
                    }
                }
            }
        }

        let hardcoded = !tok.is_theme && tok.token_count >= 3 && file_has_token_ref;
        let undeclared = !tok.is_theme && tok.color_keys.len() >= 3;
        let scale_drift = !tok.is_theme && tok.dims.len() >= 4;
        let mut reported: HashSet<(&str, usize)> = HashSet::new();
        for (idx, ev) in events {
            if hardcoded {
                if let Some(lit) = ev.colors.first() {
                    if reported.insert(("ui/token-hardcoded", idx)) {
                        scan.push(
                            "ui/token-hardcoded",
                            Severity::Warning,
                            idx,
                            format!("hardcoded color literal {lit}"),
                            fix_hint("ui/token-hardcoded", project),
                        );
                    }
                } else if let Some((lit, _, _)) = ev.dims.first() {
                    if reported.insert(("ui/token-hardcoded", idx)) {
                        scan.push(
                            "ui/token-hardcoded",
                            Severity::Warning,
                            idx,
                            format!("hardcoded dimension literal {lit}"),
                            fix_hint("ui/token-hardcoded", project),
                        );
                    }
                }
            }
            if undeclared {
                for lit in &ev.colors {
                    let Some(c) = parse_color(lit, &vars) else {
                        continue;
                    };
                    let spread = c.r.max(c.g).max(c.b) - c.r.min(c.g).min(c.b);
                    if spread <= 24.0 {
                        continue;
                    }
                    let key = format!("{},{},{}", c.r, c.g, c.b);
                    if !tok.color_keys.contains(&key) {
                        if reported.insert(("ui/token-undeclared", idx)) {
                            scan.push(
                                "ui/token-undeclared",
                                Severity::Warning,
                                idx,
                                format!("color literal {lit} is not in the declared palette"),
                                fix_hint("ui/token-undeclared", project),
                            );
                        }
                        break;
                    }
                }
            }
            if scale_drift {
                for (lit, scale, px) in &ev.dims {
                    if *scale && !tok.dims.contains(px) {
                        if reported.insert(("ui/token-scale-drift", idx)) {
                            scan.push(
                                "ui/token-scale-drift",
                                Severity::Advisory,
                                idx,
                                format!(
                                    "spacing value {lit} does not match the declared scale"
                                ),
                                fix_hint("ui/token-scale-drift", project),
                            );
                        }
                        break;
                    }
                }
            }
        }

        if tok.infra {
            let mut seen_names: HashSet<String> = HashSet::new();
            for m in all(token_var_ref(), &scan_text) {
                if markup && js_comment_before(&scan_text, m.offset) {
                    continue;
                }
                let name = m.groups[0].clone().unwrap_or_default();
                if vars.contains_key(&name)
                    || tok.tok_names.contains(&name)
                    || seen_names.contains(&name)
                {
                    continue;
                }
                seen_names.insert(name.clone());
                let idx = line_at(&scan_text, m.offset);
                scan.push(
                    "ui/token-broken-ref",
                    Severity::Warning,
                    idx,
                    format!("var({name}) is not defined in project tokens or local styles"),
                    fix_hint("ui/token-broken-ref", project),
                );
            }
        }
    }
    scan.findings
}
