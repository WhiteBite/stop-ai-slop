use slop_core::{baseline::fingerprint, sha256::hex};
use slop_ui::checks::{check_ui_file, DesignToken, ProjectContext};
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
        problems: vec![],
    };
    let design = ProjectContext {
        css_vars: vec![],
        allow_tokens: HashSet::from(["purple".into(), "gradient-text".into()]),
        sources: vec!["DESIGN.md".into()],
        design_md: Some("DESIGN.md".into()),
        tokens: vec![],
        problems: vec![],
    };
    let dtcg = |name: &str, value: &str, ty: &str, group: &str| {
        (
            name.to_string(),
            DesignToken {
                value: value.into(),
                r#type: Some(ty.into()),
                group: Some(group.into()),
                source: "tokens.json".into(),
                kind: "dtcg",
            },
        )
    };
    let theme = ProjectContext {
        css_vars: vec![
            ("--color-primary".into(), "#3b82f6".into()),
            ("--color-surface".into(), "#ffffff".into()),
            ("--space-md".into(), "16px".into()),
            ("--space-lg".into(), "24px".into()),
        ],
        allow_tokens: HashSet::new(),
        sources: vec![
            "tokens.json".into(),
            "tailwind.config.js".into(),
            "app.css".into(),
        ],
        design_md: None,
        tokens: vec![
            dtcg("color.primary", "#3b82f6", "color", "color"),
            dtcg("color.surface", "#ffffff", "color", "color"),
            dtcg("color.muted", "#64748b", "color", "color"),
            dtcg("space.sm", "8px", "dimension", "space"),
            dtcg("space.md", "16px", "dimension", "space"),
            dtcg("space.lg", "24px", "dimension", "space"),
            dtcg("space.xl", "32px", "dimension", "space"),
            (
                "tailwind.spacing.4".to_string(),
                DesignToken {
                    value: "16px".into(),
                    r#type: Some("dimension".into()),
                    group: Some("tailwind".into()),
                    source: "tailwind.config.js".into(),
                    kind: "tailwind",
                },
            ),
            (
                "tailwind.colors.brand.muted".to_string(),
                DesignToken {
                    value: "#9ca3af".into(),
                    r#type: Some("color".into()),
                    group: Some("tailwind.colors".into()),
                    source: "tailwind.config.js".into(),
                    kind: "tailwind",
                },
            ),
        ],
        problems: vec![],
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
            "3" => Some(&theme),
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

#[test]
fn unicode_svg_filenames_do_not_panic() {
    let project = ProjectContext {
        css_vars: vec![("--text-color".into(), "#999".into())],
        allow_tokens: HashSet::new(),
        sources: vec!["tokens.css".into()],
        design_md: None,
        tokens: vec![],
        problems: vec![],
    };
    for name in ["café.svg", "файл.svg", "\u{6587}\u{4ef6}.svg", "🚀.svg"] {
        let _ = check_ui_file(name, "<svg viewBox=\"0 0 1 1\"></svg>", Some(&project));
    }
}
