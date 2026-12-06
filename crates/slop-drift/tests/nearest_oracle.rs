use serde_json::{json, Value};
use slop_drift::manifests::{declared_js_packages, nearest_cargo_deps, nearest_js_packages};
#[test]
fn nearest_manifests_match_node() {
    let data: Value =
        serde_json::from_str(include_str!("../../../tests/oracle/v2-drift-nearest.json")).unwrap();
    let root = std::fs::canonicalize(std::env::temp_dir())
        .unwrap()
        .join(format!("slop-drift-nearest-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    for (rel, content) in data["files"].as_object().unwrap() {
        let path = root.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content.as_str().unwrap()).unwrap();
    }
    for c in data["cases"].as_array().unwrap() {
        let rel = c["rel"].as_str().unwrap();
        let packages = nearest_js_packages(&root, rel);
        let dirs: Vec<String> = packages
            .iter()
            .map(|(p, _)| {
                p.strip_prefix(&root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/")
            })
            .map(|p| if p.is_empty() { ".".into() } else { p })
            .collect();
        let mut names: Vec<String> =
            declared_js_packages(&packages.into_iter().map(|(_, v)| v).collect::<Vec<_>>())
                .into_iter()
                .collect();
        names.sort_by(|a, b| slop_core::cmp_js_strings(a, b));
        let cargo = nearest_cargo_deps(&root, rel);
        let mut crates: Vec<String> = cargo.crates.into_iter().collect();
        crates.sort_by(|a, b| slop_core::cmp_js_strings(a, b));
        assert_eq!(json!(dirs), c["packageDirs"], "dirs {rel}");
        assert_eq!(json!(names), c["names"], "names {rel}");
        assert_eq!(
            json!({"hasManifest":cargo.has_manifest,"crates":crates}),
            c["cargo"],
            "cargo {rel}"
        );
    }
    std::fs::remove_dir_all(root).unwrap();
}
