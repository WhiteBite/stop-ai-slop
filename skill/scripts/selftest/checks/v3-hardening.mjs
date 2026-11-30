import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { detectCommentSlop, evaluateEdit, loadConfig, profileFor } from "../../scan.mjs"
import { formatFindings } from "../../src/gate/gate.mjs"
import { checkIntegrityDiff, checkIntegrityFile } from "../../src/integrity/checks.mjs"
import { checkArch } from "../../src/arch/checks.mjs"
import { checkDrift } from "../../src/drift/checks.mjs"
import { checkClones } from "../../src/clone/checks.mjs"
import { scanFilesCached } from "../../src/ops/cache.mjs"

function writeTree(base, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(base, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
}

export default async function ({ check, runCli, dir }) {
  const fmt = formatFindings("src/a.ts", [{ rule: "integrity/empty-catch", severity: "error", lineNo: 3, lines: ["catch {}"] }], "slop-gate")
  check(
    "v3-gate-format-harness: formatFindings подтягивает instead/DO NOT/IF BLOCKED для HARNESS_RULES",
    !fmt.includes("instead: \n") && fmt.includes("DO NOT:") && fmt.includes("IF BLOCKED:"),
    fmt.slice(0, 260),
  )

  const openCodeDir = join(dir, "opencode-parity")
  mkdirSync(openCodeDir, { recursive: true })
  const ocFile = join(openCodeDir, "app.ts")
  writeFileSync(ocFile, "export const a = 1\n")
  const ocState = join(openCodeDir, "breaker.json")
  const prevState = process.env.STOP_AI_SLOP_STATE
  const prevInt = process.env.STOP_AI_SLOP_INTEGRITY
  process.env.STOP_AI_SLOP_STATE = ocState
  process.env.STOP_AI_SLOP_INTEGRITY = "1"
  try {
    const e1 = evaluateEdit("write", { filePath: ocFile, content: "export function f() { fetch().catch(() => {}) }\n" }, { root: openCodeDir })
    const e2 = evaluateEdit("write", { filePath: ocFile, content: "export function f() { fetch().catch(() => {}) }\n" }, { root: openCodeDir })
    const e3 = evaluateEdit("write", { filePath: ocFile, content: "export function f() { fetch().catch(() => {}) }\n" }, { root: openCodeDir })
    check(
      "v3-opencode-parity: evaluateEdit ловит .catch(() => {}) и включает circuit breaker на 3-м блоке",
      e1.blocked &&
        e1.violations.some((v) => v.rule === "integrity/empty-catch") &&
        !e1.message.includes("ОБНАРУЖЕН ЦИКЛ") &&
        e3.blocked &&
        (e3.message.includes("ОБНАРУЖЕН ЦИКЛ") || e3.message.includes("LOOP DETECTED")),
      `e1=${e1.blocked} e3=${String(e3.message ?? "").slice(-160)}`,
    )
  } finally {
    if (prevState === undefined) delete process.env.STOP_AI_SLOP_STATE
    else process.env.STOP_AI_SLOP_STATE = prevState
    if (prevInt === undefined) delete process.env.STOP_AI_SLOP_INTEGRITY
    else process.env.STOP_AI_SLOP_INTEGRITY = prevInt
    rmSync(openCodeDir, { recursive: true, force: true })
  }

  const tsSlop = detectCommentSlop(["/// first hidden slop", "/// second hidden slop", "export const x = 1"], profileFor("a.ts"), false, null, null)
  const tsRef = detectCommentSlop(['/// <reference types="node" />', "export const x = 1"], profileFor("a.ts"), false, null, null)
  const goSlop = detectCommentSlop(["/// Step 1: parse", "/// Step 2: run", "func f() {}"], profileFor("a.go"), false, null, null)
  const rsDoc = detectCommentSlop(["/// Parses payload.", "/// Returns err on EOF.", "pub fn f() {}"], profileFor("a.rs"), false, null, null)
  check(
    "v3-triple-slash-hardening: /// в TS/Go ловится как слоп, /// <reference> в TS и /// в Rust чисты",
    tsSlop.length > 0 && tsRef.length === 0 && goSlop.length > 0 && rsDoc.length === 0,
    JSON.stringify({ tsSlop: tsSlop.length, tsRef: tsRef.length, goSlop: goSlop.length, rsDoc: rsDoc.length }),
  )

  const promCatch = checkIntegrityFile("src/net.ts", ["api().catch(() => {})", "api().catch(function(e) {})"])
  const vacDiff = [
    "diff --git a/src/a.test.ts b/src/a.test.ts",
    "--- a/src/a.test.ts",
    "+++ b/src/a.test.ts",
    "@@ -1,2 +1,2 @@",
    "-expect(realFn()).toBe(42)",
    "+expect(true).toBe(true)",
  ].join("\n")
  const vacHit = checkIntegrityDiff(vacDiff, null)
  check(
    "v3-integrity-hardening: .catch(() => {}) и подмена assert на expect(true).toBe(true) ловятся",
    promCatch.length === 2 && vacHit.some((f) => f.rule === "integrity/assert-drop"),
    JSON.stringify({ promCatch: promCatch.length, vacHit }),
  )

  const yamlDir = join(dir, "v3-yaml-config")
  writeTree(yamlDir, {
    ".stop-ai-slop.yaml": [
      "archMaxFileLines: 25",
      "archMaxDirEntries: 10",
      "cloneMinLines: 6",
      "archAllowCycles:",
      '  - "src/a.ts <-> src/b.ts"',
      "archLayers:",
      "  - name: domain",
      "    match: src/domain/**",
      "    allow: []",
      "  - name: infra",
      "    match: src/infra/**",
      "    allow: [domain]",
    ].join("\n") + "\n",
    "src/a.ts": 'import { b } from "./b"\nexport const a = () => b()\n',
    "src/b.ts": 'import { a } from "./a"\nexport const b = () => a()\n',
    "src/domain/user.ts": 'import { db } from "../infra/db"\nexport const u = db\n',
    "src/infra/db.ts": "export const db = 1\n",
  })
  const loadedCfg = loadConfig(yamlDir)
  const archWithYaml = runCli(["--arch", ".", "--format=json"], yamlDir)
  const archParsed = JSON.parse(archWithYaml.out)
  check(
    "v3-yaml-config-and-monotone-allow: .stop-ai-slop.yaml читает archAllowCycles/archLayers/cloneMinLines",
    loadedCfg.archMaxFileLines === 25 &&
      loadedCfg.archMaxDirEntries === 10 &&
      loadedCfg.cloneMinLines === 6 &&
      loadedCfg.archAllowCycles.length === 1 &&
      loadedCfg.archLayers.length === 2 &&
      !archParsed.diagnostics.some((d) => d.ruleId === "arch/module-cycle") &&
      archParsed.diagnostics.some((d) => d.ruleId === "arch/layer-boundary"),
    JSON.stringify({ cfg: { m: loadedCfg.archMaxFileLines, l: loadedCfg.archLayers.length }, diags: archParsed.diagnostics }),
  )

  const subDir = join(dir, "v3-subdir-scope")
  const subFiles = {}
  for (let i = 0; i < 6; i++) subFiles[`root_${i}.ts`] = `export const r${i} = ${i}\n`
  subFiles["sub/ok.ts"] = "export const ok = 1\n"
  writeTree(subDir, subFiles)
  const subArch = checkArch(["sub"], subDir, { maxDirEntries: 4 })
  check(
    "v3-wide-dir-scope: --arch sub не утекает в родительский каталог '.'",
    subArch.filter((f) => f.rule === "arch/wide-directory").length === 0,
    JSON.stringify(subArch),
  )
  rmSync(yamlDir, { recursive: true, force: true })
  rmSync(subDir, { recursive: true, force: true })

  const polyDriftDir = join(dir, "v3-poly-drift")
  writeTree(polyDriftDir, {
    "Cargo.toml": '[package]\nname = "demo"\n[dependencies]\nserde = "1"\n',
    "src/lib.rs": "use std::fmt;\nuse serde::Deserialize;\nuse ghost_crate::Boom;\npub fn f() {}\n",
    "go.mod": "module example.com/demo\nrequire (\n  github.com/real/pkg v1.0.0\n)\n",
    "main.go": 'package main\nimport (\n  "fmt"\n  "github.com/real/pkg/sub"\n  "github.com/hallucinated/nope"\n)\nfunc main() {}\n',
  })
  const polyDrift = checkDrift(["."], polyDriftDir, {})
  check(
    "v3-drift-cargo-and-gomod: ловит выдуманный Rust crate и Go module, пропускает std/declared",
    polyDrift.length === 2 &&
      polyDrift.some((f) => f.rel === "src/lib.rs" && f.reason.includes("ghost_crate")) &&
      polyDrift.some((f) => f.rel === "main.go" && f.reason.includes("hallucinated/nope")),
    JSON.stringify(polyDrift.map((f) => ({ rel: f.rel, reason: f.reason }))),
  )
  rmSync(polyDriftDir, { recursive: true, force: true })

  const cloneDir = join(dir, "v3-clone-case")
  const dupBlock = [
    "export function retryDelay(attempt: number, baseMs: number): number {",
    "  const bounded = Math.max(1, Math.min(attempt, 8))",
    "  let total = 0",
    "  for (let i = 0; i < bounded; i++) {",
    "    const step = baseMs * Math.pow(2, i)",
    "    total += Math.round(step * 1.15)",
    "  }",
    "  if (total > 30000) return 30000",
    "  return total",
    "}",
  ].join("\n") + "\n"
  writeTree(cloneDir, { "src/a.ts": dupBlock, "src/b.ts": dupBlock })
  const clones = checkClones(["."], cloneDir, { minLines: 8 })
  const cloneCli = runCli(["--clones", ".", "--clone-min-lines=8", "--format=agent"], cloneDir)
  check(
    "v3-clone-block-dup: ловит дубликат блока с relatedLocations и работает через --clones",
    clones.length === 1 &&
      clones[0].rule === "clone/block-dup" &&
      clones[0].related.length === 1 &&
      cloneCli.out.includes("clone/block-dup"),
    JSON.stringify({ clones: clones.length, out: cloneCli.out.slice(0, 200) }),
  )
  rmSync(cloneDir, { recursive: true, force: true })

  const cacheDir = join(dir, "v3-cache-case")
  writeTree(cacheDir, { "a.ts": "// было так, стало иначе\nexport const a = 1\n", "b.ts": "export const b = 2\n" })
  const cachePath = join(cacheDir, "scan-cache.json")
  const files = [join(cacheDir, "a.ts"), join(cacheDir, "b.ts")]
  const run1 = scanFilesCached(files, cacheDir, null, null, { cachePath })
  const run2 = scanFilesCached(files, cacheDir, null, null, { cachePath })
  check(
    "v3-incremental-cache: 1-й прогон miss=2/hit=0, 2-й прогон hit=2/miss=0 с теми же находками",
    run1.misses === 2 && run1.hits === 0 && run2.hits === 2 && run2.misses === 0 && run1.findings.length === run2.findings.length && run2.findings.length === 1,
    JSON.stringify({ run1: { h: run1.hits, m: run1.misses, f: run1.findings.length }, run2: { h: run2.hits, m: run2.misses, f: run2.findings.length } }),
  )
  rmSync(cacheDir, { recursive: true, force: true })

  const commentedDrop = checkIntegrityDiff(
    [
      "diff --git a/src/auth.test.ts b/src/auth.test.ts",
      "--- a/src/auth.test.ts",
      "+++ b/src/auth.test.ts",
      "@@ -1,2 +1,2 @@",
      "-expect(auth.ok).toBe(true)",
      "+// expect(auth.ok).toBe(true)",
    ].join("\n"),
    null,
  )
  const pyBodySkip = checkIntegrityFile("tests/test_x.py", ['def test_a():', '    pytest.skip("flaky")'])
  const pwFixme = checkIntegrityFile("tests/a.spec.ts", ['test.fixme("broken", () => {})'])
  const zeroAssert = checkIntegrityFile("tests/b.test.ts", ['expect.assertions(0)'])
  check(
    "v3-second-audit-integrity: комментирование assert, pytest.skip(), test.fixme() и expect.assertions(0) ловятся",
    commentedDrop.some((f) => f.rule === "integrity/assert-drop") &&
      pyBodySkip.some((f) => f.rule === "integrity/test-skip") &&
      pwFixme.some((f) => f.rule === "integrity/test-skip") &&
      zeroAssert.some((f) => f.rule === "integrity/test-skip"),
    JSON.stringify({ commentedDrop: commentedDrop.length, pyBodySkip: pyBodySkip.length, pwFixme: pwFixme.length, zeroAssert: zeroAssert.length }),
  )

  const exportNoSemiDir = join(dir, "v3-export-no-semi")
  writeTree(exportNoSemiDir, {
    "package.json": '{"name":"demo"}\n',
    "src/a.ts": 'export const x = 1\nconst obj = { from: "not-a-package" }\nexport const y = obj\n',
  })
  const exportNoSemiDrift = checkDrift(["."], exportNoSemiDir, {})
  check(
    "v3-export-no-semi: export const + { from: 'str' } без точек с запятой не парсится как re-export",
    exportNoSemiDrift.length === 0,
    JSON.stringify(exportNoSemiDrift),
  )
  rmSync(exportNoSemiDir, { recursive: true, force: true })

  const type2Dir = join(dir, "v3-type2-clone")
  writeTree(type2Dir, {
    "src/orders.ts": [
      "export function calcOrderWait(retries: number, delayMs: number): number {",
      "  const capped = Math.max(1, Math.min(retries, 8))",
      "  let sum = 0",
      "  for (let i = 0; i < capped; i++) {",
      "    const wait = delayMs * Math.pow(2, i)",
      "    sum += Math.round(wait * 1.15)",
      "  }",
      "  if (sum > 30000) return 30000",
      "  return sum",
      "}",
    ].join("\n") + "\n",
    "src/billing.ts": [
      "export function calcInvoiceWait(attempts: number, baseMs: number): number {",
      "  const bounded = Math.max(1, Math.min(attempts, 12))",
      "  let total = 0",
      "  for (let k = 0; k < bounded; k++) {",
      "    const step = baseMs * Math.pow(2, k)",
      "    total += Math.round(step * 1.25)",
      "  }",
      "  if (total > 60000) return 60000",
      "  return total",
      "}",
    ].join("\n") + "\n",
  })
  const type2Clones = checkClones(["."], type2Dir, { minLines: 8 })
  check(
    "v3-type2-clone-evasion: переименование всех локальных переменных и чисел не обходит clone/block-dup",
    type2Clones.length === 1 && type2Clones[0].rule === "clone/block-dup",
    JSON.stringify(type2Clones),
  )
  rmSync(type2Dir, { recursive: true, force: true })

  const hrDir = join(dir, "v3-harness-rules-yaml")
  writeTree(hrDir, {
    ".stop-ai-slop.yaml": "harnessRules:\n  integrity/stub-todo: off\n  integrity/lint-suppress: error\n",
    "src/a.ts": "// @ts-ignore\nexport function f() { throw new Error('TODO') }\n",
  })
  const hrInt = runCli(["--integrity", ".", "--format=json"], hrDir)
  const hrParsed = JSON.parse(hrInt.out)
  check(
    "v3-harness-rules-yaml: harnessRules в YAML отключает stub-todo и повышает lint-suppress до error [exit 1]",
    hrInt.status === 1 &&
      hrParsed.diagnostics.some((d) => d.ruleId === "integrity/lint-suppress" && d.severity === "ERROR") &&
      !hrParsed.diagnostics.some((d) => d.ruleId === "integrity/stub-todo"),
    `exit ${hrInt.status}: ${hrInt.out.slice(0, 200)}`,
  )
  rmSync(hrDir, { recursive: true, force: true })

  const badFlagMode = runCli(["--arch", "--bogus-flag-xyz"], dir)
  const shortExplain = runCli(["--explain", "module-cycle"], dir)
  check(
    "v3-cli-unknown-flag-in-mode-and-short-explain: --arch --bogus → exit 2, --explain module-cycle → exit 0",
    badFlagMode.status === 2 && shortExplain.status === 0 && shortExplain.out.includes("arch/module-cycle"),
    `bad=${badFlagMode.status} explain=${shortExplain.status}`,
  )
}
