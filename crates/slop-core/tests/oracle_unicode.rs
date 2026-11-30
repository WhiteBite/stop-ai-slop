use slop_core::{
    sha256::hex,
    unicode::{bidi_hit, bidi_mark_hit, cjk_adjacent, strip_bad_invisibles, zero_width_hit},
};

fn unhex(s: &str) -> String {
    let bytes = (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect();
    String::from_utf8(bytes).unwrap()
}

#[test]
fn unicode_markers_and_fix_match_node() {
    let data = include_str!("../../../tests/oracle/v2-unicode.tsv");
    let mut count = 0;
    for line in data.lines().filter(|s| !s.starts_with('#')) {
        let f: Vec<_> = line.split('\t').collect();
        assert_eq!(f.len(), 8);
        let text = unhex(f[0]);
        let idx = f[1].parse::<usize>().unwrap();
        let comment = if f[2] == "-" {
            None
        } else {
            Some(f[2].parse::<usize>().unwrap())
        };
        assert_eq!(zero_width_hit(&text, Some(idx)), f[3] == "1", "{text:?}");
        assert_eq!(bidi_hit(&text), f[4] == "1", "{text:?}");
        assert_eq!(bidi_mark_hit(&text), f[5] == "1", "{text:?}");
        assert_eq!(cjk_adjacent(&text), f[6] == "1", "{text:?}");
        assert_eq!(
            {
                let value = hex(strip_bad_invisibles(&text, idx, comment).as_bytes());
                if value.is_empty() {
                    "-".to_owned()
                } else {
                    value
                }
            },
            f[7],
            "{text:?} {idx} {comment:?}"
        );
        count += 1;
    }
    assert!(count >= 500);
}
