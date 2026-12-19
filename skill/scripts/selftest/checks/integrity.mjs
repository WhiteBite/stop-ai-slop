import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { checkIntegrityDiff, checkIntegrityFile } from "../../src/integrity/checks.mjs"

export default async function ({ check, runCli, selfPath, dir }) {
  const skipJs = checkIntegrityFile("src/auth.test.ts", ['describe("a", () => { it.skip("x", () => {}) })'])
  const skipPy = checkIntegrityFile("tests/test_a.py", ["@pytest.mark.skip", "def test_x():", "    assert True"])
  const skipRs = checkIntegrityFile("tests/a_test.rs", ["#[test]", "#[ignore]", "fn ok() {}"])
  const skipComment = checkIntegrityFile("src/auth.test.ts", ["// it.skip('in comment')", 'it("real", () => expect(1).toBe(1))'])
  check(
    "integrity-test-skip: JS/Py/Rust skip пойманы, комментарий чист",
    skipJs.some((f) => f.rule === "integrity/test-skip") &&
      skipPy.some((f) => f.rule === "integrity/test-skip") &&
      skipRs.some((f) => f.rule === "integrity/test-skip") &&
      skipComment.length === 0,
    JSON.stringify({ js: skipJs.length, py: skipPy.length, rs: skipRs.length, comment: skipComment.length }),
  )

  const catchJs = checkIntegrityFile("src/a.ts", ["try { run() } catch (e) {}"])
  const catchMulti = checkIntegrityFile("src/a.ts", ["try { run() } catch (e) {", "}"])
  const catchPy = checkIntegrityFile("src/a.py", ["try:", "    run()", "except Exception:", "    pass"])
  const catchGo = checkIntegrityFile("src/a.go", ["if err != nil {}"])
  const catchOk = checkIntegrityFile("src/a.ts", ["try { run() } catch (e) { throw e }"])
  check(
    "integrity-empty-catch: JS/multiline/Py/Go пустые catch пойманы, throw e чист",
    catchJs.some((f) => f.rule === "integrity/empty-catch") &&
      catchMulti.some((f) => f.rule === "integrity/empty-catch") &&
      catchPy.some((f) => f.rule === "integrity/empty-catch") &&
      catchGo.some((f) => f.rule === "integrity/empty-catch") &&
      catchOk.length === 0,
    JSON.stringify({ catchJs: catchJs.length, catchMulti: catchMulti.length, catchPy: catchPy.length, catchGo: catchGo.length, catchOk: catchOk.length }),
  )

  const supTs = checkIntegrityFile("src/a.ts", ["// @ts-ignore", "const x = v as any", "// eslint-disable-next-line"])
  const supExpectOk = checkIntegrityFile("src/a.ts", ["// @ts-expect-error legacy SDK returns string here", "const x = 1"])
  check(
    "integrity-lint-suppress: @ts-ignore / eslint-disable пойманы, as any ушёл в type-escape-chain, @ts-expect-error с причиной чист",
    supTs.filter((f) => f.rule === "integrity/lint-suppress").length === 2 && supExpectOk.length === 0,
    JSON.stringify({ supTs: supTs.length, supExpectOk: supExpectOk.length }),
  )

  const covForms = [
    "/* istanbul ignore if */",
    "/* istanbul ignore else */",
    "/* istanbul ignore next */",
    "/* istanbul ignore line */",
    "/* istanbul ignore file */",
    "/* istanbul ignore start */",
    "/* istanbul ignore stop */",
    "/* v8 ignore next */",
    "// v8 ignore start",
    "/* v8 ignore stop */",
    "/* v8 ignore if */",
    "/* v8 ignore else */",
    "/* v8 ignore file */",
    "/* v8 ignore next 3 */",
    "/* c8 ignore next */",
    "/* c8 ignore if */",
    "/* c8 ignore else */",
    "/* c8 ignore file */",
    "// c8 ignore start",
    "// c8 ignore stop",
    "/* node:coverage ignore next */",
    "/* node:coverage ignore file */",
    "// node:coverage disable",
  ]
  const covHits = covForms.filter((line) => checkIntegrityFile("src/a.ts", [line]).some((f) => f.rule === "integrity/lint-suppress"))
  const covDead = ["/* istanbul ignore noise */", "/* xv8 ignore next */", "/* vc8 ignore if */"]
  const covDeadHits = covDead.filter((line) => checkIntegrityFile("src/a.ts", [line]).some((f) => f.rule === "integrity/lint-suppress"))
  check(
    "integrity-lint-suppress: istanbul/v8/c8/node:coverage полный hint-set пойман, noise и partial-token чисты",
    covHits.length === covForms.length && covDeadHits.length === 0,
    JSON.stringify({ missed: covForms.filter((l) => !covHits.includes(l)), falseHits: covDeadHits }),
  )

  const multiPositiveInputs = [
    ["/* istanbul", "   ignore next */", "const x = 1"],
    ["/* v8 ignore", " * file */", "const x = 1"],
    ["/* c8", "ignore start */", "const x = 1"],
    ["/* node:coverage", "disable */", "const x = 1"],
    ["const before = 0 /* istanbul", "   ignore next */", "const x = 1"],
  ]
  const multiPositives = multiPositiveInputs.map((lines) => checkIntegrityFile("src/a.ts", lines).filter((f) => f.rule === "integrity/lint-suppress"))
  const capHitLines = ["/*", ...Array(47).fill("filler"), "istanbul", "ignore next */"]
  const capMissLines = ["/*", ...Array(48).fill("filler"), "istanbul", "ignore next */"]
  const capHit = checkIntegrityFile("src/a.ts", capHitLines).filter((f) => f.rule === "integrity/lint-suppress")
  const capMiss = checkIntegrityFile("src/a.ts", capMissLines).filter((f) => f.rule === "integrity/lint-suppress")
  const multiNegativeInputs = [
    ["/* license mentions istanbul", "in prose only */"],
    ["/* istanbul", "ignore next"],
    ["// istanbul", "// ignore next"],
  ]
  const multiNegatives = multiNegativeInputs.map((lines) => checkIntegrityFile("src/a.ts", lines).filter((f) => f.rule === "integrity/lint-suppress"))
  check(
    "integrity-lint-suppress: multiline coverage tokens пойманы на opener-строке, split line comments/unclosed/cap-overflow чисты",
    multiPositives.every((hits) => hits.length === 1 && hits[0].lineNo === 1 && hits[0].reason.includes("multiline-block")) &&
      capHit.length === 1 &&
      capMiss.length === 0 &&
      multiNegatives.every((hits) => hits.length === 0),
    JSON.stringify({ positives: multiPositives.map((hits) => hits.map((f) => [f.lineNo, f.reason])), capHit: capHit.length, capMiss: capMiss.length, negatives: multiNegatives.map((hits) => hits.length) }),
  )

  const splitLines = ["/* istanbul", "   ignore next */", "const x = 1"]
  const diffDirective = checkIntegrityFile("src/a.ts", splitLines, { onlyLines: new Set([2]) }).filter((f) => f.rule === "integrity/lint-suppress")
  const diffOpenerOnly = checkIntegrityFile("src/a.ts", splitLines, { onlyLines: new Set([1]) }).filter((f) => f.rule === "integrity/lint-suppress")
  const diffOutside = checkIntegrityFile("src/a.ts", splitLines, { onlyLines: new Set([3]) }).filter((f) => f.rule === "integrity/lint-suppress")
  const fullScan = checkIntegrityFile("src/a.ts", splitLines).filter((f) => f.rule === "integrity/lint-suppress")
  check(
    "integrity-lint-suppress: diff-mode атрибутирует reconstructed block на первую добавленную строку span, full-scan на opener",
    diffDirective.length === 1 &&
      diffDirective[0].lineNo === 2 &&
      diffDirective[0].reason.includes("multiline-block") &&
      diffOpenerOnly.length === 1 &&
      diffOpenerOnly[0].lineNo === 1 &&
      diffOutside.length === 0 &&
      fullScan.length === 1 &&
      fullScan[0].lineNo === 1,
    JSON.stringify({ diffDirective: diffDirective.map((f) => f.lineNo), diffOpenerOnly: diffOpenerOnly.map((f) => f.lineNo), diffOutside: diffOutside.length, fullScan: fullScan.map((f) => f.lineNo) }),
  )

  const stubRs = checkIntegrityFile("src/lib.rs", ["pub fn work() { todo!() }"])
  const stubPy = checkIntegrityFile("src/lib.py", ["def work():", "    raise NotImplementedError()"])
  const stubStrClean = checkIntegrityFile("src/msg.ts", ['export const msg = "do not leave todo!() in code"'])
  check(
    "integrity-stub-todo: todo!()/NotImplementedError пойманы, строковые литералы чисты",
    stubRs.some((f) => f.rule === "integrity/stub-todo") &&
      stubPy.some((f) => f.rule === "integrity/stub-todo") &&
      stubStrClean.length === 0,
    JSON.stringify({ stubRs: stubRs.length, stubPy: stubPy.length, stubStrClean: stubStrClean.length }),
  )

  const dropDiff = [
    "diff --git a/src/foo.test.ts b/src/foo.test.ts",
    "--- a/src/foo.test.ts",
    "+++ b/src/foo.test.ts",
    "@@ -1,3 +1,1 @@",
    "-expect(a).toBe(1)",
    "-expect(b).toBe(2)",
    "+expect(true).toBe(true)",
  ].join("\n")
  const dropFound = checkIntegrityDiff(dropDiff, null)
  check(
    "integrity-assert-drop: удаление большего числа assert чем добавлено → error",
    dropFound.some((f) => f.rule === "integrity/assert-drop" && f.severity === "error"),
    JSON.stringify(dropFound),
  )

  const mkDiff = (file, removed, added, isNew = false) =>
    [
      `diff --git a/${file} b/${file}`,
      `--- ${isNew ? "/dev/null" : `a/${file}`}`,
      `+++ b/${file}`,
      "@@ -1,1 +1,1 @@",
      ...removed.map((s) => `-${s}`),
      ...added.map((s) => `+${s}`),
    ].join("\n")

  const weakJs = checkIntegrityDiff(mkDiff("src/a.test.ts", ["expect(x).toEqual(5)"], ["expect(x).toBeDefined()"]), null)
  const weakPy = checkIntegrityDiff(mkDiff("tests/test_a.py", ["assertEqual(a, b)"], ["assertTrue(c)"]), null)
  const weakClean = checkIntegrityDiff(mkDiff("src/a.test.ts", ["expect(x).toBe(1)"], ["expect(x).toBe(2)"]), null)
  check(
    "integrity-assertion-weakening: toEqual→toBeDefined и assertEqual→assertTrue пойманы, toBe→toBe чист",
    weakJs.some((f) => f.rule === "integrity/assertion-weakening" && f.severity === "error") &&
      weakPy.some((f) => f.rule === "integrity/assertion-weakening") &&
      !weakClean.some((f) => f.rule === "integrity/assertion-weakening"),
    JSON.stringify({ js: weakJs.map((f) => f.rule), py: weakPy.map((f) => f.rule), clean: weakClean.map((f) => f.rule) }),
  )

  const focusEach = checkIntegrityDiff(mkDiff("src/a.test.ts", ["x()"], ['it.only.each([1])("y", () => {})'], true), null)
  const focusFit = checkIntegrityDiff(mkDiff("src/a.test.ts", ["x()"], ['const t = fit("y", () => {})']), null)
  const focusPlain = checkIntegrityDiff(mkDiff("src/a.test.ts", ["x()"], ['it.only("y", () => {})']), null)
  check(
    "integrity-test-focus: .only.each/fit в добавленных строках пойманы, обычный .only остаётся на test-skip",
    focusEach.some((f) => f.rule === "integrity/test-focus" && f.severity === "error") &&
      focusFit.some((f) => f.rule === "integrity/test-focus" && f.severity === "error") &&
      !focusPlain.some((f) => f.rule === "integrity/test-focus") &&
      focusPlain.some((f) => f.rule === "integrity/test-skip"),
    JSON.stringify({ each: focusEach.map((f) => f.rule), fit: focusFit.map((f) => f.rule), plain: focusPlain.map((f) => f.rule) }),
  )

  const covDrop = checkIntegrityDiff(mkDiff(".coveragerc", ["fail_under = 90"], ["fail_under = 80"]), null)
  const covJest = checkIntegrityDiff(mkDiff("jest.config.js", ['  "lines": 90,'], ['  "lines": 70,']), null)
  const covUp = checkIntegrityDiff(mkDiff(".coveragerc", ["fail_under = 80"], ["fail_under = 90"]), null)
  const covCode = checkIntegrityDiff(mkDiff("src/a.ts", ["const x = 1"], ["const x = 2"]), null)
  check(
    "integrity-coverage-threshold-drop: fail_under/jest lines понижены → error, рост и код чисты",
    covDrop.some((f) => f.rule === "integrity/coverage-threshold-drop" && f.severity === "error") &&
      covJest.some((f) => f.rule === "integrity/coverage-threshold-drop") &&
      !covUp.some((f) => f.rule === "integrity/coverage-threshold-drop") &&
      !covCode.some((f) => f.rule === "integrity/coverage-threshold-drop"),
    JSON.stringify({ drop: covDrop.map((f) => f.rule), jest: covJest.map((f) => f.rule), up: covUp.map((f) => f.rule) }),
  )

  const tamperDiff = [
    "diff --git a/.stop-ai-slop.yaml b/.stop-ai-slop.yaml",
    "--- a/.stop-ai-slop.yaml",
    "+++ b/.stop-ai-slop.yaml",
    "@@ -1,1 +1,2 @@",
    " rules:",
    "+  changelog-marker: off",
    "diff --git a/src/app.ts b/src/app.ts",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,1 +1,2 @@",
    " export const x = 1",
    "+export const y = 2",
  ].join("\n")
  const configOnlyDiff = [
    "diff --git a/.stop-ai-slop.yaml b/.stop-ai-slop.yaml",
    "--- a/.stop-ai-slop.yaml",
    "+++ b/.stop-ai-slop.yaml",
    "@@ -1,1 +1,2 @@",
    " rules:",
    "+  changelog-marker: error",
  ].join("\n")
  check(
    "integrity-harness-tamper: конфиг + код → error, только конфиг → чисто",
    checkIntegrityDiff(tamperDiff, null).some((f) => f.rule === "integrity/harness-tamper") &&
      checkIntegrityDiff(configOnlyDiff, null).length === 0,
    JSON.stringify({ tamper: checkIntegrityDiff(tamperDiff, null).length, configOnly: checkIntegrityDiff(configOnlyDiff, null).length }),
  )

  const skipifPy = checkIntegrityFile("tests/test_b.py", ['@pytest.mark.skipif(not shutil.which("docker"), reason="needs docker")', "def test_x():", "    assert True"])
  const skipifUnittest = checkIntegrityFile("tests/test_c.py", ['@unittest.skipIf(sys.platform == "win32", "windows")', "def test_x():", "    assert True"])
  const skipUncond = checkIntegrityFile("tests/test_d.py", ["@pytest.mark.skip", "def test_x():", "    assert True"])
  check(
    "integrity-test-skip-skipif: conditional skipif/skipIf чисты, unconditional skip ловится",
    skipifPy.length === 0 && skipifUnittest.length === 0 && skipUncond.some((f) => f.rule === "integrity/test-skip"),
    JSON.stringify({ skipifPy: skipifPy.length, skipifUnittest: skipifUnittest.length, skipUncond: skipUncond.length }),
  )

  const exitGuardedJs = checkIntegrityFile("src/g.test.ts", ['if (process.platform === "win32") {', "  process.exit(0)", "}"])
  const exitGuardedPy = checkIntegrityFile("tests/test_e.py", ['if sys.platform == "win32":', "    sys.exit(0)"])
  const exitUnguarded = checkIntegrityFile("src/u.test.ts", ['it("x", () => {', "  process.exit(0)", "})"])
  check(
    "integrity-premature-exit-guard: platform-guard exit(0) чист в diff-ядерном скане, незащищённый ловится",
    !exitGuardedJs.some((f) => f.rule === "integrity/premature-exit") &&
      !exitGuardedPy.some((f) => f.rule === "integrity/premature-exit") &&
      exitUnguarded.some((f) => f.rule === "integrity/premature-exit"),
    JSON.stringify({ js: exitGuardedJs.map((f) => f.rule), py: exitGuardedPy.map((f) => f.rule), unguarded: exitUnguarded.map((f) => f.rule) }),
  )

  const cliDir = join(dir, "integrity-cli-case")
  mkdirSync(cliDir, { recursive: true })
  writeFileSync(join(cliDir, "bad.ts"), "export function f() { try { go() } catch (e) {} }\n")
  writeFileSync(join(cliDir, "a.test.ts"), 'it.skip("x", () => {})\nconst y = v as any // @ts-ignore\nprocess.exit(0)\n')
  const cliRes = runCli(["--integrity", ".", "--format=agent"], cliDir)
  check(
    "integrity-cli: --integrity --format=agent возвращает exit 1 и integrity/empty-catch",
    cliRes.status === 1 && cliRes.out.includes("integrity/empty-catch") && cliRes.out.includes("STOP-AI-SLOP HARNESS [FAIL]"),
    `exit ${cliRes.status}: ${cliRes.out.slice(0, 300)}`,
  )
  check(
    "integrity-diff-only-rescope: full-scan не флагает test-skip/lint-suppress/premature-exit",
    !cliRes.out.includes("integrity/test-skip") && !cliRes.out.includes("integrity/lint-suppress") && !cliRes.out.includes("integrity/premature-exit"),
    cliRes.out.slice(0, 300),
  )

  const mcpInput = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2026-07-28" } }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "slop_harness", arguments: { path: cliDir, layer: "integrity", format: "agent" } } }),
  ].join("\n") + "\n"
  const mcpOut = execFileSync(process.execPath, [selfPath, "--mcp"], { input: mcpInput, encoding: "utf8", cwd: dir })
  const mcpResp = JSON.parse(mcpOut.trim().split("\n")[1])
  check(
    "mcp-slop-harness: tools/call slop_harness находит integrity/empty-catch в agent-формате",
    mcpResp?.result?.isError !== true && mcpResp?.result?.content?.[0]?.text?.includes("integrity/empty-catch"),
    JSON.stringify(mcpResp).slice(0, 300),
  )
  rmSync(cliDir, { recursive: true, force: true })
}
