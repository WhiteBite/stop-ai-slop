//! Native scan configuration; unported sections fail closed.

use slop_arch::{advanced::CapabilityRule, analysis::Layer};
use slop_core::{
    baseline::{js_trim, js_whitespace},
    find_core_rule,
    suppression::SuppressionModel,
    Finding, Severity,
};
use slop_format::{is_experimental_rule, is_harness_rule};
use std::{collections::HashMap, fmt, path::Path};
#[cfg(not(any(unix, windows)))]
use std::{fs, io};

#[derive(Default)]
struct Override {
    paths: Vec<String>,
    rules: HashMap<String, Option<Severity>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfigErrorKind {
    Invalid,
    UnknownKey,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigError {
    pub kind: ConfigErrorKind,
    message: String,
}

impl ConfigError {
    fn invalid(message: String) -> Self {
        Self {
            kind: ConfigErrorKind::Invalid,
            message,
        }
    }

    fn unknown_key(message: String) -> Self {
        Self {
            kind: ConfigErrorKind::UnknownKey,
            message,
        }
    }
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ConfigError {}

impl From<ConfigError> for String {
    fn from(error: ConfigError) -> Self {
        error.message
    }
}

#[derive(Default)]
pub struct Config {
    pub max_length: Option<usize>,
    pub arch_max_file_lines: Option<usize>,
    pub arch_max_dir_entries: Option<usize>,
    pub arch_max_function_lines: Option<usize>,
    pub arch_allow_cycles: Vec<Vec<String>>,
    pub arch_layers: Vec<Layer>,
    pub arch_forbidden_capabilities: Vec<CapabilityRule>,
    pub clone_min_lines: Option<usize>,
    pub exclude_paths: Vec<String>,
    pub generated_paths: Vec<String>,
    pub scan_generated: bool,
    pub ui_allow_tokens: Vec<String>,
    pub prose_protect_terms: Vec<String>,
    pub prose_rhythm: bool,
    pub context_token_warn: Option<usize>,
    pub context_token_error: Option<usize>,
    pub meta_artifact_paths: Vec<String>,
    pub import_reports: Vec<String>,
    pub suppression_model: SuppressionModel,
    pub experimental_rules: Option<bool>,
    pub ticket_pattern: Option<regress::Regex>,
    rules: HashMap<String, Option<Severity>>,
    harness_rules: HashMap<String, Option<Severity>>,
    overrides: Vec<Override>,
}

/// Keys accepted by the Node parser; the source of truth for did-you-mean hints.
const CONFIG_KEYS: &[&str] = &[
    "maxCommentLength",
    "excludePaths",
    "generatedPaths",
    "scanGenerated",
    "rules",
    "overrides",
    "ticketPattern",
    "archMaxFileLines",
    "archMaxDirEntries",
    "archMaxFunctionLines",
    "archAllowCycles",
    "archLayers",
    "archForbiddenCapabilities",
    "cloneMinLines",
    "harnessRules",
    "uiAllowTokens",
    "proseProtectTerms",
    "proseRhythm",
    "contextTokenWarn",
    "contextTokenError",
    "importReports",
    "metaArtifactPaths",
    "suppressionModel",
    "experimentalRules",
    "configVersion",
];

// Optimal string alignment distance; Node configKeyHint accepts a distance of at most 2.
fn damerau(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut prev2: Vec<usize> = Vec::new();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut row = vec![i; b.len() + 1];
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            row[j] = (prev[j] + 1).min(row[j - 1] + 1).min(prev[j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] && !prev2.is_empty() {
                row[j] = row[j].min(prev2[j - 2] + cost);
            }
        }
        prev2 = std::mem::replace(&mut prev, row);
    }
    prev[b.len()]
}

fn config_key_hint(key: &str) -> Option<&'static str> {
    let mut best = None;
    let mut best_distance = 3usize;
    for candidate in CONFIG_KEYS {
        let distance = damerau(key, candidate);
        if distance < best_distance {
            best = Some(*candidate);
            best_distance = distance;
        }
    }
    if best_distance <= 2 {
        best
    } else {
        None
    }
}

fn unquote(value: &str) -> &str {
    let value = js_trim(value);
    if value.len() >= 2
        && ((value.starts_with('"') && value.ends_with('"'))
            || (value.starts_with('\'') && value.ends_with('\'')))
    {
        &value[1..value.len() - 1]
    } else {
        value
    }
}

fn inline_list(value: &str) -> Vec<String> {
    let v = js_trim(value);
    if v.is_empty() || v == "[]" {
        return Vec::new();
    }
    let body = v
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(v);
    body.split(',')
        .map(|part| unquote(js_trim(part)))
        .filter(|part| !part.is_empty())
        .map(str::to_owned)
        .collect()
}
fn cycle_members(value: &str) -> Vec<String> {
    value
        .replace("<->", ",")
        .replace("->", ",")
        .split(',')
        .map(js_trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .collect()
}
fn normalized(value: &str) -> String {
    value
        .strip_prefix("./")
        .unwrap_or(value)
        .trim_end_matches('/')
        .to_owned()
}

fn severity(id: &str, value: &str, harness: bool) -> Result<Option<Severity>, String> {
    // experimental ids are inert in Rust (D3): accepted for config portability, no scanning effect
    if !(if harness {
        is_harness_rule(id)
    } else {
        find_core_rule(id).is_some()
    }) && !is_experimental_rule(id)
    {
        return Err(format!("unknown rule \"{id}\""));
    }
    match unquote(value) {
        "off" => Ok(None),
        "warning" => Ok(Some(Severity::Warning)),
        "error" => Ok(Some(Severity::Error)),
        "advisory" => Ok(Some(Severity::Advisory)),
        _ => Err(format!(
            "invalid severity \"{}\" (expected off, warning, error or advisory)",
            unquote(value)
        )),
    }
}

const MAX_REGEX_SOURCE_UNITS: usize = 512;

// UTF-16 code units for the ASCII metacharacters scanned by the Node guard.
const U_BS: u16 = b'\\' as u16;
const U_LB: u16 = b'[' as u16;
const U_RB: u16 = b']' as u16;
const U_CARET: u16 = b'^' as u16;
const U_LP: u16 = b'(' as u16;
const U_RP: u16 = b')' as u16;
const U_QUESTION: u16 = b'?' as u16;
const U_LT: u16 = b'<' as u16;
const U_EQ: u16 = b'=' as u16;
const U_BANG: u16 = b'!' as u16;
const U_GT: u16 = b'>' as u16;
const U_STAR: u16 = b'*' as u16;
const U_PLUS: u16 = b'+' as u16;
const U_LBRACE: u16 = b'{' as u16;
const U_PIPE: u16 = b'|' as u16;
const U_DOT: u16 = b'.' as u16;
const U_COMMA: u16 = b',' as u16;
const U_RBRACE: u16 = b'}' as u16;

/// `/\{\d+,\}/` over a UTF-16 window, matching the Node guard's slice test.
fn has_unbounded_brace(units: &[u16]) -> bool {
    for (j, &unit) in units.iter().enumerate() {
        if unit != U_LBRACE {
            continue;
        }
        let mut k = j + 1;
        while k < units.len() && (b'0' as u16..=b'9' as u16).contains(&units[k]) {
            k += 1;
        }
        if k > j + 1 && units.get(k) == Some(&U_COMMA) && units.get(k + 1) == Some(&U_RBRACE) {
            return true;
        }
    }
    false
}

/// Port of Node `assertSafeRegexSource`: ticketPattern is repo-controlled, so
/// nested quantifiers and stacked wildcards are rejected before compilation.
fn assert_safe_regex_source(source: &str) -> Result<(), String> {
    let units: Vec<u16> = source.encode_utf16().collect();
    let n = units.len();
    if n == 0 || n > MAX_REGEX_SOURCE_UNITS {
        return Err(format!(
            "ticketPattern must be a nonempty string of at most {MAX_REGEX_SOURCE_UNITS} characters"
        ));
    }
    let get = |i: usize| units.get(i).copied();
    let mut stack: Vec<(bool, bool)> = Vec::new();
    let mut dot_wild = 0usize;
    let mut i = 0usize;
    while i < n {
        let c = units[i];
        if c == U_BS {
            i += 2;
            continue;
        }
        if c == U_LB {
            i += 1;
            if get(i) == Some(U_CARET) {
                i += 1;
            }
            if get(i) == Some(U_RB) {
                i += 1;
            }
            while i < n && units[i] != U_RB {
                if units[i] == U_BS {
                    i += 1;
                }
                i += 1;
            }
            i += 1;
            continue;
        }
        if c == U_LP {
            stack.push((false, false));
            i += 1;
            if get(i) == Some(U_QUESTION) {
                i += 1;
                if get(i) == Some(U_LT) {
                    i += 1;
                    if !matches!(get(i), Some(U_EQ) | Some(U_BANG)) {
                        while i < n && units[i] != U_GT {
                            i += 1;
                        }
                    }
                }
            }
            i += 1;
            continue;
        }
        if c == U_RP {
            let Some((quant, alt)) = stack.pop() else {
                return Err("ticketPattern: unbalanced parentheses".into());
            };
            if matches!(get(i + 1), Some(U_STAR) | Some(U_PLUS) | Some(U_LBRACE)) && (quant || alt)
            {
                return Err("ticketPattern: repeated group with inner quantifier or alternation can backtrack exponentially".into());
            }
            if quant || alt {
                if let Some(parent) = stack.last_mut() {
                    parent.0 = true;
                }
            }
            i += 1;
            continue;
        }
        if let Some(top) = stack.last_mut() {
            if c == U_PIPE {
                top.1 = true;
            } else if matches!(c, U_STAR | U_PLUS | U_QUESTION | U_LBRACE) {
                top.0 = true;
            }
        }
        if c == U_DOT {
            let next = get(i + 1);
            if next == Some(U_STAR)
                || next == Some(U_PLUS)
                || (next == Some(U_LBRACE) && has_unbounded_brace(&units[(i + 1)..(i + 12).min(n)]))
            {
                dot_wild += 1;
            }
        }
        i += 1;
    }
    if !stack.is_empty() {
        return Err("ticketPattern: unbalanced parentheses".into());
    }
    if dot_wild > 1 {
        return Err(
            "ticketPattern: more than one unbounded wildcard can backtrack exponentially".into(),
        );
    }
    Ok(())
}

fn path_matches(rel: &str, pattern: &str) -> bool {
    slop_core::pathmatch::path_matches(rel, pattern)
}

fn valid_config_version_raw(raw: &str) -> bool {
    let Some(rest) = raw.strip_prefix('2') else {
        return false;
    };
    let rest = rest.trim_start_matches(js_whitespace);
    rest.is_empty() || rest.starts_with('#')
}

fn has_legacy_config_version(text: &str) -> bool {
    text.split('\n').any(|raw| {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        let Some(rest) = line.strip_prefix("configVersion:") else {
            return false;
        };
        valid_config_version_raw(js_trim(rest))
    })
}

fn display_config_path(path: impl AsRef<Path>) -> String {
    let text = path.as_ref().to_string_lossy();
    #[cfg(windows)]
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    #[cfg(windows)]
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return rest.to_owned();
    }
    text.into_owned()
}

fn malformed_config(path: &Path, line: usize, legacy: bool) -> Result<(), ConfigError> {
    let message = if legacy {
        format!(
            "slop-gate: {}:{line}: malformed config line ignored (configVersion: 2)",
            display_config_path(path)
        )
    } else {
        format!(
            "slop-gate: {}:{line}: malformed config line",
            display_config_path(path)
        )
    };
    if legacy {
        slop_core::warn::emit_warning("config-line-malformed", &message, None);
        Ok(())
    } else {
        Err(ConfigError::invalid(message))
    }
}

fn list_values(
    raw_value: &str,
    path: &Path,
    line: usize,
    legacy: bool,
) -> Result<Vec<String>, ConfigError> {
    let trimmed = js_trim(raw_value);
    if trimmed.starts_with('[') || trimmed.ends_with(']') {
        if !trimmed.starts_with('[') || !trimmed.ends_with(']') {
            malformed_config(path, line, legacy)?;
            return Ok(Vec::new());
        }
        return Ok(inline_list(trimmed));
    }
    let value = unquote(trimmed);
    Ok(if value.is_empty() {
        Vec::new()
    } else {
        vec![value.to_owned()]
    })
}

fn simple_list_key(key: &str) -> bool {
    matches!(
        key,
        "excludePaths" | "generatedPaths" | "importReports" | "metaArtifactPaths"
    )
}

fn raw_list_key(key: &str) -> bool {
    matches!(
        key,
        "archAllowCycles" | "uiAllowTokens" | "proseProtectTerms"
    )
}

fn push_simple_list(config: &mut Config, key: &str, value: String) {
    if key == "excludePaths" {
        config.exclude_paths.push(value);
    } else if key == "generatedPaths" {
        config.generated_paths.push(value);
    } else if key == "importReports" {
        config.import_reports.push(value);
    } else {
        config.meta_artifact_paths.push(value);
    }
}

fn push_raw_list(config: &mut Config, key: &str, value: &str) {
    if key == "archAllowCycles" {
        let cycle = cycle_members(value);
        if cycle.len() >= 2 {
            config.arch_allow_cycles.push(cycle);
        }
    } else if key == "uiAllowTokens" {
        config.ui_allow_tokens.push(value.to_owned());
    } else {
        config.prose_protect_terms.push(value.to_owned());
    }
}

impl Config {
    pub fn load(root: &Path) -> Result<Self, ConfigError> {
        let path = root.join(".stop-ai-slop.yaml");
        #[cfg(any(unix, windows))]
        let text = match slop_core::stable_file::read_optional(&path)
            .map_err(|e| ConfigError::invalid(format!("{}: {e}", display_config_path(&path))))?
        {
            Some(input) => String::from_utf8(input.bytes).map_err(|e| {
                ConfigError::invalid(format!("{}: {e}", display_config_path(&path)))
            })?,
            None => return Ok(Self::default()),
        };
        #[cfg(not(any(unix, windows)))]
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(e) => {
                return Err(ConfigError::invalid(format!(
                    "{}: {e}",
                    display_config_path(&path)
                )))
            }
        };
        if text.contains('\0') {
            return Err(ConfigError::invalid(format!(
                "{}: config contains NUL",
                display_config_path(&path)
            )));
        }
        Self::parse(root, &text)
    }

    pub(crate) fn parse(root: &Path, text: &str) -> Result<Self, ConfigError> {
        let path = root.join(".stop-ai-slop.yaml");
        let legacy = has_legacy_config_version(text);
        // Node parseConfigText strips a leading BOM before splitting lines.
        let text = text.strip_prefix('\u{feff}').unwrap_or(text);
        let mut config = Self::default();
        let mut section = "";
        let mut entry_indent = 0;
        let mut sub = "";
        let mut layer_indent = 0;
        let mut layer_sub = "";
        let mut layer_entry = false;
        let mut import_reports_line = None;
        for (index, raw_crlf) in text.split('\n').enumerate() {
            let raw = raw_crlf.strip_suffix('\r').unwrap_or(raw_crlf);
            let line = js_trim(raw);
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let line_no = index + 1;
            let err = |message: &str| {
                ConfigError::invalid(format!(
                    "{}:{}: {message}",
                    display_config_path(&path),
                    line_no
                ))
            };
            let indented = raw.chars().next().is_some_and(js_whitespace);
            if simple_list_key(section) {
                if let Some(rest) = line.strip_prefix('-') {
                    let item = normalized(unquote(rest.trim()));
                    if !item.is_empty() {
                        push_simple_list(&mut config, section, item);
                    }
                    continue;
                }
                if indented {
                    malformed_config(&path, line_no, legacy)?;
                    continue;
                }
                section = "";
            }
            if raw_list_key(section) {
                if let Some(rest) = line.strip_prefix('-') {
                    let item = unquote(rest.trim());
                    if !item.is_empty() {
                        push_raw_list(&mut config, section, item);
                    }
                    continue;
                }
                if indented {
                    malformed_config(&path, line_no, legacy)?;
                    continue;
                }
                section = "";
            }
            if (section == "archLayers" || section == "archForbiddenCapabilities")
                && (line.starts_with('-') || indented)
            {
                let cap = section == "archForbiddenCapabilities";
                let indent = raw
                    .chars()
                    .take_while(|ch| js_whitespace(*ch))
                    .map(char::len_utf16)
                    .sum::<usize>();
                let mut body = line;
                let mut new_item = false;
                if let Some(rest) = body.strip_prefix('-') {
                    if !layer_entry || indent <= layer_indent {
                        if cap {
                            config.arch_forbidden_capabilities.push(CapabilityRule {
                                name: String::new(),
                                patterns: Vec::new(),
                                forbid: Vec::new(),
                            });
                        } else {
                            config.arch_layers.push(Layer {
                                name: String::new(),
                                patterns: Vec::new(),
                                allow: Vec::new(),
                            });
                        }
                        layer_entry = true;
                        layer_indent = indent;
                        layer_sub = "";
                        body = rest.trim();
                        new_item = true;
                    } else {
                        let item = unquote(rest.trim());
                        if !item.is_empty() {
                            if cap {
                                let entry = config.arch_forbidden_capabilities.last_mut().unwrap();
                                match layer_sub {
                                    "match" => entry.patterns.push(item.into()),
                                    "forbid" => entry.forbid.push(item.into()),
                                    _ => (),
                                }
                            } else {
                                let entry = config.arch_layers.last_mut().unwrap();
                                match layer_sub {
                                    "match" => entry.patterns.push(item.into()),
                                    "allow" => entry.allow.push(item.into()),
                                    _ => (),
                                }
                            }
                        }
                        continue;
                    }
                }
                if layer_entry && (new_item || indent > layer_indent) {
                    if let Some((key, value)) = body.split_once(':') {
                        let key = key.trim();
                        let val = unquote(value.trim());
                        if key == "name" {
                            if cap {
                                config.arch_forbidden_capabilities.last_mut().unwrap().name =
                                    val.into();
                            } else {
                                config.arch_layers.last_mut().unwrap().name = val.into();
                            }
                            layer_sub = "";
                        } else if key == "match"
                            || (cap && key == "forbid")
                            || (!cap && key == "allow")
                        {
                            layer_sub = match key {
                                "match" => "match",
                                "allow" => "allow",
                                _ => "forbid",
                            };
                            if !val.is_empty() {
                                let list = inline_list(value);
                                if cap {
                                    let entry =
                                        config.arch_forbidden_capabilities.last_mut().unwrap();
                                    if key == "match" {
                                        entry.patterns.extend(list)
                                    } else {
                                        entry.forbid.extend(list)
                                    }
                                } else {
                                    let entry = config.arch_layers.last_mut().unwrap();
                                    if key == "match" {
                                        entry.patterns.extend(list)
                                    } else {
                                        entry.allow.extend(list)
                                    }
                                }
                            }
                        }
                    }
                }
                continue;
            }
            if (section == "rules" || section == "harnessRules") && indented {
                let Some((key, val)) = line.split_once(':') else {
                    malformed_config(&path, line_no, legacy)?;
                    continue;
                };
                let id = key.trim();
                let is_harness = section == "harnessRules";
                let value = severity(id, val, is_harness).map_err(|e| err(&e))?;
                if is_harness {
                    config.harness_rules.insert(id.to_owned(), value);
                } else {
                    config.rules.insert(id.to_owned(), value);
                }
                continue;
            }
            if section == "overrides" && (line.starts_with('-') || indented) {
                let indent = raw
                    .chars()
                    .take_while(|ch| js_whitespace(*ch))
                    .map(char::len_utf16)
                    .sum::<usize>();
                let mut body = line;
                if let Some(rest) = body.strip_prefix('-') {
                    if config.overrides.is_empty() || indent <= entry_indent {
                        config.overrides.push(Override::default());
                        entry_indent = indent;
                        sub = "";
                        body = rest.trim();
                    } else {
                        let entry = config.overrides.last_mut().unwrap();
                        if sub == "paths" {
                            let value = normalized(unquote(rest));
                            if !value.is_empty() {
                                entry.paths.push(value);
                            }
                        }
                        continue;
                    }
                }
                if let Some(entry) = config.overrides.last_mut() {
                    if let Some((key, val)) = body.split_once(':') {
                        let key = key.trim();
                        match key {
                            "paths" => {
                                sub = "paths";
                                let value = normalized(unquote(val));
                                if !value.is_empty() {
                                    entry.paths.push(value);
                                }
                            }
                            "rules" => sub = "rules",
                            _ => {
                                entry.rules.insert(
                                    key.to_owned(),
                                    severity(key, val, false).map_err(|e| err(&e))?,
                                );
                            }
                        }
                    }
                }
                continue;
            }
            if indented {
                malformed_config(&path, line_no, legacy)?;
                section = "";
                continue;
            }
            let Some((key, raw_value)) = raw.split_once(':') else {
                malformed_config(&path, line_no, legacy)?;
                section = "";
                continue;
            };
            let key = key.trim();
            let raw_value = js_trim(raw_value);
            let value = unquote(raw_value);
            section = "";
            match key {
                "configVersion" => {
                    if !valid_config_version_raw(raw_value) {
                        malformed_config(&path, line_no, legacy)?;
                    }
                }
                "maxCommentLength" => {
                    config.max_length = Some(
                        value
                            .parse::<usize>()
                            .ok()
                            .filter(|n| *n > 0)
                            .ok_or_else(|| err("maxCommentLength must be a positive integer"))?,
                    );
                }
                "archAllowCycles" => {
                    section = key;
                    for item in list_values(raw_value, &path, line_no, legacy)? {
                        push_raw_list(&mut config, key, &item);
                    }
                }
                "archLayers" | "archForbiddenCapabilities" => {
                    if !value.is_empty() && value != "[]" {
                        malformed_config(&path, line_no, legacy)?;
                        continue;
                    }
                    section = key;
                    layer_entry = false;
                    layer_sub = "";
                }
                "contextTokenWarn" | "contextTokenError" => {
                    let n = value
                        .parse::<usize>()
                        .ok()
                        .filter(|n| *n > 0)
                        .ok_or_else(|| err(&format!("{key} must be a positive integer")))?;
                    if key == "contextTokenWarn" {
                        config.context_token_warn = Some(n);
                    } else {
                        config.context_token_error = Some(n);
                    }
                }
                "archMaxFileLines" | "archMaxDirEntries" | "archMaxFunctionLines" => {
                    let n = value
                        .parse::<usize>()
                        .ok()
                        .filter(|n| *n > 0)
                        .ok_or_else(|| err("architecture limit must be a positive integer"))?;
                    if key == "archMaxFileLines" {
                        config.arch_max_file_lines = Some(n)
                    } else if key == "archMaxDirEntries" {
                        config.arch_max_dir_entries = Some(n)
                    } else {
                        config.arch_max_function_lines = Some(n)
                    }
                }
                "cloneMinLines" => {
                    config.clone_min_lines = Some(
                        value
                            .parse::<usize>()
                            .ok()
                            .filter(|n| *n >= 4)
                            .ok_or_else(|| err("cloneMinLines must be an integer >= 4"))?,
                    );
                }
                "scanGenerated" => {
                    config.scan_generated = match value {
                        "true" => true,
                        "false" => false,
                        _ => return Err(err("scanGenerated must be true or false")),
                    }
                }
                "experimentalRules" => {
                    // experimental rules are JS-only until promotion (D3), so the value has no Rust-side consumer yet
                    config.experimental_rules = Some(match value {
                        "true" => true,
                        "false" => false,
                        _ => return Err(err("experimentalRules must be true or false")),
                    });
                }
                "suppressionModel" => {
                    config.suppression_model = match value {
                        "legacy" => SuppressionModel::Legacy,
                        "strict" => SuppressionModel::Strict,
                        _ => {
                            return Err(ConfigError::invalid(format!(
                                "slop-gate: {}:{}: suppressionModel must be legacy or strict, got \"{value}\"",
                                display_config_path(&path),
                                line_no
                            )));
                        }
                    };
                }
                "ticketPattern" => {
                    if value.is_empty() {
                        return Err(err("ticketPattern must not be empty"));
                    }
                    assert_safe_regex_source(value)
                        .map_err(|e| err(&format!("invalid ticketPattern: {e}")))?;
                    config.ticket_pattern = Some(
                        regress::Regex::new(value)
                            .map_err(|e| err(&format!("invalid ticketPattern: {e}")))?,
                    );
                }
                "excludePaths" | "generatedPaths" | "importReports" | "metaArtifactPaths" => {
                    section = key;
                    if key == "importReports" && import_reports_line.is_none() {
                        import_reports_line = Some(line_no);
                    }
                    for item in list_values(raw_value, &path, line_no, legacy)? {
                        let item = normalized(&item);
                        if !item.is_empty() {
                            push_simple_list(&mut config, key, item);
                        }
                    }
                }
                "proseProtectTerms" | "uiAllowTokens" => {
                    section = key;
                    for item in list_values(raw_value, &path, line_no, legacy)? {
                        push_raw_list(&mut config, key, &item);
                    }
                }
                "proseRhythm" => {
                    if value != "true" && value != "false" {
                        return Err(err("proseRhythm must be true or false"));
                    }
                    if value == "true" && !cfg!(feature = "node-deflate") {
                        return Err(err(
                            "proseRhythm requires prose-rhythm deflate support: this binary was built without the node-deflate feature; rebuild with --features node-deflate or set proseRhythm: false",
                        ));
                    }
                    config.prose_rhythm = value == "true";
                }
                "rules" | "harnessRules" => {
                    if !value.is_empty() && value != "{}" {
                        malformed_config(&path, line_no, legacy)?;
                        continue;
                    }
                    section = key;
                }
                "overrides" => {
                    if !value.is_empty() && value != "[]" {
                        malformed_config(&path, line_no, legacy)?;
                        continue;
                    }
                    section = "overrides";
                    sub = "";
                }
                _ => {
                    // Node rejects a core rule id at top level; it is a mistake, not a new key.
                    if find_core_rule(key).is_some() {
                        return Err(ConfigError::invalid(format!(
                            "slop-gate: {}:{}: \"{key}\" is a rule id; severity overrides belong inside the rules: section with two-space indentation",
                            display_config_path(&path),
                            line_no
                        )));
                    }
                    if key.starts_with("x-") {
                        continue;
                    }
                    if legacy {
                        slop_core::warn::emit_warning(
                            "config-key-unknown",
                            &format!(
                                "slop-gate: {}:{}: unknown config key \"{key}\" ignored (configVersion: 2)",
                                display_config_path(&path),
                                line_no
                            ),
                            Some(key.to_owned()),
                        );
                    } else {
                        let hint = config_key_hint(key)
                            .map_or_else(String::new, |h| format!("; did you mean \"{h}\"?"));
                        return Err(ConfigError::unknown_key(format!(
                            "slop-gate: {}:{}: unknown config key \"{key}\"{hint}",
                            display_config_path(&path),
                            line_no
                        )));
                    }
                }
            }
        }
        if !config.import_reports.is_empty() {
            let line_no = import_reports_line.unwrap_or(1);
            return Err(ConfigError::invalid(format!(
                "slop-gate: {}:{}: importReports is recognized but unsupported by this native binary; remove it or use the Node scanner",
                display_config_path(&path),
                line_no
            )));
        }
        Ok(config)
    }

    pub(crate) fn rule_configured_active(&self, id: &str, experimental: bool) -> bool {
        let explicit = self.rules.get(id).or_else(|| self.harness_rules.get(id));
        let positive_override = self
            .overrides
            .iter()
            .any(|entry| matches!(entry.rules.get(id), Some(Some(_))));
        if let Some(severity) = explicit {
            return severity.is_some() || positive_override;
        }
        if experimental && self.experimental_rules == Some(false) {
            return positive_override;
        }
        true
    }

    pub fn excluded(&self, rel: &str) -> bool {
        self.exclude_paths.iter().any(|p| {
            rel == p
                || rel
                    .strip_prefix(p)
                    .is_some_and(|rest| rest.starts_with('/'))
        })
    }

    pub fn apply(&self, findings: Vec<Finding>) -> Vec<Finding> {
        findings
            .into_iter()
            .filter_map(|mut finding| {
                let mut configured = self
                    .rules
                    .get(&finding.rule)
                    .or_else(|| self.harness_rules.get(&finding.rule));
                for entry in &self.overrides {
                    if entry
                        .paths
                        .iter()
                        .any(|pattern| path_matches(&finding.rel, pattern))
                    {
                        if let Some(severity) = entry.rules.get(&finding.rule) {
                            configured = Some(severity);
                        }
                    }
                }
                match configured {
                    Some(None) => None,
                    Some(Some(severity)) => {
                        finding.severity = *severity;
                        Some(finding)
                    }
                    None => Some(finding),
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Mirrors the ticketPattern corpus in tests/config/patterns.mjs.
    #[test]
    fn ticket_pattern_guard_accepts_benign() {
        for pattern in [
            "\\bKRY-\\d+\\b",
            "ABC-[0-9]+",
            "(?:ABC)-[0-9]+",
            "[A-Z]+-[0-9]+",
            "a.*b",
            "x(y|z)?w",
        ] {
            assert_safe_regex_source(pattern).unwrap_or_else(|e| panic!("{pattern}: {e}"));
            let text = format!("ticketPattern: '{pattern}'\nrules:\n  vend/ticket-ref: error\n");
            Config::parse(Path::new("/"), &text).unwrap_or_else(|e| panic!("{pattern}: {e}"));
        }
    }

    #[test]
    fn ticket_pattern_guard_rejects_catastrophic() {
        let mut bad: Vec<String> = [
            "(a+)+$",
            "(a|a)*",
            "(a|aa)+b",
            ".*.*x",
            ".*a.*b.*c",
            "(\\d+)*x",
            "(a(b*)c)*",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect();
        bad.push("y".repeat(513));
        for pattern in &bad {
            assert!(
                assert_safe_regex_source(pattern).is_err(),
                "accepted {pattern:?}"
            );
            let text = format!("ticketPattern: '{pattern}'\nrules:\n  vend/ticket-ref: error\n");
            assert!(
                Config::parse(Path::new("/"), &text).is_err(),
                "config accepted {pattern:?}"
            );
        }
        assert!(assert_safe_regex_source("(unclosed").is_err());
    }

    #[test]
    fn modern_unknown_top_level_keys_fail_with_hint() {
        let error = Config::parse(Path::new("/"), "maxCommentLengt: 5\ncloneMinLines: 6\n")
            .err()
            .unwrap();
        assert_eq!(error.kind, ConfigErrorKind::UnknownKey);
        let message = error.to_string();
        assert!(
            message.contains("unknown config key \"maxCommentLengt\""),
            "{message}"
        );
        assert!(
            message.contains("did you mean \"maxCommentLength\"?"),
            "{message}"
        );
        assert!(Config::parse(Path::new("/"), "unknownOption: true\n").is_err());
        assert!(Config::parse(Path::new("/"), "x-local: true\nmaxCommentLength: 5\n").is_ok());
    }

    #[test]
    fn legacy_unknown_top_level_keys_warn_and_ignore() {
        let text = "configVersion: 2\nunknownOption: true\nfutureSection:\n  nested: value\n- stray\nmaxCommentLength: 5\n";
        let config = Config::parse(Path::new("/"), text).unwrap();
        assert_eq!(config.max_length, Some(5));
        let error = Config::parse(Path::new("/"), "configVersion: 3\n")
            .err()
            .unwrap();
        assert_eq!(error.kind, ConfigErrorKind::Invalid);
        assert!(error.to_string().contains("malformed config line"));
    }

    #[test]
    fn config_key_hint_uses_node_distance_threshold() {
        assert_eq!(config_key_hint("maxCommentLengt"), Some("maxCommentLength"));
        assert_eq!(config_key_hint("maxCommentLeng"), Some("maxCommentLength"));
        assert_eq!(config_key_hint("maxCommentLen"), None);
        assert_eq!(config_key_hint("completelyDifferent"), None);
    }

    #[test]
    fn suppression_model_and_import_reports_are_recognized() {
        let strict = Config::parse(Path::new("/"), "suppressionModel: strict\n").unwrap();
        assert_eq!(strict.suppression_model, SuppressionModel::Strict);
        let legacy = Config::parse(Path::new("/"), "suppressionModel: legacy\n").unwrap();
        assert_eq!(legacy.suppression_model, SuppressionModel::Legacy);
        assert!(Config::parse(Path::new("/"), "suppressionModel: loose\n").is_err());
        Config::parse(Path::new("/"), "importReports: []\n").unwrap();
        let error = Config::parse(Path::new("/"), "importReports:\n  - reports/checkov.json\n")
            .err()
            .unwrap();
        assert!(error
            .to_string()
            .contains("importReports is recognized but unsupported"));
    }

    #[test]
    fn rule_id_at_top_level_still_fails() {
        for key in ["multi-line-comment", "vend/ticket-ref"] {
            let text = format!("{key}: off\n");
            assert!(Config::parse(Path::new("/"), &text).is_err(), "{key}");
        }
        // Harness rule ids are unknown top-level keys in modern configs and legacy warnings in v2.
        assert!(Config::parse(Path::new("/"), "integrity/empty-catch: off\n").is_err());
        Config::parse(
            Path::new("/"),
            "configVersion: 2\nintegrity/empty-catch: off\n",
        )
        .unwrap();
    }

    #[test]
    fn experimental_harness_rules_are_accepted_but_inert() {
        let config = Config::parse(
            Path::new("/"),
            "harnessRules:\n  test/tautology: error\n  test/focused-test: off\n",
        )
        .unwrap();
        assert_eq!(
            config.harness_rules.get("test/tautology"),
            Some(&Some(Severity::Error))
        );
        assert_eq!(config.harness_rules.get("test/focused-test"), Some(&None));
    }

    #[test]
    fn typo_harness_rule_ids_still_error() {
        let error = Config::parse(Path::new("/"), "harnessRules:\n  test/tautlogy: error\n")
            .err()
            .unwrap();
        assert!(
            error.to_string().contains("unknown rule \"test/tautlogy\""),
            "{error}"
        );
        assert!(Config::parse(Path::new("/"), "rules:\n  test/tautlogy: error\n").is_err());
    }
}
