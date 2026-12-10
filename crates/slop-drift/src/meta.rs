//! Meta-artifact prose lint: commit messages, PR templates, changelog entries — not arbitrary markdown.
use regress::Regex;
use slop_core::{
    diskio::read_scannable,
    generated::{is_generated_file, GeneratedOptions},
    pathmatch::path_matches,
    Finding, Severity,
};
use std::{
    collections::{BTreeSet, HashSet},
    fs,
    path::{Component, Path, PathBuf},
};

use super::context::{is_allowed_line, parse_allow_tokens};

macro_rules! pattern {
    ($name:ident, $source:literal $(, $flags:literal)?) => {
        fn $name() -> &'static Regex {
            static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
            RE.get_or_init(|| Regex::with_flags($source, concat!($($flags)?)).unwrap())
        }
    };
}

pattern!(
    commit_file_re,
    r"(?:^|/)(?:\.gitmessage|commit[._-]?template|\.git-commit-(?:template|message))(?:\.[a-z0-9]+)*$",
    "i"
);
pattern!(
    pr_template_base_re,
    r"(?:^|/)pull_request_template\.(?:md|markdown)$",
    "i"
);
pattern!(
    pr_template_dir_re,
    r"(?:^|/)\.github/(?:PULL_REQUEST_TEMPLATE|pull_request_template)/(?:[^/]+\.(?:md|markdown))$",
    "i"
);
pattern!(
    gitlab_mr_re,
    r"(?:^|/)\.gitlab/merge_request_templates/[^/]+\.(?:md|markdown)$",
    "i"
);
pattern!(
    changelog_base_re,
    r"^(?:changelog|history|releases)(?:[._ -][^/]*)?\.(?:md|markdown|txt)$",
    "i"
);
pattern!(ignore_file_re, r"stop-ai-slop-ignore-file", "i");
pattern!(code_span_re, r"`[^`]*`");
pattern!(url_re, r"https?://\S+");
pattern!(html_comment_re, r"<!--[\s\S]*?-->");
pattern!(guillemet_re, r"«[^»]{1,120}»");
pattern!(dquote_re, r#""[^"\n]{1,120}""#);
pattern!(bracket_re, r"\[[^\]\n]{0,120}\]");
pattern!(fence_re, r"^(`{3,}|~{3,})");
pattern!(word_re, r"[\p{L}\p{N}]+", "u");
pattern!(
    commit_opener_re,
    r"^\s*(?:[-*+•]\s*)?(?:this\s+(?:commit|change|pr|pull\s+request)\s+(?:now\s+)?(?:adds?|added|implements?|implemented|introduces?|introduced|fixes?|fixed|updates?|updated|refactors?|refactored|improves?|improved|includes?|included|removes?|removed|changes?|changed|delivers?|overhauls?|reworks?|ships?|bumps?|drops?)|this\s+(?:commit|change|pr)\s*[:—-]|этот\s+коммит\s+(?:добавляет|исправляет|вводит|обновляет|рефакторит|меняет)|данный\s+коммит\s+(?:добавляет|исправляет|вводит|обновляет))(?![\p{L}\p{N}])",
    "iu"
);
pattern!(
    generic_adj_re,
    r"(?<![\p{L}\p{N}])(?:various|misc(?:ellaneous)?|assorted|sundry)\s+(?:improvements?|enhancements?|bug\s+fixes|fixes|updates?|changes?|tweaks?|polish|adjustments?)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])bug\s+fixes\s+and\s+(?:enhancements?|improvements?)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:различн[\p{L}\p{N}]*|мелк[\p{L}\p{N}]*|разны[\p{L}\p{N}]*|прочи[\p{L}\p{N}]*|иные)\s+(?:улучшени[\p{L}\p{N}]*|исправлени[\p{L}\p{N}]*|изменени[\p{L}\p{N}]*|доработк[\p{L}\p{N}]*|фиксы)(?![\p{L}\p{N}])",
    "iu"
);
pattern!(
    generic_short_re,
    r"(?<![\p{L}\p{N}])(?:fixes|improvements?|updates?)\s+and\s+(?:enhancements?|improvements?|misc\w+\s+\w+)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:исправлени[\p{L}\p{N}]*|улучшени[\p{L}\p{N}]*|доработк[\p{L}\p{N}]*)\s+и\s+(?:улучшени[\p{L}\p{N}]*|доработк[\p{L}\p{N}]*|исправлени[\p{L}\p{N}]*)(?![\p{L}\p{N}])",
    "iu"
);
pattern!(
    empty_entry_re,
    r"^\s*(?:[-*+•]\s*)?(?:\[\s*\]\s*)?(?:n/?a|tbd|todo:?|none|no\s+changes|placeholder|lorem\s+ipsum|[-–—]+)\s*$",
    "i"
);
pattern!(
    placeholder_re,
    r"\[(?:describe|add|insert|write|explain|list|summary|todo|tbd|your|the|brief|details?|changes?|steps?|checklist)[^\]\n]{0,100}\]|^\s*(?:[-*+•]\s*)?(?:tbd|todo(?::\s*fill[^\n]*)?|fill\s+in|placeholder)\s*$",
    "i"
);
pattern!(
    ai_terms_re,
    r"\b(?:seamless(?:ly)?|robust|comprehensive|leverage[sd]?|leveraging|delve[sd]?|delving|furthermore|moreover|pivotal|tapestry|testament|meticulous(?:ly)?|boasts?|bolstered|vibrant|showcasing|fostering|intricate(?:ly)?|interplay|enduring|garner\w*|game-?changer|cutting-?edge|streamline[sd]?|elevate[sd]?|empower\w*|effortless(?:ly)?|it'?s worth noting|in today'?s fast-paced)\b",
    "gi"
);
pattern!(emoji_bullet_prefix_re, r"^\s*(?:[-*+•]\s*)?");

const AI_SIG_MIN_HITS: usize = 3;
const AI_SIG_MIN_LINES: usize = 2;
const AI_SIG_SINGLE_LINE_HITS: usize = 5;
const PLACEHOLDER_WORDS_MAX: usize = 12;
const MAX_SELECTED_FILES: usize = 10_000;
const MAX_WALK_ENTRIES: usize = 100_000;
const MAX_WALK_DEPTH: usize = 64;
const MAX_SCAN_BYTES: usize = 256 * 1024 * 1024;

const CLI_SKIPPED: &[&str] = &[
    "node_modules",
    "dist",
    "venv",
    ".venv",
    "build",
    ".next",
    ".dart_tool",
    "site-packages",
    "target",
    "out",
    ".gradle",
    "Pods",
    "__pycache__",
    ".idea",
    ".codegraph",
    "coverage",
    ".git",
];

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

// JS `.trim().slice(0, 60)` on a UTF-16 string.
fn trim_slice60(text: &str) -> String {
    let trimmed = text.trim();
    let units: Vec<u16> = trimmed.encode_utf16().collect();
    String::from_utf16_lossy(&units[..units.len().min(60)])
}

fn meta_artifact_kind(rel: &str) -> Option<&'static str> {
    let r = rel.replace('\\', "/");
    let base = r.rsplit('/').next().unwrap_or("");
    if test(commit_file_re(), &r, false) {
        return Some("commit");
    }
    if test(pr_template_base_re(), &r, false)
        || test(pr_template_dir_re(), &r, false)
        || test(gitlab_mr_re(), &r, false)
    {
        return Some("pr");
    }
    if test(changelog_base_re(), base, false) {
        return Some("changelog");
    }
    None
}

fn is_meta_artifact_path(rel: &str, extra_patterns: &[String]) -> bool {
    if meta_artifact_kind(rel).is_some() {
        return true;
    }
    extra_patterns
        .iter()
        .any(|p| !p.is_empty() && path_matches(rel, p))
}

fn mask_meta_line(line: &str) -> String {
    let mut out = replace_all(code_span_re(), line, " ");
    out = replace_all(url_re(), &out, " ");
    out = replace_all(html_comment_re(), &out, " ");
    out = replace_all(guillemet_re(), &out, " ");
    out = replace_all(dquote_re(), &out, " ");
    replace_all(bracket_re(), &out, " ")
}

fn word_count_of(masked: &str) -> usize {
    matches(word_re(), masked, true).len()
}

fn is_emoji_char(c: char) -> bool {
    matches!(
        c as u32,
        0x2600..=0x27BF
            | 0x1F300..=0x1F5FF
            | 0x1F600..=0x1F64F
            | 0x1F680..=0x1F6C5
            | 0x1F900..=0x1F9FF
    )
}

fn parse_meta_allows(lines: &[String]) -> HashSet<String> {
    let mut file_allows: HashSet<String> = HashSet::new();
    for line in lines.iter().take(10) {
        if test(ignore_file_re(), line, false) {
            if let Some(toks) = parse_allow_tokens(line) {
                file_allows.extend(toks);
            }
        }
    }
    file_allows
}

pub fn check_meta_artifact_text(rel: &str, text: &str, extra_kind: Option<&str>) -> Vec<Finding> {
    let kind = meta_artifact_kind(rel)
        .or(extra_kind)
        .unwrap_or("changelog");
    let lines: Vec<String> = text
        .replace("\r\n", "\n")
        .split('\n')
        .map(str::to_string)
        .collect();
    let file_allows = parse_meta_allows(&lines);
    let allow = |line_idx: usize, rule: &str| is_allowed_line(&lines, line_idx, rule, &file_allows);

    let mut findings: Vec<Finding> = Vec::new();
    macro_rules! push {
        ($rule:expr, $line_idx:expr, $reason:expr) => {{
            let line_idx: usize = $line_idx;
            if !allow(line_idx, $rule) {
                findings.push(
                    Finding::new(
                        rel,
                        $rule,
                        Severity::Advisory,
                        line_idx + 1,
                        vec![lines[line_idx.min(lines.len() - 1)].clone()],
                    )
                    .with_reason($reason),
                );
            }
        }};
    }

    let mut in_frontmatter = lines.first().is_some_and(|l| l.trim() == "---");
    let mut in_fence = false;
    let mut fence_char = ' ';
    let mut ai_hits = 0usize;
    let mut ai_hit_lines = 0usize;
    let mut first_ai_line: isize = -1;

    for (i, raw) in lines.iter().enumerate() {
        let trimmed = raw.trim();
        // markdownBodyStep: frontmatter and fences are not body.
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
        if kind == "commit" && trimmed.starts_with('#') {
            continue;
        }
        let masked = mask_meta_line(raw);

        if let Some(m) = matches(commit_opener_re(), &masked, true)
            .into_iter()
            .next()
        {
            push!(
                "meta/commit-opener",
                i,
                format!(
                    "agent-style opener: {}",
                    trim_slice60(&utf16_slice(&masked, m.start, m.end))
                )
            );
        }

        if let Some(m) = matches(generic_adj_re(), &masked, true).into_iter().next() {
            push!(
                "meta/generic-entry",
                i,
                format!(
                    "generic filler entry: {}",
                    trim_slice60(&utf16_slice(&masked, m.start, m.end))
                )
            );
        } else if word_count_of(&masked) <= PLACEHOLDER_WORDS_MAX
            && test(generic_short_re(), &masked, true)
        {
            let m = matches(generic_short_re(), &masked, true)
                .into_iter()
                .next()
                .unwrap();
            push!(
                "meta/generic-entry",
                i,
                format!(
                    "generic filler entry: {}",
                    trim_slice60(&utf16_slice(&masked, m.start, m.end))
                )
            );
        } else if kind == "changelog" && test(empty_entry_re(), trimmed, false) {
            push!(
                "meta/generic-entry",
                i,
                "empty changelog entry (N/A, TBD, bare bullet)"
            );
        }

        if (kind == "commit" || kind == "pr") && test(placeholder_re(), trimmed, false) {
            let m = matches(placeholder_re(), trimmed, false)
                .into_iter()
                .next()
                .unwrap();
            push!(
                "meta/template-placeholder",
                i,
                format!(
                    "unfilled template placeholder: {}",
                    trim_slice60(&utf16_slice(trimmed, m.start, m.end))
                )
            );
        }

        if kind == "commit" {
            let prefix_len = matches(emoji_bullet_prefix_re(), raw, false)
                .into_iter()
                .next()
                .map(|m| m.end)
                .unwrap_or(0);
            let units: Vec<u16> = raw.encode_utf16().collect();
            let rest = String::from_utf16_lossy(&units[prefix_len.min(units.len())..]);
            if let Some(first) = rest.trim_start().chars().next() {
                if is_emoji_char(first) {
                    push!(
                        "meta/emoji-bullet",
                        i,
                        format!("emoji bullet marker: {first}")
                    );
                }
            }
        }

        let line_hits = matches(ai_terms_re(), &masked, false).len();
        if line_hits > 0 {
            ai_hits += line_hits;
            ai_hit_lines += 1;
            if first_ai_line == -1 {
                first_ai_line = i as isize;
            }
        }
    }

    if (ai_hits >= AI_SIG_MIN_HITS && ai_hit_lines >= AI_SIG_MIN_LINES)
        || ai_hits >= AI_SIG_SINGLE_LINE_HITS
    {
        push!(
            "meta/ai-signature",
            first_ai_line.max(0) as usize,
            format!(
                "{} canonical AI terms across {} lines",
                ai_hits, ai_hit_lines
            )
        );
    }

    findings
}

fn rel_slash(root: &Path, path: &Path) -> String {
    let root_parts: Vec<_> = root.components().collect();
    let path_parts: Vec<_> = path.components().collect();
    let common = root_parts
        .iter()
        .zip(&path_parts)
        .take_while(|(a, b)| a == b)
        .count();
    let mut parts = vec!["..".to_owned(); root_parts.len() - common];
    parts.extend(
        path_parts[common..]
            .iter()
            .map(|part| part.as_os_str().to_string_lossy().into_owned()),
    );
    parts.join("/")
}

fn normalize(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => (),
            Component::ParentDir => {
                result.pop();
            }
            _ => result.push(part.as_os_str()),
        }
    }
    result
}

/// `excluded` mirrors Node `isExcludedPath`; `generated` mirrors `genCtx`.
/// `paths` are root-relative CLI paths, like the Node checkDrift argument.
pub fn check_meta_files(
    root: &Path,
    paths: &[String],
    changed: Option<&HashSet<String>>,
    generated: &GeneratedOptions<'_>,
    excluded: &dyn Fn(&str) -> bool,
    extra_patterns: &[String],
) -> Result<Vec<Finding>, String> {
    let mut selected: BTreeSet<PathBuf> = BTreeSet::new();
    let mut stack: Vec<(PathBuf, usize)> = Vec::new();
    let mut walked = 0usize;
    for path in paths {
        let abs = normalize(&root.join(path));
        let meta = fs::symlink_metadata(&abs).map_err(|e| format!("{path}: {e}"))?;
        if !meta.is_dir() && !meta.is_file() {
            return Err(format!("{path}: not a regular file or directory"));
        }
        if meta.is_dir() {
            stack.push((abs, 0));
        } else {
            let rel = rel_slash(root, &abs);
            if is_meta_artifact_path(&rel, extra_patterns) {
                selected.insert(abs);
                if selected.len() > MAX_SELECTED_FILES {
                    return Err("selection exceeds 10000 files".into());
                }
            }
        }
    }
    while let Some((dir, depth)) = stack.pop() {
        if depth > MAX_WALK_DEPTH {
            return Err("directory traversal exceeds depth 64".into());
        }
        for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            walked += 1;
            if walked > MAX_WALK_ENTRIES {
                return Err("directory traversal exceeds 100000 entries".into());
            }
            let file = entry.path();
            let rel = rel_slash(root, &file);
            if excluded(&rel) {
                continue;
            }
            let is_dir = entry.file_type().map_err(|e| e.to_string())?.is_dir();
            if is_dir {
                if !CLI_SKIPPED.contains(&entry.file_name().to_string_lossy().as_ref()) {
                    stack.push((file, depth + 1));
                }
            } else {
                let rel_norm = rel.replace('\\', "/");
                if is_meta_artifact_path(&rel_norm, extra_patterns) {
                    selected.insert(file);
                    if selected.len() > MAX_SELECTED_FILES {
                        return Err("selection exceeds 10000 files".into());
                    }
                }
            }
        }
    }

    let mut out = Vec::new();
    let mut total_bytes = 0usize;
    for abs in selected {
        let rel = rel_slash(root, &abs).replace('\\', "/");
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
        out.extend(check_meta_artifact_text(&rel, &text, None));
    }
    Ok(out)
}
