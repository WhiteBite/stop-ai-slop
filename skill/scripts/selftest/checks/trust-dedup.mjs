import { execFileSync, spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { dedupeFindings, toAgentFormat, toRdjson, toSarif } from "../../src/runtime/report.mjs"
import { currentLang, setLang } from "../../src/runtime/i18n.mjs"
import { RULES } from "../../src/rules.mjs"
import { TEST_RULES } from "../../src/layers/test/rules.mjs"
import { isTestFilePath } from "../../src/layers/test/extract.mjs"
import { activeExperimentalHookRules, hookRuleConfiguredActive, isStagedHookInvocation, stagedTestCoverageNeedsNode } from "../../src/gate/hook-delegation.mjs"

export default async function ({ check, runCli, dir }) {
  const offConfig = { experimentalRules: false, rules: new Map(), harnessRules: new Map(), overrides: [] }
  const explicitOff = { ...offConfig, experimentalRules: null, harnessRules: new Map(TEST_RULES.map((rule) => [rule.id, "off"])) }
  const optedBackIn = { ...offConfig, overrides: [{ rules: new Map([[TEST_RULES[0].id, "advisory"]]) }] }
  const needsNode = (files, config = null) => stagedTestCoverageNeedsNode({
    args: ["--staged"],
    config,
    stagedFiles: files,
    testRules: TEST_RULES,
    isTestFilePath,
  })
  check(
    "trust-hook-delegation: staged test files route to Node only while experimental test rules are active",
    isStagedHookInvocation(["--staged"]) &&
      isStagedHookInvocation(["staged"]) &&
      isStagedHookInvocation(["staged"], () => true) === false &&
      isStagedHookInvocation(["hook", "pre-commit"]) &&
      activeExperimentalHookRules(TEST_RULES, null).length === TEST_RULES.length &&
      hookRuleConfiguredActive(TEST_RULES[0], null) === true &&
      hookRuleConfiguredActive(TEST_RULES[0], offConfig) === false &&
      activeExperimentalHookRules(TEST_RULES, explicitOff).length === 0 &&
      hookRuleConfiguredActive(TEST_RULES[0], optedBackIn) === true &&
      needsNode(["src/x.test.ts"]) === true &&
      needsNode(["src/x.ts"]) === false &&
      needsNode(["src/x.test.ts"], offConfig) === false &&
      RULES.every((rule) => rule.experimental !== true),
    JSON.stringify({ experimentalCore: RULES.filter((rule) => rule.experimental === true).map((rule) => rule.id) }),
  )
  const longComment = "// " + "x".repeat(130)
  const rawDuplicates = [
    { rel: "a.ts", rule: "long-comment", severity: "error", lineNo: 2, lines: ["  // repeated   content  "] },
    { rel: "a.ts", rule: "long-comment", severity: "error", lineNo: 2, lines: ["// repeated content"] },
    { rel: "a.ts", rule: "long-comment", severity: "error", lineNo: 7, lines: ["// repeated   content"] },
    { rel: "b.ts", rule: "long-comment", severity: "error", lineNo: 2, lines: ["// repeated content"] },
    { rel: "a.ts", rule: "long-comment", severity: "error", lineNo: 9, lines: ["// different content"] },
  ]
  const deduped = dedupeFindings(rawDuplicates)
  const repeated = deduped.find((f) => f.rel === "a.ts" && f.lines[0].includes("repeated"))
  check(
    "trust-dedup: content key ignores line and whitespace, keeps file identity and distinct content",
    deduped.length === 3 && repeated?.occurrenceCount === 2 && JSON.stringify(repeated.occurrences) === JSON.stringify([2, 7]),
    JSON.stringify(deduped),
  )
  const structural = dedupeFindings([
    { rel: "a.ts", rule: "arch/module-cycle", severity: "error", lineNo: 2, lines: [], related: [{ rel: "b.ts", lineNo: 4, message: "imports a.ts" }] },
    { rel: "a.ts", rule: "arch/module-cycle", severity: "error", lineNo: 8, lines: [], related: [{ rel: "b.ts", lineNo: 9, message: "imports a.ts" }] },
    { rel: "a.ts", rule: "arch/module-cycle", severity: "error", lineNo: 12, lines: [], related: [{ rel: "c.ts", lineNo: 9, message: "imports a.ts" }] },
  ])
  check(
    "trust-dedup: structural fallback identity excludes every line position",
    structural.length === 2 && structural[0].occurrenceCount === 2 && JSON.stringify(structural[0].occurrences) === JSON.stringify([2, 8]),
    JSON.stringify(structural),
  )

  let rdjson = null
  let sarif = null
  try {
    rdjson = JSON.parse(toRdjson(rawDuplicates))
    sarif = JSON.parse(toSarif(rawDuplicates))
  } catch {}
  const rdRepeated = rdjson?.diagnostics?.find((d) => d.location.path === "a.ts" && d.ruleId === "long-comment")
  const sarifRepeated = sarif?.runs?.[0]?.results?.find((r) => r.ruleId === "long-comment" && r.locations?.[0]?.physicalLocation?.artifactLocation?.uri === "a.ts")
  check(
    "trust-dedup: rdjson and sarif preserve occurrence metadata",
    rdjson?.diagnostics?.filter((d) => d.ruleId === "long-comment" && d.location.path === "a.ts").length === 2 &&
      rdRepeated?.occurrenceCount === 2 &&
      JSON.stringify(rdRepeated.occurrences) === JSON.stringify([2, 7]) &&
      sarifRepeated?.properties?.occurrenceCount === 2,
    JSON.stringify({ rdjson: rdRepeated, sarif: sarifRepeated?.properties }).slice(0, 500),
  )

  const previousLang = currentLang()
  setLang("en")
  const agent = toAgentFormat([
    { rel: "a.ts", rule: "long-comment", severity: "error", lineNo: 2, lines: [longComment] },
    { rel: "a.ts", rule: "vend/step-numbered", severity: "warning", lineNo: 4, lines: ["// Step 3: normalize the payload"], reason: "step-word" },
  ])
  setLang(previousLang)
  check(
    "trust-agent-template: typed what/why/how-to-fix template echoes pattern class without a verbatim line",
    agent.includes("[long-comment]") &&
      agent.includes("WHAT:") &&
      agent.includes("WHY:") &&
      agent.includes("HOW-TO-FIX:") &&
      agent.includes("DO NOT:") &&
      agent.includes("IF BLOCKED:") &&
      !agent.includes("fragment=") &&
      agent.includes("pattern=step-word") &&
      !agent.includes(longComment),
    agent.slice(0, 900),
  )

  const plain = join(dir, "trust-dedup-plain")
  mkdirSync(plain, { recursive: true })
  writeFileSync(join(plain, "dup.ts"), `${longComment}\nconst x = 1\n${longComment}\n`)
  const scan = runCli(["scan", "dup.ts", "--lang", "en"], plain)
  check(
    "trust-dedup: full-scan duplicate content reports one finding with occurrence count",
    scan.status === 1 && scan.out.includes("occurrences=2") && scan.out.includes("slop-gate: 1 finding(s), 1 error(s)"),
    `exit ${scan.status}: ${scan.out.slice(0, 500)}`,
  )
  const scanJson = runCli(["scan", "dup.ts", "--lang", "en", "--format", "json"], plain)
  let scanDoc = null
  try { scanDoc = JSON.parse(scanJson.out) } catch {}
  check(
    "trust-dedup: scan rdjson emits occurrenceCount and line occurrences",
    scanDoc?.diagnostics?.length === 1 && scanDoc.diagnostics[0].occurrenceCount === 2 && JSON.stringify(scanDoc.diagnostics[0].occurrences) === JSON.stringify([1, 3]),
    `exit ${scanJson.status}: ${scanJson.out.slice(0, 500)}`,
  )

  const repo = join(dir, "trust-dedup-diff")
  mkdirSync(repo, { recursive: true })
  const git = (args) => execFileSync("git", args, { cwd: repo, stdio: "pipe" })
  git(["init", "-q"])
  writeFileSync(join(repo, "outside.ts"), `const x = 1\n${longComment}\n`)
  writeFileSync(join(repo, "control.ts"), Array.from({ length: 12 }, (_, i) => `const c${i} = 1`).join("\n") + "\n")
  git(["add", "."])
  git(["-c", "user.name=slop-selftest", "-c", "user.email=slop@example.invalid", "commit", "-qm", "init"])
  appendFileSync(join(repo, "outside.ts"), `const later = 1\n${longComment}\n`)
  const diffMasked = runCli(["--diff", "HEAD", "--lang", "en"], repo)
  check(
    "trust-dedup: diff mode masks content already present outside diff scope",
    diffMasked.status === 0 && !diffMasked.out.includes("long-comment"),
    `exit ${diffMasked.status}: ${diffMasked.out.slice(0, 500)}`,
  )
  const controlLines = Array.from({ length: 12 }, (_, i) => `const c${i} = 1`)
  controlLines.splice(2, 0, longComment)
  controlLines.splice(10, 0, longComment)
  writeFileSync(join(repo, "control.ts"), controlLines.join("\n") + "\n")
  const diffFresh = runCli(["--diff", "HEAD", "--lang", "en"], repo)
  const longLines = diffFresh.out.split("\n").filter((line) => line.includes("long-comment"))
  check(
    "trust-dedup: duplicate diff occurrences aggregate across separated runs without masking distinct additions",
    diffFresh.status === 1 && longLines.length === 1 && longLines[0].includes("control.ts") && longLines[0].includes("occurrences=2"),
    `exit ${diffFresh.status}: ${diffFresh.out.slice(0, 700)}`,
  )

  const shimRepo = join(dir, "trust-hook-shim")
  mkdirSync(shimRepo, { recursive: true })
  const gitShim = (args) => execFileSync("git", args, { cwd: shimRepo, stdio: "pipe" })
  gitShim(["init", "-q"])
  writeFileSync(join(shimRepo, "base.ts"), "const base = 1\n")
  gitShim(["add", "."])
  gitShim(["-c", "user.name=slop-selftest", "-c", "user.email=slop@example.invalid", "commit", "-qm", "init"])
  const shimBin = fileURLToPath(new URL("../../../../bin/stop-ai-slop.mjs", import.meta.url))
  const runShim = () => spawnSync(process.execPath, [shimBin, "--staged", "--lang", "en"], {
    cwd: shimRepo,
    encoding: "utf8",
    env: { ...process.env, STOP_AI_SLOP_NATIVE_BIN: process.execPath },
  })
  writeFileSync(join(shimRepo, "src.ts"), "const changed = 1\n")
  gitShim(["add", "src.ts"])
  const control = runShim()
  check(
    "trust-hook-delegation: shim keeps native path when no staged test file is affected",
    control.status !== 0 && !control.stdout.includes("scope=diff"),
    `exit ${control.status}: ${(control.stdout + control.stderr).slice(0, 300)}`,
  )
  gitShim(["reset", "-q"])
  writeFileSync(join(shimRepo, "x.test.ts"), "const testFixture = 1\n")
  gitShim(["add", "x.test.ts"])
  const delegated = runShim()
  check(
    "trust-hook-delegation: shim delegates staged test files to Node while experimental test rules are active",
    delegated.status === 0 && delegated.stdout.includes("scope=diff") && delegated.stdout.includes("test-files=1"),
    `exit ${delegated.status}: ${(delegated.stdout + delegated.stderr).slice(0, 500)}`,
  )
}
