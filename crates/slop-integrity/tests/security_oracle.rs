use slop_core::{baseline::fingerprint, sha256::hex};
use slop_integrity::{
    check_rules_backdoor, is_agent_config_file, is_instruction_file, is_supply_chain_target,
};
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
fn rules_backdoor_matches_node() {
    let fixture = include_str!("../../../tests/oracle/v2-integrity-security.tsv");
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
        assert_eq!(is_instruction_file(&path), parts[3] == "1", "{path}");
        assert_eq!(is_agent_config_file(&path), parts[4] == "1", "{path}");
        assert_eq!(is_supply_chain_target(&path), parts[5] == "1", "{path}");
        let actual = check_rules_backdoor(&path, &lines, allowed.as_ref())
            .iter()
            .map(|f| {
                format!(
                    "{}~{}~{}",
                    f.line_no,
                    hex(f.reason.as_deref().unwrap_or("").as_bytes()),
                    fingerprint(f)
                )
            })
            .collect::<Vec<_>>()
            .join(";");
        assert_eq!(
            if actual.is_empty() { "-" } else { &actual },
            parts[6],
            "{path} {text:?} only={}",
            parts[2]
        );
        count += 1;
    }
    assert!(count > 1_000);
}
