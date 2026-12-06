#!/usr/bin/env node
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { checkUnresolvedImports } from "../src/drift/checks.mjs"
import { collectFiles } from "../src/runtime/git.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-drift-imports.json", import.meta.url))
const cases = [
  { name: "js", files: {
    "package.json": '{"name":"app","dependencies":{"declared":"1","@scope/pkg":"1"}}',
    "tsconfig.json": '{"compilerOptions":{"baseUrl":".","paths":{"@app/*":["src/*"],"fixed":["src/ok"]}}}',
    "src/app.ts": `import a from "./ok.js"\nimport b from "./missing?raw"\nimport c from "@app/ok"\nimport d from "@app/absent"\nimport e from "fixed"\nimport f from "declared/sub"\nimport g from "@scope/pkg/sub"\nimport h from "missing-package/sub"\nimport i from "node:fs"\nimport j from "fs/promises"\nimport k from "installed"\nimport l from "#private"\nimport m from "./assets.json"\n`,
    "src/ok.ts": "export default 1\n", "src/assets.json": "{}", "node_modules/installed/index.js": "module.exports = 1",
    "nested/package.json": '{"devDependencies":{"nested":"1"}}',
    "nested/index.js": 'import "nested"\nimport "declared"\nimport "unknown"\n',
  } },
  { name: "python", files: {
    "requirements.txt": "requests>=2\nmy-lib==1\n", "pyproject.toml": '[project]\ndependencies = ["numpy>=1"]\n',
    "src/main.py": 'import os\nimport requests\nimport numpy\nimport missing\nfrom .local import x\nfrom .absent import y\nimport helpers\n',
    "src/local.py": "x = 1\n", "src/helpers/__init__.py": "",
  } },
  { name: "rust", files: {
    "Cargo.toml": '[package]\nname = "app"\n[dependencies]\nserde = "1"\n',
    "src/main.rs": 'mod present;\nmod missing;\nuse std::path::Path;\nuse serde::Value;\nuse unknown::Thing;\nextern crate absent;\n',
    "src/present.rs": "", "other/Cargo.toml": '[dependencies]\nother = "1"\n',
    "other/main.rs": 'use serde::Value;\nuse other::Thing;\n',
  } },
  { name: "go", files: {
    "go.mod": 'module example.org/app\n\nrequire (\n example.org/declared v1.0.0\n)\n',
    "main.go": 'package main\nimport (\n "fmt"\n "example.org/app/local"\n "example.org/app/missing"\n "example.org/declared/sub"\n "example.org/absent/pkg"\n)\n',
    "local/file.go": "package local\n",
  } },
  { name: "no-manifest", files: { "app.js": 'import "no-pkg"\nimport "./gone"\n', "a.py": 'import unknown\nfrom .missing import x\n', "main.rs": 'use unknown::Item;\nmod missing;\n', "main.go": 'package main\nimport "example.org/missing"\n' } },
  { name: "changed", changed: ["src/one.js"], files: { "package.json": "{}", "src/one.js": 'import "absent"\n', "src/two.js": 'import "other"\n' } },
]
const root = mkdtempSync(join(tmpdir(), "slop-drift-imports-"))
try {
  for (const c of cases) {
    const dir = join(root, c.name)
    for (const [path, text] of Object.entries(c.files)) { const abs = join(dir, path); mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, text) }
    c.records = collectFiles([dir], dir, []).map(abs => relative(dir, abs).replaceAll("\\", "/"))
    c.expected = checkUnresolvedImports([dir], dir, { changedFiles: c.changed ? new Set(c.changed) : null })
  }
  const content = JSON.stringify({ cases }) + "\n"
  if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-drift-import-fixtures: wrote fixtures") }
  else if (process.argv[2] === "--check") { if (readFileSync(target, "utf8") !== content) { console.error("gen-drift-import-fixtures: out of sync"); process.exitCode = 1 } else console.log("gen-drift-import-fixtures: in sync") }
  else { console.error("usage: gen-drift-import-fixtures.mjs --write | --check"); process.exitCode = 2 }
} finally { rmSync(root, { recursive: true, force: true }) }
