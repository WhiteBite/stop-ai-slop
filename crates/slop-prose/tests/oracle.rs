use slop_core::{baseline::fingerprint, sha256::hex};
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
#[test]
fn prose_matches_node() {
    let mut count = 0;
    for row in include_str!("../../../tests/oracle/v2-prose.tsv")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let parts: Vec<_> = row.split('\t').collect();
        let path = decode(parts[0]);
        let text = decode(parts[1]);
        let term = decode(parts[4]);
        let terms = if term.is_empty() { vec![] } else { vec![term] };
        let actual = check_prose_text(
            &path,
            &text,
            &Options {
                protect_terms: &terms,
                pr_body: parts[2] == "1",
                commit_message: parts[3] == "1",
            },
        )
        .iter()
        .map(|f| {
            format!(
                "{}~{}~{}~{}~{}",
                f.line_no,
                f.rule,
                f.severity.as_str(),
                hex(f.reason.as_deref().unwrap_or("").as_bytes()),
                fingerprint(f)
            )
        })
        .collect::<Vec<_>>()
        .join(";");
        assert_eq!(
            if actual.is_empty() { "-" } else { &actual },
            parts[5],
            "{path} {text:?} pr={} commit={} terms={terms:?}",
            parts[2],
            parts[3]
        );
        count += 1;
    }
    assert!(count > 1_000);
}
