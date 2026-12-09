use slop_core::{
    classify::{LineClassifier, LineKind},
    profiles::profile_for,
    suppression::{collect_suppressions, collect_suppressions_with_model, LineClass, SuppressionModel},
};
use std::collections::HashSet;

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
fn ids(value: &Option<HashSet<String>>) -> String {
    match value {
        None => "*".into(),
        Some(ids) if ids.is_empty() => "_".into(),
        Some(ids) => {
            let mut v: Vec<_> = ids.iter().cloned().collect();
            v.sort();
            v.join(",")
        }
    }
}

#[test]
fn suppression_semantics_match_node() {
    let text = include_str!("../../../tests/oracle/v2-suppression.tsv");
    let mut count = 0;
    for row in text.lines().filter(|s| !s.starts_with('#')) {
        let f: Vec<_> = row.split('\t').collect();
        assert_eq!(f.len(), 7);
        let path = decode(f[0]);
        let text = decode(f[1]);
        let profile = profile_for(&path).unwrap();
        let lines: Vec<_> = text.split('\n').collect();
        let mut classifier = LineClassifier::new(profile);
        let kinds: Vec<_> = lines.iter().map(|line| classifier.classify(line)).collect();
        let classes: Vec<_> = kinds
            .iter()
            .map(|&kind| LineClass {
                doc: kind == LineKind::Doc,
                literal: kind == LineKind::Literal,
            })
            .collect();
        let s = collect_suppressions(&lines, &classes, profile, f[2] == "1");
        assert_eq!(s.file_all, f[3] == "1", "{text}");
        assert_eq!(ids(&s.file_scoped), f[4], "{text}");
        let mut per: Vec<_> = s.per_line.iter().collect();
        per.sort_by_key(|(line, _)| **line);
        let per = per
            .iter()
            .map(|(line, rules)| format!("{line}:{}", ids(rules)))
            .collect::<Vec<_>>()
            .join(";");
        assert_eq!(if per.is_empty() { "-" } else { &per }, f[5], "{text}");
        let own = s
            .self_suppress
            .iter()
            .map(usize::to_string)
            .collect::<Vec<_>>()
            .join(",");
        assert_eq!(if own.is_empty() { "-" } else { &own }, f[6], "{text}");
        count += 1;
    }
    assert!(count >= 30);
}

#[test]
fn literal_lines_and_diff_blanket_ignores_do_not_hide_findings() {
    let profile = profile_for("a.ts").unwrap();
    let lines = [
        "// stop-ai-slop-ignore-file",
        "// stop-ai-slop-ignore-next-line",
        "// bad",
    ];
    let classes = [
        LineClass {
            doc: false,
            literal: true,
        },
        LineClass::default(),
        LineClass::default(),
    ];
    let s = collect_suppressions(&lines, &classes, profile, true);
    assert!(!s.file_all);
    assert_eq!(s.self_suppress, [2]);
    assert!(!s.suppresses("changelog-marker", 3));
}

#[test]
fn strict_model_requires_canonical_reason_and_rule_ids() {
    let profile = profile_for("a.ts").unwrap();
    let lines = [
        "// stop-ai-slop-ignore-next-line vend/step-numbered",
        "// Step 1: explain the migration",
        "// stop-ai-slop-ignore-next-line vend/step-numbered -- reviewed grandfathered migration marker",
        "// Step 2: explain the migration",
    ];
    let classes = [LineClass::default(); 4];
    let legacy = collect_suppressions_with_model(
        &lines,
        &classes,
        profile,
        false,
        SuppressionModel::Legacy,
    );
    assert!(legacy.suppresses("vend/step-numbered", 2));
    assert!(legacy.self_suppress.is_empty());
    let strict = collect_suppressions_with_model(
        &lines,
        &classes,
        profile,
        false,
        SuppressionModel::Strict,
    );
    assert!(!strict.suppresses("vend/step-numbered", 2));
    assert!(strict.suppresses("vend/step-numbered", 4));
    assert_eq!(strict.self_suppress, [1]);
}

#[test]
#[should_panic(expected = "each line requires a classification")]
fn missing_classification_fails_closed() {
    collect_suppressions(
        &["// stop-ai-slop-ignore-file"],
        &[],
        profile_for("a.ts").unwrap(),
        false,
    );
}
