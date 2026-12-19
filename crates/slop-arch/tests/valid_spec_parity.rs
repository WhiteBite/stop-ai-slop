//! Parity cases for valid_spec whitespace handling; expectations derived from skill/scripts/src/arch/imports.mjs.
use slop_arch::imports::extract_raw_imports;

fn specs(text: &str) -> Vec<(String, String)> {
    extract_raw_imports("src/a.ts", text)
        .imports
        .into_iter()
        .map(|i| (i.spec, i.kind))
        .collect()
}

#[test]
fn relative_spec_with_space_is_valid() {
    assert_eq!(
        specs("import x from \"./b file.ts\""),
        vec![("./b file.ts".to_string(), "import".to_string())]
    );
    assert_eq!(
        specs("import x from \"../a b/mod.js\""),
        vec![("../a b/mod.js".to_string(), "import".to_string())]
    );
    assert_eq!(
        specs("import \"./side effect\""),
        vec![("./side effect".to_string(), "import".to_string())]
    );
    assert_eq!(
        specs("const x = import(\"./dyn amic\")"),
        vec![("./dyn amic".to_string(), "dynamic-import".to_string())]
    );
    assert_eq!(
        specs("const x = require(\"./req uire.js\")"),
        vec![("./req uire.js".to_string(), "require".to_string())]
    );
    assert_eq!(
        specs("export { a } from \"./re export\""),
        vec![("./re export".to_string(), "export".to_string())]
    );
    assert_eq!(
        specs("import x from \"./\tlead-tab\""),
        vec![("./\tlead-tab".to_string(), "import".to_string())]
    );
}

#[test]
fn bare_spec_with_space_is_invalid() {
    assert!(specs("import x from \"has space\"").is_empty());
    assert!(specs("const x = require(\"plain space\")").is_empty());
}

#[test]
fn whitespace_free_and_empty_specs_unchanged() {
    assert_eq!(
        specs("import x from \"./foo\""),
        vec![("./foo".to_string(), "import".to_string())]
    );
    assert!(specs("import x from \"\"").is_empty());
}
