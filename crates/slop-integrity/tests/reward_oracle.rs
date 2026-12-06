use slop_core::{
    baseline::fingerprint,
    classify::LineClassifier,
    profiles::{by_name, profile_for},
    sha256::hex,
};
use slop_integrity::reward::check_reward_and_chat;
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
fn reward_and_chat_match_node() {
    let fixture = include_str!("../../../tests/oracle/v2-integrity-reward.tsv");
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
        let profile = profile_for(&path).unwrap_or_else(|| by_name("legacy").unwrap());
        let mut classifier = LineClassifier::new(profile);
        let kinds: Vec<_> = lines.iter().map(|line| classifier.classify(line)).collect();
        let actual = check_reward_and_chat(
            &path,
            &lines,
            profile,
            &kinds,
            parts[4] == "1",
            allowed.as_ref(),
            &|_, rule| rule == parts[3],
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
            "{path} {text:?} target={} suppressed={}",
            parts[2],
            parts[3]
        );
        count += 1;
    }
    assert!(count > 1_000);
}
