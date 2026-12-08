//! Supported native scan configuration. Unported sections fail closed.

use slop_arch::{advanced::CapabilityRule, analysis::Layer};
use slop_core::{
    baseline::{js_trim, js_whitespace},
    find_core_rule, Finding, Severity,
};
use slop_format::is_harness_rule;
use std::{collections::HashMap, path::Path};
#[cfg(not(any(unix, windows)))]
use std::{fs, io};

#[derive(Default)]
struct Override {
    paths: Vec<String>,
    rules: HashMap<String, Option<Severity>>,
}

#[derive(Default)]
pub struct Config {
    pub max_length: Option<usize>,
    pub arch_max_file_lines: Option<usize>,
    pub arch_max_dir_entries: Option<usize>,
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
    pub ticket_pattern: Option<regress::Regex>,
    rules: HashMap<String, Option<Severity>>,
    harness_rules: HashMap<String, Option<Severity>>,
    overrides: Vec<Override>,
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
    if !(if harness {
        is_harness_rule(id)
    } else {
        find_core_rule(id).is_some()
    }) {
        return Err(format!("unknown rule: {id}"));
    }
    match unquote(value) {
        "off" => Ok(None),
        "warning" => Ok(Some(Severity::Warning)),
        "error" => Ok(Some(Severity::Error)),
        _ => Err("invalid rule severity".into()),
    }
}

fn path_matches(rel: &str, pattern: &str) -> bool {
    let rel = normalized(rel);
    let pattern = normalized(pattern);
    if rel.is_empty() || pattern.is_empty() {
        return false;
    }
    if !pattern.contains('*') {
        return rel == pattern
            || rel
                .strip_prefix(&pattern)
                .is_some_and(|tail| tail.starts_with('/'));
    }
    let p: Vec<u16> = pattern.encode_utf16().collect();
    let text: Vec<u16> = rel.encode_utf16().collect();
    let mut prev = vec![false; text.len() + 1];
    prev[0] = true;
    let mut i = 0;
    while i < p.len() {
        let mut next = vec![false; text.len() + 1];
        if p[i] == b'*' as u16 {
            let recursive = p.get(i + 1) == Some(&(b'*' as u16));
            if recursive {
                i += 1;
            }
            next[0] = prev[0];
            for j in 1..=text.len() {
                let matches = if recursive {
                    !matches!(text[j - 1], 10 | 13 | 0x2028 | 0x2029)
                } else {
                    text[j - 1] != b'/' as u16
                };
                next[j] = prev[j] || (matches && next[j - 1]);
            }
        } else {
            for j in 1..=text.len() {
                next[j] = prev[j - 1] && p[i] == text[j - 1];
            }
        }
        prev = next;
        i += 1;
    }
    prev[text.len()]
}

impl Config {
    pub fn load(root: &Path) -> Result<Self, String> {
        let path = root.join(".stop-ai-slop.yaml");
        #[cfg(any(unix, windows))]
        let text = match slop_core::stable_file::read_optional(&path)
            .map_err(|e| format!("{}: {e}", path.display()))?
        {
            Some(input) => {
                String::from_utf8(input.bytes).map_err(|e| format!("{}: {e}", path.display()))?
            }
            None => return Ok(Self::default()),
        };
        #[cfg(not(any(unix, windows)))]
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(e) => return Err(format!("{}: {e}", path.display())),
        };
        if text.contains('\0') {
            return Err(format!("{}: config contains NUL", path.display()));
        }
        Self::parse(root, &text)
    }

    pub(crate) fn parse(root: &Path, text: &str) -> Result<Self, String> {
        let path = root.join(".stop-ai-slop.yaml");
        // Node parseConfigText strips a leading BOM before splitting lines.
        let text = text.strip_prefix('\u{feff}').unwrap_or(text);
        let mut config = Self::default();
        let mut section = "";
        let mut entry_indent = 0;
        let mut sub = "";
        let mut layer_indent = 0;
        let mut layer_sub = "";
        let mut layer_entry = false;
        for (index, raw) in text.split('\n').enumerate() {
            let line = js_trim(raw);
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let err = |message: &str| format!("{}:{}: {message}", path.display(), index + 1);
            if section == "archAllowCycles" && line.starts_with('-') {
                let value = unquote(line[1..].trim());
                if !value.is_empty() {
                    let cycle = cycle_members(value);
                    if cycle.len() >= 2 {
                        config.arch_allow_cycles.push(cycle);
                    }
                }
                continue;
            }
            if (section == "archLayers" || section == "archForbiddenCapabilities")
                && (line.starts_with('-') || raw.starts_with(js_whitespace))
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
            if (section == "proseProtectTerms" || section == "uiAllowTokens")
                && line.starts_with('-')
            {
                let value = unquote(line[1..].trim());
                if !value.is_empty() {
                    if section == "proseProtectTerms" {
                        config.prose_protect_terms.push(value.to_owned());
                    } else {
                        config.ui_allow_tokens.push(value.to_owned());
                    }
                }
                continue;
            }
            if (section == "excludePaths" || section == "generatedPaths") && line.starts_with('-') {
                let value = normalized(unquote(line[1..].trim()));
                if !value.is_empty() {
                    if section == "excludePaths" {
                        config.exclude_paths.push(value);
                    } else {
                        config.generated_paths.push(value);
                    }
                }
                continue;
            }
            if (section == "rules" || section == "harnessRules") && raw.starts_with(js_whitespace) {
                if let Some((key, val)) = line.split_once(':') {
                    let id = key.trim();
                    let is_harness = section == "harnessRules";
                    let value = severity(id, val, is_harness).map_err(|e| err(&e))?;
                    if is_harness {
                        config.harness_rules.insert(id.to_owned(), value);
                    } else {
                        config.rules.insert(id.to_owned(), value);
                    }
                }
                continue;
            }
            if section == "overrides" && (line.starts_with('-') || raw.starts_with(js_whitespace)) {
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
            if raw.starts_with(js_whitespace) {
                return Err(err("unsupported configuration structure; use the Node CLI"));
            }
            let Some((key, value)) = raw.split_once(':') else {
                section = "";
                continue;
            };
            let key = key.trim();
            let value = unquote(value);
            section = "";
            match key {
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
                    if !value.is_empty() {
                        let members = cycle_members(value);
                        if members.len() >= 2 {
                            config.arch_allow_cycles.push(members);
                        }
                    }
                }
                "archLayers" | "archForbiddenCapabilities" => {
                    section = key;
                    layer_entry = false;
                    layer_sub = "";
                }
                "archMaxFileLines" | "archMaxDirEntries" => {
                    let n = value
                        .parse::<usize>()
                        .ok()
                        .filter(|n| *n > 0)
                        .ok_or_else(|| err("architecture limit must be a positive integer"))?;
                    if key == "archMaxFileLines" {
                        config.arch_max_file_lines = Some(n)
                    } else {
                        config.arch_max_dir_entries = Some(n)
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
                "ticketPattern" => {
                    if value.is_empty() {
                        return Err(err("ticketPattern must not be empty"));
                    }
                    config.ticket_pattern = Some(
                        regress::Regex::new(value)
                            .map_err(|e| err(&format!("invalid ticketPattern: {e}")))?,
                    );
                }
                "excludePaths" | "generatedPaths" => {
                    section = key;
                    if !value.is_empty() {
                        let value = normalized(value);
                        if key == "excludePaths" {
                            config.exclude_paths.push(value);
                        } else {
                            config.generated_paths.push(value);
                        }
                    }
                }
                "proseProtectTerms" | "uiAllowTokens" => {
                    section = key;
                    if !value.is_empty() {
                        if key == "proseProtectTerms" {
                            config.prose_protect_terms.push(value.to_owned());
                        } else {
                            config.ui_allow_tokens.push(value.to_owned());
                        }
                    }
                }
                "proseRhythm" => {
                    if value != "true" && value != "false" {
                        return Err(err("proseRhythm must be true or false"));
                    }
                    if value == "true" && !cfg!(feature = "node-deflate") {
                        return Err(err(
                            "proseRhythm is unsupported by this native build; use the Node CLI",
                        ));
                    }
                    config.prose_rhythm = value == "true";
                }
                "rules" | "harnessRules" => section = key,
                "overrides" => {
                    section = "overrides";
                    sub = "";
                }
                _ => {
                    return Err(err(&format!(
                        "unsupported native config key {key}; use the Node CLI"
                    )))
                }
            }
        }
        Ok(config)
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
