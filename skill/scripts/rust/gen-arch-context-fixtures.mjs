#!/usr/bin/env node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { buildImportContext, detectBarrelTarget, loadGoModule, loadTsConfigPaths } from "../src/arch/imports.mjs"
const target = fileURLToPath(new URL("../../../tests/oracle/v2-arch-context.json", import.meta.url))
const root = mkdtempSync(join(tmpdir(), "slop-arch-context-"))
const tsTexts = [
  "{}", "", "null", "[]", "not json", '{ "compilerOptions": { "baseUrl": "src", "paths": {"@/*": ["lib/*", "../shared/*"], "exact": ["a.ts"], "bad": [], "onlyBad": [5, null]} } }',
  '{/* comment */ "compilerOptions": {"baseUrl":".", "paths":{"@/*":["src/*",],},},}',
  '{"compilerOptions":{"baseUrl":"https://x/y","paths":{"url":["//notcomment/*"], "x":["a/*"]}}}',
  '{"compilerOptions":{"paths":{"10":["ten"],"2":["two"],"x":["x"],"1":["one"]}}}',
  '{"compilerOptions":{"baseUrl":42,"paths":[["one"],"bad",[false,"two"]]}}',
  '{"compilerOptions":{"paths":{"*/tail/*":["x/*/*"],"*": ["*"], "ignore": true}}}',
  '{"compilerOptions":{"baseUrl":"comma, }", "paths":{}}}',
]
const goTexts = ["", "module example.org/app\n", "// module nope\nmodule example.org/yes // comment\n", " module no\nmodule\tfoo/bar\n", "module\nfoo/bar\n", "module café\r\n", "module\u00a0space\u00a0end", "moduleName nope"]
const files = ["src/index.ts", "src/a.ts", "src/b.ts", "src/c.tsx", "src/sub/index.ts", "src/weird.js"]
const barrelTexts = [
  '', 'export * from "./a"', 'export { A, B as C } from "./b";',
  '// comment\nexport * from "./a"\n/* comment */ export {B} from "./b";',
  'export * from "./a"\nexport * from "./missing"', 'export * from "./missing"',
  'export { } from "./a"', 'export {} from "./a"', 'export * as foo from "./a"',
  'export type {A} from "./a"', 'export * from "./a"; export * from "./b"',
  'export * from "./sub"\nexport * from "./c.jsx"', '/* ignored */\nexport * from "./a" // hi',
  'export * from "./a"\nconst x = 1', 'export * from "./a"\nexport * from "./a"',
  'export * from \'./a"', 'export {\nA\n} from "./a"', 'export * from "@/a"',
]
try {
  const tsCases = tsTexts.map((text) => { writeFileSync(join(root, "tsconfig.json"), text); return { text, expected: loadTsConfigPaths(root) } })
  rmSync(join(root, "tsconfig.json"))
  const goCases = goTexts.map((text) => { writeFileSync(join(root, "go.mod"), text); return { text, expected: loadGoModule(root) } })
  const ctx = buildImportContext(root, files)
  const barrels = []
  for (const rel of ["src/index.ts", "src/index.js", ".ts", "src/a.py"]) for (const text of barrelTexts) barrels.push({ rel, text, expected: detectBarrelTarget(rel, text, ctx) })
  const content = JSON.stringify({ tsCases, goCases, files, barrels }) + "\n"
  if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-arch-context-fixtures: wrote fixtures") }
  else if (process.argv[2] === "--check") {
    if (readFileSync(target, "utf8") !== content) { console.error("gen-arch-context-fixtures: out of sync"); process.exitCode = 1 }
    else console.log("gen-arch-context-fixtures: in sync")
  } else { console.error("usage: gen-arch-context-fixtures.mjs --write | --check"); process.exitCode = 2 }
} finally { rmSync(root, { recursive: true, force: true }) }
