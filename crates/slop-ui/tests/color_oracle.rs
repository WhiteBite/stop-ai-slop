use slop_ui::color::{contrast_ratio, parse_color, relative_luminance, Color};
use std::collections::HashMap;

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
fn assert_number(actual: f64, expected: &str) {
    let expected: f64 = expected.parse().unwrap();
    assert!(
        (actual.is_nan() && expected.is_nan())
            || (actual - expected).abs() <= 1e-12 * expected.abs().max(1.0),
        "{actual:?} != {expected:?}"
    );
}
fn check_color(actual: Option<Color>, expected: &str) {
    if expected == "-" {
        assert!(actual.is_none(), "unexpected color {actual:?}");
        return;
    }
    let actual = actual.expect("missing color");
    let fields: Vec<_> = expected.split(',').collect();
    for (actual, expected) in [actual.r, actual.g, actual.b, actual.a]
        .into_iter()
        .zip(fields)
    {
        assert_number(actual, expected);
    }
}
#[test]
fn css_colors_and_contrast_match_node() {
    let vars = HashMap::from([
        ("--primary".into(), "#336699".into()),
        ("--alias".into(), "var(--primary)".into()),
        ("--transparent".into(), "rgba(0,0,0,0)".into()),
    ]);
    let mut count = 0;
    for row in include_str!("../../../tests/oracle/v2-ui-colors.tsv")
        .lines()
        .filter(|s| !s.starts_with('#'))
    {
        let p: Vec<_> = row.split('\t').collect();
        let fg_raw = decode(p[0]);
        let bg_raw = decode(p[1]);
        let fg = parse_color(&fg_raw, &vars);
        let bg = parse_color(&bg_raw, &vars);
        check_color(fg, p[2]);
        check_color(bg, p[3]);
        if p[4] != "-" {
            assert_number(relative_luminance(fg.unwrap()), p[4]);
        }
        let ratio = contrast_ratio(fg, bg);
        if p[5] == "-" {
            assert!(ratio.is_none(), "{fg_raw:?} {bg_raw:?}: {ratio:?}");
        } else {
            assert_number(ratio.unwrap(), p[5]);
        }
        count += 1;
    }
    assert!(count >= 500);
}
#[test]
fn cyclic_variables_do_not_overflow_the_stack() {
    let vars = HashMap::from([("--x".into(), "var(--x)".into())]);
    assert!(parse_color("var(--x)", &vars).is_none());
}
