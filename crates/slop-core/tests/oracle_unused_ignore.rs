use slop_core::{
    profiles::{by_name, profile_for},
    suppression::{extract_ignore_directives, neutralize_directive_lines},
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
fn encode(s: &str) -> String {
    if s.is_empty() {
        return "-".into();
    }
    s.bytes().map(|b| format!("{b:02x}")).collect()
}

#[test]
fn unused_ignore_directives_match_node() {
    let text = include_str!("../../../tests/oracle/v2-unused-ignore-directives.tsv");
    let mut count = 0;
    for row in text.lines().filter(|s| !s.starts_with('#')) {
        let f: Vec<_> = row.split('\t').collect();
        assert_eq!(f.len(), 4);
        let path = decode(f[0]);
        let text = decode(f[1]);
        let profile = profile_for(&path).unwrap_or_else(|| by_name("legacy").unwrap());
        let lines: Vec<_> = text.split('\n').collect();
        let directives = extract_ignore_directives(&lines, profile);
        let summary = directives
            .iter()
            .map(|d| {
                format!(
                    "{}:{}:{}",
                    d.line_no,
                    d.kind.as_str(),
                    if d.ids.is_empty() {
                        "_".to_owned()
                    } else {
                        d.ids.join(",")
                    }
                )
            })
            .collect::<Vec<_>>()
            .join(";");
        let summary = if summary.is_empty() {
            "-".into()
        } else {
            summary
        };
        assert_eq!(summary, f[2], "{text}");
        let neutralized = neutralize_directive_lines(&lines, &directives, profile).join("\n");
        assert_eq!(encode(&neutralized), f[3], "{text}");
        count += 1;
    }
    assert!(count >= 20);
}
