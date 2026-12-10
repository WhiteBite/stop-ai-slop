use slop_core::{baseline::fingerprint, sha256::hex};
use slop_integrity::file::{check_integrity_file, FileOptions};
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
fn file_integrity_matches_node() {
    let fixture = include_str!("../../../tests/oracle/v2-integrity-file.tsv");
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
        let actual = check_integrity_file(
            &path,
            &lines,
            &FileOptions {
                only_lines: allowed.as_ref(),
                ignore_directives: parts[3] == "1",
            },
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
            parts[4],
            "{path} {text:?} target={} ignore={}",
            parts[2],
            parts[3]
        );
        count += 1;
    }
    assert!(count > 4_000);
}

#[test]
fn unicode_filenames_do_not_panic() {
    for name in [
        "café.ts",
        "файл.ts",
        "\u{6587}\u{4ef6}.ts",
        "🚀.ts",
        "café.pyi",
    ] {
        assert!(
            check_integrity_file(name, &["const x = 1"], &FileOptions::default()).is_empty(),
            "{name}"
        );
    }
}
