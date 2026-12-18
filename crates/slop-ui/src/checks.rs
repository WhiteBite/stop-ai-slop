//! File-local static UI checks, excluding project discovery, snapshots and browser rendering.
use crate::{
    color::{contrast_ratio, parse_color},
    patterns,
    routes::{extract_internal_hrefs, routable_href, RouteIndex},
    tailwind::{resolve_tailwind_color_class, tailwind_font_size_px, tailwind_font_weight},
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
pattern!(click_attr, CLICK_ATTR_RE);
pattern!(keyboard_attr, KEYBOARD_ATTR_RE);
pattern!(role_attr, ROLE_ATTR_RE);
pattern!(tabindex_attr, TABINDEX_ATTR_RE);
pattern!(autofocus_attr, AUTOFOCUS_RE);
pattern!(paste_handler, PASTE_HANDLER_RE);
pattern!(form_input_type, FORM_INPUT_TYPE_RE);
pattern!(input_name_attr, INPUT_NAME_ATTR_RE);
pattern!(image_width, IMAGE_WIDTH_RE);
pattern!(image_height, IMAGE_HEIGHT_RE);
pattern!(image_fill, IMAGE_FILL_RE);
pattern!(image_class_sized, IMAGE_CLASS_SIZED_RE);
pattern!(tag_open, TAG_OPEN_RE);
pattern!(class_attr, CLASS_ATTR_RE);
pattern!(card_exception, CARD_EXCEPTION_RE);
pattern!(section_number_copy, SECTION_NUMBER_COPY_RE);
pattern!(motion_long, MOTION_LONG_RE);
pattern!(motion_exempt, MOTION_EXEMPT_RE);
pattern!(ease_in, EASE_IN_RE);
pattern!(ease_in_out, EASE_IN_OUT_RE);
pattern!(motion_signal, MOTION_SIGNAL_RE);
pattern!(reduced_motion, REDUCED_MOTION_RE);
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
local!(
    display_selector,
    r"(?:^|[\s,.])(?:h1|h2|h3|\.hero|\.display|\.headline)(?:[\s,.:]|$)",
    "i"
);
local!(
    h1_display_selector,
    r"(?:^|[\s,.])(?:h1|\.hero|\.display)(?:[\s,.:]|$)",
    "i"
);
local!(letter_spacing, r"^(-?\d+(?:\.\d+)?)(px|em|rem)$", "i");
local!(rounded_class, r"^rounded(?:-|$)");
local!(
    surface_class,
    r"^(?:shadow(?:-|$)|border(?:-|$)|bg-[a-z]+-(?:50|100|200|700|800|900)\b|bg-white\b|bg-black\b|bg-card\b)"
);
local!(eyebrow_class, r"\b(?:eyebrow|overline|kicker)\b", "i");
local!(small_text_class, r"^text-(?:xs|sm)$");
local!(uppercase_class, r"^uppercase$");
local!(tracked_class, r"^tracking-(?:wider|widest|\[[^\]]+\])");
local!(tinted_class, r"^(?:bg|from)-[a-z]+-(?:[1-9]00)\b");
local!(boxed_class, r"^(?:size|w|h|p)-(?:\d|\[)");
local!(font_serif_class, r"^font-serif\b");
local!(
    display_text_class,
    r"^text-(?:[4-9]xl|\[(?:[3-9]\d|1\d\d)(?:\.\d+)?px\])"
);
local!(tight_tracking_class, r"^tracking-(?:tight|tighter|\[?-)");
local!(
    oversized_text_class,
    r"^text-(?:8xl|9xl|\[(?:8[8-9]|9\d|1\d\d)(?:\.\d+)?px\])"
);
local!(nav_breadcrumb_class, r"\b(?:nav|breadcrumb)\b", "i");
local!(prose_class, r"\bprose\b");
local!(aria_hidden_true, r#"\baria-hidden\s*=\s*["']true["']"#, "i");
local!(emailish_input, r"\b(?:email|e-mail)\b");
local!(phoneish_input, r"\b(?:phone|tel|telephone)\b");
local!(urlish_input, r"\b(?:url|website)\b");
local!(numerish_input, r"\b(?:number|qty|quantity|zip|postal)\b");
local!(inputmode_attr, r"(?:^|\s)inputmode\s*=", "i");
local!(number_input_type, r#"\btype\s*=\s*["']number["']"#, "i");
local!(
    transition_word,
    r"\btransition\b|\btransition-property\b|\btransition\s*:|transition-|\bduration-|\banimate-|\bease\s*:"
);
local!(ease_in_object, r#"\bease\s*:\s*["']easeIn["']"#);
local!(ease_in_out_object, r#"\bease\s*:\s*["']easeInOut["']"#);
local!(
    exit_transition_word,
    r"\b(?:leave|exit|fade-out|dismiss|closing)\b",
    "i"
);
local!(motion_delay, r"(?:transition-delay|animation-delay)", "i");
local!(h12_next, r"<h[12]\b", "i");
local!(prevent_default_call, r"\bpreventDefault\s*\(");
local!(
    autofocus_false,
    r#"(?:^|\s)autofocus\s*=\s*(?:\{\s*)?["']?false\b"#,
    "i"
);
local!(link_target_attr, r"(?:^|\s)(?:href|to)\s*=", "i");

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
fn is_string_blanked_at(source: &str, blanked: &str, index: usize) -> bool {
    source != blanked
        && source
            .encode_utf16()
            .nth(index)
            .zip(blanked.encode_utf16().nth(index))
            .is_some_and(|(source_unit, blanked_unit)| source_unit != blanked_unit)
}
fn all_outside_blanked(re: &Regex, source: &str, blanked: &str) -> Vec<Hit> {
    all(re, source)
        .into_iter()
        .filter(|hit| !is_string_blanked_at(source, blanked, hit.offset))
        .collect()
}
fn first_outside_blanked(re: &Regex, source: &str, blanked: &str) -> Option<Hit> {
    all_outside_blanked(re, source, blanked).into_iter().next()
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
fn valid_rule_id(id: &str) -> bool {
    let mut chars = id.chars();
    if !chars
        .next()
        .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
    {
        return false;
    }
    chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '/' | '-'))
}
fn known_rule(id: &str) -> bool {
    slop_core::is_layered_known_rule(id)
}
fn allowed_tokens(line: &str) -> Option<HashSet<String>> {
    let hit = first(allow(), line)?;
    let body = hit.groups.into_iter().flatten().next().unwrap_or_default();
    let body = js_trim(body.split("--").next().unwrap_or_default());
    if body.is_empty() {
        return None;
    }
    let mut ids = HashSet::new();
    for token in body
        .split(|c| js_whitespace(c) || c == ',')
        .filter(|s| !s.is_empty())
    {
        if token == "*" {
            ids.insert(token.to_owned());
        } else if valid_rule_id(token) && known_rule(token) {
            ids.insert(token.to_owned());
        } else {
            return None;
        }
    }
    if ids.is_empty() || ids.len() > 3 {
        return None;
    }
    Some(ids)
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

/// A design-token source that exists but could not be interpreted.
#[derive(Clone, Debug)]
pub struct ProjectProblem {
    pub rel: String,
    pub detail: String,
}

/// Ordered variables retain the project hint order used by the Node scanner.
#[derive(Default)]
pub struct ProjectContext {
    pub css_vars: Vec<(String, String)>,
    pub allow_tokens: HashSet<String>,
    pub sources: Vec<String>,
    pub design_md: Option<String>,
    pub tokens: Vec<(String, DesignToken)>,
    pub problems: Vec<ProjectProblem>,
}

pub fn token_problem_findings(project: &ProjectContext) -> Vec<Finding> {
    project
        .problems
        .iter()
        .map(|problem| {
            let mut finding = Finding::new(
                problem.rel.clone(),
                "ui/token-file-unparseable",
                Severity::Advisory,
                1,
                Vec::new(),
            );
            finding.reason = Some(format!(
                "token file {} is not valid JSON ({}); its tokens are treated as absent",
                problem.rel, problem.detail
            ));
            finding.fix_hint = Some(format!(
                "fix the JSON syntax in {} or delete the file so token analysis matches reality",
                problem.rel
            ));
            finding
        })
        .collect()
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
        let names: Vec<_> = project
            .tokens
            .iter()
            .take(3)
            .map(|(k, _)| k.as_str())
            .collect();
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
            let mut c2 = None;
            let mut search = pos;
            while let Some(rel) = raw[search..].find("/*") {
                let at = search + rel;
                let valid = if at == 0 {
                    true
                } else {
                    raw[..at].chars().next_back().is_some_and(|ch| {
                        ch.is_whitespace() || matches!(ch, '(' | '{' | '[' | '=' | ';' | ':' | ',')
                    })
                };
                if valid {
                    c2 = Some(at - pos);
                    break;
                }
                search = at + 2;
            }
            let open = match (c1, c2) {
                (None, None) => {
                    res.push_str(&raw[pos..]);
                    break;
                }
                (Some(a), None) | (None, Some(a)) => a,
                (Some(a), Some(b)) => a.min(b),
            };
            let is_html = c1 == Some(open);
            let (opener_len, tok) = if is_html {
                (4usize, "-->")
            } else {
                (2usize, "*/")
            };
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
    copy: String,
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
            copy: copy.clone(),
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
            ' ' | '\t'
                | '\n'
                | '\r'
                | '\u{000b}'
                | '\u{000c}'
                | '.'
                | '!'
                | '…'
                | '?'
                | '→'
                | '›'
                | '»'
        )
    })
}

fn normalize_cta_text(inner: &str) -> String {
    let stripped = regex_replace_all(html_tag_strip(), inner, " ");
    trim_cta_noise(&normalize_visible_copy(&stripped).to_lowercase()).to_owned()
}

fn utf16_slice(text: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let start = start.min(units.len());
    let end = end.min(units.len()).max(start);
    String::from_utf16_lossy(&units[start..end])
}

#[derive(Debug)]
struct Element {
    closing: bool,
    tag: String,
    raw_tag: String,
    attrs: String,
    index: usize,
    end: usize,
    self_closing: bool,
}

fn iter_elements(scan_text: &str, blanked_text: &str) -> Vec<Element> {
    all(tag_open(), scan_text)
        .into_iter()
        .filter(|hit| !is_string_blanked_at(scan_text, blanked_text, hit.offset))
        .map(|hit| {
            let raw_len = hit.whole.encode_utf16().count();
            Element {
                closing: hit.groups[0].as_deref() == Some("/"),
                tag: hit.groups[1].as_deref().unwrap_or("").to_lowercase(),
                raw_tag: hit.groups[1].clone().unwrap_or_default(),
                attrs: hit.groups[2].clone().unwrap_or_default(),
                self_closing: hit
                    .whole
                    .trim_end()
                    .strip_suffix('>')
                    .is_some_and(|inner| inner.trim_end().ends_with('/')),
                index: hit.offset,
                end: hit.offset + raw_len,
            }
        })
        .collect()
}

fn class_attr_value(attrs: &str) -> String {
    first(class_attr(), attrs)
        .and_then(|hit| hit.groups.into_iter().flatten().next())
        .unwrap_or_default()
}

fn class_tokens(attrs: &str) -> Vec<String> {
    class_attr_value(attrs)
        .split(|c: char| js_whitespace(c))
        .map(strip_class_variants)
        .filter(|cls| !cls.is_empty())
        .map(str::to_owned)
        .collect()
}

fn has_spread(attrs: &str) -> bool {
    test(spread(), attrs)
}

fn role_attr_value(attrs: &str) -> String {
    first(role_attr(), attrs)
        .and_then(|hit| hit.groups.into_iter().flatten().next())
        .unwrap_or_default()
}

fn input_type_value(attrs: &str) -> String {
    first(form_input_type(), attrs)
        .and_then(|hit| hit.groups.into_iter().flatten().next())
        .unwrap_or_default()
        .to_lowercase()
}

fn is_cardish(attrs: &str) -> bool {
    let cls = class_attr_value(attrs);
    if cls.is_empty() || test(card_exception(), &cls) {
        return false;
    }
    let tokens = class_tokens(attrs);
    let rounded = tokens.iter().any(|cls| test(rounded_class(), cls));
    let surface = tokens.iter().any(|cls| test(surface_class(), cls));
    rounded && surface
}

fn is_eyebrow(attrs: &str) -> bool {
    let cls = class_attr_value(attrs);
    if test(eyebrow_class(), &cls) {
        return true;
    }
    let tokens = class_tokens(attrs);
    tokens.iter().any(|cls| test(small_text_class(), cls))
        && tokens.iter().any(|cls| test(uppercase_class(), cls))
        && tokens.iter().any(|cls| test(tracked_class(), cls))
}

fn starts_like_icon_content(following: &str) -> bool {
    let trimmed = following.trim_start();
    if trimmed.starts_with("<svg") {
        return trimmed[4..]
            .chars()
            .next()
            .is_none_or(|c| !(c.is_ascii_alphanumeric() || c == '_'));
    }
    if let Some(rest) = trimmed.strip_prefix('<') {
        let mut chars = rest.chars();
        if chars.next().is_some_and(|c| c.is_ascii_uppercase()) {
            let name: String = chars.take_while(|c| c.is_ascii_alphanumeric()).collect();
            if name.ends_with("Icon") {
                return true;
            }
        }
    }
    trimmed
        .chars()
        .next()
        .is_some_and(|c| matches!(c as u32, 0x1F300..=0x1FAFF))
}

fn is_icon_tile(attrs: &str, following: &str) -> bool {
    let tokens = class_tokens(attrs);
    tokens.iter().any(|cls| test(rounded_class(), cls))
        && tokens.iter().any(|cls| test(tinted_class(), cls))
        && tokens.iter().any(|cls| test(boxed_class(), cls))
        && starts_like_icon_content(following)
}

fn is_italic_serif(attrs: &str) -> bool {
    let tokens = class_tokens(attrs);
    tokens.iter().any(|cls| cls == "italic")
        && tokens.iter().any(|cls| test(font_serif_class(), cls))
}

fn is_negative_display_tracking(attrs: &str) -> bool {
    let tokens = class_tokens(attrs);
    tokens.iter().any(|cls| test(display_text_class(), cls))
        && tokens.iter().any(|cls| test(tight_tracking_class(), cls))
}

fn is_oversized_heading_class(attrs: &str) -> bool {
    class_tokens(attrs)
        .iter()
        .any(|cls| test(oversized_text_class(), cls))
}

fn base_tailwind_class(raw: &str) -> Option<String> {
    let cls = js_trim(raw).strip_prefix('!').unwrap_or(js_trim(raw));
    if cls.is_empty() {
        return None;
    }
    let lb = cls.find('[');
    let colon = cls.rfind(':');
    if colon.is_some_and(|c| lb.is_none_or(|b| c < b)) {
        return None;
    }
    Some(cls.to_owned())
}

fn tailwind_tokens_from_value(value: &str) -> Vec<String> {
    value
        .split(|c: char| js_whitespace(c))
        .filter_map(base_tailwind_class)
        .collect()
}

fn single_tailwind_color(
    tokens: &[String],
    kind: &str,
    project: Option<&ProjectContext>,
    vars: &HashMap<String, String>,
) -> Option<(String, crate::color::Color)> {
    let mut hits = Vec::new();
    let mut seen = HashSet::new();
    for cls in tokens {
        if seen.contains(cls) {
            continue;
        }
        if let Some(color) = resolve_tailwind_color_class(cls, kind, project, vars) {
            seen.insert(cls.clone());
            hits.push((cls.clone(), color));
        }
    }
    (hits.len() == 1).then(|| hits.remove(0))
}

fn tailwind_gradient_background(
    tokens: &[String],
    project: Option<&ProjectContext>,
    vars: &HashMap<String, String>,
) -> Option<(String, crate::color::Color)> {
    for cls in tokens {
        for prefix in ["from-", "via-", "to-"] {
            let Some(suffix) = cls.strip_prefix(prefix) else {
                continue;
            };
            if let Some(color) =
                resolve_tailwind_color_class(&format!("bg-{suffix}"), "bg", project, vars)
            {
                return Some((cls.clone(), color));
            }
        }
    }
    None
}

fn tailwind_background(
    tokens: &[String],
    project: Option<&ProjectContext>,
    vars: &HashMap<String, String>,
) -> Option<(String, crate::color::Color)> {
    single_tailwind_color(tokens, "bg", project, vars)
        .or_else(|| tailwind_gradient_background(tokens, project, vars))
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

fn token_ctx(
    project: Option<&ProjectContext>,
    vars: &HashMap<String, String>,
    rel: &str,
) -> Option<TokenCtx> {
    let project = project?;
    let is_theme = project.sources.iter().any(|s| s.as_str() == rel);
    let mut tok_names: HashSet<String> = project.tokens.iter().map(|(k, _)| k.clone()).collect();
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
            let num = m.groups[0]
                .as_deref()
                .unwrap_or("")
                .parse::<f64>()
                .unwrap_or(f64::NAN);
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
        let num = m.groups[0]
            .as_deref()
            .unwrap_or("")
            .parse::<f64>()
            .unwrap_or(f64::NAN);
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

pub struct UiScanOptions<'a> {
    pub project: Option<&'a ProjectContext>,
    pub route_index: Option<&'a RouteIndex>,
}

/// Runs static checks on one file. Callers supply any project-wide design context.
pub fn check_ui_file(rel: &str, text: &str, project: Option<&ProjectContext>) -> Vec<Finding> {
    check_ui_file_with_options(
        rel,
        text,
        UiScanOptions {
            project,
            route_index: None,
        },
    )
}

pub fn check_ui_file_with_options(
    rel: &str,
    text: &str,
    options: UiScanOptions<'_>,
) -> Vec<Finding> {
    let project = options.project;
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
                    if [
                        "ui/ai-visual-tells",
                        "ui/ai-layout-tells",
                        "ui/copy-slop",
                        "ui/boolean-prop-hell",
                    ]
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
    let mut css_selector_by_line = HashMap::new();
    for (offset, segment) in segments.iter() {
        let offset = *offset;
        for block in css_blocks(segment, 0) {
            let props = declarations(&block.body);
            let idx = offset + block.line_no - 1;
            let last_line = idx + block.body.bytes().filter(|b| *b == b'\n').count() + 1;
            for line in idx..=last_line {
                css_selector_by_line.insert(line, block.selector.clone());
            }
            scan.contrast(&props, idx, &vars);
            if test(display_selector(), &block.selector) {
                let layout_fix = fix_hint("ui/ai-layout-tells", project);
                let layout_has = |token| project.is_some_and(|p| p.allow_tokens.contains(token));
                if let Some(ls) = first(
                    letter_spacing(),
                    js_trim(props.get("letter-spacing").map_or("", String::as_str)),
                ) {
                    let n = ls.groups[0]
                        .as_deref()
                        .unwrap_or("")
                        .parse::<f64>()
                        .unwrap_or(f64::NAN);
                    let unit = ls.groups[1].as_deref().unwrap_or("").to_lowercase();
                    if ((unit == "px" && n <= -0.5) || (unit != "px" && n <= -0.02))
                        && !layout_has("negative-tracking")
                    {
                        scan.push(
                            "ui/ai-layout-tells",
                            Severity::Warning,
                            idx,
                            "extreme negative tracking on display-sized text".into(),
                            layout_fix.clone(),
                        );
                    }
                }
                if !layout_has("serif-accent")
                    && props
                        .get("font-style")
                        .is_some_and(|v| v.to_lowercase().contains("italic"))
                    && props.get("font-family").is_some_and(|v| {
                        let lower = v.to_lowercase();
                        lower.contains("serif")
                            || lower.contains("georgia")
                            || lower.contains("playfair")
                            || lower.contains("times")
                    })
                {
                    scan.push(
                        "ui/ai-layout-tells",
                        Severity::Warning,
                        idx,
                        "italic serif accent typography cliché".into(),
                        layout_fix.clone(),
                    );
                }
                if !layout_has("oversized-h1")
                    && test(h1_display_selector(), &block.selector)
                    && px_value(props.get("font-size")).is_some_and(|fs| fs >= 88.0)
                {
                    scan.push(
                        "ui/ai-layout-tells",
                        Severity::Warning,
                        idx,
                        "oversized display H1 typography".into(),
                        layout_fix,
                    );
                }
            }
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
            if test(section_number_copy(), &segment.copy)
                && segment.copy.encode_utf16().count() < 80
                && !project.is_some_and(|p| p.allow_tokens.contains("numbered-section"))
            {
                scan.push(
                    "ui/ai-layout-tells",
                    Severity::Warning,
                    segment.line,
                    "numbered section label copy pattern".into(),
                    fix_hint("ui/ai-layout-tells", project),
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
        for hit in all_outside_blanked(images(), &taste_scan_text, &tag_scan_text) {
            let attrs = hit.groups[0].as_deref().unwrap_or("");
            if !test(alt(), attrs) && !test(spread(), attrs) && !test(aria_hidden(), attrs) {
                scan.push(
                    "ui/a11y-basics",
                    Severity::Error,
                    line_at(&taste_scan_text, hit.offset),
                    "<img> missing alt attribute".into(),
                    None,
                );
            }
        }
        if let Some(doc) = first_outside_blanked(html_doc(), &taste_scan_text, &tag_scan_text) {
            let mut viewport_seen = false;
            for hit in all_outside_blanked(meta_tag(), &taste_scan_text, &tag_scan_text) {
                let Some(nm) = first(meta_name_attr(), &hit.whole) else {
                    continue;
                };
                if js_trim(nm.groups[0].as_deref().unwrap_or("")).to_lowercase() != "viewport" {
                    continue;
                }
                viewport_seen = true;
                let content = first(meta_content_attr(), &hit.whole)
                    .and_then(|c| c.groups.iter().flatten().next().cloned())
                    .unwrap_or_default();
                let idx = line_at(&taste_scan_text, hit.offset);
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
                    line_at(&taste_scan_text, doc.offset),
                    "full HTML document missing <meta name=\"viewport\">".into(),
                    None,
                );
            }
        }
        for hit in all_outside_blanked(dead_link(), &taste_scan_text, &tag_scan_text) {
            let href = first(href_value(), &hit.whole)
                .and_then(|h| h.groups[0].clone())
                .unwrap_or_default();
            let href_units: Vec<u16> = js_trim(&href).encode_utf16().take(60).collect();
            let href = String::from_utf16_lossy(&href_units);
            scan.push(
                "ui/dead-link",
                Severity::Warning,
                line_at(&taste_scan_text, hit.offset),
                format!("dead link href=\"{href}\""),
                None,
            );
        }
        if let Some(route_index) = options.route_index.filter(|index| index.size() > 0) {
            let mut missing = HashSet::new();
            for link in extract_internal_hrefs(&taste_scan_text) {
                if is_string_blanked_at(&taste_scan_text, &tag_scan_text, link.index) {
                    continue;
                }
                let Some(path) = routable_href(&link.href) else {
                    continue;
                };
                if route_index.has(&path) || missing.contains(&path) {
                    continue;
                }
                missing.insert(path);
                let href_units: Vec<u16> = link.href.encode_utf16().take(60).collect();
                scan.push(
                    "ui/dead-link",
                    Severity::Warning,
                    line_at(&taste_scan_text, link.index),
                    format!(
                        "internal href \"{}\" has no matching route in the scanned project",
                        String::from_utf16_lossy(&href_units)
                    ),
                    None,
                );
            }
        }
        let label_fors: HashSet<String> =
            all_outside_blanked(label_tag(), &taste_scan_text, &tag_scan_text)
                .iter()
                .filter_map(|lm| first(label_for(), &lm.whole))
                .flat_map(|fm| fm.groups.into_iter().flatten())
                .collect();
        let label_opens: Vec<usize> = all(label_open(), &taste_scan_text)
            .into_iter()
            .map(|h| h.offset)
            .collect();
        let label_closes: Vec<usize> = all(label_close(), &taste_scan_text)
            .into_iter()
            .map(|h| h.offset)
            .collect();
        let last_before = |v: &[usize], off: usize| -> Option<usize> {
            let pos = v.partition_point(|o| *o < off);
            pos.checked_sub(1).map(|index| v[index])
        };
        for hit in all_outside_blanked(input_tag(), &taste_scan_text, &tag_scan_text) {
            let tag = &hit.whole;
            if !test(input_placeholder(), tag)
                || test(input_type_hidden(), tag)
                || test(input_name(), tag)
            {
                continue;
            }
            let input_id =
                first(input_id(), tag).and_then(|h| h.groups.into_iter().flatten().next());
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
                line_at(&taste_scan_text, hit.offset),
                "<input> relies on placeholder as its only label".into(),
                None,
            );
        }
        for hit in all_outside_blanked(html_full(), &taste_scan_text, &tag_scan_text) {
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
    let elements = iter_elements(&taste_scan_text, &tag_scan_text);
    let layout_fix = fix_hint("ui/ai-layout-tells", project);
    let layout_has = |token| project.is_some_and(|p| p.allow_tokens.contains(token));
    let mut card_stack: Vec<String> = Vec::new();
    let mut interactive_stack: Vec<String> = Vec::new();
    let mut background_stack: Vec<(String, (String, crate::color::Color))> = Vec::new();
    let interactive_component_tags = ["Link", "NavLink", "NuxtLink", "RouterLink", "router-link"];
    let mut form_depth = 0usize;
    let mut nested_card_hits = 0usize;
    for el in &elements {
        if el.closing {
            if el.tag == "form" && form_depth > 0 {
                form_depth -= 1;
            }
            if let Some(pos) = card_stack.iter().rposition(|tag| *tag == el.tag) {
                card_stack.truncate(pos);
            }
            if let Some(pos) = interactive_stack.iter().rposition(|tag| *tag == el.tag) {
                interactive_stack.truncate(pos);
            }
            if let Some(pos) = background_stack.iter().rposition(|entry| entry.0 == el.tag) {
                background_stack.truncate(pos);
            }
            continue;
        }
        let idx = line_at(&taste_scan_text, el.index);
        let attrs = el.attrs.as_str();
        let cls = class_attr_value(attrs);
        let role = role_attr_value(attrs).to_lowercase();
        let component_interactive = interactive_component_tags.contains(&el.raw_tag.as_str());
        let native_interactive = el.tag == "a" || el.tag == "button";
        let role_interactive = patterns::INTERACTIVE_ROLES.contains(&role.as_str());
        let semantically_interactive =
            native_interactive || component_interactive || role_interactive;
        let has_keyboard = test(keyboard_attr(), attrs);
        let has_click = test(click_attr(), attrs);
        let aria_hidden = test(aria_hidden_true(), attrs);
        if !layout_has("nested-card")
            && is_cardish(attrs)
            && !card_stack.is_empty()
            && nested_card_hits < 3
        {
            nested_card_hits += 1;
            scan.push(
                "ui/ai-layout-tells",
                Severity::Warning,
                idx,
                "card-in-card visual scaffolding".into(),
                layout_fix.clone(),
            );
        }
        if semantically_interactive && !interactive_stack.is_empty() {
            scan.push(
                "ui/nested-interactive",
                Severity::Error,
                idx,
                format!(
                    "{} nested inside {}",
                    el.raw_tag,
                    interactive_stack.last().map_or("", String::as_str)
                ),
                None,
            );
        }
        let heading_follows = test(
            h12_next(),
            &utf16_slice(&taste_scan_text, el.end, el.end + 600),
        );
        if !layout_has("eyebrow")
            && !layout_has("kicker")
            && is_eyebrow(attrs)
            && !test(nav_breadcrumb_class(), &cls)
            && heading_follows
        {
            scan.push(
                "ui/ai-layout-tells",
                Severity::Warning,
                idx,
                "uppercase eyebrow/kicker label above heading".into(),
                layout_fix.clone(),
            );
        }
        if !layout_has("icon-tile")
            && is_icon_tile(attrs, &utf16_slice(&taste_scan_text, el.end, el.end + 240))
        {
            scan.push(
                "ui/ai-layout-tells",
                Severity::Warning,
                idx,
                "icon centered in tinted rounded tile".into(),
                layout_fix.clone(),
            );
        }
        if !layout_has("serif-accent")
            && is_italic_serif(attrs)
            && !matches!(el.tag.as_str(), "blockquote" | "q" | "cite")
            && !test(prose_class(), &cls)
        {
            scan.push(
                "ui/ai-layout-tells",
                Severity::Warning,
                idx,
                "italic serif accent typography cliché".into(),
                layout_fix.clone(),
            );
        }
        if !layout_has("negative-tracking") && is_negative_display_tracking(attrs) {
            scan.push(
                "ui/ai-layout-tells",
                Severity::Warning,
                idx,
                "extreme negative tracking on display-sized text".into(),
                layout_fix.clone(),
            );
        }
        if !layout_has("oversized-h1") && el.tag == "h1" && is_oversized_heading_class(attrs) {
            scan.push(
                "ui/ai-layout-tells",
                Severity::Warning,
                idx,
                "oversized display H1 typography".into(),
                layout_fix.clone(),
            );
        }
        if has_click && !aria_hidden && !has_spread(attrs) {
            if patterns::NONINTERACTIVE_TAGS.contains(&el.tag.as_str()) {
                if role_interactive {
                    if !has_keyboard {
                        scan.push(
                            "ui/missing-keyboard-handler",
                            Severity::Error,
                            idx,
                            format!("role=\"{role}\" click target has no keyboard handler"),
                            None,
                        );
                    }
                } else {
                    let custom_role_with_keyboard = !role.is_empty()
                        && role != "presentation"
                        && role != "none"
                        && has_keyboard;
                    if !custom_role_with_keyboard {
                        scan.push(
                            "ui/noninteractive-click",
                            Severity::Error,
                            idx,
                            format!(
                                "<{}> uses click handler without interactive semantics",
                                el.tag
                            ),
                            None,
                        );
                    }
                }
            }
            let link_without_target =
                (el.tag == "a" || component_interactive) && !test(link_target_attr(), attrs);
            if link_without_target && !has_keyboard && !test(tabindex_attr(), attrs) {
                scan.push(
                    "ui/noninteractive-click",
                    Severity::Error,
                    idx,
                    format!(
                        "<{}> uses click handler without href/to or keyboard semantics",
                        el.raw_tag
                    ),
                    None,
                );
            }
            if role_interactive
                && !patterns::NONINTERACTIVE_TAGS.contains(&el.tag.as_str())
                && !has_keyboard
            {
                scan.push(
                    "ui/missing-keyboard-handler",
                    Severity::Error,
                    idx,
                    format!("role=\"{role}\" click target has no keyboard handler"),
                    None,
                );
            }
        }
        if let Some(paste) = first(paste_handler(), attrs) {
            if test(
                prevent_default_call(),
                paste.groups[0].as_deref().unwrap_or_default(),
            ) {
                scan.push(
                    "ui/paste-blocked",
                    Severity::Error,
                    idx,
                    "paste handler calls preventDefault and blocks user paste".into(),
                    None,
                );
            }
        }
        if test(autofocus_attr(), attrs) && !test(autofocus_false(), attrs) {
            scan.push(
                "ui/autofocus-steal",
                Severity::Advisory,
                idx,
                "autofocus moves focus without a user gesture".into(),
                None,
            );
        }
        if (el.tag == "img" || el.raw_tag == "Image") && !has_spread(attrs) {
            let sized = test(image_width(), attrs) && test(image_height(), attrs);
            let fill = test(image_fill(), attrs);
            let class_sized = test(image_class_sized(), &cls);
            if !sized && !fill && !class_sized {
                scan.push(
                    "ui/img-no-dimensions",
                    Severity::Warning,
                    idx,
                    format!(
                        "<{}> has no intrinsic dimensions or sizing contract",
                        el.raw_tag
                    ),
                    None,
                );
            }
        }
        if el.tag == "input" && !has_spread(attrs) {
            let input_type = input_type_value(attrs);
            let passive = matches!(
                input_type.as_str(),
                "hidden" | "submit" | "button" | "reset" | "image"
            );
            if form_depth > 0 && !passive && !test(input_name_attr(), attrs) {
                scan.push(
                    "ui/input-no-name",
                    Severity::Advisory,
                    idx,
                    "form input has no name attribute and will not serialize".into(),
                    None,
                );
            }
            let identity = attrs.to_lowercase();
            if !passive && (input_type.is_empty() || input_type == "text") {
                let reason = if test(emailish_input(), &identity) {
                    Some("email-shaped input uses text type instead of type=email")
                } else if test(phoneish_input(), &identity) {
                    Some("phone-shaped input uses text type instead of type=tel")
                } else if test(urlish_input(), &identity) {
                    Some("url-shaped input uses text type instead of type=url")
                } else {
                    None
                };
                if let Some(reason) = reason {
                    scan.push(
                        "ui/form-contract",
                        Severity::Warning,
                        idx,
                        reason.into(),
                        None,
                    );
                }
            }
            if test(numerish_input(), &identity)
                && !test(inputmode_attr(), attrs)
                && !test(number_input_type(), attrs)
            {
                scan.push(
                    "ui/form-contract",
                    Severity::Warning,
                    idx,
                    "numeric-shaped input has no inputmode contract".into(),
                    None,
                );
            }
        }
        let tw_tokens = tailwind_tokens_from_value(&cls);
        if !tw_tokens.is_empty() {
            let fg = single_tailwind_color(&tw_tokens, "text", project, &vars);
            let own_bg = tailwind_background(&tw_tokens, project, &vars);
            let effective_bg = own_bg
                .clone()
                .or_else(|| background_stack.last().map(|entry| entry.1.clone()));
            if let (Some((fg_cls, fg_color)), Some((bg_cls, bg_color))) = (fg, effective_bg) {
                if bg_color.a >= 1.0 {
                    if let Some(ratio) = contrast_ratio(Some(fg_color), Some(bg_color)) {
                        let font_size = tailwind_font_size_px(&tw_tokens);
                        let font_weight = tailwind_font_weight(&tw_tokens);
                        let threshold =
                            if font_size >= 24.0 || (font_size >= 18.66 && font_weight >= 700.0) {
                                3.0
                            } else {
                                4.5
                            };
                        if ratio < threshold {
                            scan.push(
                                "ui/wcag-contrast",
                                Severity::Error,
                                idx,
                                format!(
                                    "tailwind contrast {ratio:.2}:1 < {threshold}:1 ({fg_cls} on {bg_cls})"
                                ),
                                fix_hint("ui/wcag-contrast", project),
                            );
                        }
                    }
                }
            }
        }
        if el.tag == "form" {
            form_depth += 1;
        }
        let native_void = el.raw_tag == el.raw_tag.to_lowercase()
            && patterns::VOID_TAGS.contains(&el.tag.as_str())
            && !component_interactive;
        let is_void = el.self_closing || native_void;
        if !is_void {
            if is_cardish(attrs) {
                card_stack.push(el.tag.clone());
            }
            if semantically_interactive {
                interactive_stack.push(el.tag.clone());
            }
            if !tw_tokens.is_empty() {
                if let Some(bg) = tailwind_background(&tw_tokens, project, &vars) {
                    if bg.1.a >= 1.0 {
                        background_stack.push((el.tag.clone(), bg));
                    }
                }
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
        if !test(motion_exempt(), raw) && test(motion_long(), raw) {
            scan.push(
                "ui/motion-duration",
                Severity::Advisory,
                i,
                "UI motion duration reaches 500ms or more".into(),
                None,
            );
        }
        let exit_motion_context = test(exit_transition_word(), raw)
            || css_selector_by_line
                .get(&i)
                .is_some_and(|selector| test(exit_transition_word(), selector));
        let ease_in_hit = test(ease_in(), raw) || test(ease_in_object(), raw);
        let ease_in_out_hit = test(ease_in_out(), raw) || test(ease_in_out_object(), raw);
        if test(transition_word(), raw) && ease_in_hit && !ease_in_out_hit && !exit_motion_context {
            scan.push(
                "ui/motion-ease",
                Severity::Advisory,
                i,
                "ease-in accelerates into the end state on a non-exit transition".into(),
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
                        Some(tw) => tm.whole.encode_utf16().take(tw.offset).collect(),
                        None => Vec::new(),
                    };
                    !test(
                        todo_line_comment(),
                        &String::from_utf16_lossy(&prefix_units),
                    )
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
                if !test(
                    todo_line_comment(),
                    &String::from_utf16_lossy(&prefix_units),
                ) {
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
    if (css || markup) && !test(reduced_motion(), text) {
        let mut motion_signals = 0usize;
        let mut first_motion_line = None;
        for (i, line) in lines.iter().enumerate() {
            if test(motion_signal(), line) && !test(motion_delay(), line) {
                motion_signals += 1;
                if first_motion_line.is_none() {
                    first_motion_line = Some(i);
                }
            }
        }
        if motion_signals >= 2 {
            if let Some(first) = first_motion_line {
                scan.push(
                    "ui/reduced-motion",
                    Severity::Warning,
                    first,
                    format!("{motion_signals} motion signals without a prefers-reduced-motion alternative"),
                    None,
                );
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
                    let idx = base
                        + body[..d.off.min(body.len())]
                            .bytes()
                            .filter(|b| *b == b'\n')
                            .count();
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
                    let raw = match pm.groups.iter().skip(1).take(3).flatten().next() {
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
                            && tok.leaves.iter().any(|leaf| class_has_leaf(base, leaf))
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
                                format!("spacing value {lit} does not match the declared scale"),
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
