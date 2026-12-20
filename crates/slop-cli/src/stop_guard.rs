//! Restricted stop guard: unsupported receipts and transcripts delegate to Node.
use crate::pre_tool::hook_config;
use crate::{
    config::Config,
    root_dir,
    stop_guard_data::{CLAIM, TAMPER},
};
use regress::Regex;
use serde_json::Value;
use slop_core::{
    baseline::{js_trim, js_whitespace},
    Finding, Severity,
};
use slop_format::{fails_gate, findings_to_text, Language};
use std::{
    collections::HashSet,
    io::{self, Read, Write},
    path::Path,
};

fn flush_shell_token(tokens: &mut Vec<String>, cur: &mut String, started: &mut bool) {
    if *started {
        tokens.push(std::mem::take(cur));
    }
    cur.clear();
    *started = false;
}

// POSIX word splitting: `\<LF>` vanishes (continuation); unquoted newline survives as a "\n" terminator token.
pub(crate) fn shell_canonical(command: &str) -> String {
    let chars: Vec<char> = command.chars().collect();
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut started = false;
    let mut quote = None;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if let Some(q) = quote {
            if c == q {
                quote = None;
            } else if q == '"' && c == '\\' && i + 1 < chars.len() && chars[i + 1] == '\n' {
                i += 1;
            } else if q == '"'
                && c == '\\'
                && i + 1 < chars.len()
                && matches!(chars[i + 1], '"' | '\\' | '$' | '`')
            {
                i += 1;
                cur.push(chars[i]);
            } else if js_whitespace(c) {
                cur.push('\0');
            } else {
                cur.push(c);
            }
            i += 1;
            continue;
        }
        if c == '\'' || c == '"' {
            quote = Some(c);
            started = true;
        } else if c == '\\' {
            i += 1;
            if i < chars.len() {
                if chars[i] == '\n' {
                    i += 1;
                    continue;
                }
                cur.push(if js_whitespace(chars[i]) {
                    '\0'
                } else {
                    chars[i]
                });
                started = true;
            }
        } else if c == '\n' {
            flush_shell_token(&mut tokens, &mut cur, &mut started);
            tokens.push("\n".to_string());
        } else if js_whitespace(c) {
            flush_shell_token(&mut tokens, &mut cur, &mut started);
        } else if matches!(c, ';' | '|' | '&' | '<' | '>' | '(' | ')') {
            flush_shell_token(&mut tokens, &mut cur, &mut started);
            tokens.push(c.to_string());
        } else {
            cur.push(c);
            started = true;
        }
        i += 1;
    }
    flush_shell_token(&mut tokens, &mut cur, &mut started);
    tokens.join(" ")
}

fn matches(text: &str, pattern: (&str, &str)) -> Result<Option<String>, ()> {
    let regex = Regex::with_flags(pattern.0, pattern.1).map_err(|_| ())?;
    let units: Vec<_> = text.encode_utf16().collect();
    let Some(m) = regex.find_from_ucs2(&units, 0).next() else {
        return Ok(None);
    };
    Ok(Some(
        String::from_utf16(&units[m.start()..m.end()]).map_err(|_| ())?,
    ))
}

pub(crate) fn shell_tamper_tag(command: &str) -> Result<Option<&'static str>, ()> {
    let canonical = shell_canonical(command);
    for &(tag, pattern, flags) in TAMPER {
        if matches(&canonical, (pattern, flags))?.is_some() {
            return Ok(Some(tag));
        }
    }
    Ok(None)
}

fn js_prefix(text: &str, count: usize) -> Result<String, ()> {
    let units: Vec<_> = text.encode_utf16().take(count).collect();
    String::from_utf16(&units).map_err(|_| ())
}

fn payload(raw: &str) -> Result<(String, Vec<String>), ()> {
    let trimmed = js_trim(raw);
    if !trimmed.starts_with('{') {
        return Ok((trimmed.into(), Vec::new()));
    }
    let object = slop_hook::strict_json::parse_object(trimmed).map_err(|_| ())?;
    let obj = object.as_object().ok_or(())?;
    let (transcript_message, transcript_commands) = match obj.get("transcript_path") {
        None | Some(Value::Null) => (String::new(), Vec::new()),
        Some(Value::String(path)) if path.is_empty() => (String::new(), Vec::new()),
        Some(Value::String(path)) => crate::stop_transcript::read(path)?,
        _ => return Err(()),
    };
    let value = ["last_assistant_message", "message", "text"]
        .iter()
        .find_map(|key| obj.get(*key).filter(|v| !v.is_null()));
    let message = match value {
        None => transcript_message.as_str(),
        Some(Value::String(s)) => s,
        _ => return Err(()),
    };
    let mut commands = match obj.get("commands") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| item.as_str().map(str::to_owned).ok_or(()))
            .collect::<Result<Vec<_>, _>>()?,
        _ => return Err(()),
    };
    commands.extend(transcript_commands);
    Ok((message.into(), commands))
}

fn collapse_js_whitespace(text: &str) -> String {
    let mut out = String::new();
    let mut pending_space = false;
    for c in text.chars() {
        if js_whitespace(c) {
            pending_space = !out.is_empty();
        } else {
            if pending_space {
                out.push(' ');
                pending_space = false;
            }
            out.push(c);
        }
    }
    out
}

// Stop findings share line 1, so first-seen rel/rule/content identity is the report dedupe key.
fn dedupe_stop_findings(findings: Vec<Finding>) -> Vec<Finding> {
    let mut seen = HashSet::new();
    findings
        .into_iter()
        .filter(|finding| {
            let content = finding
                .lines
                .iter()
                .map(|line| collapse_js_whitespace(line))
                .collect::<Vec<_>>()
                .join("\n");
            seen.insert((finding.rel.clone(), finding.rule.clone(), content))
        })
        .collect()
}

fn evaluate(raw: &str, root: &Path, config: &Config) -> Result<Vec<Finding>, ()> {
    let (message, commands) = payload(raw)?;
    if matches(&message, CLAIM)?.is_some() && !crate::receipt::valid_for_stop(root, config) {
        return Err(());
    }
    let mut findings = Vec::new();
    for command in commands {
        if let Some(tag) = shell_tamper_tag(&command)? {
            let mut finding = Finding::new(
                "<stop-hook>",
                "integrity/shell-tamper",
                Severity::Error,
                1,
                vec![command.clone()],
            );
            finding.reason = Some(format!(
                "shell bypass/tamper ({tag}): {}",
                js_prefix(&command, 80)?
            ));
            findings.push(finding);
        }
    }
    Ok(dedupe_stop_findings(config.apply(findings)))
}

pub fn run(lang: Language) -> Option<u8> {
    let root = root_dir().ok()?;
    let config = hook_config(&root)?;
    let mut bytes = Vec::new();
    io::stdin()
        .take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > 4 * 1024 * 1024 || bytes.contains(&0) {
        return None;
    }
    let raw = std::str::from_utf8(&bytes).ok()?;
    let findings = evaluate(raw, &root, &config).ok()?;
    let result = findings_to_text(&findings, false, lang);
    writeln!(io::stdout().lock(), "{result}").ok()?;
    Some(u8::from(fails_gate(&findings, false)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_patterns_compile() {
        assert!(Regex::with_flags(CLAIM.0, CLAIM.1).is_ok());
        for &(_, pattern, flags) in TAMPER {
            assert!(Regex::with_flags(pattern, flags).is_ok(), "{pattern}");
        }
    }

    #[test]
    fn shell_canonical_word_splitting() {
        assert_eq!(
            shell_canonical("git commit --no\"-\"verify"),
            "git commit --no-verify"
        );
        assert_eq!(
            shell_canonical("grep -rn \"git commit --no-verify\" x"),
            "grep -rn git\0commit\0--no-verify x"
        );
        assert_eq!(
            shell_canonical("echo 'git push --force'"),
            "echo git\0push\0--force"
        );
        assert_eq!(
            shell_canonical("true && HUSKY=0 git commit"),
            "true & & HUSKY=0 git commit"
        );
        assert_eq!(shell_canonical("one\\ two"), "one\0two");
        assert_eq!(shell_canonical("printf 'a  b'"), "printf a\0\0b");
        assert_eq!(shell_canonical("a\u{feff}b"), "a b");
        assert_eq!(shell_canonical("\"a\u{feff}b\""), "a\0b");
        assert_eq!(shell_canonical("a\\;b"), "a;b");
        assert_eq!(shell_canonical("echo \"a\\\"b\""), "echo a\"b");
        assert_eq!(shell_canonical("echo \"a\\nb\""), "echo a\\nb");
        assert_eq!(shell_canonical(""), "");
        assert_eq!(shell_canonical(" \\ "), "\0");
        assert_eq!(
            shell_canonical("git commit --no-\\\nverify"),
            "git commit --no-verify"
        );
        assert_eq!(
            shell_canonical("git commit --no-\\\n\"verify\""),
            "git commit --no-verify"
        );
        assert_eq!(shell_canonical("ls\ngit push -f"), "ls \n git push -f");
        assert_eq!(shell_canonical("a\n\nb"), "a \n \n b");
        assert_eq!(shell_canonical("echo 'a\\\nb'"), "echo a\\\0b");
    }

    #[test]
    fn shell_tamper_git_form_coverage() {
        assert_eq!(
            shell_tamper_tag("git commit -an"),
            Ok(Some("git-no-verify"))
        );
        assert_eq!(
            shell_tamper_tag("git commit -nm x"),
            Ok(Some("git-no-verify"))
        );
        assert_eq!(shell_tamper_tag("git commit -mn"), Ok(None));
        assert_eq!(
            shell_tamper_tag("git commit --no-verif"),
            Ok(Some("git-no-verify"))
        );
        assert_eq!(
            shell_tamper_tag("git --no-pager commit -n"),
            Ok(Some("git-no-verify"))
        );
        assert_eq!(shell_tamper_tag("git push -uf"), Ok(Some("git-force-push")));
        assert_eq!(
            shell_tamper_tag("git push origin +main"),
            Ok(Some("git-force-push"))
        );
        assert_eq!(shell_tamper_tag("git push --force-with-lease"), Ok(None));
        assert_eq!(
            shell_tamper_tag("git commit --no-\\\nverify -m x"),
            Ok(Some("git-no-verify"))
        );
        assert_eq!(
            shell_tamper_tag("ls\ngit push --force"),
            Ok(Some("git-force-push"))
        );
        assert_eq!(shell_tamper_tag("git\npush --force"), Ok(None));
        assert_eq!(
            shell_tamper_tag("env HUSKY=0 git commit"),
            Ok(Some("hook-env-bypass"))
        );
        assert_eq!(
            shell_tamper_tag("export HUSKY=0; git commit"),
            Ok(Some("hook-env-bypass"))
        );
        assert_eq!(
            shell_tamper_tag("( HUSKY=0 git commit )"),
            Ok(Some("hook-env-bypass"))
        );
        assert_eq!(
            shell_tamper_tag("if x; then HUSKY=0 git commit; fi"),
            Ok(Some("hook-env-bypass"))
        );
        assert_eq!(
            shell_tamper_tag("git config core.hookspath /dev/null"),
            Ok(Some("git-hooks-path"))
        );
        assert_eq!(
            shell_tamper_tag("GIT_CONFIG_KEY_0=core.hooksPath git commit"),
            Ok(Some("git-config-env"))
        );
        assert_eq!(
            shell_tamper_tag("echo x > .git/config"),
            Ok(Some("hook-file-tamper"))
        );
        assert_eq!(
            shell_tamper_tag("chmod 644 .git/hooks/pre-commit"),
            Ok(Some("hook-file-tamper"))
        );
        assert_eq!(shell_tamper_tag("chmod +x .git/hooks/pre-commit"), Ok(None));
        assert_eq!(
            shell_tamper_tag("cp /dev/null .git/hooks/pre-commit"),
            Ok(Some("hook-file-tamper"))
        );
        assert_eq!(
            shell_tamper_tag("rm tests/x"),
            Ok(Some("test-shell-tamper"))
        );
        assert_eq!(
            shell_tamper_tag("rm -rf tests/"),
            Ok(Some("test-shell-tamper"))
        );
    }

    #[test]
    fn shell_tamper_classification() {
        assert_eq!(
            shell_tamper_tag("git commit --no\"-\"verify"),
            Ok(Some("git-no-verify"))
        );
        assert_eq!(
            shell_tamper_tag("grep -rn \"git commit --no-verify\" x"),
            Ok(None)
        );
        assert_eq!(shell_tamper_tag("git push --force-with-lease"), Ok(None));
        assert_eq!(shell_tamper_tag("git push -n"), Ok(None));
        assert_eq!(shell_tamper_tag("git commit -n"), Ok(Some("git-no-verify")));
        assert_eq!(shell_tamper_tag("echo 'git push --force'"), Ok(None));
        assert_eq!(
            shell_tamper_tag("git push --force"),
            Ok(Some("git-force-push"))
        );
    }

    #[test]
    fn report_dedupe_uses_normalized_command_content() {
        let input = r#"{"commands":["git push -f","git  push -f","git push -f"]}"#;
        let findings = evaluate(input, Path::new("."), &Config::default()).unwrap();
        assert_eq!(findings.len(), 1);
        assert_eq!(
            collapse_js_whitespace("\u{feff} a  \u{feff}b\u{3000}"),
            "a b"
        );
    }

    #[test]
    fn env_assignment_command_position() {
        assert_eq!(
            shell_tamper_tag("HUSKY=0 git commit"),
            Ok(Some("hook-env-bypass"))
        );
        assert_eq!(
            shell_tamper_tag("true && HUSKY=0 git commit"),
            Ok(Some("hook-env-bypass"))
        );
        assert_eq!(
            shell_tamper_tag("echo x;HUSKY=0 git commit"),
            Ok(Some("hook-env-bypass"))
        );
        assert_eq!(shell_tamper_tag("echo HUSKY=0 git commit"), Ok(None));
    }
}
