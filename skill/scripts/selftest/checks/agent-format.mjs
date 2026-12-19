import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { HARNESS_RULES, HARNESS_RULE_EN } from "../../src/runtime/harness-rules.mjs"
import { artifactUri, explainText, toAgentFormat, toSarif } from "../../src/runtime/report.mjs"
import { setLang } from "../../src/runtime/i18n.mjs"
import { packageVersion } from "../../src/runtime/version.mjs"
import { RULES_VERSION } from "../../src/rules.mjs"

export default async function ({ check, runCli, dir }) {
  const many = Array.from({ length: 8 }, (_, i) => ({
    rel: `src/f${i}.ts`,
    lineNo: i + 1,
    rule: i % 2 === 0 ? "changelog-marker" : "vend/step-numbered",
    severity: i % 2 === 0 ? "error" : "warning",
    lines: ["// slop"],
  }))
  const prevLang = "ru"
  setLang("en")
  const agentOut = toAgentFormat(many)
  setLang(prevLang)

  check(
    "agent-format-contract: --format agent содержит FAIL, WHY/HOW-TO-FIX/DO NOT/IF BLOCKED и кап 5 находок",
    agentOut.includes("STOP-AI-SLOP HARNESS [FAIL]") &&
      agentOut.includes("[1/8] ERROR") &&
      agentOut.includes("[5/8]") &&
      !agentOut.includes("[6/8]") &&
      agentOut.includes("+3 more finding(s) hidden") &&
      agentOut.includes("WHY:") &&
      agentOut.includes("HOW-TO-FIX:") &&
      agentOut.includes("DO NOT:") &&
      agentOut.includes("IF BLOCKED:") &&
      !/\x1b\[/.test(agentOut),
    agentOut.slice(0, 400),
  )

  check(
    "agent-format-pass: 0 находок → STOP-AI-SLOP HARNESS [PASS]",
    toAgentFormat([]).includes("STOP-AI-SLOP HARNESS [PASS]"),
    toAgentFormat([]),
  )

  const sarif = JSON.parse(
    toSarif([
      {
        rel: "src/my file#1.ts",
        lineNo: 4,
        rule: "multi-line-comment",
        severity: "error",
        lines: ["// a", "// b", "// c"],
      },
      {
        rel: "src/a.ts",
        lineNo: 2,
        rule: "arch/module-cycle",
        severity: "error",
        lines: [],
        reason: "cycle",
        related: [{ rel: "src/b.ts", lineNo: 1, message: "imports src/a.ts" }],
      },
    ]),
  )
  const r0 = sarif.runs[0].results.find((r) => r.ruleId === "multi-line-comment")
  const r1 = sarif.runs[0].results.find((r) => r.ruleId === "arch/module-cycle")
  check(
    "sarif-v2-upgrade: partialFingerprints, ruleIndex, RFC-3986 URI, startColumn, endLine, relatedLocations",
    typeof r0?.partialFingerprints?.["stop-ai-slop/v2"] === "string" &&
      typeof r0?.ruleIndex === "number" &&
      sarif.runs[0].tool.driver.rules[r0.ruleIndex]?.id === "multi-line-comment" &&
      r0.locations[0].physicalLocation.artifactLocation.uri === "src/my%20file%231.ts" &&
      r0.locations[0].physicalLocation.region.startColumn === 1 &&
      r0.locations[0].physicalLocation.region.endLine === 6 &&
      r1?.relatedLocations?.length === 1 &&
      artifactUri("a\\b c.ts") === "a/b%20c.ts",
    JSON.stringify({ r0, r1 }).slice(0, 400),
  )

  const v1 = runCli(["--version"], dir)
  const v2 = runCli(["-V"], dir)
  const h1 = runCli(["-h"], dir)
  const ver = packageVersion()
  check(
    "cli-ergonomics-version-help: --version, -V возвращают версию, -h печатает справку [exit 0]",
    v1.status === 0 && v1.out.trim() === `${ver}+rules.${RULES_VERSION}` && v2.status === 0 && v2.out.trim() === `${ver}+rules.${RULES_VERSION}` && h1.status === 0 && h1.out.includes("--harness"),
    `v1=${v1.out.trim()} v2=${v2.out.trim()} h1=${h1.status}`,
  )

  const eqExplain = runCli(["--lang=en", "--explain=arch/module-cycle"], dir)
  check(
    "cli-ergonomics-equals: --lang=en --explain=arch/module-cycle работает [exit 0]",
    eqExplain.status === 0 && eqExplain.out.includes("arch/module-cycle [error]") && eqExplain.out.includes("Do not:") && eqExplain.out.includes("If blocked:"),
    `exit ${eqExplain.status}: ${eqExplain.out.slice(0, 300)}`,
  )

  const allHarnessI18n = HARNESS_RULES.every((r) => {
    const en = HARNESS_RULE_EN[r.id]
    if (!en) return false
    const fields = ["message", "why", "instead", "write", "ignoreWhen", "doNot", "ifBlocked"]
    return fields.every((k) => typeof r[k] === "string" && r[k].length > 0 && typeof en[k] === "string" && en[k].length > 0) && explainText(r.id) !== null
  })
  check("harness-rules-i18n: все HARNESS_RULES имеют полные RU+EN поля и --explain", allHarnessI18n, `${HARNESS_RULES.length} rules`)

  const staleDir = join(dir, "stale-baseline-case")
  mkdirSync(staleDir, { recursive: true })
  writeFileSync(join(staleDir, "clean.ts"), "export const ok = 1\n")
  writeFileSync(join(staleDir, "stop-ai-slop.baseline.txt"), "# slop-gate baseline v2: fp:<sha256-16>\nfp:0123456789abcdef\n")
  const staleFull = runCli(["scan", "."], staleDir)
  const staleSingle = runCli(["scan", "clean.ts"], staleDir)
  rmSync(staleDir, { recursive: true, force: true })
  check(
    "cli-stale-baseline-notice: scan . предупреждает об устаревших записях, scan single-file — нет",
    staleFull.status === 0 && staleFull.out.includes("--baseline-prune") && staleSingle.status === 0 && !staleSingle.out.includes("--baseline-prune"),
    `full=${staleFull.out} | single=${staleSingle.out}`,
  )
}
