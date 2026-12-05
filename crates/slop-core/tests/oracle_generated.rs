use slop_core::generated::{gitattr_glob_matches, is_generated_file, GeneratedOptions};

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
fn generated_exemptions_match_node() {
    let fixtures = include_str!("../../../tests/oracle/v2-generated.tsv");
    let mut count = 0;
    for line in fixtures.lines().filter(|s| !s.starts_with('#')) {
        let fields: Vec<_> = line.split('\t').collect();
        assert_eq!(fields.len(), 5);
        let a = decode(fields[1]);
        let b = decode(fields[2]);
        let actual = match fields[0] {
            "glob" => gitattr_glob_matches(&a, &b),
            "file" => is_generated_file(
                &a,
                &b,
                &GeneratedOptions {
                    scan_generated: fields[3] == "scan",
                    ..Default::default()
                },
            ),
            other => panic!("unknown fixture {other}"),
        };
        assert_eq!(
            actual,
            fields[4] == "1",
            "{} {a:?} {b:?} {}",
            fields[0],
            fields[3]
        );
        count += 1;
    }
    assert!(count > 1_000);
}

#[test]
fn excludes_gitattr_and_scan_generated_precedence() {
    let paths = vec!["vendor/generated".to_owned()];
    let attrs = vec![slop_core::generated::GitAttribute {
        pattern: "*.min.js".to_owned(),
        generated: true,
    }];
    let opts = GeneratedOptions {
        generated_paths: &paths,
        git_attributes: &attrs,
        scan_generated: false,
        root: None,
    };
    assert!(is_generated_file("vendor/generated/a.ts", "", &opts));
    assert!(!is_generated_file("vendor/generated-other/a.ts", "", &opts));
    assert!(is_generated_file("src/a.min.js", "", &opts));
    assert!(!is_generated_file("src/a.ts", "", &opts));
    let scan = GeneratedOptions {
        scan_generated: true,
        ..opts
    };
    assert!(!is_generated_file(
        "vendor/generated/a.ts",
        "// @generated",
        &scan
    ));
}

#[test]
fn load_attributes_handles_flags_and_bad_utf8() {
    use slop_core::generated::load_gitattributes;
    use std::{
        fs,
        time::{SystemTime, UNIX_EPOCH},
    };
    let path = std::env::temp_dir().join(format!(
        "slop-attrs-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&path).unwrap();
    assert!(load_gitattributes(&path).unwrap().is_empty());
    let mut text = b"# note\n*.pb.go linguist-generated\nfoo/ linguist-generated=true\nbar -linguist-generated\nbad".to_vec();
    text.extend_from_slice(&[0xff]);
    text.extend_from_slice(b".js linguist-generated\n");
    fs::write(path.join(".gitattributes"), text).unwrap();
    assert!(load_gitattributes(&path).is_err());
    fs::write(path.join(".gitattributes"), "# note\n*.pb.go linguist-generated\nfoo/ linguist-generated=true\nbar -linguist-generated\n").unwrap();
    let attrs = load_gitattributes(&path).unwrap();
    assert_eq!(
        attrs
            .iter()
            .map(|a| (&*a.pattern, a.generated))
            .collect::<Vec<_>>(),
        [("*.pb.go", true), ("foo/", true), ("bar", false)]
    );
    assert!(gitattr_glob_matches(&attrs[0].pattern, "src/a.pb.go"));
    assert!(!gitattr_glob_matches(&attrs[1].pattern, "foo/x/a"));
    fs::remove_dir_all(path).unwrap();
}

#[test]
fn expensive_attributes_do_not_grant_an_exemption() {
    use slop_core::generated::{gitattr_work_within_limit, is_generated_file, GeneratedOptions};
    let patterns = vec!["*".repeat(512); 1024];
    let path = format!("{}.ts", "x".repeat(500));
    assert!(!gitattr_work_within_limit(&patterns, &path));
    let options = GeneratedOptions {
        git_attributes: &patterns
            .iter()
            .map(|p| slop_core::generated::GitAttribute {
                pattern: p.clone(),
                generated: true,
            })
            .collect::<Vec<_>>(),
        ..Default::default()
    };
    assert!(!is_generated_file(&path, "const x = 1", &options));
}
