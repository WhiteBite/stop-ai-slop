use slop_core::{baseline::fingerprint, sha256::hex};
use slop_ui::checks::{check_ui_file, ProjectContext};
use std::collections::HashSet;

fn encode(s: &str) -> String {
    if s.is_empty() {
        "-".into()
    } else {
        hex(s.as_bytes())
    }
}
fn decode(s: &str) -> String {
    if s == "-" {
        return String::new();
    }
    let bytes = (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect();
    String::from_utf8(bytes).unwrap()
}
#[test]
fn ui_file_matches_node() {
    let project = ProjectContext {
        css_vars: vec![
            ("--text-color".into(), "#999".into()),
            ("--bg-color".into(), "white".into()),
            ("--radius-card".into(), "8px".into()),
        ],
        allow_tokens: HashSet::new(),
        sources: vec!["tokens.css".into()],
        design_md: None,
        tokens: vec![],
    };
    let design = ProjectContext {
        css_vars: vec![],
        allow_tokens: HashSet::from(["purple".into(), "gradient-text".into()]),
        sources: vec!["DESIGN.md".into()],
        design_md: Some("DESIGN.md".into()),
        tokens: vec![],
    };
    let mut count = 0;
    for row in include_str!("../../../tests/oracle/v2-ui-file.tsv")
        .lines()
        .filter(|s| !s.starts_with('#'))
    {
        let p: Vec<_> = row.split('\t').collect();
        let path = decode(p[0]);
        let text = decode(p[1]);
        let ctx = match p[2] {
            "0" => None,
            "1" => Some(&project),
            "2" => Some(&design),
            _ => panic!(),
        };
        let actual = check_ui_file(&path, &text, ctx)
            .iter()
            .map(|f| {
                format!(
                    "{}~{}~{}~{}~{}~{}",
                    f.line_no,
                    f.rule,
                    f.severity.as_str(),
                    encode(f.reason.as_deref().unwrap_or("")),
                    encode(f.fix_hint.as_deref().unwrap_or("")),
                    fingerprint(f)
                )
            })
            .collect::<Vec<_>>()
            .join(";");
        assert_eq!(
            if actual.is_empty() { "-" } else { &actual },
            p[3],
            "path={path}, text={text:?}, project={}",
            p[2]
        );
        count += 1;
    }
    assert!(count > 500);
}
