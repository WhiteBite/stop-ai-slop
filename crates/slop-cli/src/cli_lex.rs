//! Port of the Node CLI lexer and subcommand expansion (cli-spec.mjs); error strings mirror Node byte-for-byte.

use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenKind {
    Command,
    Flag,
    Positional,
}

#[derive(Debug, Clone)]
pub struct Token {
    pub kind: TokenKind,
    /// Flag name for Flag, command word for Command, path for Positional.
    pub text: String,
    pub value: Option<String>,
}

impl Token {
    fn flag(flag: &str, value: Option<String>) -> Self {
        Token {
            kind: TokenKind::Flag,
            text: flag.to_owned(),
            value,
        }
    }
    fn positional(value: String) -> Self {
        Token {
            kind: TokenKind::Positional,
            text: value,
            value: None,
        }
    }
    fn command(value: &str) -> Self {
        Token {
            kind: TokenKind::Command,
            text: value.to_owned(),
            value: None,
        }
    }
}

// Subcommand table: bare words expand to flag forms; actions nest one level.
pub struct SubSpec {
    pub expand: Option<&'static [&'static str]>,
    pub actions: &'static [(&'static str, ActionSpec)],
}

pub struct ActionSpec {
    pub expand: &'static [&'static str],
    pub value_flag: Option<&'static str>,
}

/// The subcommand table, exposed for help rendering; lexer semantics read the same rows.
pub fn subcommand_table() -> &'static [(&'static str, SubSpec)] {
    SUBCOMMANDS
}

const fn action(expand: &'static [&'static str]) -> ActionSpec {
    ActionSpec {
        expand,
        value_flag: None,
    }
}

const SUBCOMMANDS: &[(&str, SubSpec)] = &[
    (
        "fix",
        SubSpec {
            expand: Some(&["--fix"]),
            actions: &[],
        },
    ),
    (
        "baseline",
        SubSpec {
            expand: None,
            actions: &[
                ("write", action(&["--baseline-write"])),
                ("prune", action(&["--baseline-prune"])),
                ("merge", action(&["--baseline-write", "--merge"])),
                ("reset", action(&["--baseline-write", "--reset"])),
            ],
        },
    ),
    (
        "hook",
        SubSpec {
            expand: None,
            actions: &[
                ("pre-tool", action(&["--pre-tool"])),
                ("stdin-path", action(&["--stdin-path"])),
                ("pre-commit", action(&["--staged"])),
                (
                    "commit-msg",
                    ActionSpec {
                        expand: &["--prose", "--commit-msg"],
                        value_flag: Some("--input"),
                    },
                ),
                ("stop-check", action(&["--stop-check"])),
            ],
        },
    ),
    (
        "install",
        SubSpec {
            expand: Some(&["--install"]),
            actions: &[
                ("hooks", action(&["--install-hooks"])),
                ("rules", action(&["--install-rules"])),
            ],
        },
    ),
    (
        "uninstall",
        SubSpec {
            expand: Some(&["--uninstall"]),
            actions: &[
                ("hooks", action(&["--uninstall-hooks"])),
                ("rules", action(&["--uninstall-rules"])),
            ],
        },
    ),
    (
        "bench",
        SubSpec {
            expand: Some(&["--bench"]),
            actions: &[("write", action(&["--bench-write"]))],
        },
    ),
    (
        "detbench",
        SubSpec {
            expand: Some(&["--detbench"]),
            actions: &[],
        },
    ),
    (
        "doctor",
        SubSpec {
            expand: Some(&["--doctor"]),
            actions: &[],
        },
    ),
    (
        "ecosystem",
        SubSpec {
            expand: Some(&["--ecosystem"]),
            actions: &[],
        },
    ),
    (
        "mcp",
        SubSpec {
            expand: Some(&["--mcp"]),
            actions: &[],
        },
    ),
    (
        "explain",
        SubSpec {
            expand: Some(&["--explain"]),
            actions: &[],
        },
    ),
    (
        "audit",
        SubSpec {
            expand: Some(&["--audit"]),
            actions: &[],
        },
    ),
    (
        "mutate",
        SubSpec {
            expand: Some(&["--mutate"]),
            actions: &[],
        },
    ),
    (
        "policy",
        SubSpec {
            expand: Some(&["--policy"]),
            actions: &[],
        },
    ),
    (
        "staged",
        SubSpec {
            expand: Some(&["--staged"]),
            actions: &[],
        },
    ),
    (
        "diff",
        SubSpec {
            expand: Some(&["--diff"]),
            actions: &[],
        },
    ),
    (
        "harness",
        SubSpec {
            expand: Some(&["--harness"]),
            actions: &[],
        },
    ),
    (
        "arch",
        SubSpec {
            expand: Some(&["--arch"]),
            actions: &[],
        },
    ),
    (
        "integrity",
        SubSpec {
            expand: Some(&["--integrity"]),
            actions: &[],
        },
    ),
    (
        "drift",
        SubSpec {
            expand: Some(&["--drift"]),
            actions: &[],
        },
    ),
    (
        "clones",
        SubSpec {
            expand: Some(&["--clones"]),
            actions: &[],
        },
    ),
    (
        "ui",
        SubSpec {
            expand: Some(&["--ui"]),
            actions: &[],
        },
    ),
    (
        "prose",
        SubSpec {
            expand: Some(&["--prose"]),
            actions: &[],
        },
    ),
    (
        "verify",
        SubSpec {
            expand: Some(&["--verify"]),
            actions: &[],
        },
    ),
    (
        "stop-check",
        SubSpec {
            expand: Some(&["--stop-check"]),
            actions: &[],
        },
    ),
    (
        "check-receipt",
        SubSpec {
            expand: Some(&["--check-receipt"]),
            actions: &[],
        },
    ),
    (
        "report-unused-ignores",
        SubSpec {
            expand: Some(&["--report-unused-ignores"]),
            actions: &[],
        },
    ),
    (
        "help",
        SubSpec {
            expand: Some(&["--help"]),
            actions: &[],
        },
    ),
    (
        "version",
        SubSpec {
            expand: Some(&["--version"]),
            actions: &[],
        },
    ),
    (
        "self-test",
        SubSpec {
            expand: Some(&["--self-test"]),
            actions: &[],
        },
    ),
];

fn subcommand(name: &str) -> Option<&'static SubSpec> {
    SUBCOMMANDS.iter().find(|(n, _)| *n == name).map(|(_, s)| s)
}

fn levenshtein(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut prev = row[0];
        row[0] = i;
        for j in 1..=b.len() {
            let cur = row[j];
            row[j] = (row[j] + 1)
                .min(row[j - 1] + 1)
                .min(prev + usize::from(a[i - 1] != b[j - 1]));
            prev = cur;
        }
    }
    row[b.len()]
}

// Node editDistance: plain Levenshtein, plus one transposition correction pass.
fn edit_distance(a: &str, b: &str) -> usize {
    let plain = levenshtein(a, b);
    let chars: Vec<char> = a.chars().collect();
    for i in 0..chars.len().saturating_sub(1) {
        if chars[i] != chars[i + 1] {
            let mut swapped = chars.clone();
            swapped.swap(i, i + 1);
            let candidate: String = swapped.into_iter().collect();
            let d = levenshtein(&candidate, b);
            if d < plain {
                return plain.min(d + 1);
            }
        }
    }
    plain
}

fn closest_subcommand(word: &str) -> Option<&'static str> {
    let mut best: Option<&'static str> = None;
    let mut best_distance = usize::MAX;
    for (name, _) in SUBCOMMANDS {
        let distance = edit_distance(word, name);
        if distance < best_distance {
            best_distance = distance;
            best = Some(name);
        }
    }
    let best = best?;
    let threshold = if best.len() > 5 { 2 } else { 1 };
    (best_distance <= threshold).then_some(best)
}

/// Expand a leading subcommand word into flag form before lexing.
/// A same-named existing file/directory shadows the subcommand and stays a positional path.
pub fn expand_subcommand(argv: &[String], cwd: &Path) -> Result<Vec<String>, String> {
    let Some(first) = argv.first() else {
        return Ok(argv.to_vec());
    };
    if first == "scan" || first.starts_with('-') {
        return Ok(argv.to_vec());
    }
    let spec = subcommand(first);
    let shadowed = cwd.join(first).exists();
    let Some(spec) = spec else {
        if !shadowed {
            if let Some(suggestion) = closest_subcommand(first) {
                return Err(format!(
                    "slop-gate: unknown command '{first}' — did you mean '{suggestion}'?"
                ));
            }
        }
        return Ok(argv.to_vec());
    };
    if shadowed {
        return Ok(argv.to_vec());
    }
    let rest = &argv[1..];
    if !spec.actions.is_empty() {
        if let Some(second) = rest.first().filter(|s| !s.starts_with('-')) {
            let action = spec
                .actions
                .iter()
                .find(|(n, _)| n == second)
                .map(|(_, a)| a);
            let Some(action) = action else {
                let names: Vec<_> = spec.actions.iter().map(|(n, _)| *n).collect();
                let suffix = match spec.expand {
                    Some(expand) => format!("; bare '{first}' maps to {}", expand.join(" ")),
                    None => String::new(),
                };
                return Err(format!(
                    "slop-gate: unknown {first} subaction '{second}' — valid: {}{suffix}",
                    names.join(", ")
                ));
            };
            let tail = &rest[1..];
            let mut out: Vec<String> = action.expand.iter().map(|s| (*s).to_owned()).collect();
            if let Some(value_flag) = action.value_flag {
                if let Some(head) = tail.first().filter(|s| !s.starts_with('-')) {
                    out.push(value_flag.to_owned());
                    out.push(head.clone());
                    out.extend(tail[1..].iter().cloned());
                    return Ok(out);
                }
            }
            out.extend(tail.iter().cloned());
            return Ok(out);
        }
        let Some(expand) = spec.expand else {
            let names: Vec<_> = spec.actions.iter().map(|(n, _)| *n).collect();
            return Err(format!(
                "slop-gate: '{first}' requires a subaction: {}",
                names.join(", ")
            ));
        };
        let mut out: Vec<String> = expand.iter().map(|s| (*s).to_owned()).collect();
        out.extend(rest.iter().cloned());
        return Ok(out);
    }
    let mut out: Vec<String> = spec
        .expand
        .unwrap_or(&[])
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
    out.extend(rest.iter().cloned());
    Ok(out)
}

pub const VALUE_FLAGS: &[&str] = &[
    "--format",
    "--lang",
    "--diff",
    "--explain",
    "--max-file-lines",
    "--max-dir-entries",
    "--max-function-lines",
    "--arch-engine",
    "--layers",
    "--clone-min-lines",
    "--before",
    "--kept",
    "--render",
    "--cdp",
    "--cmd",
    "--verify-timeout-ms",
    "--receipt",
    "--max-age",
    "--test-cmd",
    "--max-mutants",
    "--mutation-timeout-ms",
    "--input",
    "--import",
    "--path-base",
    "--hook-failure",
];

pub const REPEATABLE_VALUE_FLAGS: &[&str] = &["--import"];

pub const BOOL_FLAGS: &[&str] = &[
    "--self-test",
    "--policy",
    "--strict",
    "--annotations",
    "--doctor",
    "--ecosystem",
    "--install",
    "--install-hooks",
    "--install-rules",
    "--uninstall",
    "--uninstall-hooks",
    "--uninstall-rules",
    "--staged",
    "--fix",
    "--fix-suggestions",
    "--dry-run",
    "--baseline-write",
    "--baseline-prune",
    "--allow-local-paths",
    "--reset",
    "--merge",
    "--force",
    "--bench",
    "--bench-write",
    "--detbench",
    "--audit",
    "--stdin-path",
    "--mcp",
    "--pre-tool",
    "--help",
    "--version",
    "--arch",
    "--integrity",
    "--drift",
    "--clones",
    "--harness",
    "--ui",
    "--verify",
    "--check-receipt",
    "--mutate",
    "--prose",
    "--rhythm",
    "--pr-body",
    "--commit-msg",
    "--stop-check",
    "--no-receipt-required",
    "--epistemic",
    "--hotspots",
    "--near-clones",
    "--terse",
    "--report-unused-ignores",
];

pub fn lex_argv(argv: &[String]) -> Result<Vec<Token>, String> {
    let mut tokens = Vec::new();
    let mut values_seen: Vec<&str> = Vec::new();
    let mut end_of_options = false;
    let mut i = 0usize;
    while i < argv.len() {
        let raw = argv[i].as_str();
        if !end_of_options && raw == "--" {
            end_of_options = true;
            i += 1;
            continue;
        }
        if !end_of_options && raw == "scan" {
            if i != 0 {
                return Err(
                    "slop-gate: legacy scan command is only valid as the first argument".into(),
                );
            }
            tokens.push(Token::command("scan"));
            i += 1;
            continue;
        }
        if !end_of_options && raw == "-h" {
            tokens.push(Token::flag("--help", None));
            i += 1;
            continue;
        }
        if !end_of_options && raw == "-V" {
            tokens.push(Token::flag("--version", None));
            i += 1;
            continue;
        }
        if !end_of_options && raw.starts_with("--") {
            let eq = raw.find('=');
            let flag = eq.map_or(raw, |pos| &raw[..pos]);
            if VALUE_FLAGS.contains(&flag) {
                let value = if let Some(pos) = eq {
                    raw[pos + 1..].to_owned()
                } else {
                    let Some(next) = argv.get(i + 1) else {
                        return Err(flag_requires_value(flag));
                    };
                    if next == "--" || next.starts_with("--") {
                        return Err(flag_requires_value(flag));
                    }
                    i += 1;
                    next.clone()
                };
                if !REPEATABLE_VALUE_FLAGS.contains(&flag) {
                    if values_seen.contains(&flag) {
                        return Err(format!("slop-gate: duplicate option {flag}"));
                    }
                    values_seen.push(flag);
                }
                tokens.push(Token::flag(flag, Some(value)));
                i += 1;
                continue;
            }
            if BOOL_FLAGS.contains(&flag) {
                if eq.is_some() {
                    return Err(format!("slop-gate: {flag} does not take a value"));
                }
                tokens.push(Token::flag(flag, None));
                i += 1;
                continue;
            }
            return Err(format!("slop-gate: unknown flag {flag} (help: --help)"));
        }
        let value = if end_of_options && raw.starts_with('-') {
            format!("./{raw}")
        } else {
            raw.to_owned()
        };
        tokens.push(Token::positional(value));
        i += 1;
    }
    Ok(tokens)
}

fn flag_requires_value(flag: &str) -> String {
    let suffix = if flag == "--diff" { " (ref)" } else { "" };
    format!("slop-gate: {flag} requires a value{suffix}")
}

fn is_integer(v: &str) -> bool {
    // Mirrors JS Number.isInteger(Number(v)) for argv token shapes: decimal digits, optional sign.
    if v.is_empty() {
        return false;
    }
    let digits = v.strip_prefix(['+', '-']).unwrap_or(v);
    !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit())
}

fn js_number(v: &str) -> Option<f64> {
    // Close enough to Number() for the validated shapes: plain decimal/float tokens.
    let trimmed = v.trim();
    if trimmed.is_empty() {
        return Some(0.0);
    }
    trimmed.parse::<f64>().ok()
}

pub fn validate_lexed_values(tokens: &[Token]) -> Result<(), String> {
    for token in tokens {
        if token.kind != TokenKind::Flag {
            continue;
        }
        let Some(value) = &token.value else {
            continue;
        };
        let flag = token.text.as_str();
        let error = match flag {
            "--format" if !["text", "json", "sarif", "agent"].contains(&value.as_str()) => {
                Some("slop-gate: --format requires text, json, sarif or agent".to_owned())
            }
            "--lang" if value != "ru" && value != "en" => {
                Some("slop-gate: --lang requires ru or en".to_owned())
            }
            "--path-base" if value != "cwd" && value != "repo" => {
                Some("slop-gate: --path-base requires cwd or repo".to_owned())
            }
            "--hook-failure" if value != "open" && value != "closed" => {
                Some("slop-gate: --hook-failure requires open or closed".to_owned())
            }
            "--max-file-lines" | "--max-dir-entries" | "--max-function-lines"
                if !(is_integer(value) && js_number(value).is_some_and(|n| n > 0.0)) =>
            {
                Some(format!("slop-gate: {flag} requires a positive integer"))
            }
            "--clone-min-lines"
                if !(is_integer(value) && js_number(value).is_some_and(|n| n >= 4.0)) =>
            {
                Some("slop-gate: --clone-min-lines requires an integer >= 4".to_owned())
            }
            "--verify-timeout-ms" | "--mutation-timeout-ms"
                if !(is_integer(value)
                    && js_number(value).is_some_and(|n| (1.0..=1200000.0).contains(&n))) =>
            {
                Some(format!(
                    "slop-gate: {flag} requires an integer between 1 and 1200000"
                ))
            }
            "--max-age" if !js_number(value).is_some_and(|n| n.is_finite() && n > 0.0) => {
                Some("slop-gate: --max-age requires a positive number of seconds".to_owned())
            }
            "--max-mutants"
                if !(is_integer(value)
                    && js_number(value).is_some_and(|n| (1.0..=1000.0).contains(&n))) =>
            {
                Some("slop-gate: --max-mutants requires an integer between 1 and 1000".to_owned())
            }
            _ => None,
        };
        if let Some(error) = error {
            return Err(error);
        }
    }
    Ok(())
}

const OUTPUT_FLAGS: &[&str] = &["--strict", "--annotations", "--terse", "--format"];
const SCOPE_FLAGS: &[&str] = &["--staged", "--diff"];
const ARCH_FLAGS: &[&str] = &[
    "--max-file-lines",
    "--max-dir-entries",
    "--max-function-lines",
    "--arch-engine",
    "--layers",
];
const SCAN_FLAGS: &[&str] = &[
    "--strict",
    "--annotations",
    "--terse",
    "--format",
    "--fix-suggestions",
    "--import",
    "--baseline-write",
    "--dry-run",
    "--force",
    "--merge",
    "--reset",
];
const SCOPABLE_MODES: &[&str] = &[
    "--harness",
    "--arch",
    "--integrity",
    "--drift",
    "--clones",
    "--ui",
    "--prose",
    "--mutate",
];

struct ModeSpec {
    flag: &'static str,
    paths: &'static str,
    flags: Vec<&'static str>,
}

// The Node CLI_MODE_SPECS table; `paths` is "many", "none" or "audit".
fn mode_specs() -> &'static [ModeSpec] {
    static SPECS: std::sync::OnceLock<Vec<ModeSpec>> = std::sync::OnceLock::new();
    SPECS.get_or_init(|| {
        let output: Vec<&'static str> = OUTPUT_FLAGS.to_vec();
        let mut output_scope: Vec<&'static str> = output.clone();
        output_scope.extend(SCOPE_FLAGS);
        let mut layered: Vec<&'static str> = output_scope.clone();
        layered.extend(ARCH_FLAGS);
        layered.extend(["--clone-min-lines", "--hotspots"]);
        let mut clones: Vec<&'static str> = output_scope.clone();
        clones.extend(["--clone-min-lines", "--near-clones"]);
        let mut ui: Vec<&'static str> = output_scope.clone();
        ui.extend(["--before", "--kept", "--render", "--cdp"]);
        let mut mutate: Vec<&'static str> = output_scope.clone();
        mutate.extend(["--test-cmd", "--max-mutants", "--mutation-timeout-ms"]);
        let mut prose: Vec<&'static str> = output_scope.clone();
        prose.extend(["--rhythm", "--pr-body", "--commit-msg", "--input"]);
        let mut check_receipt: Vec<&'static str> = output.clone();
        check_receipt.extend(["--receipt", "--max-age"]);
        let mut stop_check: Vec<&'static str> = output.clone();
        stop_check.extend(["--input", "--receipt", "--max-age", "--no-receipt-required"]);
        let mut baseline_prune: Vec<&'static str> = output.clone();
        baseline_prune.push("--import");
        vec![
            ModeSpec {
                flag: "--install",
                paths: "none",
                flags: vec!["--strict", "--hook-failure", "--allow-local-paths"],
            },
            ModeSpec {
                flag: "--install-hooks",
                paths: "none",
                flags: vec!["--epistemic", "--allow-local-paths"],
            },
            ModeSpec {
                flag: "--install-rules",
                paths: "none",
                flags: vec!["--allow-local-paths"],
            },
            ModeSpec {
                flag: "--uninstall",
                paths: "none",
                flags: vec![],
            },
            ModeSpec {
                flag: "--uninstall-hooks",
                paths: "none",
                flags: vec!["--epistemic"],
            },
            ModeSpec {
                flag: "--uninstall-rules",
                paths: "none",
                flags: vec![],
            },
            ModeSpec {
                flag: "--fix",
                paths: "many",
                flags: vec!["--strict", "--dry-run"],
            },
            ModeSpec {
                flag: "--harness",
                paths: "many",
                flags: layered.clone(),
            },
            ModeSpec {
                flag: "--arch",
                paths: "many",
                flags: layered,
            },
            ModeSpec {
                flag: "--integrity",
                paths: "many",
                flags: output_scope.clone(),
            },
            ModeSpec {
                flag: "--drift",
                paths: "many",
                flags: output_scope.clone(),
            },
            ModeSpec {
                flag: "--clones",
                paths: "many",
                flags: clones,
            },
            ModeSpec {
                flag: "--report-unused-ignores",
                paths: "many",
                flags: output.clone(),
            },
            ModeSpec {
                flag: "--ui",
                paths: "many",
                flags: ui,
            },
            ModeSpec {
                flag: "--verify",
                paths: "none",
                flags: vec!["--format", "--cmd", "--receipt", "--verify-timeout-ms"],
            },
            ModeSpec {
                flag: "--check-receipt",
                paths: "none",
                flags: check_receipt,
            },
            ModeSpec {
                flag: "--mutate",
                paths: "many",
                flags: mutate,
            },
            ModeSpec {
                flag: "--prose",
                paths: "many",
                flags: prose,
            },
            ModeSpec {
                flag: "--stop-check",
                paths: "none",
                flags: stop_check,
            },
            ModeSpec {
                flag: "--policy",
                paths: "none",
                flags: vec![],
            },
            ModeSpec {
                flag: "--doctor",
                paths: "none",
                flags: vec![],
            },
            ModeSpec {
                flag: "--ecosystem",
                paths: "none",
                flags: vec!["--format"],
            },
            ModeSpec {
                flag: "--audit",
                paths: "audit",
                flags: vec![],
            },
            ModeSpec {
                flag: "--baseline-prune",
                paths: "many",
                flags: baseline_prune,
            },
            ModeSpec {
                flag: "--bench-write",
                paths: "none",
                flags: vec![],
            },
            ModeSpec {
                flag: "--bench",
                paths: "none",
                flags: vec![],
            },
            ModeSpec {
                flag: "--detbench",
                paths: "none",
                flags: vec![],
            },
            ModeSpec {
                flag: "--stdin-path",
                paths: "none",
                flags: vec!["--fix-suggestions"],
            },
            ModeSpec {
                flag: "--mcp",
                paths: "none",
                flags: vec![],
            },
            ModeSpec {
                flag: "--pre-tool",
                paths: "none",
                flags: vec![],
            },
            ModeSpec {
                flag: "--explain",
                paths: "none",
                flags: vec![],
            },
        ]
    })
}

fn canonical_order() -> Vec<&'static str> {
    let mut out = vec!["scan"];
    for spec in mode_specs() {
        out.push(spec.flag);
    }
    out.extend(["--staged", "--diff"]);
    out
}

const META_FLAGS: &[&str] = &[
    "--help",
    "--version",
    "--lang",
    "--path-base",
    "--self-test",
];

fn valid_mode_labels(flag: &str) -> String {
    let mut labels = Vec::new();
    if SCAN_FLAGS.contains(&flag) {
        labels.push("scan");
    }
    for spec in mode_specs() {
        if spec.flags.contains(&flag) {
            labels.push(spec.flag);
        }
    }
    if labels.is_empty() {
        "no mode".to_owned()
    } else {
        labels.join(", ")
    }
}

fn rank(mode: &str) -> usize {
    canonical_order()
        .iter()
        .position(|m| *m == mode)
        .unwrap_or(canonical_order().len())
}

fn conflicting_error(a: &str, b: &str) -> String {
    let mut ordered = [a, b];
    ordered.sort_by_key(|m| rank(m));
    format!(
        "slop-gate: conflicting modes: {} and {}",
        ordered[0], ordered[1]
    )
}

#[derive(Debug)]
pub struct Semantics {
    pub mode: String,
    pub positionals: Vec<String>,
}

pub fn validate_command_semantics(tokens: &[Token]) -> Result<Semantics, String> {
    let explicit_scan = tokens
        .first()
        .is_some_and(|t| t.kind == TokenKind::Command && t.text == "scan");
    let flags: Vec<&str> = tokens
        .iter()
        .filter(|t| t.kind == TokenKind::Flag)
        .map(|t| t.text.as_str())
        .collect();
    let specs = mode_specs();
    let primary: Vec<&str> = specs
        .iter()
        .map(|s| s.flag)
        .filter(|f| flags.contains(f))
        .collect();
    let scope: Vec<&str> = SCOPE_FLAGS
        .iter()
        .copied()
        .filter(|f| flags.contains(f))
        .collect();
    if scope.len() == 2 {
        return Err(conflicting_error("--staged", "--diff"));
    }
    let scope_capable: Vec<&str> = primary
        .iter()
        .copied()
        .filter(|f| SCOPABLE_MODES.contains(f))
        .collect();
    let scan_mode_flags: Vec<&str> = if !scope.is_empty() && scope_capable.is_empty() {
        scope.clone()
    } else {
        Vec::new()
    };
    let mut modes: Vec<&str> = Vec::new();
    if explicit_scan {
        modes.push("scan");
    }
    modes.extend(primary.iter().copied());
    modes.extend(scan_mode_flags.iter().copied());
    if modes.len() > 1 {
        let mut ordered = modes.clone();
        ordered.sort_by_key(|m| rank(m));
        return Err(conflicting_error(ordered[0], ordered[1]));
    }
    let mode: String = match primary.first() {
        Some(flag) => (*flag).to_owned(),
        None => {
            if !scan_mode_flags.is_empty() {
                "scan-diff".to_owned()
            } else {
                "scan".to_owned()
            }
        }
    };
    let scan_diff_flags: Vec<&str> = {
        let mut out: Vec<&str> = OUTPUT_FLAGS.to_vec();
        out.extend(["--fix-suggestions", "--import"]);
        out.extend(scope.iter().copied());
        out
    };
    let (spec_paths, spec_flags): (&str, Vec<&str>) = match mode.as_str() {
        "scan" => ("many", SCAN_FLAGS.to_vec()),
        "scan-diff" => ("none", scan_diff_flags),
        other => {
            let spec = specs
                .iter()
                .find(|s| s.flag == other)
                .expect("primary mode has a spec");
            (spec.paths, spec.flags.to_vec())
        }
    };
    let mut allowed: Vec<&str> = spec_flags.clone();
    if mode == "scan" {
        allowed.extend(["--staged", "--diff"]);
    }
    if scope_capable.contains(&mode.as_str()) {
        for flag in &scope {
            if !allowed.contains(flag) {
                allowed.push(flag);
            }
        }
    }
    for flag in &flags {
        if META_FLAGS.contains(flag) || *flag == mode {
            continue;
        }
        if !allowed.contains(flag) {
            return Err(format!(
                "slop-gate: {flag} is only valid with {}",
                valid_mode_labels(flag)
            ));
        }
    }
    let present = |f: &str| flags.contains(&f);
    if present("--dry-run") && mode != "--fix" && !(mode == "scan" && present("--baseline-write")) {
        return Err("slop-gate: --dry-run is only valid with --fix or --baseline-write".into());
    }
    for flag in ["--force", "--merge", "--reset"] {
        if present(flag) && !(mode == "scan" && present("--baseline-write")) {
            return Err(format!(
                "slop-gate: {flag} is only valid with --baseline-write"
            ));
        }
    }
    let positionals: Vec<String> = tokens
        .iter()
        .filter(|t| t.kind == TokenKind::Positional)
        .map(|t| t.text.clone())
        .collect();
    if mode == "--audit" {
        if positionals.len() > 1 {
            return Err("slop-gate: --audit accepts at most one positive integer".into());
        }
        if positionals.len() == 1
            && !(is_integer(&positionals[0]) && js_number(&positionals[0]).is_some_and(|n| n > 0.0))
        {
            return Err("slop-gate: --audit accepts at most one positive integer".into());
        }
    } else if spec_paths == "none" && !positionals.is_empty() {
        return Err(format!(
            "slop-gate: {mode} does not accept positional arguments"
        ));
    }
    Ok(Semantics { mode, positionals })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(words: &[&str]) -> Vec<String> {
        words.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn subcommand_expansion() {
        let cwd = Path::new("/definitely/not/existing");
        assert_eq!(
            expand_subcommand(&argv(&["fix"]), cwd).unwrap(),
            vec!["--fix"]
        );
        assert_eq!(
            expand_subcommand(&argv(&["baseline", "merge"]), cwd).unwrap(),
            vec!["--baseline-write", "--merge"]
        );
        assert_eq!(
            expand_subcommand(&argv(&["hook", "commit-msg", "msg.txt", "--strict"]), cwd).unwrap(),
            vec!["--prose", "--commit-msg", "--input", "msg.txt", "--strict"]
        );
        assert_eq!(
            expand_subcommand(&argv(&["hook", "pre-commit"]), cwd).unwrap(),
            vec!["--staged"]
        );
        let err = expand_subcommand(&argv(&["baseline"]), cwd).unwrap_err();
        assert_eq!(
            err,
            "slop-gate: 'baseline' requires a subaction: write, prune, merge, reset"
        );
        let err = expand_subcommand(&argv(&["baseline", "bogus"]), cwd).unwrap_err();
        assert!(err.contains("unknown baseline subaction 'bogus'"), "{err}");
        let err = expand_subcommand(&argv(&["fxi"]), cwd).unwrap_err();
        assert_eq!(
            err,
            "slop-gate: unknown command 'fxi' — did you mean 'fix'?"
        );
        // unknown bare word without a near miss stays a positional path
        assert_eq!(
            expand_subcommand(&argv(&["src"]), cwd).unwrap(),
            vec!["src"]
        );
    }

    #[test]
    fn shadowing() {
        let dir = std::env::temp_dir().join(format!("slop-lex-shadow-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("fix")).unwrap();
        assert_eq!(
            expand_subcommand(&argv(&["fix"]), &dir).unwrap(),
            vec!["fix"],
            "an existing same-named directory shadows the subcommand"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn lexer() {
        let tokens = lex_argv(&argv(&["--format=json", "."])).unwrap();
        assert_eq!(tokens[0].text, "--format");
        assert_eq!(tokens[0].value.as_deref(), Some("json"));
        assert_eq!(tokens[1].kind, TokenKind::Positional);
        let err = lex_argv(&argv(&["--format", "--staged"])).unwrap_err();
        assert_eq!(err, "slop-gate: --format requires a value");
        let err = lex_argv(&argv(&["--format", "json", "--format", "text"])).unwrap_err();
        assert_eq!(err, "slop-gate: duplicate option --format");
        let err = lex_argv(&argv(&["--strict=true"])).unwrap_err();
        assert_eq!(err, "slop-gate: --strict does not take a value");
        let err = lex_argv(&argv(&["--bogus"])).unwrap_err();
        assert_eq!(err, "slop-gate: unknown flag --bogus (help: --help)");
        let tokens = lex_argv(&argv(&["--", "-weird"])).unwrap();
        assert_eq!(tokens[0].text, "./-weird");
        let tokens = lex_argv(&argv(&["-h"])).unwrap();
        assert_eq!(tokens[0].text, "--help");
        let err = lex_argv(&argv(&["x", "scan"])).unwrap_err();
        assert_eq!(
            err,
            "slop-gate: legacy scan command is only valid as the first argument"
        );
    }

    #[test]
    fn value_validation() {
        let tokens = lex_argv(&argv(&["--max-file-lines", "0"])).unwrap();
        assert!(validate_lexed_values(&tokens).is_err());
        let tokens = lex_argv(&argv(&["--max-file-lines", "5"])).unwrap();
        assert!(validate_lexed_values(&tokens).is_ok());
        let tokens = lex_argv(&argv(&["--clone-min-lines", "3"])).unwrap();
        let err = validate_lexed_values(&tokens).unwrap_err();
        assert_eq!(err, "slop-gate: --clone-min-lines requires an integer >= 4");
        let tokens = lex_argv(&argv(&["--max-mutants", "1001"])).unwrap();
        assert!(validate_lexed_values(&tokens).is_err());
    }

    #[test]
    fn semantics() {
        let tokens = lex_argv(&argv(&["--staged", "--diff", "HEAD"])).unwrap();
        let err = validate_command_semantics(&tokens).unwrap_err();
        assert_eq!(err, "slop-gate: conflicting modes: --staged and --diff");
        let tokens = lex_argv(&argv(&["--arch", "--integrity"])).unwrap();
        let err = validate_command_semantics(&tokens).unwrap_err();
        assert_eq!(err, "slop-gate: conflicting modes: --arch and --integrity");
        let tokens = lex_argv(&argv(&["--force"])).unwrap();
        let err = validate_command_semantics(&tokens).unwrap_err();
        assert_eq!(
            err,
            "slop-gate: --force is only valid with --baseline-write"
        );
        let tokens = lex_argv(&argv(&["--verify", "."])).unwrap();
        let err = validate_command_semantics(&tokens).unwrap_err();
        assert_eq!(
            err,
            "slop-gate: --verify does not accept positional arguments"
        );
        let tokens = lex_argv(&argv(&["--strict"])).unwrap();
        let sem = validate_command_semantics(&tokens).unwrap();
        assert_eq!(sem.mode, "scan");
        let tokens = lex_argv(&argv(&["--staged"])).unwrap();
        let sem = validate_command_semantics(&tokens).unwrap();
        assert_eq!(sem.mode, "scan-diff");
    }
}
