#!/usr/bin/env node
// Compare an explicitly feature-enabled native CLI with the supported Node CLI.
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
const candidate = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const nodeCli = fileURLToPath(new URL("../scan.mjs", import.meta.url))
const fixture = JSON.parse(readFileSync(new URL("../../../tests/oracle/v2-prose-rhythm.json", import.meta.url), "utf8"))
const dir = mkdtempSync(join(tmpdir(), "slop-rhythm-cli-"))
let checks = 0
function run(cmd, args, input = "") {
  const r = spawnSync(cmd, args, { cwd: dir, input, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 })
  if (r.error) throw r.error
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}
function compare(name, args, input = "") {
  const expected = run(process.execPath, [nodeCli, ...args], input)
  const actual = run(candidate, args, input)
  if (expected.status !== actual.status || expected.stdout !== actual.stdout) {
    let at = 0
    while (at < Math.min(expected.stdout.length, actual.stdout.length) && expected.stdout[at] === actual.stdout[at]) at++
    throw new Error(`${name}: statuses ${expected.status}/${actual.status}; difference at ${at}: ${JSON.stringify({ expected: expected.stdout.slice(Math.max(0, at - 100), at + 200), actual: actual.stdout.slice(Math.max(0, at - 100), at + 200), stderr: actual.stderr })}`)
  }
  checks++
}
function put(rel, text) {
  const file = join(dir, rel)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
function git(args) { const r = run("git", args); if (r.status !== 0) throw new Error(`git failed: ${r.stderr}`) }
try {
  for (const c of fixture.cases) {
    put(c.rel, c.text)
    const conf = c.protectTerms?.length ? `proseProtectTerms:\n${c.protectTerms.map((s) => `  - ${s}`).join("\n")}\n` : ""
    put(".stop-ai-slop.yaml", conf)
    compare(`fixture/${c.name}`, ["--prose", ...(c.rhythm ? ["--rhythm"] : []), c.rel, "--format", "json"])
    rmSync(join(dir, c.rel))
  }
  const long = Array.from({ length: 32 }, (_, i) => `Amber ${i} repeats a sentence with the same measured length.`).join(" ")
  put("docs/a.md", long)
  put("docs/ignored.md", long)
  put(".stop-ai-slop.yaml", "proseRhythm: true\nproseProtectTerms:\n  - Amber\nexcludePaths:\n  - docs/ignored.md\nharnessRules:\n  prose/rhythm-monotony: error\n")
  for (const format of ["text", "json", "sarif", "agent"]) {
    for (const args of [["--prose", "."], ["--prose", "--rhythm", "docs/a.md", "--strict"], ["--prose", "--rhythm", "--pr-body"], ["--prose", "--commit-msg"], ["--prose", "--pr-body", "--input", "docs/a.md"]]) {
      compare(`config/${format}/${args.join(" ")}`, [...args, "--format", format], long)
    }
  }
  put(".stop-ai-slop.yaml", "proseRhythm: false\n")
  compare("config-disabled", ["--prose", "docs/a.md", "--format", "json"])
  compare("flag-overrides-disabled-config", ["--prose", "--rhythm", "docs/a.md", "--format", "json"])
  put(".stop-ai-slop.yaml", "proseRhythm: true\nharnessRules:\n  prose/rhythm-monotony: off\n")
  compare("configured-rule-off", ["--prose", "docs/a.md", "--format", "json"])
  put(".stop-ai-slop.yaml", "proseRhythm: nonsense\n")
  compare("invalid-config", ["--prose", "docs/a.md", "--format", "json"])
  put(".stop-ai-slop.yaml", "proseRhythm: true\n")
  let state = 0x1ac29b7
  function random() { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state >>> 0 }
  const lexicon = ["alpha", "beta", "gamma", "δρόμος", "ΣΟΣ", "straße", "İstanbul", "слово", "大地", "l’été", "re-enter", "57"]
  for (let i = 0; i < 64; i++) {
    const total = 140 + random() % 180
    const width = 4 + random() % 17
    const text = Array.from({ length: total }, (_, j) => {
      const word = lexicon[random() % (2 + i % (lexicon.length - 1))]
      return word + ((j + 1) % width === 0 ? ". " : " ") + ((j + 1) % (width * 4) === 0 ? "\n\n" : "")
    }).join("")
    put(`stress/${String(i).padStart(3, "0")}.md`, text)
  }
  for (const format of ["text", "json", "sarif", "agent"]) compare(`stress/${format}`, ["--prose", "stress", "--strict", "--format", format])
  rmSync(join(dir, "stress"), { recursive: true, force: true })
  git(["init", "-q"]); git(["config", "user.email", "test@example.org"]); git(["config", "user.name", "Test"]); git(["add", "."]); git(["commit", "-qm", "initial"])
  put("docs/a.md", `${long}\n${long}\n`)
  for (const format of ["text", "json", "sarif", "agent"]) compare(`diff/${format}`, ["--prose", "--diff", "HEAD", "--format", format])
  git(["add", "."])
  for (const format of ["text", "json", "sarif", "agent"]) compare(`staged/${format}`, ["--prose", "--staged", "--format", format])
  console.log(`native rhythm CLI: ${checks} Node differential checks passed (feature-enabled build)`)
} finally { rmSync(dir, { recursive: true, force: true }) }
