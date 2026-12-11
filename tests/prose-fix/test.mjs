#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { planProseFixes, proseLineFix } from "../../skill/scripts/src/layers/prose/autofix.mjs"
import { checkProseText } from "../../skill/scripts/src/layers/prose/checks.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, "../..")
const cli = join(root, "skill/scripts/scan.mjs")
const fixtures = JSON.parse(readFileSync(join(here, "fixtures.json"), "utf8")).cases

for (const entry of fixtures) {
  const findings = checkProseText("README.md", entry.before + "\n")
  const finding = findings.find((f) => f.rule === entry.rule)
  assert.ok(finding, `${entry.id}: fixture is not detected`)
  const fixed = proseLineFix(entry.before, finding)
  assert.equal(fixed, entry.after, entry.id)
  if (fixed !== null) {
    const tag = finding.reason.split(":", 1)[0]
    const residual = checkProseText("README.md", fixed + "\n").filter((f) => f.rule === entry.rule && f.reason.split(":", 1)[0] === tag)
    assert.deepEqual(residual, [], `${entry.id}: fixed output rescans with the same finding`)
  }
}

const corpus = JSON.parse(readFileSync(join(root, "tests/quality-corpus/corpus.json"), "utf8"))
for (const entry of corpus.filter((item) => item.kind === "prose" && item.provenance?.startsWith("git-pre2022:"))) {
  const hits = checkProseText(entry.file, entry.lines.join("\n"), { ...(entry.prose ?? {}), rhythm: true })
    .filter((finding) => finding.rule === "prose/chat-artifact" || finding.rule === "prose/ai-rhetoric" || finding.rule === "prose/ai-fingerprint")
  const plan = planProseFixes(entry.lines, hits)
  assert.equal(plan.removed.size + plan.replaced.size, 0, `${entry.id}: autofix fired on a human-negative corpus entry`)
}

const before = [
  "# Notes",
  "",
  "It is worth noting that cache invalidation happens after writes.",
  "",
  "Стоит отметить, что данный кэш инвалидируется после записи.",
  "",
  "The gateway retries with bounded backoff. I hope this helps.",
  "",
  "I hope this helps.",
  "",
  "Great question — the short answer is that ownership boundaries matter.",
  "",
  "Sure, here is the migration order:",
  "",
].join("\n")
const expected = [
  "# Notes",
  "",
  "Cache invalidation happens after writes.",
  "",
  "Данный кэш инвалидируется после записи.",
  "",
  "The gateway retries with bounded backoff.",
  "",
  "",
  "The short answer is that ownership boundaries matter.",
  "",
  "The migration order:",
  "",
].join("\n")

const work = mkdtempSync(join(tmpdir(), "slop-prose-fix-"))
try {
  const target = join(work, "README.md")
  writeFileSync(target, before)
  const dry = spawnSync(process.execPath, [cli, "--fix", "--dry-run"], { cwd: work, encoding: "utf8" })
  assert.equal(dry.status, 0, dry.stderr)
  assert.match(dry.stdout, /planned 6 fix\(es\)/)
  assert.equal(readFileSync(target, "utf8"), before)
  const applied = spawnSync(process.execPath, [cli, "--fix"], { cwd: work, encoding: "utf8" })
  assert.equal(applied.status, 0, applied.stdout + applied.stderr)
  assert.equal(readFileSync(target, "utf8"), expected)
  const rescan = spawnSync(process.execPath, [cli, "--prose", "README.md"], { cwd: work, encoding: "utf8" })
  assert.equal(rescan.status, 0, rescan.stdout + rescan.stderr)
  const second = spawnSync(process.execPath, [cli, "--fix", "--dry-run"], { cwd: work, encoding: "utf8" })
  assert.equal(second.status, 0, second.stderr)
  assert.match(second.stdout, /planned 0 fix\(es\)/)
  console.log("prose-fix: fixtures, verification rescan, CLI apply and idempotence passed")
} finally {
  rmSync(work, { recursive: true, force: true })
}
