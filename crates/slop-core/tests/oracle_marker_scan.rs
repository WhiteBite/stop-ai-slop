use std::collections::HashSet;

use slop_core::{
    baseline::fingerprint,
    marker_scan::{detect_markers, detect_selected, MarkerOptions},
    profiles::profile_for,
    sha256::hex,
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

fn compare(fixtures: &str, combined: bool) {
    let mut count = 0;
    for row in fixtures.lines().filter(|s| !s.starts_with('#')) {
        let fields: Vec<_> = row.split('\t').collect();
        assert_eq!(fields.len(), 7);
        let file = decode(fields[0]);
        let text = decode(fields[1]);
        let lines: Vec<_> = text.split('\n').collect();
        let suppressed = (fields[4] != "-").then(|| {
            fields[4]
                .split(',')
                .map(str::to_owned)
                .collect::<HashSet<_>>()
        });
        let max_length = (fields[3] != "-").then(|| fields[3].parse().unwrap());
        let ticket_pattern =
            (fields[5] != "-").then(|| regress::Regex::new(&decode(fields[5])).unwrap());
        let detector = if combined {
            detect_selected
        } else {
            detect_markers
        };
        let findings = detector(
            &file,
            &lines,
            profile_for(&file).unwrap(),
            &MarkerOptions {
                diff_mode: fields[2] == "1",
                file_suppressed: suppressed.as_ref(),
                max_length,
                ticket_pattern: ticket_pattern.as_ref(),
            },
        );
        let actual = findings
            .iter()
            .map(|f| {
                let reason = f.reason.as_ref().map_or("-".into(), |r| hex(r.as_bytes()));
                format!(
                    "{}~{}~{}~{}~{}",
                    f.line_no,
                    f.rule,
                    f.severity.as_str(),
                    reason,
                    fingerprint(f)
                )
            })
            .collect::<Vec<_>>()
            .join(";");
        assert_eq!(
            if actual.is_empty() { "-" } else { &actual },
            fields[6],
            "{file} {text:?} diff={} max={} suppress={}",
            fields[2],
            fields[3],
            fields[4]
        );
        count += 1;
    }
    assert!(count > 1_000);
}

#[test]
fn comment_marker_findings_match_node() {
    compare(
        include_str!("../../../tests/oracle/v2-marker-scan.tsv"),
        false,
    );
}

#[test]
fn selected_findings_match_node_in_order() {
    compare(
        include_str!("../../../tests/oracle/v2-selected-scan.tsv"),
        true,
    );
}
