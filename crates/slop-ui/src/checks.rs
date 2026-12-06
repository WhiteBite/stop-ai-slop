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
    collections::{HashMap, HashSet},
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
pattern!(prop_bool_name, PROP_BOOL_NAME_RE);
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
local!(html, r"<html\b([^>]*)>", "i");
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
local!(color_key, r"(?:color|text|fg|bg|surface|accent|brand)", "i");
local!(radius_key, r"radius", "i");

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

/// Ordered variables retain the project hint order used by the Node scanner.
#[derive(Default)]
pub struct ProjectContext {
    pub css_vars: Vec<(String, String)>,
    pub allow_tokens: HashSet<String>,
    pub sources: Vec<String>,
    pub design_md: Option<String>,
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
    for (offset, segment) in segments {
        for block in css_blocks(&segment, 0) {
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
    if markup {
        for hit in all(images(), text) {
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
    }
    let mut fake = Vec::new();
    for (i, raw) in lines.iter().enumerate() {
        if test(placeholder(), raw) {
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
            if let Some(h) = first(html(), raw) {
                if !test(lang(), h.groups[0].as_deref().unwrap_or("")) {
                    scan.push(
                        "ui/a11y-basics",
                        Severity::Error,
                        i,
                        "<html> missing lang attribute".into(),
                        None,
                    );
                }
            }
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
            let reason = if test(oops(), raw) {
                Some("generic 'Oops!' error copy")
            } else if test(clock(), raw) {
                Some("fake 'LIVE 09:41' status badge")
            } else if test(benefit(), raw) {
                Some("generic AI benefit-speak copy")
            } else {
                None
            };
            if let Some(reason) = reason {
                scan.push("ui/copy-slop", Severity::Warning, i, reason.into(), None);
            }
            if test(fake_stat(), raw) {
                fake.push(i);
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
    scan.findings
}
