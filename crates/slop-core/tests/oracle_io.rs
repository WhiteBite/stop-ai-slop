use slop_core::{
    diff::multiset_diff_lines,
    diskio::{decode_text, is_scannable},
    sha256::hex,
};

fn bytes(s: &str) -> Vec<u8> {
    assert_eq!(s.len() % 2, 0);
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

#[test]
fn io_and_edit_deltas_match_node() {
    let data = include_str!("../../../tests/oracle/v2-io.tsv");
    let mut count = 0;
    for line in data.lines().filter(|s| !s.starts_with('#')) {
        let fields: Vec<_> = line.split('\t').collect();
        assert_eq!(fields.len(), 4);
        match fields[0] {
            "decode" => {
                let text = decode_text(&bytes(fields[1]));
                assert_eq!(hex(text.as_bytes()), fields[2], "{}", fields[1]);
                assert_eq!(is_scannable(&text), fields[3] == "1", "{}", fields[1]);
            }
            "diff" => {
                let old = String::from_utf8(bytes(fields[1])).unwrap();
                let new = String::from_utf8(bytes(fields[2])).unwrap();
                let delta = multiset_diff_lines(&old, &new);
                let lines = delta
                    .lines
                    .iter()
                    .map(|s| hex(s.as_bytes()))
                    .collect::<Vec<_>>()
                    .join(",");
                let numbers = delta
                    .line_numbers
                    .iter()
                    .map(usize::to_string)
                    .collect::<Vec<_>>()
                    .join(",");
                assert_eq!(format!("{lines}:{numbers}"), fields[3], "{old:?} / {new:?}");
            }
            kind => panic!("unknown fixture kind {kind}"),
        }
        count += 1;
    }
    assert!(count >= 20);
}
