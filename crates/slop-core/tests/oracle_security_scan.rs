use slop_core::{
    profiles::profile_for,
    security_scan::{detect_security, SecurityOptions},
};

fn decode(s: &str) -> String {
    if s == "-" {
        return String::new();
    }
    String::from_utf8(
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect(),
    )
    .unwrap()
}

#[test]
fn security_findings_match_node() {
    let fixtures = include_str!("../../../tests/oracle/v2-security-scan.tsv");
    let mut count = 0;
    for row in fixtures.lines().filter(|s| !s.starts_with('#')) {
        let fields: Vec<_> = row.split('\t').collect();
        assert_eq!(fields.len(), 4);
        let file = decode(fields[0]);
        let text = decode(fields[1]);
        let lines: Vec<_> = text.split('\n').collect();
        let findings = detect_security(
            &file,
            &lines,
            profile_for(&file).unwrap(),
            &SecurityOptions {
                diff_mode: fields[2] == "1",
                file_suppressed: None,
            },
        );
        let actual = findings
            .iter()
            .map(|f| format!("{}:{}:{}", f.line_no, f.rule, f.severity.as_str()))
            .collect::<Vec<_>>()
            .join(",");
        assert_eq!(
            if actual.is_empty() { "-" } else { &actual },
            fields[3],
            "{file} {text:?} diff={}",
            fields[2]
        );
        count += 1;
    }
    assert!(count > 900);
}

#[test]
fn file_scoped_suppression_cannot_silence_never_suppressible_rules() {
    use std::collections::HashSet;
    let line = format!(
        "x{}{}",
        char::from_u32(0x200b).unwrap(),
        char::from_u32(0x202e).unwrap()
    );
    let ids = HashSet::from(["vend/zero-width-chars".to_owned()]);
    let actual = detect_security(
        "x.g.dart",
        &["// @generated", &line],
        profile_for("x.g.dart").unwrap(),
        &SecurityOptions {
            diff_mode: false,
            file_suppressed: Some(&ids),
        },
    );
    assert_eq!(actual.len(), 2);
    assert!(actual.iter().any(|f| f.rule == "vend/zero-width-chars"));
    assert!(actual.iter().any(|f| f.rule == "vend/bidi-controls"));
}
