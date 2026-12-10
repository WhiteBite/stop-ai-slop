//! Context-file lint rules matching the Node context scanner.
use regress::Regex;
use slop_core::{
    diskio::read_scannable,
    generated::{is_generated_file, GeneratedOptions},
    Finding, Severity,
};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

macro_rules! pattern {
    ($name:ident, $source:literal $(, $flags:literal)?) => {
        fn $name() -> &'static Regex {
            static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
            RE.get_or_init(|| Regex::with_flags($source, concat!($($flags)?)).unwrap())
        }
    };
}

pattern!(fence_re, r"^(`{3,}|~{3,})");
pattern!(
    allow_re,
    r"(?:slop-allow\s*:\s*([^->*\n]+)|stop-ai-slop-ignore-(?:line|next-line|file)(?:\s+([a-z0-9_/, -]+))?)",
    "i"
);
pattern!(ignore_file_re, r"stop-ai-slop-ignore-file", "i");
pattern!(url_re, r"https?://\S+");
pattern!(html_comment_re, r"<!--[\s\S]*?-->");
pattern!(code_span_re, r"`[^`]*`");
pattern!(guillemet_re, r"«[^»]{1,120}»");
pattern!(dquote_re, r#""[^"\n]{1,120}""#);
pattern!(word_re, r"[\p{L}\p{N}]+", "u");
pattern!(
    vague_re,
    r"(?<![\p{L}\p{N}])(?:use\s+(?:good|your\s+best|common)\s+judg(?:e)?ment|exercise\s+(?:good\s+)?judg(?:e)?ment|follow\s+best\s+practices?|adhere\s+to\s+best\s+practices?|write\s+clean\s+code|produce\s+clean\s+code|be\s+careful|as\s+appropriate|when\s+needed|as\s+needed|where\s+appropriate|use\s+discretion|exercise\s+caution|use\s+common\s+sense|at\s+your\s+discretion|as\s+you\s+see\s+fit|handle\s+(?:it\s+)?appropriately|do\s+the\s+right\s+thing|use\s+your\s+judg(?:e)?ment)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:по\s+своему\s+усмотрению|на\s+сво[ёе]\s+усмотрению|по\s+необходимости|при\s+необходимости|по\s+мере\s+необходимости|соблюда(?:йте|ть)\s+осторожность|будьте\s+осторожны|быть\s+осторожн\w*|используй(?:те)?\s+здравый\s+смысл|здравый\s+смысл|лучшим\s+практикам|следуй(?:те)?\s+лучшим\s+практикам|пиши(?:те)?\s+чистый\s+код|чистый\s+код|по\s+мере\s+сил|по\s+возможности|как\s+посчита\w*\s+нужным|как\s+сочт[её]\w*\s+нужным|с\s+уч[её]том\s+обстановки)(?![\p{L}\p{N}])",
    "iu"
);
pattern!(
    emph_upper_re,
    r"\b(?:IMPORTANT|MUST|NEVER|ALWAYS|CRITICAL|REQUIRED|MANDATORY|ESSENTIAL|VITAL|URGENT)\b"
);
pattern!(
    emph_bold_re,
    r"\*\*[^*\n]{0,120}?\b(?:important|must|never|always|critical|required|mandatory|essential|vital)\b[^*\n]{0,120}?\*\*",
    "i"
);
pattern!(
    narrative_guard_re,
    r"\b(?:we|they|it|this|there|you|i|he|she|users?|developers?|the\s+code|code|our|their)\s+(?:also\s+|often\s+|typically\s+|usually\s+|generally\s+|simply\s+|just\s+|always\s+|never\s+)*$",
    "i"
);
pattern!(
    neg_before_re,
    r"\b(?:not|never|avoid|avoiding|without|don't|do\s+not|no|stop|skip|bypass)\W*$",
    "i"
);

pub const CONTEXT_TOKEN_WARN_DEFAULT: usize = 2000;
pub const CONTEXT_TOKEN_ERROR_DEFAULT: usize = 5000;

const VAGUE_MIN_HITS: usize = 4;
const VAGUE_MIN_DENSITY: f64 = 1.0;
const EMPHASIS_MIN_WORDS: usize = 300;
const EMPHASIS_MIN_HITS: usize = 3;
const EMPHASIS_MAX_DENSITY: f64 = 1.4;
const MAX_SELECTED_FILES: usize = 10_000;
const MAX_WALK_ENTRIES: usize = 100_000;
const MAX_SCAN_BYTES: usize = 256 * 1024 * 1024;

struct Match {
    start: usize,
    end: usize,
    groups: Vec<String>,
}

fn collect_matches(iter: impl Iterator<Item = regress::Match>, units: &[u16]) -> Vec<Match> {
    iter.map(|m| Match {
        start: m.range.start,
        end: m.range.end,
        groups: m
            .captures
            .iter()
            .map(|r| {
                r.clone()
                    .map(|r| String::from_utf16_lossy(&units[r]))
                    .unwrap_or_default()
            })
            .collect(),
    })
    .collect()
}

// `unicode` mirrors the JS /u flag: unicode patterns search code points, others code units.
fn matches(re: &Regex, text: &str, unicode: bool) -> Vec<Match> {
    let units: Vec<u16> = text.encode_utf16().collect();
    if unicode {
        collect_matches(re.find_from_utf16(&units, 0), &units)
    } else {
        collect_matches(re.find_from_ucs2(&units, 0), &units)
    }
}
fn test(re: &Regex, text: &str, unicode: bool) -> bool {
    !matches(re, text, unicode).is_empty()
}
fn replace_all(re: &Regex, text: &str, with: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut out = String::new();
    let mut start = 0;
    for m in collect_matches(re.find_from_ucs2(&units, 0), &units) {
        out.push_str(&String::from_utf16_lossy(&units[start..m.start]));
        out.push_str(with);
        start = m.end;
    }
    out.push_str(&String::from_utf16_lossy(&units[start..]));
    out
}

fn utf16_slice(text: &str, start: usize, end: usize) -> String {
    let all: Vec<u16> = text.encode_utf16().collect();
    let (s, e) = (
        start.min(all.len()),
        end.min(all.len()).max(start.min(all.len())),
    );
    String::from_utf16_lossy(&all[s..e])
}
fn utf16_suffix(text: &str, units: usize) -> String {
    let all: Vec<u16> = text.encode_utf16().collect();
    utf16_slice(text, all.len().saturating_sub(units), all.len())
}
// JS `.trim().slice(0, 60)` on a UTF-16 string.
fn trim_slice60(text: &str) -> String {
    let trimmed = text.trim();
    let units: Vec<u16> = trimmed.encode_utf16().collect();
    String::from_utf16_lossy(&units[..units.len().min(60)])
}

fn mask_context_line(line: &str) -> String {
    let mut out = replace_all(code_span_re(), line, " ");
    out = replace_all(url_re(), &out, " ");
    out = replace_all(html_comment_re(), &out, " ");
    out = replace_all(guillemet_re(), &out, " ");
    out = replace_all(dquote_re(), &out, " ");
    out
}
fn mask_context_line_light(line: &str) -> String {
    let mut out = replace_all(url_re(), line, " ");
    out = replace_all(html_comment_re(), &out, " ");
    out
}

fn has_narrative_subject(before: &str) -> bool {
    let tail = utf16_suffix(before, 60);
    test(narrative_guard_re(), &tail, false)
}
fn is_negated_mention(line: &str, index: usize) -> bool {
    test(
        neg_before_re(),
        &utf16_slice(line, index.saturating_sub(30), index),
        false,
    )
}

pub(crate) fn parse_allow_tokens(line: &str) -> Option<HashSet<String>> {
    let m = matches(allow_re(), line, false).into_iter().next()?;
    let body = if !m.groups[1].is_empty() {
        m.groups[1].trim()
    } else {
        m.groups.get(2).map(String::as_str).unwrap_or("").trim()
    };
    if body.is_empty() {
        return Some(HashSet::from(["*".to_string()]));
    }
    Some(
        body.split(|c: char| c.is_whitespace() || c == ',')
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect(),
    )
}

pub(crate) fn is_allowed_line(
    lines: &[String],
    idx: usize,
    rule_id: &str,
    file_allows: &HashSet<String>,
) -> bool {
    if file_allows.contains("*") || file_allows.contains(rule_id) {
        return true;
    }
    if let Some(cur) = parse_allow_tokens(&lines[idx]) {
        if cur.contains("*") || cur.contains(rule_id) {
            return true;
        }
    }
    if idx > 0 {
        if let Some(prev) = parse_allow_tokens(&lines[idx - 1]) {
            if prev.contains("*") || prev.contains(rule_id) {
                return true;
            }
        }
    }
    false
}

struct Topic {
    label: &'static str,
    alts: Vec<&'static str>,
    aff: Vec<Vec<Regex>>,
    neg: Vec<Vec<Regex>>,
}

fn res(srcs: &[&str]) -> Vec<Regex> {
    srcs.iter()
        .map(|s| Regex::with_flags(s, "i").unwrap())
        .collect()
}
fn esc_alt(alt: &str) -> String {
    alt.chars()
        .flat_map(|c| {
            if ".*+?^${}()|[]\\".contains(c) {
                vec!['\\', c]
            } else {
                vec![c]
            }
        })
        .collect()
}
fn alt_directive_res(alts: &[&'static str]) -> (Vec<Vec<Regex>>, Vec<Vec<Regex>>) {
    let mut aff = Vec::new();
    let mut neg = Vec::new();
    for alt in alts {
        let esc = esc_alt(alt);
        aff.push(res(&[
            format!(r"\b(?:use|using|prefer|preferred|with|via|through|default\s+to)\s+(?:the\s+|a\s+)?{esc}\b").as_str(),
            format!(r"\b{esc}\s+(?:as\s+)?(?:the\s+)?(?:package\s+manager|test\s+framework|test\s+runner|framework|runner)\b").as_str(),
            format!(r#"\b(?:package\s+manager|test\s+framework|test\s+runner)\s*[:=]\s*['"`]?{esc}\b"#).as_str(),
            format!(r"\btests?\s+(?:with|using|in|via|under|on)\s+{esc}\b").as_str(),
        ]));
        neg.push(res(&[format!(
            r"\b(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't|avoid|avoiding|ban|banned|forbid|forbidden)\s+(?:use\s+|using\s+)?(?:the\s+|a\s+)?{esc}\b"
        )
        .as_str()]));
    }
    (aff, neg)
}

fn topics() -> Vec<Topic> {
    let (pm_aff, pm_neg) = alt_directive_res(&["pnpm", "npm", "yarn", "bun"]);
    let (tf_aff, tf_neg) = alt_directive_res(&["jest", "vitest", "pytest", "mocha", "node:test"]);
    vec![
        Topic {
            label: "indentation style",
            alts: vec!["tabs", "spaces"],
            aff: vec![
                res(&[
                    r"\b(?:use|using|prefer|preferred|with|indent(?:ation)?\s+(?:using|with)|format(?:ting)?\s+(?:using|with)|standardiz\w+\s+on)\s+(?:the\s+|a\s+)?tabs?\b",
                    r"\btabs?\s+(?:for\s+)?indent(?:ation|s|ed)?\b",
                    r"\bindent(?:ation|s)?\s*[:=]\s*tabs?\b",
                ]),
                res(&[
                    r"\b(?:use|using|prefer|preferred|with|indent(?:ation)?\s+(?:using|with)|format(?:ting)?\s+(?:using|with)|standardiz\w+\s+on)\s+(?:the\s+|a\s+)?spaces?\b",
                    r"\bspaces?\s+(?:for\s+)?indent(?:ation|s|ed)?\b",
                    r"\bindent(?:ation|s)?\s*[:=]\s*spaces?\b",
                ]),
            ],
            neg: vec![
                res(&[
                    r"\b(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't|avoid|avoiding|forbidden|banned|disallowed|prohibited)\s+(?:use\s+|using\s+)?(?:the\s+)?tabs?\b",
                    r"\btabs?\s+(?:are\s+|is\s+)?(?:forbidden|banned|disallowed|prohibited|not\s+allowed)\b",
                ]),
                res(&[
                    r"\b(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't|avoid|avoiding|forbidden|banned|disallowed|prohibited)\s+(?:use\s+|using\s+)?(?:the\s+)?spaces?\b",
                    r"\bspaces?\s+(?:are\s+|is\s+)?(?:forbidden|banned|disallowed|prohibited|not\s+allowed)\b",
                ]),
            ],
        },
        Topic {
            label: "quote style",
            alts: vec!["single", "double"],
            aff: vec![
                res(&[
                    r"\b(?:use|using|prefer|preferred|with|always\s+use|standardiz\w+\s+on)\s+(?:the\s+|a\s+)?single\s+quotes?\b",
                    r#"\bquotes?\s*[:=]\s*['"`]?single['"`]?\b"#,
                    r"\bsingle\s+quotes?\s+(?:style|only|everywhere)\b",
                ]),
                res(&[
                    r"\b(?:use|using|prefer|preferred|with|always\s+use|standardiz\w+\s+on)\s+(?:the\s+|a\s+)?double\s+quotes?\b",
                    r#"\bquotes?\s*[:=]\s*['"`]?double['"`]?\b"#,
                    r"\bdouble\s+quotes?\s+(?:style|only|everywhere)\b",
                ]),
            ],
            neg: vec![
                res(&[
                    r"\b(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't|avoid|avoiding|forbidden|banned|disallowed|prohibited)\s+(?:use\s+|using\s+)?(?:the\s+)?single\s+quotes?\b",
                ]),
                res(&[
                    r"\b(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't|avoid|avoiding|forbidden|banned|disallowed|prohibited)\s+(?:use\s+|using\s+)?(?:the\s+)?double\s+quotes?\b",
                ]),
            ],
        },
        Topic {
            label: "semicolon style",
            alts: vec!["semicolons", "omit"],
            aff: vec![
                res(&[
                    r"\b(?:use|using|prefer|preferred|with|always|require[sd]?|keep|include)\s+semicolons?\b",
                    r"\bsemicolons?\s*[:=]\s*(?:required|always|yes|true|on|mandatory)\b",
                ]),
                res(&[
                    r"\b(?:omit|omitting|avoid|avoiding|drop|dropping|exclude|excluding|without|no|do\s+not|don't|must\s+not|should\s+not)\s+semicolons?\b",
                    r"\bsemicolons?\s*[:=]\s*(?:omit(?:ted)?|forbidden|false|no|never|off|disabled)\b",
                ]),
            ],
            neg: vec![
                res(&[
                    r"\b(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't)\s+(?:use\s+|using\s+)?semicolons?\b",
                    r"\bsemicolons?\s*[:=]\s*(?:forbidden|never|prohibited)\b",
                ]),
                res(&[
                    r"\b(?:never|do\s+not|don't|must\s+not|should\s+not)\s+omit\s+semicolons?\b",
                ]),
            ],
        },
        Topic {
            label: "package manager",
            alts: vec!["pnpm", "npm", "yarn", "bun"],
            aff: pm_aff,
            neg: pm_neg,
        },
        Topic {
            label: "test framework",
            alts: vec!["jest", "vitest", "pytest", "mocha", "node:test"],
            aff: tf_aff,
            neg: tf_neg,
        },
    ]
}

#[derive(Clone)]
struct Evidence {
    line: usize,
    text: String,
}

struct TopicState {
    label: &'static str,
    alts_len: usize,
    aff: Vec<Option<Evidence>>,
    neg: Vec<Option<Evidence>>,
}

fn collect_topic_evidence(body_lines: &[String]) -> Vec<TopicState> {
    let topic_list = topics();
    let mut states: Vec<TopicState> = topic_list
        .iter()
        .map(|t| TopicState {
            label: t.label,
            alts_len: t.alts.len(),
            aff: vec![None; t.alts.len()],
            neg: vec![None; t.alts.len()],
        })
        .collect();
    for (i, raw) in body_lines.iter().enumerate() {
        let masked = mask_context_line(raw);
        for (t, state) in topic_list.iter().zip(states.iter_mut()) {
            for ai in 0..t.alts.len() {
                for (slot, res_list) in [(&mut state.aff, &t.aff), (&mut state.neg, &t.neg)] {
                    if slot[ai].is_some() {
                        continue;
                    }
                    for re in &res_list[ai] {
                        let Some(m) = matches(re, &masked, false).into_iter().next() else {
                            continue;
                        };
                        let before = utf16_slice(&masked, 0, m.start);
                        if has_narrative_subject(&before) {
                            continue;
                        }
                        let snippet = utf16_slice(&masked, m.start, m.end);
                        slot[ai] = Some(Evidence {
                            line: i,
                            text: trim_slice60(&snippet),
                        });
                        break;
                    }
                }
            }
        }
    }
    states
}

fn contradiction_findings(
    rel: &str,
    body_lines: &[String],
    body_index: &[usize],
    lines: &[String],
    file_allows: &HashSet<String>,
) -> Vec<Finding> {
    let mut out = Vec::new();
    let allow = |body_idx: usize, rule: &str| {
        is_allowed_line(lines, body_index[body_idx], rule, file_allows)
    };
    for state in collect_topic_evidence(body_lines) {
        let mut pair: Option<(Evidence, Evidence, String)> = None;
        let affirmed: Vec<usize> = (0..state.alts_len)
            .filter(|&i| state.aff[i].is_some())
            .collect();
        if affirmed.len() >= 2 {
            let (a, b) = (affirmed[0], affirmed[1]);
            let (ea, eb) = (state.aff[a].clone().unwrap(), state.aff[b].clone().unwrap());
            if ea.line != eb.line {
                pair = Some((
                    ea.clone(),
                    eb.clone(),
                    format!("\"{}\" vs \"{}\"", ea.text, eb.text),
                ));
            }
        }
        if pair.is_none() {
            for i in 0..state.alts_len {
                if let (Some(a), Some(n)) = (&state.aff[i], &state.neg[i]) {
                    if a.line != n.line {
                        pair = Some((
                            a.clone(),
                            n.clone(),
                            format!("\"{}\" vs \"{}\"", a.text, n.text),
                        ));
                        break;
                    }
                }
            }
        }
        let Some((ea, eb, desc)) = pair else { continue };
        let line_idx = ea.line.max(eb.line);
        if !allow(line_idx, "context/contradiction") {
            out.push(
                Finding::new(
                    rel,
                    "context/contradiction",
                    Severity::Advisory,
                    line_idx + 1,
                    vec![body_lines[line_idx].clone()],
                )
                .with_reason(format!(
                    "contradictory {} directives: {}",
                    state.label, desc
                )),
            );
        }
    }
    out
}

struct DeadTool {
    tool: &'static str,
    mention: Regex,
    configs: &'static [&'static str],
    pkg_key: Option<&'static str>,
    pkg_text: Option<&'static str>,
}

fn dead_tools() -> Vec<DeadTool> {
    vec![
        DeadTool {
            tool: "prettier",
            mention: Regex::with_flags(r"\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|format\s+(?:with|using|via))\s+(?:the\s+|all\s+)?`?prettier`?\b", "i").unwrap(),
            configs: &[".prettierrc", ".prettierrc.json", ".prettierrc.yaml", ".prettierrc.yml", ".prettierrc.js", ".prettierrc.cjs", ".prettierrc.mjs", ".prettierrc.toml", "prettier.config.js", "prettier.config.cjs", "prettier.config.mjs", "prettier.config.ts"],
            pkg_key: Some("\"prettier\""),
            pkg_text: None,
        },
        DeadTool {
            tool: "eslint",
            mention: Regex::with_flags(r"\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|lint\s+(?:with|using|via))\s+(?:the\s+|all\s+)?`?eslint`?\b", "i").unwrap(),
            configs: &[".eslintrc", ".eslintrc.json", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.yaml", ".eslintrc.yml", "eslint.config.js", "eslint.config.cjs", "eslint.config.mjs", "eslint.config.ts"],
            pkg_key: Some("\"eslint\""),
            pkg_text: None,
        },
        DeadTool {
            tool: "ruff",
            mention: Regex::with_flags(r"\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|lint\s+(?:with|using|via)|format\s+(?:with|using|via))\s+(?:the\s+|all\s+)?`?ruff`?(?:\s+(?:check|format|lint))?\b", "i").unwrap(),
            configs: &["ruff.toml", ".ruff.toml"],
            pkg_key: None,
            pkg_text: Some("[tool.ruff]"),
        },
        DeadTool {
            tool: "black",
            mention: Regex::with_flags(r"\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|format\s+(?:with|using|via))\s+(?:the\s+|all\s+)?`?black`?\s+(?:formatter|formatting|check|--check|for\s+formatting)\b", "i").unwrap(),
            configs: &[".black", "pyproject.toml"],
            pkg_key: None,
            pkg_text: Some("[tool.black]"),
        },
        DeadTool {
            tool: "rustfmt",
            mention: Regex::with_flags(r"\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|format\s+(?:with|using|via))\s+(?:the\s+|all\s+)?(?:`?rustfmt`?|cargo\s+fmt)\b", "i").unwrap(),
            configs: &["rustfmt.toml", ".rustfmt.toml"],
            pkg_key: None,
            pkg_text: None,
        },
        DeadTool {
            tool: "clang-format",
            mention: Regex::with_flags(r"\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|format\s+(?:with|using|via))\s+(?:the\s+|all\s+)?`?clang-format`?\b", "i").unwrap(),
            configs: &[".clang-format"],
            pkg_key: None,
            pkg_text: None,
        },
        DeadTool {
            tool: "rubocop",
            mention: Regex::with_flags(r"\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|lint\s+(?:with|using|via))\s+(?:the\s+|all\s+)?`?rubocop`?\b", "i").unwrap(),
            configs: &[".rubocop.yml", ".rubocop.yaml"],
            pkg_key: None,
            pkg_text: None,
        },
    ]
}

fn read_text_if_exists(path: &Path) -> Option<String> {
    if !path.exists() {
        return None;
    }
    read_scannable(path).ok().flatten()
}

fn dead_rule_config_present(root: &Path, tool: &DeadTool) -> bool {
    for name in tool.configs {
        let path = root.join(name);
        if *name == "pyproject.toml" {
            if let Some(text) = read_text_if_exists(&path) {
                if let Some(want) = tool.pkg_text {
                    if text.contains(want) {
                        return true;
                    }
                }
            }
            continue;
        }
        if path.exists() {
            return true;
        }
    }
    if let Some(key) = tool.pkg_key {
        if let Some(text) = read_text_if_exists(&root.join("package.json")) {
            if text.contains(key) {
                return true;
            }
        }
    }
    false
}

fn verification_res() -> &'static [Regex] {
    static RES: std::sync::OnceLock<Vec<Regex>> = std::sync::OnceLock::new();
    RES.get_or_init(|| {
        [
            r"\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|lint|typecheck|type-check|check|build|verify)\b",
            r"\b(?:pytest|py\.test|vitest|jest|mocha|playwright|cypress|ctest|tox|nox|phpunit|phpstan|psalm|pint|dprint|biome|oxlint|stylelint|eslint|prettier|clippy|gofmt|rustfmt|rubocop)\b",
            r"\b(?:cargo|go|deno|bun|node|gradlew?|mvnw?|make|hatch|rye)\s+(?:test|build|vet|lint|check|fmt|clippy|run)\b",
            r"\bnode\s+--test\b",
            r"--?self-?test\b|\bself-?test\b",
            r"\btypecheck\b|\btsc\b",
            r"\b(?:run|running)\s+(?:the\s+)?(?:tests?|test\s+suite|linters?|typecheck|build)\b",
        ]
        .iter()
        .map(|s| Regex::with_flags(s, "i").unwrap())
        .collect()
    })
}

fn analyze_context_file(
    rel: &str,
    text: &str,
    always_on: bool,
    root: &Path,
    token_warn: usize,
    token_error: usize,
) -> Vec<Finding> {
    let lines: Vec<String> = text
        .replace("\r\n", "\n")
        .split('\n')
        .map(str::to_string)
        .collect();
    let mut file_allows: HashSet<String> = HashSet::new();
    for line in lines.iter().take(10) {
        if test(ignore_file_re(), line, false) {
            if let Some(toks) = parse_allow_tokens(line) {
                file_allows.extend(toks);
            }
        }
    }
    let allow = |line_idx: usize, rule: &str| is_allowed_line(&lines, line_idx, rule, &file_allows);

    let mut body_lines: Vec<String> = Vec::new();
    let mut body_light_lines: Vec<String> = Vec::new();
    let mut body_index: Vec<usize> = Vec::new();
    let mut in_frontmatter = lines.first().is_some_and(|l| l.trim() == "---");
    let mut in_fence = false;
    let mut fence_char = ' ';
    for (i, raw) in lines.iter().enumerate() {
        let trimmed = raw.trim();
        if in_frontmatter {
            if i > 0 && trimmed == "---" {
                in_frontmatter = false;
            }
            continue;
        }
        if let Some(m) = matches(fence_re(), trimmed, false).into_iter().next() {
            if !in_fence {
                in_fence = true;
                fence_char = m.groups[0].chars().next().unwrap_or('`');
            } else if m.groups[0].starts_with(fence_char) {
                in_fence = false;
                fence_char = ' ';
            }
            continue;
        }
        if in_fence {
            continue;
        }
        body_lines.push(mask_context_line(raw));
        body_light_lines.push(mask_context_line_light(raw));
        body_index.push(i);
    }
    let body_text = body_lines.join("\n");
    let word_count = matches(word_re(), &body_text, true).len();

    let mut findings: Vec<Finding> = Vec::new();
    macro_rules! push {
        ($rule:expr, $line_idx:expr, $severity:expr, $reason:expr) => {{
            let line_idx: usize = $line_idx;
            if !allow(line_idx, $rule) {
                findings.push(
                    Finding::new(
                        rel,
                        $rule,
                        $severity,
                        line_idx + 1,
                        vec![lines[line_idx.min(lines.len() - 1)].clone()],
                    )
                    .with_reason($reason),
                );
            }
        }};
    }

    let mut vague_hits: Vec<(usize, String)> = Vec::new();
    for (i, line) in body_lines.iter().enumerate() {
        for m in matches(vague_re(), line, true) {
            let snippet = utf16_slice(line, m.start, m.end);
            vague_hits.push((body_index[i], trim_slice60(&snippet)));
        }
    }
    if vague_hits.len() >= VAGUE_MIN_HITS && word_count > 0 {
        let density = vague_hits.len() as f64 * 1000.0 / word_count as f64;
        if density >= VAGUE_MIN_DENSITY {
            push!(
                "context/vague-instruction",
                vague_hits[0].0,
                Severity::Advisory,
                format!(
                    "{} vague instruction phrases ({:.1} per 1000 words), e.g. \"{}\"",
                    vague_hits.len(),
                    density,
                    vague_hits[0].1.trim()
                )
            );
        }
    }

    if always_on {
        let tokens = text.encode_utf16().count().div_ceil(4);
        if tokens > token_error {
            push!(
                "context/token-budget",
                0,
                Severity::Error,
                format!(
                    "~{} estimated tokens (chars/4) exceeds error budget {}",
                    tokens, token_error
                )
            );
        } else if tokens > token_warn {
            push!(
                "context/token-budget",
                0,
                Severity::Warning,
                format!(
                    "~{} estimated tokens (chars/4) exceeds warn budget {}",
                    tokens, token_warn
                )
            );
        }
    }

    if word_count >= EMPHASIS_MIN_WORDS {
        let mut hits = 0usize;
        let mut first_hit_line: isize = -1;
        for (i, line) in body_lines.iter().enumerate() {
            let n = matches(emph_upper_re(), line, false).len()
                + matches(emph_bold_re(), line, false).len();
            if n > 0 && first_hit_line == -1 {
                first_hit_line = body_index[i] as isize;
            }
            hits += n;
        }
        let density = hits as f64 * 1000.0 / word_count as f64;
        if hits >= EMPHASIS_MIN_HITS && density > EMPHASIS_MAX_DENSITY {
            push!(
                "context/emphasis-inflation",
                first_hit_line.max(0) as usize,
                Severity::Advisory,
                format!(
                    "{} emphasis keywords ({:.1} per 1000 words) above {}",
                    hits, density, EMPHASIS_MAX_DENSITY
                )
            );
        }
    }

    findings.extend(contradiction_findings(
        rel,
        &body_lines,
        &body_index,
        &lines,
        &file_allows,
    ));

    let tools = dead_tools();
    for tool in &tools {
        if !dead_rule_config_present(root, tool) {
            continue;
        }
        for (i, line) in body_light_lines.iter().enumerate() {
            let Some(m) = matches(&tool.mention, line, false).into_iter().next() else {
                continue;
            };
            if is_negated_mention(line, m.start) {
                continue;
            }
            let line_idx = body_index[i];
            if !allow(line_idx, "context/dead-rule") {
                findings.push(
                    Finding::new(
                        rel,
                        "context/dead-rule",
                        Severity::Advisory,
                        line_idx + 1,
                        vec![lines[line_idx].clone()],
                    )
                    .with_reason(format!(
                        "instruction duplicates repo-enforced \"{}\" (config file present)",
                        tool.tool
                    )),
                );
            }
            break;
        }
    }

    let full_light_text = lines
        .iter()
        .map(|l| mask_context_line_light(l))
        .collect::<Vec<_>>()
        .join(
            "
",
        );
    if !verification_res()
        .iter()
        .any(|re| test(re, &full_light_text, false))
    {
        push!(
            "context/missing-verification",
            0,
            Severity::Advisory,
            "no verification command (test/lint/typecheck/build) mentioned".to_string()
        );
    }

    findings
}

const ROOT_CONTEXT_FILES: &[&str] = &[
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
    ".cursorrules",
    ".windsurfrules",
    ".github/copilot-instructions.md",
    "SKILL.md",
    "skill/SKILL.md",
];
const ALWAYS_ON: &[&str] = &[
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
    ".cursorrules",
    ".windsurfrules",
    ".github/copilot-instructions.md",
];
const RULE_DIRS: &[(&str, &[&str], bool)] = &[
    (".claude/rules", &[".md"], false),
    (".cursor/rules", &[".md", ".mdc"], true),
    (".github/instructions", &[".md"], true),
];

fn lstat(path: &Path) -> Option<fs::Metadata> {
    fs::symlink_metadata(path).ok()
}

pub fn collect_context_files(root: &Path) -> Result<Vec<(PathBuf, String, bool)>, String> {
    let mut out: Vec<(PathBuf, String, bool)> = Vec::new();
    macro_rules! add {
        ($abs:expr, $rel:expr, $always:expr) => {{
            out.push(($abs, $rel.to_string(), $always));
            if out.len() > MAX_SELECTED_FILES {
                return Err("context file selection exceeds 10000 files".into());
            }
        }};
    }
    for rel in ROOT_CONTEXT_FILES {
        let abs = root.join(rel);
        if let Some(info) = lstat(&abs) {
            if info.is_file() {
                add!(abs, rel, ALWAYS_ON.contains(rel));
            }
        }
    }
    for (dir, exts, always_on) in RULE_DIRS {
        let base = root.join(dir);
        let Some(info) = lstat(&base) else { continue };
        if !info.is_dir() {
            continue;
        }
        let mut count = 0usize;
        for entry in fs::read_dir(&base).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            count += 1;
            if count > MAX_WALK_ENTRIES {
                return Err("context rules directory exceeds 100000 entries".into());
            }
            if !entry.file_type().map_err(|e| e.to_string())?.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let lower = name.to_lowercase();
            if !exts.iter().any(|e| lower.ends_with(e)) {
                continue;
            }
            add!(base.join(&name), format!("{dir}/{name}"), *always_on);
        }
    }
    Ok(out)
}

/// `excluded` mirrors Node `isExcludedPath`; `generated` mirrors `genCtx`.
pub fn check_context_files(
    root: &Path,
    changed: Option<&HashSet<String>>,
    generated: &GeneratedOptions<'_>,
    excluded: &dyn Fn(&str) -> bool,
    token_warn: usize,
    token_error: usize,
) -> Result<Vec<Finding>, String> {
    let mut out = Vec::new();
    let mut total_bytes = 0usize;
    for (abs, rel, always_on) in collect_context_files(root)? {
        if excluded(&rel) {
            continue;
        }
        if changed.is_some_and(|c| !c.contains(&rel)) {
            continue;
        }
        let Some(text) = read_scannable(&abs).map_err(|e| e.to_string())? else {
            continue;
        };
        total_bytes = total_bytes
            .checked_add(text.len())
            .ok_or("scan size overflow")?;
        if total_bytes > MAX_SCAN_BYTES {
            return Err("scan scope exceeds 256 MiB".into());
        }
        if is_generated_file(&rel, &text, generated)? {
            continue;
        }
        out.extend(analyze_context_file(
            &rel,
            &text,
            always_on,
            root,
            token_warn,
            token_error,
        ));
    }
    Ok(out)
}
