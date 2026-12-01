#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { resolveLocalImport } from "../src/arch/imports.mjs"
const target = fileURLToPath(new URL("../../../tests/oracle/v2-arch-resolve.json", import.meta.url))
const files = ["src/a.ts", "src/a.tsx", "src/b/index.ts", "src/b/index.js", "src/js.mts", "src/c.cts", "src/sub/item.tsx", "src/lib.py", "src/pkg/__init__.py", "pkg/local.py", "pkg/inner/main.py", "pkg/inner/child.rs", "src/lib.rs", "src/foo.rs", "src/foo/mod.rs", "src/foo/bar.rs", "src/foo/baz/mod.rs", "go/main.go", "go/a_test.go", "go/a.go", "go/b.go", "root.go", "external.ts", "../outside.ts"]
const entries = [
  { prefix: "@/", suffix: "", hasWildcard: true, targets: ["missing/*", "src/*"] },
  { prefix: "#root", suffix: "", hasWildcard: false, targets: ["external.ts"] },
  { prefix: "special/", suffix: ".js", hasWildcard: true, targets: ["src/sub/*"] },
]
const ctx = { root: "/repo", fileSet: new Set(files), tsPaths: { baseUrl: ".", entries }, goModule: "example.org/app", goPkgEntry: new Map([["go", "go/main.go"], [".", "root.go"]]) }
const paths = ["src/main.ts", "src/foo/main.ts", "src/lib.rs", "src/foo/bar.rs", "pkg/inner/main.py", "main.py", "src/main.go"]
const specs = [".", "..", "./a", "./a.js", "./b", "../a", "../outside", "../../outside", "./js.mjs", "./c.cjs", "./sub/item.jsx", "@/a", "@/b", "#root", "special/item.js", "unknown", "lib", "pkg", "pkg.local", ".local", "..local", "...pkg.local", "src.pkg", "example.org/app", "example.org/app/go", "example.org/appxgo", "mod::foo", "mod::child", "crate::foo::bar::Thing", "crate::foo::baz", "super::foo", "std::path"]
const cases = []
for (const from of paths) for (const spec of specs) for (const lang of ["js", "py", "go", "rs", "unknown"]) cases.push({ from, spec, lang, expected: resolveLocalImport(from, lang, spec, ctx) })
const content = JSON.stringify({ files, entries, cases }) + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-arch-resolve-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-arch-resolve-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-arch-resolve-fixtures: in sync")
} else { console.error("usage: gen-arch-resolve-fixtures.mjs --write | --check"); process.exitCode = 2 }
