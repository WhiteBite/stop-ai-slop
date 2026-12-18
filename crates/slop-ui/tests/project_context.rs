use slop_ui::{checks::token_problem_findings, project::load_project};
use std::{
    fs,
    path::{Path, PathBuf},
};

fn fixture(files: &[(&str, &str)]) -> (PathBuf, PathBuf) {
    let root = std::env::temp_dir().join(format!(
        "slop-ui-project-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    for (name, body) in files {
        let path: PathBuf = root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
    }
    let guard = root.clone();
    (root, guard)
}

fn token<'a>(
    ctx: &'a slop_ui::checks::ProjectContext,
    name: &str,
) -> Option<&'a slop_ui::checks::DesignToken> {
    ctx.tokens.iter().find(|(k, _)| k == name).map(|(_, t)| t)
}

#[test]
fn design_md_prose_does_not_waive() {
    let (root, _) = fixture(&[(
        "DESIGN.md",
        "# Guide\nDo not use purple in this product.\nNever use violet gradients.\n",
    )]);
    let ctx = load_project(&root, &[]).unwrap();
    assert!(!ctx.allow_tokens.contains("purple"));
    assert!(!ctx.allow_tokens.contains("violet"));
    fs::remove_dir_all(&root).ok();
}

#[test]
fn design_md_palette_table_waives() {
    let (root, _) = fixture(&[(
        "DESIGN.md",
        "# Brand\n## Palette\n| token | value |\n| accent | purple |\n| ink | #111111 |\n",
    )]);
    let ctx = load_project(&root, &[]).unwrap();
    assert!(ctx.allow_tokens.contains("purple"));
    let accent = token(&ctx, "accent").expect("accent token");
    assert_eq!(accent.kind, "design-md");
    assert_eq!(accent.source, "DESIGN.md");
    assert_eq!(accent.group.as_deref(), Some("palette"));
    fs::remove_dir_all(&root).ok();
}

#[test]
fn dtcg_aliases_resolve() {
    let (root, _) = fixture(&[(
        "tokens.json",
        r##"{"color":{"brand":{"$value":"#ffffff","$type":"color"},"alias":{"$value":"{color.brand}"},"deep":{"$value":"{color.alias}"}}}"##,
    )]);
    let ctx = load_project(&root, &[]).unwrap();
    assert_eq!(token(&ctx, "color.alias").unwrap().value, "#ffffff");
    assert_eq!(token(&ctx, "color.deep").unwrap().value, "#ffffff");
    assert_eq!(
        token(&ctx, "color.brand").unwrap().r#type.as_deref(),
        Some("color")
    );
    assert_eq!(token(&ctx, "color.brand").unwrap().kind, "dtcg");
    fs::remove_dir_all(&root).ok();
}

#[test]
fn tailwind_config_extracted() {
    let (root, _) = fixture(&[(
        "tailwind.config.js",
        r##"module.exports = { theme: { extend: { colors: { primary: "#ff0000", brand: { 50: "#eeeeee" } }, fontSize: { "2xl": "1.5rem" } } } }"##,
    )]);
    let ctx = load_project(&root, &[]).unwrap();
    assert_eq!(
        token(&ctx, "tailwind.colors.primary").unwrap().value,
        "#ff0000"
    );
    assert_eq!(
        token(&ctx, "tailwind.colors.brand.50").unwrap().value,
        "#eeeeee"
    );
    assert_eq!(
        token(&ctx, "tailwind.fontSize.2xl").unwrap().value,
        "1.5rem"
    );
    fs::remove_dir_all(&root).ok();
}

#[test]
fn missing_files_yield_empty_context_and_broken_json_is_reported() {
    let (root, _) = fixture(&[("tokens.json", "{not json")]);
    let ctx = load_project(&root, &[]).unwrap();
    assert!(ctx.tokens.is_empty());
    assert_eq!(ctx.problems.len(), 1);
    assert_eq!(ctx.problems[0].rel, "tokens.json");
    let findings = token_problem_findings(&ctx);
    assert_eq!(findings.len(), 1);
    assert_eq!(findings[0].rule, "ui/token-file-unparseable");
    assert_eq!(findings[0].severity, slop_core::Severity::Advisory);
    fs::remove_dir_all(&root).ok();
    let empty = Path::new("definitely-not-a-real-dir-xyz");
    let ctx = load_project(empty, &[]).unwrap();
    assert!(ctx.tokens.is_empty());
    assert!(ctx.problems.is_empty());
}
