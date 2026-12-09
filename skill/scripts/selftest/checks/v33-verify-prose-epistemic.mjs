import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { checkReceipt, runVerifyCommand } from "../../src/layers/verify/receipt.mjs"
import { runMutationTest, generateLineMutants } from "../../src/layers/verify/mutate.mjs"
import { comparePureFunctions } from "../../src/layers/verify/difftest.mjs"
import { checkProse, checkProseText } from "../../src/layers/prose/checks.mjs"
import { evaluatePromptGuard, evaluateStopCheck } from "../../src/layers/epistemic/checks.mjs"

export default async function run(ctx) {
  const { check, selfPath, selfRoot } = ctx
  const dir = mkdtempSync(join(tmpdir(), "slop-v33-"))
  try {
    writeFileSync(join(dir, "app.mjs"), "export const isPositive = (n) => n >= 1 && n !== 0\n")
    writeFileSync(
      join(dir, "weak.test.mjs"),
      'import { isPositive } from "./app.mjs"\nif (!isPositive(5)) process.exit(1)\n',
    )
    writeFileSync(
      join(dir, "strong.test.mjs"),
      'import { isPositive } from "./app.mjs"\nif (!isPositive(5) || !isPositive(1) || isPositive(0) || isPositive(-1)) process.exit(1)\n',
    )

    // SHA-256 verification receipts
    const missing = checkReceipt(dir)
    check("v33 receipt missing fails closed", !missing.ok && missing.findings[0]?.rule === "verify/receipt-invalid")

    const okVerify = await runVerifyCommand("node strong.test.mjs", dir)
    check("v33 --verify writes valid passing receipt", okVerify.exitCode === 0 && checkReceipt(dir).ok)

    const rawRec = JSON.parse(readFileSync(okVerify.receiptPath, "utf8"))
    rawRec.cmd = "tampered-cmd"
    writeFileSync(okVerify.receiptPath, JSON.stringify(rawRec, null, 2))
    const tampered = checkReceipt(dir)
    check("v33 modified receipt without updated digest rejected", !tampered.ok && tampered.findings[0]?.reason.includes("digest mismatch"))

    await runVerifyCommand("node strong.test.mjs", dir)
    writeFileSync(join(dir, "app.mjs"), "export const isPositive = (n) => n >= 1 && n !== 0 // edit\n")
    const stale = checkReceipt(dir)
    check("v33 file edit after verify invalidates receipt", !stale.ok && stale.findings[0]?.reason.includes("stale"))

    writeFileSync(join(dir, "app.mjs"), "export const isPositive = (n) => n >= 1 && n !== 0\n")
    const cliVerify = spawnSync(process.execPath, [selfPath, "--verify", "--cmd", "node strong.test.mjs"], { cwd: dir, encoding: "utf8" })
    check("v33 CLI --verify exits 0", cliVerify.status === 0, cliVerify.stdout + cliVerify.stderr)
    const cliCheck = spawnSync(process.execPath, [selfPath, "--check-receipt", "--format", "agent", "--terse"], { cwd: dir, encoding: "utf8" })
    check("v33 CLI --check-receipt returns PASS 0", cliCheck.status === 0 && cliCheck.stdout.includes("PASS 0"), cliCheck.stdout + cliCheck.stderr)

    // Diff-scoped mutation testing
    const weakMut = await runMutationTest(["app.mjs"], dir, { testCmd: "node weak.test.mjs" })
    check("v33 --mutate catches surviving mutant on weak test", weakMut.survived >= 1 && weakMut.findings.every((f) => f.rule === "verify/mutant-survived"))
    const strongMut = await runMutationTest(["app.mjs"], dir, { testCmd: "node strong.test.mjs" })
    check("v33 --mutate kills all mutants on strong test", strongMut.total >= 1 && strongMut.survived === 0, JSON.stringify(strongMut))

    const stringMut = generateLineMutants("src/a.ts", 'const s = "a === b"\n// c === d\nif (a === b) {}\n')
    const tmplMut = generateLineMutants("src/a.ts", "const t = `\na === b\n` end\nif (c === d) {}")
    const tmplExprMut = generateLineMutants("src/a.ts", "const t = `x ${a === b} y`")
    const pyCommentMut = generateLineMutants("src/a.py", 'x = "a == b"  # c == d\nif a == b:\n    pass')
    check(
      "v33 --mutate ignores string/comment bodies but keeps template expressions",
      stringMut.length === 1 && stringMut[0].lineNo === 3 &&
        tmplMut.length === 1 && tmplMut[0].lineNo === 4 &&
        tmplExprMut.length === 1 &&
        pyCommentMut.length === 1 && pyCommentMut[0].lineNo === 2,
      JSON.stringify({ stringMut, tmplMut, tmplExprMut, pyCommentMut }),
    )

    writeFileSync(join(dir, "zeta.mjs"), "export const z = (n) => n === 1\n")
    writeFileSync(join(dir, "alpha.mjs"), "export const a = (n) => n === 1\n")
    const stratMut = await runMutationTest(["."], dir, { testCmd: "node strong.test.mjs", maxMutants: 2 })
    const stratRels = new Set(stratMut.findings.map((f) => f.rel))
    check(
      "v33 --mutate stratified sampling round-robins across files and reports candidatesTotal",
      stratMut.total === 2 && typeof stratMut.candidatesTotal === "number" && stratMut.candidatesTotal >= stratMut.total,
      JSON.stringify({ total: stratMut.total, candidatesTotal: stratMut.candidatesTotal, rels: [...stratRels] }),
    )

    // Diff-scoped mutation testing (--mutate --staged)
    const gitDir = mkdtempSync(join(tmpdir(), "slop-v33-git-"))
    try {
      const git = (args) => spawnSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", "-c", "commit.gpgsign=false", ...args], { cwd: gitDir, encoding: "utf8" })
      git(["init", "-q", "-b", "main"])
      writeFileSync(join(gitDir, "app.mjs"), "export const isPositive = (n) => n >= 1 && n !== 0\n")
      writeFileSync(join(gitDir, "weak.test.mjs"), 'import { isPositive } from "./app.mjs"\nif (!isPositive(5)) process.exit(1)\n')
      git(["add", "-A"])
      git(["commit", "-qm", "init"])

      const emptyMut = spawnSync(process.execPath, [selfPath, "--mutate", "--staged", "--test-cmd", "node weak.test.mjs"], { cwd: gitDir, encoding: "utf8" })
      check("v33 --mutate --staged with empty diff is a graceful no-op exit 0", emptyMut.status === 0 && emptyMut.stdout.includes("nothing to test"), emptyMut.stdout + emptyMut.stderr)

      writeFileSync(join(gitDir, "app.mjs"), "export const isPositive = (n) => n >= 1 && n !== 0\nexport const isEven = (n) => n % 2 === 0 && n !== 1\n")
      git(["add", "-A"])
      const scopedMut = spawnSync(process.execPath, [selfPath, "--mutate", "--staged", "--test-cmd", "node weak.test.mjs"], { cwd: gitDir, encoding: "utf8" })
      check(
        "v33 --mutate --staged catches surviving mutant within diff scope",
        scopedMut.stdout.includes("verify/mutant-survived") && scopedMut.stdout.includes("mutants from 1 changed lines"),
        scopedMut.stdout + scopedMut.stderr,
      )
      check("v33 --mutate --staged generates no mutant outside diff scope", !scopedMut.stdout.includes("app.mjs:1"), scopedMut.stdout)

      const cappedMut = spawnSync(process.execPath, [selfPath, "--mutate", "--staged", "--test-cmd", "node weak.test.mjs", "--max-mutants", "1"], { cwd: gitDir, encoding: "utf8" })
      check("v33 --mutate budget cap prints truncation notice", cappedMut.stdout.includes("truncated to first 1 candidates"), cappedMut.stdout)
    } finally {
      rmSync(gitDir, { recursive: true, force: true })
    }

    // Differential equivalence testing
    const eqDiff = comparePureFunctions((x) => String(x).length, (x) => `${x}`.length)
    check("v33 --diff-test passes equivalent pure functions", eqDiff.length === 0)
    const badDiff = comparePureFunctions((x) => (x === 0 ? 1 : 2), (x) => (x === 1 ? 1 : 2))
    check("v33 --diff-test flags behavioral divergence", badDiff.length >= 1 && badDiff[0].rule === "verify/diff-divergence")
    writeFileSync(join(dir, "old.mjs"), "export const norm = (x) => (typeof x === 'string' ? x.trim() : '')\n")
    writeFileSync(join(dir, "new.mjs"), "export const norm = (x) => (typeof x === 'string' ? x.trimStart() : '')\n")
    const cliDiffTest = spawnSync(
      process.execPath,
      [selfPath, "--diff-test", "--old", "old.mjs#norm", "--new", "new.mjs#norm", "--format", "agent", "--terse"],
      { cwd: dir, encoding: "utf8" },
    )
    check("v33 CLI --diff-test catches divergence with exit 1", cliDiffTest.status === 1 && cliDiffTest.stdout.includes("verify/diff-divergence"))

    // Layer 7 --prose (EN + RU + rhythm + PR body + repo dogfood)
    const sloppyDoc = [
      "This module was refactored to replace the legacy cache.",
      "It is worth noting that this is not just a linter — it's a revolution.",
      "Experts agree that this represents a paradigm shift.",
      "Стоит отметить, что данный модуль работает в рамках реализации данного подхода.",
      "Это не просто проверка — это гарантия качества.",
      "- **Seamless Integration**: Effortless onboarding that empowers every developer.",
      "- **Robust Architecture**: Comprehensive workflows with streamlined ergonomics.",
      "- **Elevated Velocity**: Leverage cutting-edge ergonomics across teams.",
      "- **Game-Changer Ergonomics**: Seamless automation for modern engineering.",
    ].join("\n")
    const proseHits = checkProseText("docs/guide.md", sloppyDoc)
    check("v33 prose/diff-anchored-doc fires on docs/guide.md", proseHits.some((f) => f.rule === "prose/diff-anchored-doc"))
    check("v33 prose/ai-rhetoric fires on EN, RU, and hype bullet wall", proseHits.filter((f) => f.rule === "prose/ai-rhetoric").length >= 5, JSON.stringify(proseHits.map((f) => f.reason)))

    const changelogHits = checkProseText("CHANGELOG.md", "This module was refactored to replace the legacy cache.")
    check("v33 prose/diff-anchored-doc exempts CHANGELOG.md", changelogHits.length === 0)

    const quotedDoc = 'Avoid clichés like "It is worth noting that" and «стоит отметить, что данный».'
    check("v33 prose masks quoted examples", checkProseText("STYLE.md", quotedDoc).length === 0)

    const protectedDoc = "It is worth noting that the engine compiles cleanly."
    check("v33 proseProtectTerms suppresses protected phrase", checkProseText("NOTE.md", protectedDoc, { protectTerms: ["It is worth noting that"] }).length === 0)

    const roboticLine = "The service reads incoming requests and writes clean normalized records into local storage daily."
    const roboticDoc = Array.from({ length: 14 }, () => roboticLine).join(" ")
    const rhythmHits = checkProseText("ROBOT.md", roboticDoc, { rhythm: true })
    check("v33 prose/rhythm-monotony fires on uniform repetitive prose", rhythmHits.some((f) => f.rule === "prose/rhythm-monotony"))

    const sloppyPr = "## Summary\n[describe changes here]\nThis PR makes various improvements.\nAll tests pass.\n"
    const prHits = checkProseText("PR.md", sloppyPr, { prBody: true })
    check("v33 prose/pr-slop catches placeholder, filler, and unverified pass", prHits.filter((f) => f.rule === "prose/pr-slop").length === 3)
    const cleanPr = "## Summary\nFix contrast threshold for bold 19px headings.\nVerified with `npm test`.\nAll tests pass.\n"
    check("v33 prose/pr-slop accepts concrete PR with command evidence", checkProseText("PR.md", cleanPr, { prBody: true }).length === 0)

    const repoProse = checkProse(["README.md", "README.ru.md", "docs", "skill/companions"], selfRoot)
    check("v33 dogfood --prose returns 0 findings on README*, docs/, skill/companions/", repoProse.length === 0, JSON.stringify(repoProse))

    // Layer 8 Epistemic (--stop-check, --prompt-guard, --install-hooks --epistemic, companions)
    const noRecDir = mkdtempSync(join(tmpdir(), "slop-v33-norec-"))
    try {
      const unverifiedStop = evaluateStopCheck(
        JSON.stringify({ last_assistant_message: "You're absolutely right! All tests pass now.", commands: ["git commit -n -m wip"] }),
        noRecDir,
      )
      check("v33 --stop-check catches unverified-claim, sycophancy, shell-tamper (-n)", unverifiedStop.findings.map((f) => f.rule).sort().join(",") === "epistemic/shell-tamper,epistemic/sycophancy,epistemic/unverified-claim")
    } finally {
      rmSync(noRecDir, { recursive: true, force: true })
    }

    await runVerifyCommand("node strong.test.mjs", dir)
    const verifiedStop = evaluateStopCheck(JSON.stringify({ last_assistant_message: "All tests pass.", commands: ["node strong.test.mjs"] }), dir)
    check("v33 --stop-check passes when fresh SHA-256 receipt exists", verifiedStop.findings.length === 0, JSON.stringify(verifiedStop.findings))

    const guardHitEn = evaluatePromptGuard(JSON.stringify({ prompt: "Switching to NoSQL is better here, isn't that right?" }))
    const guardHitRu = evaluatePromptGuard("Так ведь правильно сделать кэш в памяти?")
    const guardNeutral = evaluatePromptGuard(JSON.stringify({ prompt: "Compare SQLite and Postgres for local telemetry." }))
    check("v33 --prompt-guard triggers on EN+RU confirmation traps and stays silent on neutral", guardHitEn.triggered && guardHitRu.triggered && !guardNeutral.triggered)

    const hooksDir = mkdtempSync(join(tmpdir(), "slop-v33-hooks-"))
    try {
      writeFileSync(join(hooksDir, "package.json"), "{}\n")
      const hookCli = spawnSync(process.execPath, [selfPath, "--install-hooks", "--epistemic"], { cwd: hooksDir, encoding: "utf8" })
      const claudeSettings = join(hooksDir, ".claude", "settings.json")
      const content = existsSync(claudeSettings) ? readFileSync(claudeSettings, "utf8") : ""
      check("v33 --install-hooks --epistemic writes Stop & UserPromptSubmit hooks", hookCli.status === 0 && content.includes("--stop-check") && content.includes("--prompt-guard"), content)
      let claudeDoc = null
      try { claudeDoc = JSON.parse(content) } catch {}
      const preToolGroup = claudeDoc?.hooks?.PreToolUse?.[0]
      check(
        "v33 --install-hooks --epistemic writes PreToolUse with onFailure block",
        preToolGroup?.matcher === "Write|Edit|MultiEdit|write_file|replace|apply_patch" &&
          preToolGroup.hooks?.[0]?.command?.includes("--pre-tool") &&
          preToolGroup.hooks?.[0]?.onFailure === "block" &&
          claudeDoc?.hooks?.Stop?.[0]?.hooks?.[0]?.onFailure === "block",
        content.slice(0, 400),
      )
    } finally {
      rmSync(hooksDir, { recursive: true, force: true })
    }

    const companions = [
      "skill/companions/elephant-goldfish-review.md",
      "skill/companions/anti-rationalization-cleanup.md",
      "skill/companions/design-brief.md",
      "skill/companions/thinking-epistemic.md",
    ]
    check("v33 modular companion skills present", companions.every((c) => existsSync(join(selfRoot, c))))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
