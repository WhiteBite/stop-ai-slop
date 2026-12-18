use slop_prose::{check_prose_text, Options};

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

// human-audited expectations pin behavior regardless of which engine is right
#[test]
fn prose_adversarial_cases_match_pinned_expectations() {
    let mut count = 0;
    for row in include_str!("../../../tests/oracle/v2-prose-adversarial.tsv")
        .lines()
        .filter(|line| !line.starts_with('#') && !line.is_empty())
    {
        let parts: Vec<_> = row.split('\t').collect();
        let path = decode(parts[0]);
        let text = decode(parts[1]);
        let actual = check_prose_text(
            &path,
            &text,
            &Options {
                protect_terms: &[],
                pr_body: parts[2] == "1",
                commit_message: parts[3] == "1",
            },
        )
        .iter()
        .map(|f| format!("{}:{}", f.line_no, f.rule))
        .collect::<Vec<_>>()
        .join(";");
        let actual = if actual.is_empty() {
            "-".into()
        } else {
            actual
        };
        assert_eq!(
            actual,
            parts[4],
            "case: {:?} ({})",
            text,
            parts.get(5).unwrap_or(&"")
        );
        count += 1;
    }
    assert!(count >= 25);
}
