#!/usr/bin/env node
// stop-ai-slop-ignore-file vend/bidi-controls -- fixtures intentionally embed bidi codepoints
// Differential check: Node and native --fix must produce identical trees and exit codes.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const scanner = join(root, "skill/scripts/scan.mjs")
const native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const dir = mkdtempSync(join(tmpdir(), "slop-fix-diff-"))
const nodeDir = join(dir, "node"), rustDir = join(dir, "native")
mkdirSync(nodeDir); mkdirSync(rustDir)

const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]

const CASES = {
  "multiline.ts": "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\n",
  "crlf.ts": "const a = 1\r\n// one sentence\r\n// next sentence\r\nconst b = 2\r\n",
  "inline-changelog.ts": "const old = 1 // was x, now y\nconst z = 2\n",
  "inline-step.ts": "const q = \"x\" // Шаг 3: leftover\nconst w = 1 // Step 4. done\n",
  "comment-steps.ts": "const a = 1\n// step 1: do the thing\n// step 2: do another\nconst b = 2\n",
  "zero-width.ts": "const r = 1\u200b + 2\nconst s = 3 // note \u202ehere\n",
  "divider.ts": "// ===== divider =====\nconst s = 1\n",
  "xref.ts": "const t = 1 // see handler.py:147 for details\n",
  "block.ts": "/*\nplain middle was x, now y\nend\n*/\nconst c = 1\n",
  "partial-suppress.ts": "const x = 1\n// alpha beta\n// stop-ai-slop-ignore-line vend/step-numbered\n// gamma delta\nconst y = 2\n",
  "full-suppress.ts": "const x = 1\n// stop-ai-slop-ignore-next-line\n// alpha beta\n// gamma delta\nconst y = 2\n",
  "bom.ts": "\uFEFFconst x = 1\n// alpha beta\n// gamma delta\n",
  "noeol.ts": "// only comment one\n// only comment two",
  "html.html": "<!-- alpha beta\n gamma delta -->\ntext\n",
  "steps.html": "<p>intro</p>\n<!-- step 1: first task -->\n<!-- step 2: -->\n<p>outro</p>\n",
  "steps.hbs": "<div>{{name}}</div>\n{{! step 1: render the name }}\n{{!-- step 2: emit footer --}}\n<!-- step 3: plain note -->\n",
  "sh.sh": "# comment one\n# comment two\nkey: value\n",
  "generated.ts": "// @generated\n// alpha beta\n// gamma delta\nconst g = 1\n",
  "step-empty.ts": "const z = 3 // step 9:\n",
  "prose.md": "# Notes\n\nIt is worth noting that cache invalidation happens after writes.\n\nСтоит отметить, что данный кэш инвалидируется после записи.\n\nThe gateway retries with bounded backoff. I hope this helps.\n\nI hope this helps.\n\nGreat question — the short answer is that ownership boundaries matter.\n\nSure, here is the migration order:\n\nВажно помнить, что это важно.\n",
}
const proseFixtureCases = JSON.parse(readFileSync(join(root, "tests/prose-fix/fixtures.json"), "utf8")).cases
CASES["prose-fixtures.md"] = `${proseFixtureCases.map((entry) => entry.before).join("\n\n")}\n`

function snapshot(root) {
  const out = {}
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const rel = prefix ? `${prefix}/${name}` : name
      out[rel] = readFileSync(path)
    }
  }
  walk(root, "")
  return out
}

function run(exe, args, cwd) {
  const child = spawnSync(exe, args, { cwd, env, encoding: "utf8", timeout: 30000 })
  assert.equal(child.error, undefined, child.error?.message)
  assert.equal(child.signal, null)
  return { status: child.status, stdout: child.stdout, stderr: child.stderr }
}

try {
  for (const [name, content] of Object.entries(CASES)) {
    writeFileSync(join(nodeDir, name), content)
    writeFileSync(join(rustDir, name), content)
  }
  writeFileSync(join(nodeDir, ".stop-ai-slop.yaml"), "rules:\n  vend/cross-file-ref: off\n")
  writeFileSync(join(rustDir, ".stop-ai-slop.yaml"), "rules:\n  vend/cross-file-ref: off\n")

  const seed = () => {
    for (const [name, content] of Object.entries(CASES)) {
      writeFileSync(join(nodeDir, name), content)
      writeFileSync(join(rustDir, name), content)
    }
  }
  for (const args of [["--fix"], ["--fix", "--dry-run"]]) {
    seed()
    const node = run(process.execPath, [scanner, ...args, "."], nodeDir)
    const rust = run(native, [...args, "."], rustDir)
    assert.equal(rust.status, node.status, `${args.join(" ")}: exit ${rust.status} vs ${node.status}\nnode stderr: ${node.stderr}\nrust stderr: ${rust.stderr}`)
    assert.equal(rust.stdout, node.stdout, `${args.join(" ")}: stdout differs\n--- node ---\n${node.stdout}\n--- rust ---\n${rust.stdout}`)
    assert.deepEqual(snapshot(rustDir), snapshot(nodeDir), `${args.join(" ")}: file trees differ`)
  }
  console.log(`native fix differential: ${Object.keys(CASES).length} cases, stdout, exit codes and file trees identical`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
