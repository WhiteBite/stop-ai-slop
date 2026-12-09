import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { detectCommentSlop, KNOWN_FLAGS, profileFor, RULES } from "../../scan.mjs"
import { checkArch } from "../../src/arch/checks.mjs"
import { computeCloneMetrics } from "../../src/clone/checks.mjs"
import { checkIntegrityFile, checkIntegrityFiles } from "../../src/integrity/checks.mjs"
import { checkBrokenDocRefs, checkDrift } from "../../src/drift/checks.mjs"
import { checkUi, checkUiFile } from "../../src/layers/ui/checks.mjs"
import { checkProse, checkProseText } from "../../src/layers/prose/checks.mjs"
import { evaluateStopCheck } from "../../src/layers/epistemic/checks.mjs"
import { collectDiffFindings } from "../../src/gate/diffgate.mjs"

const RULE_WITNESSES = {
  "multi-line-comment": { file: "a.ts", lines: ["// line one", "// line two", "export const x = 1"] },
  "changelog-marker": { file: "a.ts", lines: ["// was using Map, now uses Set", "export const x = 1"] },
  "long-comment": { file: "a.ts", lines: ["// " + "a".repeat(130), "export const x = 1"] },
  "vend/step-numbered": { file: "a.ts", lines: ["// Step 1: validate input", "export const x = 1"] },
  "vend/section-divider": { file: "a.ts", lines: ["// ============================", "export const x = 1"] },
  "vend/markdown-in-comment": { file: "a.ts", lines: ["// **Important**: see `foo`", "export const x = 1"] },
  "vend/this-function-opener": { file: "a.ts", lines: ["// This function computes the total", "export const x = 1"] },
  "vend/file-summary-header": { file: "a.ts", lines: ["// Parser utilities", "// Handles stream framing", "export const x = 1"] },
  "vend/generic-todo": { file: "a.ts", lines: ["// TODO: handle later", "export const x = 1"] },
  "vend/ticket-ref": { file: "a.ts", lines: ["// KRY-42 retry limit", "export const x = 1"], opts: { ticketPattern: "\\bKRY-\\d+\\b" } },
  "vend/cross-file-ref": { file: "a.ts", lines: ["// see src/other.ts:42 for details", "export const x = 1"] },
  "vend/obvious-comment": { file: "a.ts", lines: ["// increment counter", "counter++"] },
  "vend/ai-plan-narration": { file: "a.ts", lines: ["// As requested, per the spec", "export const x = 1"] },
  "vend/ai-vocab-density": { file: "a.ts", lines: ["// Meticulously showcasing intricate pivotal interplay", "export const x = 1"] },
  "vend/research-citation": { file: "a.ts", lines: ["// See (Vaswani et al., 2017)", "export const x = 1"] },
  "vend/self-suppression": { file: "a.ts", lines: ["// stop-ai-slop-ignore-next-line", "export const x = 1"], diffMode: true },
  "vend/cjk-noise": { file: "a.ts", lines: [`const result = item${String.fromCharCode(0x7ed3)}`, "export const x = 1"] },
  "vend/zero-width-chars": { file: "a.ts", lines: [`// clean${String.fromCharCode(0x200b)}note`, "export const x = 1"] },
  "vend/bidi-controls": { file: "a.ts", lines: [`// clean${String.fromCharCode(0x202e)}note`, "export const x = 1"] },
  "vend/suppression-added": { diffWitness: true },
  "vend/suppression-used": { diffWitness: true },
}

// audit pair fires only in diff scans: witness = valid directive plus the slop it hides, mutant = plain code
const diffWitnessFindings = (clean) => {
  const root = mkdtempSync(join(tmpdir(), "slop-witness-"))
  try {
    const body = clean
      ? "export const x = 1\n"
      : "// stop-ai-slop-ignore-next-line vend/generic-todo -- tracking ticket pending creation\n// TODO later\nexport const x = 1\n"
    writeFileSync(join(root, "a.ts"), body)
    const added = body.trimEnd().split("\n")
    const diffText = ["diff --git a/a.ts b/a.ts", "+++ b/a.ts", `@@ -0,0 +1,${added.length} @@`, ...added.map((l) => "+" + l)].join("\n")
    return collectDiffFindings(diffText, root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

export default function run(ctx) {
  const { check, selfPath } = ctx
  const dir = mkdtempSync(join(tmpdir(), "slop-v34-"))
  try {
    // arch/forbidden-capability via config and direct API
    mkdirSync(join(dir, "src", "domain"), { recursive: true })
    mkdirSync(join(dir, "src", "infra"), { recursive: true })
    writeFileSync(
      join(dir, ".stop-ai-slop.yaml"),
      [
        "archForbiddenCapabilities:",
        "  - name: pure-domain",
        "    match: src/domain/**",
        "    forbid:",
        "      - process.env",
        "      - fs",
        "      - fetch",
        "      - sql",
      ].join("\n") + "\n",
    )
    writeFileSync(
      join(dir, "src", "domain", "pricing.ts"),
      [
        'import { readFileSync } from "node:fs"',
        "export function getRate() {",
        "  const key = process.env.RATE_KEY",
        '  return fetch("https://example.com/rate") && readFileSync(key || "x")',
        "}",
      ].join("\n") + "\n",
    )
    writeFileSync(join(dir, "src", "infra", "client.ts"), 'export const load = () => fetch("https://example.com")\n')

    const capCli = spawnSync(process.execPath, [selfPath, "--arch", "src", "--format", "agent", "--terse"], { cwd: dir, encoding: "utf8" })
    check("v34 arch/forbidden-capability blocks fs/env/fetch in domain and allows infra", capCli.status === 1 && capCli.stdout.includes("arch/forbidden-capability") && !capCli.stdout.includes("infra/client.ts"), capCli.stdout)

    // arch/copy-paste-drift + clone-density %
    const blockA = [
      "export function retryBackoffA(attempts, baseMs) {",
      "  const clamped = Math.max(1, Math.min(attempts, 10))",
      "  let total = 0",
      "  for (let i = 0; i < clamped; i++) {",
      "    const backoff = baseMs * Math.pow(2, i)",
      "    const jitter = (backoff * ((i * 37) % 100)) / 1000",
      "    total += Math.round(backoff + jitter)",
      "  }",
      "  if (total > 60000) return 60000",
      "  return total",
      "}",
    ].join("\n")
    const blockB = blockA.replace("if (total > 60000) return 60000", "if (total >= 60000) return 60000")
    const cloneDir = mkdtempSync(join(tmpdir(), "slop-v34-clone-"))
    try {
      writeFileSync(join(cloneDir, "a.js"), blockA + "\n")
      writeFileSync(join(cloneDir, "b.js"), blockB + "\n")
      const metrics = computeCloneMetrics(["."], cloneDir, { minLines: 8, detectDrift: true })
      check("v34 arch/copy-paste-drift catches 1-line drifted near-clone", metrics.nearFindings.some((f) => f.rule === "arch/copy-paste-drift"), JSON.stringify(metrics))
      check("v34 computeCloneMetrics computes totalSloc and cloneDensityPct", metrics.totalSloc >= 16 && typeof metrics.cloneDensityPct === "number")
    } finally {
      rmSync(cloneDir, { recursive: true, force: true })
    }

    // arch/hotspot-rot (churn x nesting/SLOC)
    const deepFile = [
      "export function nested(a) {",
      "  if (a > 0) {",
      "    if (a > 1) {",
      "      if (a > 2) {",
      "        if (a > 3) {",
      "          if (a > 4) {",
      "            if (a > 5) { return a }",
      "          }",
      "        }",
      "      }",
      "    }",
      "  }",
      "  return 0",
      "}",
    ].join("\n")
    const hsDir = mkdtempSync(join(tmpdir(), "slop-v34-hs-"))
    try {
      writeFileSync(join(hsDir, "hot.js"), deepFile + "\n")
      const hsFindings = checkArch(["."], hsDir, {
        hotspots: true,
        churnMap: new Map([["hot.js", 12]]),
        cloneDensityPct: 4.2,
      })
      check("v34 arch/hotspot-rot flags high-churn deep file with clone density", hsFindings.some((f) => f.rule === "arch/hotspot-rot" && f.reason.includes("4.2%")), JSON.stringify(hsFindings))
    } finally {
      rmSync(hsDir, { recursive: true, force: true })
    }

    // integrity/type-escape-chain (TS + Python + SAFETY exemption)
    const tsLines = [
      "export const a = raw as unknown as Target",
      "export const b = raw as any",
      "// SAFETY: FFI buffer layout verified by ABI test",
      "export const safe = ptr as unknown as Struct",
    ]
    const tsHits = checkIntegrityFile("src/bridge.ts", tsLines).filter((f) => f.rule === "integrity/type-escape-chain")
    check("v34 integrity/type-escape-chain catches double-cast (error) and as any (warning), respects // SAFETY:", tsHits.length === 2 && tsHits[0].severity === "error" && tsHits[1].severity === "warning", JSON.stringify(tsHits))

    const pyLines = [
      "x = cast(Any, data)",
      "def handle(a: Any, b: Any):",
      "    return a",
      "# SAFETY: dynamic plugin boundary",
      "y = cast(Any, plugin)",
    ]
    const pyHits = checkIntegrityFile("src/bridge.py", pyLines).filter((f) => f.rule === "integrity/type-escape-chain")
    check("v34 integrity/type-escape-chain catches Python cast(Any) and multi-Any params, respects # SAFETY:", pyHits.length === 2, JSON.stringify(pyHits))

    // drift/broken-doc-ref v2 (Markdown anchors, symbol-in-file, CLI flags)
    const driftDir = mkdtempSync(join(tmpdir(), "slop-v34-drift-"))
    try {
      mkdirSync(join(driftDir, "docs"), { recursive: true })
      mkdirSync(join(driftDir, "src"), { recursive: true })
      writeFileSync(join(driftDir, "src", "math.mjs"), "export function addNumbers(a, b) { return a + b }\n")
      writeFileSync(
        join(driftDir, "docs", "GUIDE.md"),
        [
          "# Real Section",
          "Good anchor: [ok](#real-section)",
          "Broken anchor: [bad](#nonexistent-anchor)",
          "Good symbol: `src/math.mjs#addNumbers`",
          "Broken symbol: `src/math.mjs#deletedFn`",
          "Good flag: `stop-ai-slop --ui`",
          "Bad flag: `stop-ai-slop --invented-ghost-flag`",
        ].join("\n") + "\n",
      )
      const docHits = checkBrokenDocRefs(driftDir, { knownFlags: KNOWN_FLAGS })
      check("v34 drift v2 catches broken anchor, missing symbol, and unknown CLI flag (3 exact hits)", docHits.length === 3, JSON.stringify(docHits.map((d) => d.reason)))
    } finally {
      rmSync(driftDir, { recursive: true, force: true })
    }

    // --trend --record and --trend history
    const trendCli1 = spawnSync(process.execPath, [selfPath, "--trend", "--record", "--trend-file", "trend.jsonl", "src/infra"], { cwd: dir, encoding: "utf8" })
    const trendCli2 = spawnSync(process.execPath, [selfPath, "--trend", "--record", "--trend-file", "trend.jsonl", "src/infra", "--format", "json"], { cwd: dir, encoding: "utf8" })
    const trendJson = trendCli2.status === 0 ? JSON.parse(trendCli2.stdout) : null
    check("v34 --trend records JSONL history and prints valid JSON with 2 entries", trendCli1.status === 0 && trendJson?.entries?.length === 2, trendCli2.stdout + trendCli2.stderr)

    // Silence Benchmark Suite: clean idiomatic multi-language workspace -> 0 findings across ALL layers
    const silenceDir = mkdtempSync(join(tmpdir(), "slop-v34-silence-"))
    try {
      mkdirSync(join(silenceDir, "src"), { recursive: true })
      mkdirSync(join(silenceDir, "docs"), { recursive: true })
      writeFileSync(join(silenceDir, "package.json"), JSON.stringify({ name: "clean-app", scripts: { test: "echo ok" } }) + "\n")
      writeFileSync(join(silenceDir, "src", "calc.ts"), "// IEEE-754 rounding guard keeps currency cents exact\nexport function toCents(amount: number): number {\n  return Math.round(amount * 100)\n}\n")
      writeFileSync(join(silenceDir, "src", "worker.py"), "def clamp(value: int, low: int, high: int) -> int:\n    return max(low, min(high, value))\n")
      writeFileSync(join(silenceDir, "src", "card.css"), ":root { --ink: #111111; --bg: #ffffff; }\n.card { color: var(--ink); background-color: var(--bg); transition: opacity 150ms ease; }\nbutton { width: 48px; height: 48px; }\nbutton:focus-visible { outline: 2px solid #111111; }\n")
      writeFileSync(join(silenceDir, "src", "page.html"), '<html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><h1>Invoices</h1><img src="/logo.png" alt="Company logo"><a href="/billing">Billing</a></body></html>\n')
      writeFileSync(join(silenceDir, "docs", "ARCHITECTURE.md"), "# Architecture\n\n`src/calc.ts#toCents` converts decimal currency amounts into integer cents.\nSee [Architecture](#architecture) and run `npm run test`.\n")

      const sComments = detectCommentSlop(
        ["// IEEE-754 rounding guard keeps currency cents exact", "export function toCents(amount: number): number { return Math.round(amount * 100) }"],
        profileFor("src/calc.ts"),
      )
      const sIntegrity = checkIntegrityFiles(["src"], silenceDir)
      const sArch = checkArch(["src"], silenceDir, {})
      const sClones = computeCloneMetrics(["src"], silenceDir, { detectDrift: true })
      const sDrift = checkDrift(["src"], silenceDir, { knownFlags: KNOWN_FLAGS })
      const sUi = checkUi(["src"], silenceDir)
      const sProse = checkProse(["docs"], silenceDir)
      const totalSilenceFindings =
        sComments.length + sIntegrity.length + sArch.length + sClones.findings.length + sClones.nearFindings.length + sDrift.length + sUi.length + sProse.length
      check("v34 Silence Benchmark: 0 findings across ALL 7 layers on clean multi-lang codebase", totalSilenceFindings === 0, JSON.stringify({ sComments, sIntegrity, sArch, sClones, sDrift, sUi, sProse }))
    } finally {
      rmSync(silenceDir, { recursive: true, force: true })
    }

    // Self-mutation: every v2 rule fires on witness and stays silent on clean mutant
    let ruleCoverageMisses = []
    for (const r of RULES) {
      const w = RULE_WITNESSES[r.id]
      if (!w) {
        ruleCoverageMisses.push(`missing witness for ${r.id}`)
        continue
      }
      const hits = w.diffWitness === true ? diffWitnessFindings(false) : detectCommentSlop(w.lines, profileFor(w.file), Boolean(w.diffMode), null, w.opts ?? null)
      const cleanMutant = w.diffWitness === true ? diffWitnessFindings(true) : detectCommentSlop(w.lines.slice(-1), profileFor(w.file), Boolean(w.diffMode), null, w.opts ?? null)
      if (!hits.some((h) => h.rule === r.id)) ruleCoverageMisses.push(`${r.id} failed to fire on witness`)
      if (cleanMutant.some((h) => h.rule === r.id)) ruleCoverageMisses.push(`${r.id} fired on clean mutant`)
    }
    check("v34 Self-Mutation: 100% of RULES fire on witness and go silent on clean mutant", ruleCoverageMisses.length === 0, JSON.stringify(ruleCoverageMisses))

    // Cross-layer witness mutation sanity (L6 UI, L7 Prose, L8 Epistemic)
    const uiMut = checkUiFile("x.css", ".a { color: #999; background: #fff; }").length > 0 && checkUiFile("x.css", ".a { color: #111; background: #fff; }").length === 0
    const proseMut = checkProseText("a.md", "It is worth noting that this works.").length > 0 && checkProseText("a.md", "This works.").length === 0
    const epiMut =
      evaluateStopCheck(JSON.stringify({ last_assistant_message: "You're absolutely right!" }), dir, { requireReceipt: false }).findings.length > 0 &&
      evaluateStopCheck(JSON.stringify({ last_assistant_message: "Verified line 42 in calc.ts." }), dir, { requireReceipt: false }).findings.length === 0
    check("v34 Self-Mutation: L6 UI, L7 Prose, and L8 Epistemic distinguish positive vs clean mutants", uiMut && proseMut && epiMut)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
