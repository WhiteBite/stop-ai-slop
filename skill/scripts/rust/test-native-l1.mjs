#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { COMMENT_CASES } from "../gen-oracle.mjs"

const candidate = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const nodeCli = fileURLToPath(new URL("../scan.mjs", import.meta.url))
let checks = 0
function run(cmd, args, cwd) {
  const result = spawnSync(cmd, args, { cwd, encoding: "utf8" })
  if (result.error) throw result.error
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}
function compare(dir, args, name) {
  const reference = run(process.execPath, [nodeCli, ...args], dir)
  const actual = run(candidate, args, dir)
  if (reference.status !== actual.status || reference.stdout !== actual.stdout) {
    throw new Error(`${name}: ${JSON.stringify({ args, reference, actual }, null, 2)}`)
  }
  checks++
}
function materialize(files, callback) {
  const dir = mkdtempSync(join(tmpdir(), "slop-native-l1-"))
  try {
    for (const [name, content] of Object.entries(files)) {
      const file = join(dir, name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, content)
    }
    callback(dir)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
for (const c of COMMENT_CASES) {
  materialize({ [c.file]: c.lines.join("\n") + "\n" }, (dir) => {
    for (const format of ["json", "sarif", "agent", "text"]) {
      compare(dir, ["scan", ".", "--format", format], `${c.name}/${format}`)
    }
    compare(dir, ["scan", ".", "--format", "json", "--strict"], `${c.name}/strict`)
  })
}
materialize({
  "src/a.ts": "// was one, now two\nexport const x = 1\n",
  "nested/b.py": "# TODO(#4) tracked\nx = 2\n",
  "node_modules/bad.ts": "// was a, now b\n",
  ".gitattributes": "src/a.ts linguist-generated\n",
}, (dir) => {
  compare(dir, ["scan", ".", "--format", "json"], "generated and ignored directory")
  compare(dir, ["scan", "nested", "--format", "json"], "explicit directory")
  compare(dir, ["scan", "src/a.ts", "--format", "json"], "explicit file")
  const baseline = run(process.execPath, [nodeCli, "scan", ".", "--baseline-write"], dir)
  if (baseline.status !== 0) throw new Error("failed to create baseline")
  compare(dir, ["scan", ".", "--format", "json"], "baseline")
  const init = run("git", ["init", "-q"], dir)
  if (init.status !== 0) throw new Error("git init failed")
  writeFileSync(join(dir, ".gitignore"), "nested/\n")
  compare(dir, ["scan", ".", "--format", "json"], "gitignore")
  const unsupported = run(candidate, ["--integrity", "--format", "json"], dir)
  if (unsupported.status !== 2) throw new Error("unsupported mode must fail closed")
  checks++
  rmSync(join(dir, "stop-ai-slop.baseline.txt"))
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "scanGenerated: true\nrules:\n  changelog-marker: warning\n")
  compare(dir, ["scan", ".", "--format", "json"], "configured severity and generated files")
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "scanGenerated: true\nexcludePaths:\n  - src\nrules:\n  vend/generic-todo: error\n")
  compare(dir, ["scan", ".", "--format", "json"], "configured exclusions")
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "archLayers:\n  - name: domain\n")
  const result = run(candidate, ["scan", ".", "--format", "json"], dir)
  if (result.status !== 2 || !result.stderr.includes("unsupported native config")) throw new Error("unsupported config must fail closed")
  checks++
})

materialize({
  "a.ts": "// ABC-42\n// " + "x".repeat(40) + "\nconst x = 1\n",
  ".stop-ai-slop.yaml": "maxCommentLength: 25\nticketPattern: '[A-Z]+-[0-9]+'\nrules:\n  vend/ticket-ref: error\n",
}, (dir) => {
  compare(dir, ["scan", ".", "--format", "json"], "length, ticket and severity")
})
materialize({
  "src/a.ts": "// Step 1: parse\nexport const x = 1\n",
  "src/b.ts": "// Step 2: parse\nexport const y = 1\n",
  "test/c.ts": "// Step 3: parse\nexport const z = 1\n",
  ".stop-ai-slop.yaml": "rules:\n  vend/step-numbered: error\noverrides:\n  - paths:\n      - src/**\n    rules:\n      vend/step-numbered: off\n  - paths: src/a.ts\n    rules:\n      vend/step-numbered: warning\n",
}, (dir) => compare(dir, ["scan", ".", "--format", "json"], "ordered path overrides"))
materialize({
  "src/a.ts": "export const x = 1\nexport const y = 2\nexport const z = 3\n",
  "sp ace.ts": "export const initial = 1\n",
  "Имя файл.ts": "export const value = 0\n",
  'a"b.ts': "export const value = 0\n",
}, (dir) => {
  for (const args of [["init", "-q"], ["config", "user.email", "test@example.org"], ["config", "user.name", "Test"], ["add", "."], ["commit", "-qm", "initial"]]) {
    const result = run("git", args, dir)
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`)
  }
  writeFileSync(join(dir, "src/a.ts"), "// stop-ai-slop-ignore-file vend/step-numbered\n// Step 1: init\nexport const x = 1\nexport const y = 2\n// TODO later\nexport const z = 3\n")
  writeFileSync(join(dir, "sp ace.ts"), "// first\n// second\nexport const initial = 1\n")
  writeFileSync(join(dir, "Имя файл.ts"), "// TODO late\nexport const value = 0\n")
  writeFileSync(join(dir, 'a"b.ts'), "// Step 1\nexport const value = 0")
  for (const format of ["json", "sarif", "agent", "text"]) compare(dir, ["--diff", "HEAD", "--format", format], `diff/${format}`)
  const add = run("git", ["add", "."], dir)
  if (add.status !== 0) throw new Error("git add failed")
  for (const format of ["json", "sarif", "agent", "text"]) compare(dir, ["--staged", "--format", format], `staged/${format}`)
  writeFileSync(join(dir, "src/a.ts"), "// stop-ai-slop-ignore-file vend/step-numbered\n// Step 1: init\nexport const x = 1\n// stop-ai-slop-ignore-next-line\n// TODO after\nexport const y = 2\n// TODO later\nexport const z = 3\n")
  compare(dir, ["--diff", "HEAD", "--format", "json"], "diff with unsafe suppression")
  compare(dir, ["--staged", "--format", "json"], "staged while worktree differs")
})
materialize({}, (dir) => {
  compare(dir, ["--staged", "--format", "json"], "staged outside git")
  compare(dir, ["--diff", "HEAD", "--format", "json", "--lang", "en"], "diff outside git")
})
materialize({}, (dir) => {
  for (const lang of ["en", "ru"]) {
    for (const id of ["multi-line-comment", "step-numbered", "integrity/test-skip", "empty-catch", "ui/wcag-contrast", "prose/pr-slop"]) {
      compare(dir, ["--explain", id, "--lang", lang], `explain ${id}/${lang}`)
    }
    compare(dir, ["--policy", "--lang", lang], `policy/${lang}`)
  }
  compare(dir, ["--version"], "version")
  const native = run(candidate, ["--explain", "no-such-rule", "--lang", "en"], dir)
  const reference = run(process.execPath, [nodeCli, "--explain", "no-such-rule", "--lang", "en"], dir)
  if (native.status !== reference.status || native.stderr !== reference.stderr) throw new Error("unknown rule mismatch")
  checks++
})
console.log(`native L1 CLI: ${checks} checks passed; other modes remain unsupported`)
