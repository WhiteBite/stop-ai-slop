//! Conservative native comment fixer; unsupported findings are left visible.
use crate::{
    baseline_edit::safe_root, collect_with_policy, config::Config, relative, safe_write, Options,
};
use slop_core::{
    baseline::{js_trim, js_whitespace, Baseline},
    diskio::is_scannable,
    generated::{is_generated_file, load_gitattributes, GeneratedOptions},
    marker_scan::{detect_selected_with_model, MarkerOptions},
    profiles::{inline_marker_at, is_comment_line, profile_for, Profile},
    suppression::strip_marker,
    unicode::strip_bad_invisibles,
    Finding,
};
use slop_format::{fails_gate, findings_to_text, Language};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Component, Path, PathBuf},
};

struct Plan {
    path: PathBuf,
    original: safe_write::Snapshot,
    replacement: Vec<u8>,
    ops: usize,
}

struct FixPlan {
    removed: BTreeSet<usize>,
    replaced: BTreeMap<usize, String>,
}

pub(crate) fn no_symlinks(root: &Path, path: &Path) -> Result<(), String> {
    let rel = path
        .strip_prefix(root)
        .map_err(|_| "fix path must stay inside the scan root")?;
    let mut current = root.to_path_buf();
    for component in rel.components() {
        if !matches!(component, Component::Normal(_)) {
            return Err("invalid fix path".into());
        }
        current.push(component);
        let meta = fs::symlink_metadata(&current).map_err(|e| e.to_string())?;
        if meta.file_type().is_symlink() {
            return Err(format!("symlink in fix path: {}", current.display()));
        }
    }
    Ok(())
}

fn word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn directive_hit(line: &str, next_only: bool) -> bool {
    const NEEDLE: &str = "stop-ai-slop-ignore-";
    let mut offset = 0;
    while let Some(found) = line[offset..].find(NEEDLE) {
        let pos = offset + found + NEEDLE.len();
        let rest = &line[pos..];
        for kind in ["next-line", "line", "file"] {
            if next_only && kind != "next-line" {
                continue;
            }
            if let Some(after) = rest.strip_prefix(kind) {
                if after.chars().next().is_none_or(|c| !word_char(c)) {
                    return true;
                }
            }
        }
        offset = pos;
    }
    false
}

fn suppress_any(line: &str) -> bool {
    directive_hit(line, false)
}

fn suppress_next(line: &str) -> bool {
    directive_hit(line, true)
}

fn block_opener(text: &str) -> bool {
    [
        "/*", "<!--", "<#", "(*", "###", "{{!-", "{{/*", "--[[", "{-", "#[", "=#",
    ]
    .iter()
    .any(|open| text.starts_with(open))
}

fn ws_len(text: &str) -> usize {
    text.chars()
        .take_while(|c| js_whitespace(*c))
        .map(char::len_utf8)
        .sum()
}

/// Byte length of `word` when `text` opens with it under JS `/i` folding.
fn word_prefix_len(text: &str, word: &str) -> Option<usize> {
    let mut len = 0;
    let mut chars = text.chars();
    for expected in word.chars() {
        let actual = chars.next()?;
        if actual.to_lowercase().to_string() != expected.to_lowercase().to_string() {
            return None;
        }
        len += actual.len_utf8();
    }
    Some(len)
}

const STEP_SEPARATORS: &[char] = &[':', '.', '、', ')', '\u{2013}', '\u{2014}', '-'];

/// Byte length of the Node STEP_PREFIX_FIX match, if the text opens with one.
fn step_prefix_len(text: &str) -> Option<usize> {
    fn tail(text: &str) -> usize {
        let first = ws_len(text);
        let rest = &text[first..];
        let sep = rest
            .chars()
            .next()
            .filter(|c| STEP_SEPARATORS.contains(c))
            .map_or(0, char::len_utf8);
        first + sep + ws_len(&rest[sep..])
    }
    for word in ["step", "шаг", "schritt", "étape", "paso"] {
        let Some(word_len) = word_prefix_len(text, word) else {
            continue;
        };
        let after_word = &text[word_len..];
        let spaces = ws_len(after_word);
        if spaces == 0 {
            continue;
        }
        let digits_text = &after_word[spaces..];
        let digits = digits_text.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 {
            continue;
        }
        return Some(word_len + spaces + digits + tail(&digits_text[digits..]));
    }
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    if digits > 0 && text.as_bytes().get(digits) == Some(&b'.') {
        return Some(digits + 1 + tail(&text[digits + 1..]));
    }
    None
}

fn byte_run(bytes: &[u8], byte: u8) -> usize {
    bytes.iter().take_while(|c| **c == byte).count()
}

/// Byte length of the Node COMMENT_LEAD_FIX marker plus surrounding whitespace.
fn comment_lead_len(raw: &str) -> Option<usize> {
    let first = ws_len(raw);
    let body = &raw[first..];
    let b = body.as_bytes();
    let marker = if byte_run(b, b'/') >= 2 {
        byte_run(b, b'/')
    } else if byte_run(b, b'#') >= 1 {
        byte_run(b, b'#')
    } else if byte_run(b, b'-') >= 2 {
        byte_run(b, b'-')
    } else if byte_run(b, b';') >= 1 {
        byte_run(b, b';')
    } else if byte_run(b, b'%') >= 1 {
        byte_run(b, b'%')
    } else if byte_run(b, b':') >= 2 {
        byte_run(b, b':')
    } else if byte_run(b, b'.') >= 2 {
        byte_run(b, b'.')
    } else if b.first() == Some(&b'!') {
        1
    } else if b.starts_with(b"(*") {
        1 + byte_run(&b[1..], b'*')
    } else if b.starts_with(b"<!-") && byte_run(&b[3..], b'-') >= 1 {
        3 + byte_run(&b[3..], b'-')
    } else if b.starts_with(b"{{!") {
        if b.get(3) == Some(&b'-') {
            if b.get(4) == Some(&b'-') {
                5
            } else {
                4
            }
        } else {
            3
        }
    } else {
        return None;
    };
    Some(first + marker + ws_len(&body[marker..]))
}

/// Node `stripCommentMarker` via the shared slop-core implementation.
fn strip_comment_marker(line: &str) -> &str {
    strip_marker(line)
}

/// Node `planFixes`: maps detector findings to line removals and rewrites.
fn plan_fixes(lines: &[String], profile: &Profile, findings: &[Finding]) -> FixPlan {
    let mut plan = FixPlan {
        removed: BTreeSet::new(),
        replaced: BTreeMap::new(),
    };
    for finding in findings {
        let line_no = finding.line_no.max(1);
        let raw = lines.get(line_no - 1).map(String::as_str).unwrap_or("");
        if suppress_any(raw) {
            continue;
        }
        match finding.rule.as_str() {
            "multi-line-comment" | "vend/file-summary-header" => {
                for k in 0..finding.lines.len() {
                    let ln = line_no + k;
                    let target = lines.get(ln - 1).map(String::as_str).unwrap_or("");
                    if !suppress_any(target) {
                        plan.removed.insert(ln);
                    }
                }
            }
            "changelog-marker"
            | "vend/section-divider"
            | "vend/cross-file-ref"
            | "vend/obvious-comment" => {
                if block_opener(js_trim(raw)) {
                    continue;
                }
                if is_comment_line(raw, profile) {
                    plan.removed.insert(line_no);
                } else if let Some(marker) = inline_marker_at(raw, profile) {
                    plan.replaced.insert(
                        line_no,
                        raw[..marker.byte_offset]
                            .trim_end_matches(js_whitespace)
                            .to_owned(),
                    );
                } else {
                    plan.removed.insert(line_no);
                }
            }
            "vend/step-numbered" => {
                if is_comment_line(raw, profile) {
                    let stripped = strip_comment_marker(raw);
                    if let Some(len) = step_prefix_len(stripped) {
                        let rest = js_trim(&stripped[len..]);
                        if rest.is_empty() {
                            plan.removed.insert(line_no);
                        } else if let Some(lead) = comment_lead_len(raw) {
                            plan.replaced
                                .insert(line_no, format!("{}{rest}", &raw[..lead]));
                        }
                    }
                } else if let Some(inline) = inline_marker_at(raw, profile) {
                    let trimmed_comment = js_trim(&raw[inline.byte_offset..]);
                    let stripped = strip_comment_marker(trimmed_comment);
                    if let Some(len) = step_prefix_len(stripped) {
                        let rest = js_trim(&stripped[len..]);
                        let lead = raw[..inline.byte_offset].trim_end_matches(js_whitespace);
                        if rest.is_empty() {
                            plan.replaced.insert(line_no, lead.to_owned());
                        } else {
                            let marker = match trimmed_comment.find(stripped) {
                                Some(index) => trimmed_comment[..index]
                                    .trim_end_matches(js_whitespace)
                                    .to_owned(),
                                None => {
                                    let mut head = trimmed_comment.to_owned();
                                    if let Some(c) = head.chars().next_back() {
                                        head.truncate(head.len() - c.len_utf8());
                                    }
                                    head.trim_end_matches(js_whitespace).to_owned()
                                }
                            };
                            plan.replaced
                                .insert(line_no, format!("{lead} {marker} {rest}"));
                        }
                    }
                }
            }
            "vend/zero-width-chars" | "vend/bidi-controls" => {
                let comment_start = if is_comment_line(raw, profile) {
                    Some(0)
                } else {
                    Some(
                        inline_marker_at(raw, profile)
                            .map(|marker| marker.utf16_offset)
                            .unwrap_or_else(|| raw.encode_utf16().count()),
                    )
                };
                let cleaned = strip_bad_invisibles(raw, line_no - 1, comment_start);
                if cleaned != raw {
                    plan.replaced.insert(line_no, cleaned);
                }
            }
            _ => {}
        }
    }
    // a next-line directive whose target is being deleted would dangle
    let keys: Vec<usize> = plan.removed.iter().copied().collect();
    for k in keys {
        if k >= 2
            && !plan.removed.contains(&(k - 1))
            && suppress_next(lines.get(k - 2).map(String::as_str).unwrap_or(""))
        {
            plan.removed.insert(k - 1);
        }
    }
    plan
}

fn apply_plan(lines: &[String], plan: &FixPlan) -> Vec<String> {
    lines
        .iter()
        .enumerate()
        .filter_map(|(i, line)| {
            let line_no = i + 1;
            if plan.removed.contains(&line_no) {
                None
            } else {
                Some(
                    plan.replaced
                        .get(&line_no)
                        .cloned()
                        .unwrap_or_else(|| line.clone()),
                )
            }
        })
        .collect()
}

fn merge_prose_plan(plan: &mut FixPlan, lines: &[String], findings: &[Finding]) {
    let prose = crate::prose_autofix::plan_prose_fixes(lines, findings);
    for line in prose.removed {
        plan.removed.insert(line);
    }
    for (line, text) in prose.replaced {
        if !plan.removed.contains(&line) {
            plan.replaced.insert(line, text);
        }
    }
    let removed: Vec<_> = plan.removed.iter().copied().collect();
    for line in removed {
        plan.replaced.remove(&line);
    }
}

const FIX_DIFF_CONTEXT: usize = 2;

/// Node `renderFixDiff`: unified-diff preview with two lines of context.
fn render_fix_diff(rel: &str, lines: &[String], plan: &FixPlan) -> String {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Kind {
        Keep,
        Del,
        Rep,
    }
    let mut kinds = Vec::with_capacity(lines.len());
    for (i, line) in lines.iter().enumerate() {
        let line_no = i + 1;
        if plan.removed.contains(&line_no) {
            kinds.push(Kind::Del);
        } else if plan.replaced.get(&line_no).is_some_and(|new| new != line) {
            kinds.push(Kind::Rep);
        } else {
            kinds.push(Kind::Keep);
        }
    }
    let changed: Vec<usize> = kinds
        .iter()
        .enumerate()
        .filter(|(_, kind)| **kind != Kind::Keep)
        .map(|(i, _)| i)
        .collect();
    if changed.is_empty() {
        return String::new();
    }
    let mut groups: Vec<(usize, usize)> = Vec::new();
    let (mut first, mut prev) = (changed[0], changed[0]);
    for &c in &changed[1..] {
        if c - prev <= FIX_DIFF_CONTEXT * 2 + 1 {
            prev = c;
        } else {
            groups.push((first, prev));
            first = c;
            prev = c;
        }
    }
    groups.push((first, prev));
    let safe_rel = slop_format::sanitize_repo_path(rel);
    let mut out = vec![format!("--- a/{safe_rel}"), format!("+++ b/{safe_rel}")];
    for (first, last) in groups {
        let start = first.saturating_sub(FIX_DIFF_CONTEXT);
        let end = (last + FIX_DIFF_CONTEXT).min(lines.len() - 1);
        let mut old_count = 0usize;
        let mut new_count = 0usize;
        let mut body = Vec::new();
        for i in start..=end {
            let line = &lines[i];
            match kinds[i] {
                Kind::Keep => {
                    body.push(format!(
                        " {}",
                        slop_format::sanitize_diff_preview_line(line)
                    ));
                    old_count += 1;
                    new_count += 1;
                }
                Kind::Del => {
                    body.push(format!(
                        "-{}",
                        slop_format::sanitize_diff_preview_line(line)
                    ));
                    old_count += 1;
                }
                Kind::Rep => {
                    body.push(format!(
                        "-{}",
                        slop_format::sanitize_diff_preview_line(line)
                    ));
                    body.push(format!(
                        "+{}",
                        slop_format::sanitize_diff_preview_line(&plan.replaced[&(i + 1)])
                    ));
                    old_count += 1;
                    new_count += 1;
                }
            }
        }
        let mut new_start = 1usize;
        for kind in &kinds[..start] {
            if *kind != Kind::Del {
                new_start += 1;
            }
        }
        out.push(format!(
            "@@ -{},{} +{},{} @@",
            start + 1,
            old_count,
            new_start,
            new_count
        ));
        out.extend(body);
    }
    out.join("\n")
}

fn detect(
    rel: &str,
    text: &str,
    profile: &Profile,
    config: &Config,
    generated: &GeneratedOptions<'_>,
) -> Result<Vec<Finding>, String> {
    let normalized = text.replace("\r\n", "\n");
    let lines: Vec<_> = normalized.split('\n').collect();
    let mut findings = detect_selected_with_model(
        rel,
        &lines,
        profile,
        &MarkerOptions {
            max_length: config.max_length,
            ticket_pattern: config.ticket_pattern.as_ref(),
            ..Default::default()
        },
        config.suppression_model,
    );
    let generated_file = is_generated_file(rel, text, generated)?;
    if generated_file {
        findings.retain(|f| slop_core::is_security_rule(&f.rule));
    } else if slop_prose::is_prose_file(rel) {
        findings.extend(slop_prose::check_prose_text(
            rel,
            text,
            &slop_prose::Options {
                protect_terms: &config.prose_protect_terms,
                ..Default::default()
            },
        ));
    }
    Ok(config.apply(findings))
}

fn execute(options: &Options) -> Result<u8, String> {
    let root = safe_root()?;
    let config = Config::load(&root)?;
    let files = collect_with_policy(&root, &options.paths, true, None)?;
    let attributes = load_gitattributes(&root).map_err(|e| e.to_string())?;
    let generated = GeneratedOptions {
        git_attributes: &attributes,
        root: Some(&root),
        generated_paths: &config.generated_paths,
        scan_generated: config.scan_generated,
        ..Default::default()
    };
    let mut plans = Vec::new();
    let mut previews = Vec::new();
    let mut remaining = Vec::new();
    let mut total_bytes = 0usize;
    for path in files {
        let rel = relative(&root, &path);
        if config.excluded(&rel) {
            continue;
        }
        no_symlinks(&root, &path)?;
        let original = safe_write::snapshot(&path)?.ok_or("source file disappeared")?;
        total_bytes = total_bytes
            .checked_add(original.bytes.len())
            .ok_or("fix size overflow")?;
        if total_bytes > 256 * 1024 * 1024 {
            return Err("fix scope exceeds 256 MiB".into());
        }
        let text = std::str::from_utf8(&original.bytes)
            .map_err(|_| format!("{rel}: fixing non-UTF-8 files is unsupported"))?;
        if !is_scannable(text) {
            return Err(format!("{rel}: fixing binary files is unsupported"));
        }
        let normalized = text.replace("\r\n", "\n");
        let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
        if normalized.contains('\r')
            || eol == "\r\n" && normalized.matches('\n').count() != text.matches("\r\n").count()
        {
            return Err(format!("{rel}: mixed or unsupported line endings"));
        }
        let lines: Vec<String> = normalized.split('\n').map(str::to_owned).collect();
        let profile = profile_for(&rel).ok_or("unsupported file profile")?;
        let findings = detect(&rel, text, profile, &config, &generated)?;
        let mut plan = plan_fixes(&lines, profile, &findings);
        merge_prose_plan(&mut plan, &lines, &findings);
        let ops = plan.removed.len()
            + plan
                .replaced
                .iter()
                .filter(|entry| {
                    let (line_no, value) = *entry;
                    lines.get(*line_no - 1).is_none_or(|line| line != value)
                })
                .count();
        if ops == 0 {
            remaining.extend(findings);
            continue;
        }
        if !options.dry_run && original.permissions.readonly() {
            return Err(format!("{rel}: target is read-only"));
        }
        let new_lines = apply_plan(&lines, &plan);
        let new_text = new_lines.join(eol);
        if new_text.len() > 4 * 1024 * 1024 {
            return Err(format!("{rel}: updated file exceeds 4 MiB"));
        }
        remaining.extend(detect(&rel, &new_text, profile, &config, &generated)?);
        if options.dry_run {
            previews.push(render_fix_diff(&rel, &lines, &plan));
        }
        plans.push(Plan {
            path,
            original,
            replacement: new_text.into_bytes(),
            ops,
        });
    }
    let changes: usize = plans.iter().map(|plan| plan.ops).sum();
    if options.dry_run {
        // Node reports remaining findings unmasked: the baseline is only read on apply.
        if !previews.is_empty() {
            println!("{}", slop_format::UNTRUSTED_DIFF_NOTE);
        }
        for preview in &previews {
            println!("{preview}");
        }
        let manual = remaining.len();
        match options.language {
            Language::En => println!(
                "slop-gate: --fix dry-run: planned {changes} fix(es) in {} file(s); not auto-fixable: {manual}",
                plans.len()
            ),
            Language::Ru => println!(
                "slop-gate: --fix dry-run: запланировано {changes} правок в {} файлах; не чинится автоматически: {manual}",
                plans.len()
            ),
        }
        return Ok(0);
    }
    let baseline = Baseline::load(&root).map_err(|e| e.to_string())?;
    let remaining = baseline.mask(remaining);
    let count = plans.len();
    for plan in plans {
        no_symlinks(&root, &plan.path)?;
        safe_write::replace(&plan.path, &plan.replacement, Some(plan.original))?;
    }
    println!(
        "{}",
        findings_to_text(&remaining, options.strict, options.language)
    );
    match options.language {
        Language::En => {
            println!("slop-gate: --fix applied: {changes} fix(es) in {count} file(s)")
        }
        Language::Ru => {
            println!("slop-gate: --fix применён: {changes} правок в {count} файлах")
        }
    }
    Ok(u8::from(fails_gate(&remaining, options.strict)))
}

pub fn run(options: &Options) -> u8 {
    match execute(options) {
        Ok(code) => code,
        Err(error) => {
            eprintln!("slop-gate: {error}");
            2
        }
    }
}

// Node FIXABLE_RULES (skill/scripts/src/rules.mjs).
const FIXABLE_RULES: &[&str] = &[
    "multi-line-comment",
    "changelog-marker",
    "vend/section-divider",
    "vend/file-summary-header",
    "vend/step-numbered",
    "vend/cross-file-ref",
    "vend/obvious-comment",
    "vend/zero-width-chars",
    "vend/bidi-controls",
];

pub(crate) struct Suggestion {
    file: String,
    line: usize,
    rule: String,
    kind: &'static str,
    from: String,
    to: Option<String>,
}

fn json_quote(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

// Node safeFixField: repo-controlled lines in an agent-consumed channel — strip controls, then iterative redaction.
fn safe_fix_field(value: &str) -> String {
    slop_format::neutralize_untrusted_text(&slop_format::strip_control_chars(value))
}

impl Suggestion {
    fn json(&self) -> String {
        let to = match &self.to {
            Some(to) => json_quote(to),
            None => "null".to_owned(),
        };
        format!(
            "{{\"file\":{},\"line\":{},\"rule\":{},\"kind\":{},\"from\":{},\"to\":{}}}",
            json_quote(&self.file),
            self.line,
            json_quote(&self.rule),
            json_quote(self.kind),
            json_quote(&self.from),
            to
        )
    }
}

/// Node fixSuggestions: line-level edit hints for fixable findings, in file/line order.
pub(crate) fn fix_suggestions(root: &Path, findings: &[Finding]) -> String {
    let mut order: Vec<&str> = Vec::new();
    let mut by_rel: BTreeMap<&str, Vec<&Finding>> = BTreeMap::new();
    for f in findings {
        if !FIXABLE_RULES.contains(&f.rule.as_str())
            && f.rule != "prose/chat-artifact"
            && f.rule != "prose/ai-rhetoric"
            && f.rule != "prose/ai-fingerprint"
        {
            continue;
        }
        if !by_rel.contains_key(f.rel.as_str()) {
            order.push(&f.rel);
        }
        by_rel.entry(&f.rel).or_default().push(f);
    }
    let mut out: Vec<Suggestion> = Vec::new();
    for rel in order {
        let file_findings = &by_rel[rel];
        let path = root.join(rel);
        let text = match slop_core::diskio::read_scannable(&path) {
            Ok(Some(text)) => text,
            _ => continue,
        };
        let normalized = text.replace("\r\n", "\n");
        let lines: Vec<String> = normalized.split('\n').map(str::to_owned).collect();
        let profile = profile_for(rel)
            .or_else(|| slop_core::profiles::by_name("legacy"))
            .expect("legacy profile is always present");
        let owned_findings: Vec<Finding> = file_findings.iter().map(|f| (*f).clone()).collect();
        let mut plan = plan_fixes(&lines, profile, &owned_findings);
        merge_prose_plan(&mut plan, &lines, &owned_findings);
        for f in file_findings {
            if f.line_no < 1 || f.line_no > lines.len() {
                continue;
            }
            if f.rule == "multi-line-comment" || f.rule == "vend/file-summary-header" {
                let mut run = Vec::new();
                for k in 0..f.lines.len() {
                    let ln = f.line_no + k;
                    if ln > lines.len() || !plan.removed.contains(&ln) {
                        run.clear();
                        break;
                    }
                    run.push(lines[ln - 1].clone());
                }
                if !run.is_empty() {
                    out.push(Suggestion {
                        file: slop_format::sanitize_repo_path(rel),
                        line: f.line_no,
                        rule: f.rule.clone(),
                        kind: "delete-run",
                        from: safe_fix_field(&run.join("\n")),
                        to: None,
                    });
                }
            } else if plan.removed.contains(&f.line_no) {
                out.push(Suggestion {
                    file: slop_format::sanitize_repo_path(rel),
                    line: f.line_no,
                    rule: f.rule.clone(),
                    kind: "delete-line",
                    from: safe_fix_field(&lines[f.line_no - 1]),
                    to: None,
                });
            } else if let Some(replacement) = plan.replaced.get(&f.line_no) {
                if *replacement != lines[f.line_no - 1] {
                    out.push(Suggestion {
                        file: slop_format::sanitize_repo_path(rel),
                        line: f.line_no,
                        rule: f.rule.clone(),
                        kind: "replace-line",
                        from: safe_fix_field(&lines[f.line_no - 1]),
                        to: Some(safe_fix_field(replacement)),
                    });
                }
            }
        }
    }
    out.sort_by(|a, b| {
        slop_core::cmp_js_strings(&a.file, &b.file).then_with(|| a.line.cmp(&b.line))
    });
    let body = out
        .iter()
        .map(Suggestion::json)
        .collect::<Vec<_>>()
        .join(",");
    format!("[{body}]")
}

/// Node printFixSuggestions: one `fix-suggestions: <json>` line, stdout for text format.
pub(crate) fn print_fix_suggestions(root: &Path, findings: &[Finding], format: &str) {
    let line = format!("fix-suggestions: {}", fix_suggestions(root, findings));
    if format == "text" {
        println!("{line}");
    } else {
        eprintln!("{line}");
    }
}
