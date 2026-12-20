#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { WORKSPACE_CASES } from "../gen-oracle.mjs"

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
  if (reference.status !== actual.status || reference.stdout !== actual.stdout) throw new Error(`${name}: ${JSON.stringify({ args, reference, actual }, null, 2)}`)
  checks++
}
function materialize(files, callback) {
  const dir = mkdtempSync(join(tmpdir(), "slop-native-ui-"))
  try {
    for (const [name, content] of Object.entries(files)) {
      const file = join(dir, name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, content)
    }
    callback(dir)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const formats = ["json", "sarif", "agent", "text"]
for (const c of WORKSPACE_CASES.filter((c) => c.mode === "ui")) {
  materialize(c.files, (dir) => { for (const format of formats) compare(dir, ["--ui", "--format", format], `${c.name}/${format}`) })
}
materialize({
  "app.css": ":root { --text-color: #999; --bg-color: white; }\n.x { color: var(--text-color); background: var(--bg-color); }\n",
  "hero.html": '<html><div class="bg-clip-text text-transparent"><img src="/hero.png"></div></html>\n',
  "DESIGN.md": "Brand palette includes purple.\n",
  "tokens.css": ":root { --text-color: #999; --bg-color: #fff; --radius-card: 8px; }\n",
  ".stop-ai-slop.yaml": "uiAllowTokens:\n  - gradient-text\nharnessRules:\n  ui/a11y-basics: warning\n",
}, (dir) => {
  for (const format of formats) {
    compare(dir, ["--ui", ".", "--format", format], `project tokens/${format}`)
    compare(dir, ["--ui", "hero.html", "--strict", "--format", format], `explicit/${format}`)
  }
  writeFileSync(join(dir, "tokens.json"), '{"colors":{"text":"#222","bg":{"$value":"white"}},"2":"#111","1":"#222"}')
  for (const format of formats) compare(dir, ["--ui", ".", "--format", format], `JSON tokens/${format}`)
  // unparseable tokens degrade to the ui/token-file-unparseable advisory by design; only the embedded parser error text differs between JS and Rust
  for (const [content, label] of [["invalid JSON", "malformed"], [String.raw`{"color":"\ud800"}`, "surrogate"]]) {
    writeFileSync(join(dir, "tokens.json"), content)
    const actual = run(candidate, ["--ui"], dir)
    const reference = run(process.execPath, [nodeCli, "--ui"], dir)
    if (actual.status !== reference.status || !actual.stdout.includes("ui/token-file-unparseable") || !reference.stdout.includes("ui/token-file-unparseable")) throw new Error(`${label} JSON tokens must degrade to the advisory in both implementations`)
    checks++
  }
})
materialize({ "app.css": ".x { color: #999; background: #fff; }\n", "untouched.html": "<html><img></html>\n" }, (dir) => {
  for (const args of [["init", "-q"], ["config", "user.email", "test@example.org"], ["config", "user.name", "Test"], ["add", "."], ["commit", "-qm", "initial"]]) {
    const result = run("git", args, dir)
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`)
  }
  writeFileSync(join(dir, "app.css"), ".x { color: #999; background: #fff; transition: all 1s; }\n")
  for (const format of formats) compare(dir, ["--ui", "--diff", "HEAD", "--format", format], `diff/${format}`)
  if (run("git", ["add", "."], dir).status !== 0) throw new Error("git add failed")
  for (const format of formats) compare(dir, ["--ui", "--staged", "--format", format], `staged/${format}`)
})
console.log(`native UI CLI: ${checks} static checks passed`)
