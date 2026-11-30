use slop_core::classify::LineClassifier;
use slop_core::profiles::{
    by_name, comment_lines, inline_marker_at, is_code_path, is_comment_line, profile_for,
};

fn unhex(s: &str) -> String {
    assert_eq!(s.len() % 2, 0);
    let bytes = (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect();
    String::from_utf8(bytes).unwrap()
}

#[test]
fn profiles_match_node_vectors() {
    let fixtures = include_str!("../../../tests/oracle/v2-profiles.tsv");
    let mut count = 0;
    for line in fixtures.lines().filter(|s| !s.starts_with('#')) {
        let cols: Vec<_> = line.split('\t').collect();
        assert_eq!(cols.len(), 4);
        let key = unhex(cols[1]);
        let actual = match cols[0] {
            "path" => profile_for(&key).map_or("-", |p| p.name).to_owned(),
            "comment" => if is_comment_line(&unhex(cols[2]), by_name(&key).unwrap()) {
                "1"
            } else {
                "0"
            }
            .to_owned(),
            "inline" => inline_marker_at(&unhex(cols[2]), by_name(&key).unwrap()).map_or_else(
                || "-".to_owned(),
                |m| {
                    format!(
                        "{}:{}",
                        m.utf16_offset,
                        slop_core::sha256::hex(m.marker.as_bytes())
                    )
                },
            ),
            "classify" => {
                let text = unhex(cols[2]);
                let mut classifier = LineClassifier::new(by_name(&key).unwrap());
                text.split('\n')
                    .map(|line| classifier.classify(line).as_str())
                    .collect::<Vec<_>>()
                    .join(",")
            }
            "lines" => {
                let text = unhex(cols[2]);
                let lines: Vec<_> = text.split('\n').collect();
                {
                    let value = slop_core::sha256::hex(
                        comment_lines(&lines, by_name(&key).unwrap())
                            .join("\n")
                            .as_bytes(),
                    );
                    if value.is_empty() {
                        "-".to_owned()
                    } else {
                        value
                    }
                }
            }
            other => panic!("unknown fixture kind {other}"),
        };
        assert_eq!(actual, cols[3], "{} / {:?} / {:?}", cols[0], key, cols[2]);
        count += 1;
    }
    assert!(count > 2_000, "not enough vectors: {count}");
}

#[test]
fn skip_segments_are_exact_and_cli_aware() {
    assert!(!is_code_path("src/node_modules/a.ts", false));
    assert!(!is_code_path("src\\target\\a.rs", true));
    assert!(is_code_path("src/node_modules_extra/a.ts", true));
    assert!(is_code_path("coverage/a.ts", false));
    assert!(!is_code_path("coverage/a.ts", true));
    assert!(!is_code_path(".git/a.rs", true));
    assert!(!is_code_path("unknown.bin", true));
}
