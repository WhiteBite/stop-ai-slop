use slop_core::cross_reference::is_cross_file_ref;

#[test]
fn file_references_match_node() {
    let fixtures = include_str!("../../../tests/oracle/v2-cross-reference.tsv");
    let mut count = 0;
    for line in fixtures.lines().filter(|line| !line.starts_with('#')) {
        let (hex, expected) = line.split_once('\t').unwrap();
        let bytes: Vec<_> = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect();
        let text = String::from_utf8(bytes).unwrap();
        assert_eq!(is_cross_file_ref(&text), expected == "1", "{text:?}");
        count += 1;
    }
    assert!(count > 30_000);
}
