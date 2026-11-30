use slop_core::{baseline::fingerprint, Finding, Severity};

fn unhex(s: &str) -> String {
    assert_eq!(s.len() % 2, 0);
    let bytes = (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect();
    String::from_utf8(bytes).unwrap()
}

#[test]
fn oracle_finding_fingerprints_match() {
    let fixtures = include_str!("../../../tests/oracle/v2-fingerprints.tsv");
    let mut tested = 0;
    for line in fixtures.lines().filter(|line| !line.starts_with('#')) {
        let fields: Vec<_> = line.split('\t').collect();
        assert_eq!(fields.len(), 4);
        let finding = Finding::new(
            "fixture",
            fields[1],
            Severity::Error,
            1,
            fields[3].split(',').map(unhex).collect(),
        );
        assert_eq!(fingerprint(&finding), fields[2], "{}", fields[0]);
        tested += 1;
    }
    assert!(tested > 0);
}
