use slop_core::why::has_why_marker;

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
fn why_markers_match_node() {
    let fixtures = include_str!("../../../tests/oracle/v2-why.tsv");
    let mut count = 0;
    for row in fixtures.lines().filter(|s| !s.starts_with('#')) {
        let (text, expected) = row.split_once('\t').unwrap();
        let text = decode(text);
        assert_eq!(has_why_marker(&text), expected == "1", "{text:?}");
        count += 1;
    }
    assert!(count > 900);
}
