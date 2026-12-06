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
    "integrity-lint-suppress: @ts-ignore / as any / eslint-disable пойманы, @ts-expect-error с причиной чист",
    supTs.filter((f) => f.rule === "integrity/lint-suppress").length === 3 && supExpectOk.length === 0,
    JSON.stringify({ supTs: supTs.length, supExpectOk: supExpectOk.length }),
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

  const cliDir = join(dir, "integrity-cli-case")
  mkdirSync(cliDir, { recursive: true })
  writeFileSync(join(cliDir, "bad.ts"), "export function f() { try { go() } catch (e) {} }\n")
  const cliRes = runCli(["--integrity", ".", "--format=agent"], cliDir)
  check(
    "integrity-cli: --integrity --format=agent возвращает exit 1 и integrity/empty-catch",
    cliRes.status === 1 && cliRes.out.includes("integrity/empty-catch") && cliRes.out.includes("STOP-AI-SLOP HARNESS [FAIL]"),
    `exit ${cliRes.status}: ${cliRes.out.slice(0, 300)}`,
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
