//! Experimental write-hook payload parsing and edit deltas. This is not an enforcing hook.
pub mod breaker;
pub use slop_core::strict_json;

pub use slop_format::{format_hook_findings, format_loop_banner};

use serde_json::{json, Value};
use slop_core::{baseline::js_trim, diff::multiset_diff_lines, profiles::is_code_path};
use std::collections::HashMap;

fn property<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}
fn coalesce<'a>(values: &[&'a Value]) -> &'a Value {
    values
        .iter()
        .copied()
        .find(|value| !value.is_null())
        .unwrap_or(&Value::Null)
}
fn js_string(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Bool(v) => v.to_string(),
        Value::Number(v) => v.to_string(),
        Value::Object(_) => "[object Object]".to_owned(),
        Value::Array(v) => v.iter().map(js_string).collect::<Vec<_>>().join(","),
    }
}
fn path(args: &Value) -> &Value {
    coalesce(&[property(args, "file_path"), property(args, "filePath")])
}
fn old(args: &Value) -> &Value {
    coalesce(&[
        property(args, "old_string"),
        property(args, "oldString"),
        property(args, "old_str"),
    ])
}
fn new(args: &Value) -> &Value {
    coalesce(&[
        property(args, "new_string"),
        property(args, "newString"),
        property(args, "new_str"),
    ])
}
fn patch_text(args: &Value) -> Option<&str> {
    ["command", "input", "patch", "text"]
        .iter()
        .find_map(|key| property(args, key).as_str())
}
/// Mirrors shape gating; read-only tool names win over inferred payload shape.
pub fn shape_tool(name: &Value, args: &Value) -> Option<&'static str> {
    let name = js_string(name).to_lowercase();
    match name.as_str() {
        "write" | "write_file" => return Some("write"),
        "edit" | "replace" => return Some("edit"),
        "multiedit" => return Some("multiedit"),
        "apply_patch" => return Some("apply_patch"),
        _ => {}
    }
    if [
        "read", "view", "grep", "search", "glob", "list", "ls", "bash", "shell", "exec", "run",
        "fetch", "web", "think", "todo", "plan",
    ]
    .iter()
    .any(|part| name.contains(part))
    {
        return None;
    }
    if path(args).is_string() && property(args, "content").is_string() {
        return Some("write");
    }
    if path(args).is_string() && old(args).is_string() && new(args).is_string() {
        return Some("edit");
    }
    if path(args).is_string() && property(args, "edits").is_array() {
        return Some("multiedit");
    }
    if patch_text(args).is_some_and(|text| text.contains("*** Begin Patch")) {
        return Some("apply_patch");
    }
    None
}
/// Mirror of normalizeHookEnvelope in pretool.mjs: Copilot camelCase vs Claude snake_case.
pub struct HookEnvelope {
    pub tool_name: Value,
    pub tool_input: Value,
    pub cwd: Option<String>,
    pub copilot_native: bool,
}

pub fn normalize_hook_envelope(data: &Value) -> HookEnvelope {
    let Some(map) = data.as_object() else {
        return HookEnvelope {
            tool_name: Value::Null,
            tool_input: json!({}),
            cwd: None,
            copilot_native: false,
        };
    };
    // A present null tool_name still counts as defined, matching `!== undefined`.
    let copilot_native =
        map.get("toolName").is_some_and(Value::is_string) && !map.contains_key("tool_name");
    let tool_name = if copilot_native {
        map.get("toolName").cloned().unwrap_or(Value::Null)
    } else {
        map.get("tool_name").cloned().unwrap_or(Value::Null)
    };
    let raw = if copilot_native {
        map.get("toolArgs")
    } else {
        map.get("tool_input")
    };
    let mut input = match raw {
        Some(Value::String(text)) => serde_json::from_str::<Value>(text).unwrap_or(Value::Null),
        Some(value) => value.clone(),
        None => Value::Null,
    };
    if input.as_object().is_none() {
        input = json!({});
    }
    let cwd = data
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|cwd| !cwd.is_empty())
        .map(str::to_owned);
    HookEnvelope {
        tool_name,
        tool_input: input,
        cwd,
        copilot_native,
    }
}

fn allowed(file: &str) -> bool {
    is_code_path(file, false) || slop_integrity::is_supply_chain_target(file)
}
fn line_of(text: &str, needle: &str) -> Option<i64> {
    text.find(needle)
        .map(|i| text[..i].bytes().filter(|v| *v == b'\n').count() as i64 + 1)
}
fn line_count(text: &str) -> i64 {
    text.replace("\r\n", "\n").split('\n').count() as i64
}
fn patch_deltas(text: &str) -> Vec<Value> {
    let mut result: Vec<(String, Vec<String>)> = Vec::new();
    let mut indices = HashMap::new();
    let mut current: Option<&str> = None;
    let mut parts = text.split('\n').peekable();
    while let Some(line) = parts.next() {
        let line = if parts.peek().is_some() {
            line.strip_suffix('\r').unwrap_or(line)
        } else {
            line
        };
        if let Some(p) = line
            .strip_prefix("*** Add File: ")
            .or_else(|| line.strip_prefix("*** Update File: "))
            .or_else(|| line.strip_prefix("*** Move to: "))
        {
            current = Some(js_trim(p));
        } else if line.starts_with("*** Delete File: ") {
            current = None;
        } else if line.starts_with("*** ") {
            continue;
        } else if let (Some(file), Some(line)) = (current, line.strip_prefix('+')) {
            let index = *indices.entry(file.to_owned()).or_insert_with(|| {
                result.push((file.to_owned(), Vec::new()));
                result.len() - 1
            });
            result[index].1.push(line.to_owned());
        }
    }
    result
        .into_iter()
        .filter(|(file, added)| !file.is_empty() && !added.is_empty() && allowed(file))
        .map(|(file, added)| json!({"filePath":file,"added":added}))
        .collect()
}
/// Return Node-shaped extraction facts; callers must separately run all security checks.
/// A JSON decoding error is returned to the caller rather than silently authorizing an edit.
pub fn extract<F>(payload: &str, read_disk: F) -> Result<Value, String>
where
    F: Fn(&str) -> Option<String>,
{
    let data = strict_json::parse_object(payload)
        .map_err(|e| format!("unsupported or invalid hook JSON: {e}"))?;
    let envelope = normalize_hook_envelope(&data);
    let args = &envelope.tool_input;
    let Some(shape) = shape_tool(&envelope.tool_name, args) else {
        return Ok(json!({"shape":null,"extracted":null}));
    };
    if shape == "apply_patch" {
        return Ok(
            json!({"shape":shape,"extracted":patch_text(args).map(patch_deltas).unwrap_or_default()}),
        );
    }
    let Some(file) = path(args).as_str().filter(|s| allowed(s)) else {
        return Ok(json!({"shape":shape,"extracted":null}));
    };
    let disk = read_disk(file);
    let result = match shape {
        "write" => property(args, "content").as_str().map(|content| {
            let diff = multiset_diff_lines(disk.as_deref().unwrap_or(""), content);
            json!({"filePath":file,"added":diff.lines,"lineNos":diff.line_numbers})
        }),
        "edit" => old(args)
            .as_str()
            .zip(new(args).as_str())
            .map(|(old_text, new_text)| {
                let diff = multiset_diff_lines(old_text, new_text);
                let numbers = disk
                    .as_deref()
                    .and_then(|data| line_of(data, old_text))
                    .map(|base| {
                        diff.line_numbers
                            .iter()
                            .map(|line| *line as i64 + base - 1)
                            .collect::<Vec<_>>()
                    });
                json!({"filePath":file,"added":diff.lines,"lineNos":numbers})
            }),
        "multiedit" => property(args, "edits").as_array().and_then(|edits| {
            let mut added = Vec::new();
            let mut line_numbers = Vec::new();
            let mut known = disk.is_some();
            let mut shift = 0;
            for edit in edits {
                let old_text =
                    coalesce(&[property(edit, "old_string"), property(edit, "oldString")]).as_str();
                let new_text =
                    coalesce(&[property(edit, "new_string"), property(edit, "newString")]).as_str();
                let (Some(old_text), Some(new_text)) = (old_text, new_text) else {
                    return None;
                };
                let diff = multiset_diff_lines(old_text, new_text);
                added.extend(diff.lines);
                let base = if known {
                    disk.as_deref().and_then(|data| line_of(data, old_text))
                } else {
                    None
                };
                if let Some(base) = base {
                    line_numbers.extend(
                        diff.line_numbers
                            .iter()
                            .map(|n| *n as i64 + base + shift - 1),
                    );
                    shift += line_count(new_text) - line_count(old_text);
                } else {
                    known = false;
                }
            }
            let numbers = (known && line_numbers.len() == added.len()).then_some(line_numbers);
            Some(json!({"filePath":file,"added":added,"lineNos":numbers}))
        }),
        _ => None,
    };
    Ok(json!({"shape":shape,"extracted":result}))
}

/// Default-configuration checks. This component alone must not authorize writes.
pub fn check_added(
    file: &str,
    added: &[String],
    generated: bool,
    integrity: bool,
) -> Vec<slop_core::Finding> {
    check_added_with(
        file,
        added,
        generated,
        integrity,
        &Default::default(),
        |findings| findings,
    )
}

/// Check extracted lines, applying caller-supplied rule overrides before selecting errors.
/// The caller must compute generated status and provide Node-compatible configuration.
/// Persistent breaker state, JSON fallback and installer integration are not implemented.
pub fn check_added_with<F>(
    file: &str,
    added: &[String],
    generated: bool,
    integrity: bool,
    options: &slop_core::marker_scan::MarkerOptions<'_>,
    configure: F,
) -> Vec<slop_core::Finding>
where
    F: FnOnce(Vec<slop_core::Finding>) -> Vec<slop_core::Finding>,
{
    use slop_core::{
        is_security_rule,
        marker_scan::{detect_selected, MarkerOptions},
        profiles::profile_for,
        Severity,
    };
    let lines: Vec<_> = added.iter().map(String::as_str).collect();
    let detected = if is_code_path(file, false) {
        let profile = profile_for(file).expect("code paths have a profile");
        detect_selected(
            file,
            &lines,
            profile,
            &MarkerOptions {
                diff_mode: true,
                max_length: options.max_length,
                ticket_pattern: options.ticket_pattern,
                file_suppressed: options.file_suppressed,
            },
        )
        .into_iter()
        .filter(|f| !generated || is_security_rule(&f.rule))
        .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    let mut result = configure(detected)
        .into_iter()
        .filter(|f| f.severity == Severity::Error)
        .collect::<Vec<_>>();
    let extra = if integrity {
        slop_integrity::file::check_integrity_file(file, &lines, &Default::default())
    } else {
        slop_integrity::check_rules_backdoor(file, &lines, None)
    };
    result.extend(extra.into_iter().filter(|f| f.severity == Severity::Error));
    result
}

/// A single evaluated file. Even a clean group matters: it resets breaker state.
#[derive(Debug)]
pub struct EvaluatedGroup {
    pub file_path: String,
    pub findings: Vec<slop_core::Finding>,
    pub patch: bool,
}

/// Compose payload extraction, generated-file handling, configured checks and
/// line mapping. This is a component, not an enforcing hook: the caller must
/// supply Node-compatible filesystem/config handling and process breaker state.
/// Unsupported line positions return an error and must not authorize a write.
pub fn evaluate_with<R, G, C>(
    payload: &str,
    read_disk: R,
    generated: G,
    integrity: bool,
    options: &slop_core::marker_scan::MarkerOptions<'_>,
    configure: C,
) -> Result<Vec<EvaluatedGroup>, String>
where
    R: Fn(&str) -> Option<String>,
    G: Fn(&str, &[String]) -> bool,
    C: Fn(&str, Vec<slop_core::Finding>) -> Vec<slop_core::Finding>,
{
    let extracted = extract(payload, read_disk)?;
    let patch = extracted["shape"] == "apply_patch";
    let groups: Vec<&Value> = if patch {
        extracted["extracted"]
            .as_array()
            .ok_or("invalid extracted patch")?
            .iter()
            .collect()
    } else if extracted["extracted"].is_null() {
        Vec::new()
    } else {
        vec![&extracted["extracted"]]
    };
    let mut result = Vec::with_capacity(groups.len());
    for group in groups {
        let file = group["filePath"].as_str().ok_or("invalid extracted path")?;
        let lines: Vec<String> = serde_json::from_value(group["added"].clone())
            .map_err(|_| "invalid extracted lines")?;
        let positions = if patch || group["lineNos"].is_null() {
            None
        } else {
            let numbers = group["lineNos"]
                .as_array()
                .ok_or("invalid line positions")?;
            let numbers: Vec<usize> = numbers
                .iter()
                .map(|n| {
                    n.as_u64()
                        .and_then(|n| usize::try_from(n).ok())
                        .ok_or("unsupported line position")
                })
                .collect::<Result<_, _>>()?;
            Some(numbers)
        };
        let mut findings = check_added_with(
            file,
            &lines,
            generated(file, &lines),
            integrity,
            options,
            |v| configure(file, v),
        );
        if let Some(numbers) = positions {
            for finding in &mut findings {
                if let Some(line) = numbers.get(finding.line_no - 1) {
                    finding.line_no = *line;
                }
            }
        }
        result.push(EvaluatedGroup {
            file_path: file.to_owned(),
            findings,
            patch,
        });
    }
    Ok(result)
}
