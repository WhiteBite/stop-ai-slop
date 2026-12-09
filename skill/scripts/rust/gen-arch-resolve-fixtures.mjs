#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { resolveLocalImport } from "../src/arch/imports.mjs"
import { runGenerator } from "../lib/run-generator.mjs"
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
const nestedFiles = [
  "src/util.ts", "src/main.ts",
  "packages/app/tsconfig.json", "packages/app/src/main.ts", "packages/app/src/lib.ts", "packages/app/src/deep/inner.ts",
  "packages/lib/src/shared.ts", "packages/lib/src/index.ts",
]
const nestedScopes = [
  { dir: ".", baseUrl: ".", entries: [{ prefix: "@root/", suffix: "", hasWildcard: true, targets: ["src/*"] }] },
  { dir: "packages/app", baseUrl: ".", entries: [{ prefix: "@app/", suffix: "", hasWildcard: true, targets: ["src/*"] }] },
  { dir: "packages/lib", baseUrl: ".", entries: [] },
]
const nestedCtx = {
  root: "/repo",
  fileSet: new Set(nestedFiles),
  tsPaths: { baseUrl: ".", entries: nestedScopes[0].entries },
  tsScopes: new Map(nestedScopes.map((s) => [s.dir, { baseUrl: s.baseUrl, entries: s.entries }])),
  goModule: null,
  goPkgEntry: new Map(),
}
const nestedFroms = ["src/main.ts", "packages/app/src/main.ts", "packages/app/src/deep/inner.ts", "packages/lib/src/shared.ts"]
const nestedSpecs = ["@root/util", "@app/lib", "@app/deep/inner", "./lib", "../lib", "../../lib/src/shared", "@app/missing"]
const nestedCases = []
for (const from of nestedFroms) for (const spec of nestedSpecs) nestedCases.push({ from, spec, lang: "js", expected: resolveLocalImport(from, "js", spec, nestedCtx) })
const content = JSON.stringify({ files, entries, cases, nested: { files: nestedFiles, scopes: nestedScopes, cases: nestedCases } }) + "\n"
runGenerator({ name: "gen-arch-resolve-fixtures", target, content })
