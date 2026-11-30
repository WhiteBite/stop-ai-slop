use slop_core::{baseline::fingerprint, sha256::hex};
use slop_integrity::type_discipline::check_type_discipline;
use std::collections::HashSet;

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
fn type_discipline_matches_node() {
    let fixture = include_str!("../../../tests/oracle/v2-type-discipline.tsv");
    let mut count = 0;
    for row in fixture.lines().filter(|line| !line.starts_with('#')) {
        let parts: Vec<_> = row.split('\t').collect();
        let path = decode(parts[0]);
        let text = decode(parts[1]);
        let lines: Vec<_> = text.split('\n').collect();
        let allowed = (parts[2] != "-").then(|| {
            parts[2]
                .split(',')
                .map(|s| s.parse().unwrap())
                .collect::<HashSet<_>>()
        });
        let actual = check_type_discipline(&path, &lines, allowed.as_ref())
            .iter()
            .map(|f| {
                format!(
                    "{}~{}~{}~{}",
                    f.line_no,
                    f.severity.as_str(),
                    hex(f.reason.as_deref().unwrap_or("").as_bytes()),
                    fingerprint(f)
                )
            })
            .collect::<Vec<_>>()
            .join(";");
        assert_eq!(
            if actual.is_empty() { "-" } else { &actual },
            parts[3],
            "{path} {text:?} only={}",
            parts[2]
        );
        count += 1;
    }
    assert!(count > 1_000);
}
