#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { checkUiFile } from "../../skill/scripts/src/layers/ui/checks.mjs"
import { parseColor } from "../../skill/scripts/src/layers/ui/wcag.mjs"

const vars = new Map([["--self", "var(--self)"], ["--a", "var(--b)"], ["--b", "var(--a)"], ["--fg", "#999"]])
for (const value of ["var(--self)", "var(--a)", "constructor", "__proto__", "toString"]) assert.equal(parseColor(value, vars), null, value)
assert.deepEqual(parseColor("var(--fg)", vars), parseColor("#999"))
assert.deepEqual(parseColor("var(--absent, #fff)", vars), parseColor("#fff"))
for (let i = 0; i < 257; i++) vars.set(`--n${i}`, i === 256 ? "#999" : `var(--n${i + 1})`)
assert.deepEqual(parseColor("var(--n1)", vars), parseColor("#999"), "256 substitutions supported")
assert.equal(parseColor("var(--n0)", vars), null, "257 substitutions exceed budget")

const chain = Array.from({ length: 257 }, (_, i) => `--n${i}: ${vars.get(`--n${i}`)};`).join(" ")
const css = `:root { --self: var(--self); --a: var(--b); --b: var(--a); --good: #999; ${chain} }
.bad1 { color: var(--self); background-color: white; }
.bad2 { color: var(--a); background-color: white; }
.bad3 { color: constructor; background-color: white; }
.good { color: var(--good); background-color: white; }
.limit { color: var(--n1); background-color: white; }
.over-limit { color: var(--n0); background-color: white; }
`
const direct = checkUiFile("style.css", css).filter((f) => f.rule === "ui/wcag-contrast")
assert.deepEqual(direct.map((f) => f.lineNo), [5, 6], "unresolved colors must not prevent other findings")
const dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-ui-colors-")))
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const native = process.argv[2] ? resolve(process.argv[2]) : null
try {
  writeFileSync(join(dir, "style.css"), css)
  const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
  function run(command, args) {
    const out = spawnSync(command, args, { cwd: dir, env, encoding: "utf8", timeout: 30000 })
    assert.equal(out.error, undefined, out.error?.message)
    assert.equal(out.status, 1, out.stderr)
    assert.ok(out.stdout, `expected JSON diagnostics: ${out.stderr}`)
    return JSON.parse(out.stdout)
  }
  const node = run(process.execPath, [cli, "--ui", "style.css", "--format", "json"])
  assert.equal(node.diagnostics.filter((d) => d.code?.value === "ui/wcag-contrast" || d.ruleId === "ui/wcag-contrast").length, 2)
  if (native) assert.deepEqual(run(native, ["--ui", "style.css", "--format", "json"]), node)
  console.log(`UI colors: cycles, inherited names, 256-variable budget, fallback and CLI${native ? "/native parity" : ""} passed`)
} finally { rmSync(dir, { recursive: true, force: true }) }
