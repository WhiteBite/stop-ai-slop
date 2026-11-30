import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { checkDrift } from "../../src/drift/checks.mjs"
import { checkArch } from "../../src/arch/checks.mjs"
import { checkIntegrityDiff, checkIntegrityFile } from "../../src/integrity/checks.mjs"
import { buildOracle } from "../../gen-oracle.mjs"

function writeTree(base, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(base, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
}

export default async function ({ check, selfRoot, dir }) {
  const driftDir = join(dir, "drift-case")
  writeTree(driftDir, {
    "package.json": '{"name":"app","dependencies":{"zod":"3.0.0"},"scripts":{"test":"node t.mjs"}}\n',
    "src/real.mjs": 'import fs from "node:fs"\nimport { z } from "zod"\nexport const ok = [fs, z]\n',
    "src/bad.mjs": 'import fake from "slopsquat-nonexistent-pkg"\nimport missing from "./does-not-exist.mjs"\nexport const b = [fake, missing]\n',
    "AGENTS.md": [
      "See `src/real.mjs` and `src/ghost.mjs`.",
      "Run `npm run test` or `npm run ghost-script`.",
      "```bash",
      "cat `src/inside-fence-ignored.mjs`",
      "```",
    ].join("\n"),
  })
  const found = checkDrift(["."], driftDir, {})
  check(
    "drift-unresolved-imports: ловит галлюцинированный пакет и битый relative-путь, не ловит builtin/zod",
    found.filter((f) => f.rule === "drift/unresolved-import" && f.rel === "src/bad.mjs").length === 2 &&
      found.filter((f) => f.rel === "src/real.mjs").length === 0,
    JSON.stringify(found.map((f) => ({ rule: f.rule, rel: f.rel, reason: f.reason }))),
  )
  check(
    "drift-broken-doc-refs: ловит битый путь и битый npm-скрипт в AGENTS.md, игнорирует код-блоки",
    found.filter((f) => f.rule === "drift/broken-doc-ref").length === 2 &&
      !found.some((f) => String(f.reason).includes("inside-fence")),
    JSON.stringify(found.filter((f) => f.rule === "drift/broken-doc-ref")),
  )
  rmSync(driftDir, { recursive: true, force: true })

  const evDir = join(dir, "evasion-case")
  const compactLines = Array.from({ length: 15 }, (_, i) => `export const x${i} = ${i}`).join("\n") + "\n"
  const spacedLines = Array.from({ length: 15 }, (_, i) => `export const x${i} = ${i}\n\n`).join("")
  writeTree(evDir, {
    "compact.ts": compactLines,
    "spaced.ts": spacedLines,
  })
  const evArch = checkArch(["."], evDir, { maxFileLines: 10, maxDirEntries: 50 })
  check(
    "evasion-blank-line-deletion: удаление пустых строк не обходит arch/long-file (SLOC одинаков)",
    evArch.filter((f) => f.rule === "arch/long-file").length === 2,
    JSON.stringify(evArch.map((f) => ({ rel: f.rel, reason: f.reason }))),
  )
  rmSync(evDir, { recursive: true, force: true })

  const evCatch = checkIntegrityFile("src/x.ts", ["try { a() } catch {", "   ", "}"])
  const evSkip = checkIntegrityFile("src/x.spec.ts", ["  it.only ( 'focused' , () => {} )"])
  const evInlineSuppress = checkIntegrityFile("src/x.ts", ["const a = 1 /* eslint-disable */"])
  const evAssertCheat = checkIntegrityDiff(
    [
      "diff --git a/tests/auth.test.ts b/tests/auth.test.ts",
      "--- a/tests/auth.test.ts",
      "+++ b/tests/auth.test.ts",
      "@@ -1,3 +1,1 @@",
      "-assert.strictEqual(res.code, 200)",
      "-assert.strictEqual(res.body.ok, true)",
      "+assert.ok(true)",
    ].join("\n"),
    null,
  )
  check(
    "evasion-integrity-matrix: пробелы/multiline-catch/inline-eslint/assert-drop обходы не проходят",
    evCatch.some((f) => f.rule === "integrity/empty-catch") &&
      evSkip.some((f) => f.rule === "integrity/test-skip") &&
      evInlineSuppress.some((f) => f.rule === "integrity/lint-suppress") &&
      evAssertCheat.some((f) => f.rule === "integrity/assert-drop"),
    JSON.stringify({ catch: evCatch.length, skip: evSkip.length, sup: evInlineSuppress.length, drop: evAssertCheat.length }),
  )

  const oracleFile = join(selfRoot, "tests", "oracle", "v2-oracle.json")
  const committed = readFileSync(oracleFile, "utf8")
  const live = JSON.stringify(buildOracle(), null, 2) + "\n"
  check("oracle-sync: tests/oracle/v2-oracle.json совпадает с buildOracle()", committed === live, committed === live ? "in sync" : "out of sync")
}
