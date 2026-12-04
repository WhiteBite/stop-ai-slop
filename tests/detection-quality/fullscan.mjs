#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { entryFires } from "../../skill/scripts/src/ops/detbench.mjs"

const items = JSON.parse(readFileSync(new URL("challenge.json", import.meta.url), "utf8"))
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const native = process.argv[2] ? resolve(process.argv[2]) : null
const root = mkdtempSync(join(tmpdir(), "slop-quality-fullscan-"))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of Object.keys(env)) {
  if ((key.startsWith("STOP_AI_SLOP_") && key !== "STOP_AI_SLOP_LANG") || ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "NODE_OPTIONS", "NODE_PATH"].includes(key)) delete env[key]
}
function scan(bin, args, item) {
  const out = spawnSync(bin, args, { cwd: root, env, encoding: "utf8", timeout: 30000 })
  assert.equal(out.error, undefined, `${item.id}: ${out.error?.message}`)
  assert.equal(out.signal, null, item.id)
  assert.ok([0, 1].includes(out.status), `${item.id}: exit ${out.status}: ${out.stderr}`)
  const report = JSON.parse(out.stdout)
  assert.ok(Array.isArray(report.diagnostics), `${item.id}: malformed report`)
  return report.diagnostics.some((diagnostic) => diagnostic.ruleId === item.rule || diagnostic.code?.value === item.rule)
}
try {
  for (const item of items) {
    assert.ok(/^[a-z0-9-]+\.(ts|py|go|rs)$/.test(item.file), item.id)
    const file = join(root, item.file)
    writeFileSync(file, item.lines.join("\n") + "\n")
    const expected = entryFires(item)
    const nodeHit = scan(process.execPath, [cli, "scan", item.file, "--format", "json", "--strict"], item)
    assert.equal(nodeHit, expected, `${item.id}: Node full-scan and selected-rule detector differ`)
    if (native) {
      const nativeHit = scan(native, ["scan", item.file, "--format", "json", "--strict"], item)
      assert.equal(nativeHit, nodeHit, `${item.id}: native full-scan differs from Node`)
    }
    rmSync(file)
  }
  console.log(`quality full-scan: ${items.length} selected-rule examples match Node detector${native ? " and native CLI" : ""}`)
} finally { rmSync(root, { recursive: true, force: true }) }
