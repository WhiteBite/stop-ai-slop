use slop_core::{baseline::fingerprint, generated::GeneratedOptions, sha256::hex};
use slop_integrity::diff::check_integrity_diff;

fn decode(s: &str) -> String {
    let bytes = (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect();
    String::from_utf8(bytes).unwrap()
}
#[test]
fn diff_integrity_matches_node() {
    let fixture = include_str!("../../../tests/oracle/v2-integrity-diff.tsv");
    let mut count = 0;
    for row in fixture.lines().filter(|line| !line.starts_with('#')) {
        let (diff, expected) = row.split_once('\t').unwrap();
        let diff = decode(diff);
        let actual = check_integrity_diff(&diff, None, &GeneratedOptions::default(), &|_| false)
            .unwrap()
            .iter()
            .map(|f| {
                format!(
                    "{}~{}~{}~{}~{}~{}",
                    f.line_no,
                    f.rule,
                    f.severity.as_str(),
                    hex(f.reason.as_deref().unwrap_or("").as_bytes()),
                    fingerprint(f),
                    hex(f.rel.as_bytes())
                )
            })
            .collect::<Vec<_>>()
            .join(";");
        assert_eq!(
            if actual.is_empty() { "-" } else { &actual },
            expected,
            "{diff}"
        );
        count += 1;
    }
    assert!(count >= 100);
}
