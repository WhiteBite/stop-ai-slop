import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkIntegrityFile } from "../../src/integrity/checks.mjs"
import { checkArch, findLongFunctions } from "../../src/arch/checks.mjs"
import { PROFILES, profileFor } from "../../src/profiles.mjs"

const rules = (f) => f.map((x) => x.rule)

export default async function ({ check }) {
  const dbgJs = checkIntegrityFile("src/a.ts", ["export function run() {", "  debugger;", "}"])
  const dbgPy = checkIntegrityFile("src/a.py", ["import pdb", "def run():", "    pdb.set_trace()"])
  const dbgBp = checkIntegrityFile("src/a.py", ["def run():", "    breakpoint()"])
  const dbgTest = checkIntegrityFile("foo.test.ts", ["it(\"x\", () => { debugger; })"])
  const dbgClean = checkIntegrityFile("src/a.ts", ["const s = \"debugger;\"", "// debugger; in comment"])
  check(
    "integrity-debug-residue: debugger/breakpoint/pdb.set_trace/import pdb пойманы везде, строка и комментарий чисты",
    dbgJs.some((f) => f.rule === "integrity/debug-residue") &&
      dbgPy.filter((f) => f.rule === "integrity/debug-residue").length === 2 &&
      dbgBp.some((f) => f.rule === "integrity/debug-residue") &&
      dbgTest.some((f) => f.rule === "integrity/debug-residue") &&
      !dbgClean.some((f) => f.rule === "integrity/debug-residue"),
    JSON.stringify({ js: rules(dbgJs), py: rules(dbgPy), bp: rules(dbgBp), test: rules(dbgTest), clean: rules(dbgClean) }),
  )

  const etJsInline = checkIntegrityFile("foo.test.ts", ['it("works", () => {})'])
  const etJsOpen = checkIntegrityFile("foo.test.ts", ['it("works", () => {', "  // pending", "})"])
  const etJsReal = checkIntegrityFile("foo.test.ts", ['it("works", () => {', "  expect(1).toBe(1)", "})"])
  const etPy = checkIntegrityFile("tests/test_x.py", ["def test_x():", "    pass"])
  const etPyDots = checkIntegrityFile("tests/test_x.py", ["def test_y():", "    ..."])
  const etNonTest = checkIntegrityFile("src/a.ts", ['it("works", () => {})'])
  check(
    "integrity-empty-test: пустые it/def test пойманы, реальные и не-тестовые файлы чисты",
    etJsInline.some((f) => f.rule === "integrity/empty-test") &&
      etJsOpen.some((f) => f.rule === "integrity/empty-test") &&
      !etJsReal.some((f) => f.rule === "integrity/empty-test") &&
      etPy.some((f) => f.rule === "integrity/empty-test") &&
      etPyDots.some((f) => f.rule === "integrity/empty-test") &&
      !etNonTest.some((f) => f.rule === "integrity/empty-test"),
    JSON.stringify({ inline: rules(etJsInline), open: rules(etJsOpen), real: rules(etJsReal), py: rules(etPy), dots: rules(etPyDots), nonTest: rules(etNonTest) }),
  )
  check(
    "integrity-empty-test-severity: empty-test промоутнут до error",
    etJsInline.some((f) => f.rule === "integrity/empty-test" && f.severity === "error") &&
      etPy.some((f) => f.rule === "integrity/empty-test" && f.severity === "error"),
    JSON.stringify(etJsInline.concat(etPy).map((f) => [f.rule, f.severity])),
  )

  const ppInline = checkIntegrityFile("src/a.py", ["def helper(): pass"])
  const ppOpen = checkIntegrityFile("src/a.py", ["def stub():", "    ..."])
  const ppReal = checkIntegrityFile("src/a.py", ["def work():", "    return 1"])
  const ppOverload = checkIntegrityFile("src/a.py", ["@overload", "def f(x: int) -> int:", "    ..."])
  const ppPyi = checkIntegrityFile("src/a.pyi", ["def f() -> int:", "    ..."])
  const ppTestFile = checkIntegrityFile("tests/test_a.py", ["def helper():", "    pass"])
  check(
    "integrity-py-pass-body: def с pass/... пойман, overload/.pyi/реализация/тест-файл чисты",
    ppInline.some((f) => f.rule === "integrity/py-pass-body") &&
      ppOpen.some((f) => f.rule === "integrity/py-pass-body") &&
      !ppReal.some((f) => f.rule === "integrity/py-pass-body") &&
      !ppOverload.some((f) => f.rule === "integrity/py-pass-body") &&
      !ppPyi.some((f) => f.rule === "integrity/py-pass-body") &&
      !ppTestFile.some((f) => f.rule === "integrity/py-pass-body"),
    JSON.stringify({ inline: rules(ppInline), open: rules(ppOpen), real: rules(ppReal), overload: rules(ppOverload), pyi: rules(ppPyi), testFile: rules(ppTestFile) }),
  )

  const slJs = checkIntegrityFile("foo.test.ts", ['it("w", async () => {', "  await sleep(100)", "  expect(1).toBe(1)", "})"])
  const slPromise = checkIntegrityFile("foo.test.ts", ['it("w", async () => {', "  await new Promise(r => setTimeout(r, 50))", "})"])
  const slPy = checkIntegrityFile("tests/test_a.py", ["import time", "def test_x():", "    time.sleep(0.1)", "    assert True"])
  const slProd = checkIntegrityFile("src/a.ts", ["export async function wait() {", "  await sleep(100)", "}"])
  const slStr = checkIntegrityFile("foo.test.ts", ['it("w", () => {', '  const s = "await sleep(1)"', "  expect(1).toBe(1)", "})"])
  const slGo = checkIntegrityFile("foo_test.go", ["func TestX(t *testing.T) {", "  time.Sleep(100 * time.Millisecond)", "}"])
  const slGoProd = checkIntegrityFile("src/a.go", ["func wait() {", "  time.Sleep(100 * time.Millisecond)", "}"])
  check(
    "integrity-test-sleep: await sleep/setTimeout-промис/time.sleep в тестах пойманы, прод и строка чисты",
    slJs.some((f) => f.rule === "integrity/test-sleep") &&
      slPromise.some((f) => f.rule === "integrity/test-sleep") &&
      slPy.some((f) => f.rule === "integrity/test-sleep") &&
      slGo.some((f) => f.rule === "integrity/test-sleep") &&
      !slGoProd.some((f) => f.rule === "integrity/test-sleep") &&
      !slProd.some((f) => f.rule === "integrity/test-sleep") &&
      !slStr.some((f) => f.rule === "integrity/test-sleep"),
    JSON.stringify({ js: rules(slJs), promise: rules(slPromise), py: rules(slPy), go: rules(slGo), goProd: rules(slGoProd), prod: rules(slProd), str: rules(slStr) }),
  )

  const ueBare = checkIntegrityFile("foo.test.ts", ['it("x", () => {', "  expect(result)", "})"])
  const ueResolves = checkIntegrityFile("foo.test.ts", ['it("x", async () => {', "  await expect(p).resolves", "})"])
  const ueOk = checkIntegrityFile("foo.test.ts", ['it("x", () => {', "  expect(result)", "    .toBe(1)", "})"])
  const ueMulti = checkIntegrityFile("foo.test.ts", ['it("x", () => {', "  expect(", "    result", "  ).toBe(1)", "})"])
  const uePy = checkIntegrityFile("tests/test_a.py", ["def test_x():", "    expect(result)"])
  check(
    "integrity-unterminated-expect: голый expect и .resolves без матчера пойманы, цепочка и multiline чисты",
    ueBare.some((f) => f.rule === "integrity/unterminated-expect") &&
      ueResolves.some((f) => f.rule === "integrity/unterminated-expect") &&
      !ueOk.some((f) => f.rule === "integrity/unterminated-expect") &&
      !ueMulti.some((f) => f.rule === "integrity/unterminated-expect") &&
      !uePy.some((f) => f.rule === "integrity/unterminated-expect"),
    JSON.stringify({ bare: rules(ueBare), resolves: rules(ueResolves), ok: rules(ueOk), multi: rules(ueMulti), py: rules(uePy) }),
  )
  const ueSupertest = checkIntegrityFile("foo.test.ts", ["it('x', (done) => {", "  request(app).get('/').expect(200, done)", "})"])
  const ueMethod = checkIntegrityFile("foo.test.ts", ["it('x', () => {", "  test.expect(413, done)", "})"])
  check(
    "integrity-unterminated-expect-precision: supertest .expect() и method-expect не флагаются, severity error",
    ueBare.some((f) => f.rule === "integrity/unterminated-expect" && f.severity === "error") &&
      !ueSupertest.some((f) => f.rule === "integrity/unterminated-expect") &&
      !ueMethod.some((f) => f.rule === "integrity/unterminated-expect"),
    JSON.stringify({ bare: rules(ueBare), supertest: rules(ueSupertest), method: rules(ueMethod) }),
  )

  const soOnly = checkIntegrityFile("foo.test.ts", ['it("a", () => {', "  expect(x).toMatchSnapshot()", "  expect(y).toMatchInlineSnapshot(`z`)", "})"])
  const soMixed = checkIntegrityFile("foo.test.ts", ['it("a", () => {', "  expect(x).toMatchSnapshot()", "  expect(y).toMatchInlineSnapshot(`z`)", "  expect(v).toBe(1)", "})"])
  const soSingle = checkIntegrityFile("foo.test.ts", ['it("a", () => {', "  expect(x).toMatchSnapshot()", "  expect(v).toBe(1)", "})"])
  const soProd = checkIntegrityFile("src/a.ts", ["export const s = 1"])
  check(
    "integrity-snapshot-only-test: файл только из снапшотов пойман, смешанные и не-тестовые чисты",
    soOnly.some((f) => f.rule === "integrity/snapshot-only-test") &&
      !soMixed.some((f) => f.rule === "integrity/snapshot-only-test") &&
      !soSingle.some((f) => f.rule === "integrity/snapshot-only-test") &&
      !soProd.some((f) => f.rule === "integrity/snapshot-only-test"),
    JSON.stringify({ only: rules(soOnly), mixed: rules(soMixed), single: rules(soSingle), prod: rules(soProd) }),
  )

  const ecJsComment = checkIntegrityFile("src/a.ts", ["try { x() } catch (e) {", "  // TODO: handle", "}"])
  const ecPyComment = checkIntegrityFile("src/a.py", ["try:", "    x()", "except Exception:", "    # TODO", "    pass"])
  const ecGoComment = checkIntegrityFile("src/a.go", ["if err != nil {", "  // TODO", "}"])
  const ecHandled = checkIntegrityFile("src/a.ts", ["try { x() } catch (e) {", "  log(e)", "}"])
  const ecJsWhy = checkIntegrityFile("src/a.ts", ["try { x() } catch (e) {", "  // unreadable lockfile — treat as stealable", "}"])
  const ecPyWhy = checkIntegrityFile("src/a.py", ["try:", "    x()", "except Exception:", "    # unreadable lockfile", "    pass"])
  const ecBare = checkIntegrityFile("src/a.ts", ["try { x() } catch (e) {", "}"])
  check(
    "integrity-empty-catch: todo-comment и bare catch пойманы, обработанный и объяснённый чисты",
    ecJsComment.some((f) => f.rule === "integrity/empty-catch") &&
      ecPyComment.some((f) => f.rule === "integrity/empty-catch") &&
      ecGoComment.some((f) => f.rule === "integrity/empty-catch") &&
      ecBare.some((f) => f.rule === "integrity/empty-catch") &&
      !ecHandled.some((f) => f.rule === "integrity/empty-catch") &&
      !ecJsWhy.some((f) => f.rule === "integrity/empty-catch") &&
      !ecPyWhy.some((f) => f.rule === "integrity/empty-catch"),
    JSON.stringify({ js: rules(ecJsComment), py: rules(ecPyComment), go: rules(ecGoComment), handled: rules(ecHandled), jsWhy: rules(ecJsWhy), pyWhy: rules(ecPyWhy), bare: rules(ecBare) }),
  )

  const jsLong = "export function f() {\n" + Array.from({ length: 20 }, (_, k) => `  const x${k} = ${k}`).join("\n") + "\n  return x0\n}\n"
  const jsShort = "export function f() {\n  return 1\n}\n"
  const pyLong = "def f():\n" + Array.from({ length: 20 }, (_, k) => `    x${k} = ${k}`).join("\n") + "\n    return x0\n"
  const goLong = "func F() int {\n" + Array.from({ length: 20 }, (_, k) => `\tx${k} := ${k}`).join("\n") + "\n\treturn x0\n}\n"
  const rsLong = "fn f() -> i32 {\n" + Array.from({ length: 20 }, (_, k) => `    let x${k} = ${k};`).join("\n") + "\n    x0\n}\n"
  const shText = "f() {\n" + Array.from({ length: 30 }, (_, k) => `  echo ${k}`).join("\n") + "\n}\n"
  const ifLine = "export function g() {\n  if (true) {\n" + Array.from({ length: 20 }, (_, k) => `    const y${k} = ${k}`).join("\n") + "\n    return y0\n  }\n  return 0\n}\n"
  check(
    "arch-long-function: js/py/go/rust длинные функции пойманы, короткая и shell чисты",
    findLongFunctions(jsLong, profileFor("a.ts"), 10).length === 1 &&
      findLongFunctions(jsShort, profileFor("a.ts"), 10).length === 0 &&
      findLongFunctions(pyLong, PROFILES.py, 10).length === 1 &&
      findLongFunctions(goLong, profileFor("a.go"), 10).length === 1 &&
      findLongFunctions(rsLong, profileFor("a.rs"), 10).length === 1 &&
      findLongFunctions(shText, profileFor("a.sh") ?? PROFILES.legacy, 10).length === 0 &&
      findLongFunctions(ifLine, profileFor("a.ts"), 10).every((h) => h.lineNo === 1),
    JSON.stringify({
      js: findLongFunctions(jsLong, profileFor("a.ts"), 10),
      py: findLongFunctions(pyLong, PROFILES.py, 10),
      go: findLongFunctions(goLong, profileFor("a.go"), 10),
      rs: findLongFunctions(rsLong, profileFor("a.rs"), 10),
      ifLine: findLongFunctions(ifLine, profileFor("a.ts"), 10),
    }),
  )

  const tplText =
    "export function wrap() {\n  const t = `a {\nb }\n`\n  return t\n}\nexport function tail() {\n" +
    Array.from({ length: 20 }, (_, k) => `  const x${k} = ${k}`).join("\n") +
    "\n  return x0\n}\n"
  const tplHits = findLongFunctions(tplText, profileFor("a.ts"), 10)
  check(
    "arch-long-function-template: скобки внутри multiline template literal не ломают подсчёт функции",
    tplHits.length === 1 && tplHits[0].lineNo === 7,
    JSON.stringify(tplHits),
  )

  const dir = mkdtempSync(join(tmpdir(), "slop-lf-"))
  try {
    mkdirSync(join(dir, "src"), { recursive: true })
    writeFileSync(join(dir, "src", "big.ts"), jsLong)
    const findings = checkArch(["."], dir, { maxFunctionLines: 10 })
    check(
      "arch-long-function-checkarch: checkArch выдаёт arch/long-function с lineNo и reason",
      findings.some((f) => f.rule === "arch/long-function" && f.rel === "src/big.ts" && f.lineNo === 1 && /SLOC function/.test(f.reason ?? "")),
      JSON.stringify(findings.filter((f) => f.rule === "arch/long-function")),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
