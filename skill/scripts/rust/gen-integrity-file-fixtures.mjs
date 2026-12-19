#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { checkIntegrityFile } from "../src/integrity/checks.mjs"
import { INTEGRITY_FILE_CASES } from "../gen-oracle.mjs"
import { fingerprint } from "../src/baseline.mjs"
import { runGenerator } from "../lib/run-generator.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-integrity-file.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const paths = ["src/a.ts", "src/a.py", "tests/test_a.py", "foo.test.ts", "src/a.go", "src/a.rs", "src/a.pyi", "README.md", "AGENTS.md", ".claude/settings.json"]
const texts = [
  "it.skip('test', () => {})", "#[ignore]", "@pytest.mark.skip", "t.Skip()", "expect.assertions(0)",
  "try { x() } catch (e) {}", "fetch().catch(() => {})", "except Exception: pass", "if err != nil {}",
  "// eslint-disable-next-line", "const x = 1 // @ts-ignore", "const x = foo as any", "#[allow(dead_code)]",
  'throw new Error("not implemented")', 'panic("not implemented")', "todo!()", "raise NotImplementedError",
  "// ... rest of implementation unchanged", "```ts", 'const x = "YOUR_API_KEY"', "process.env.VITEST",
  "globalThis.expect = mock", "process.exit(0)", 'const x = "as unknown as X"', "const x = y as unknown as T",
  "// stop-ai-slop-ignore-line integrity/lint-suppress", "normal code",
  "/* istanbul ignore if */", "/* istanbul ignore else */", "/* istanbul ignore next */", "/* istanbul ignore noise */",
  "/* v8 ignore next */", "// v8 ignore start", "/* v8 ignore if */", "/* c8 ignore next */", "/* c8 ignore if */",
  "/* istanbul ignore start */", "/* istanbul ignore stop */", "/* v8 ignore file */", "/* v8 ignore next 3 */",
  "/* c8 ignore else */", "/* c8 ignore file */", "// c8 ignore stop", "/* node:coverage ignore next */",
  "/* node:coverage ignore file */", "// node:coverage disable", "/* node:coverage enable */",
  'const s = "/* v8 ignore file */"', "/* xv8 ignore next */", "/* vc8 ignore if */",
  "debugger;", "const s = 'debugger;' // in string", "breakpoint()", "import pdb", "pdb.set_trace()",
  'it("works", () => {})', 'it("works", () => { expect(1).toBe(1) })', 'test("y", function() {})',
  "def test_x(): pass", "def test_y(): ...", "def helper(): pass", "def stub(): ...",
  "@overload", "def typed(x: int) -> int: ...",
  "await sleep(100)", "await new Promise(r => setTimeout(r, 50))", "time.sleep(1)", "await asyncio.sleep(1)",
  "expect(result)", "await expect(p).resolves", "expect(x).toBeDefined()", "const s = \"expect(foo)\"",
  ".expect(200, done)", "test.expect(200, 'body', done)", "request(app).get('/').expect(404, done)", "supertest(agent).expect(500)",
  "expect(x).toMatchSnapshot()", "it.only.each([1])(\"y\", () => {})", "const t = fit(\"z\", () => {})",
  "@pytest.mark.skipif(not shutil.which(\"docker\"), reason=\"needs docker\")", "@unittest.skipIf(sys.platform == \"win32\", \"w\")", "@unittest.skipUnless(False, \"w\")",
  "if (process.platform === \"win32\") process.exit(0)", "if sys.platform == \"win32\": sys.exit(0)",
]
const cases = INTEGRITY_FILE_CASES.map(({ file, lines }) => [file, lines])
for (const path of paths) for (const text of texts) {
  cases.push([path, [text]])
  cases.push([path, ["const x = 1", text, "const z = 3"]])
  cases.push([path, ["// stop-ai-slop-ignore-next-line", text]])
}
const multilineCapHit = ["/*", ...Array(47).fill("filler"), "istanbul", "ignore next */"]
const multilineCapMiss = ["/*", ...Array(48).fill("filler"), "istanbul", "ignore next */"]
cases.push(
  ["src/a.ts", ["/* istanbul", "   ignore next */", "const x = 1"]],
  ["src/a.ts", ["/* v8 ignore", " * file */", "const x = 1"]],
  ["src/a.ts", ["/* c8", "ignore start */", "const x = 1"]],
  ["src/a.ts", ["/* node:coverage", "ignore next */", "const x = 1"]],
  ["src/a.ts", ["/* node:coverage", "disable */", "const x = 1"]],
  ["src/a.ts", ["const before = 0 /* istanbul", "   ignore next */", "const x = 1"]],
  ["src/a.ts", ["/* license mentions istanbul", "in prose only */"]],
  ["src/a.ts", ["/* istanbul", "ignore next"]],
  ["src/a.ts", ["// istanbul", "// ignore next"]],
  ["src/a.ts", ["/* header", "istanbul ignore next", "trailing */"]],
  ["src/a.ts", ["/*", "istanbul ignore next */", "const x = 1"]],
  ["src/a.ts", multilineCapHit],
  ["src/a.ts", multilineCapMiss],
  ["src/a.py", ["try:", "    x()", "except Exception:", "    pass", "x = 3"]],
  ["src/a.py", ["try:", "    x()", "except Exception:", "    # why", "    pass", "x = 3"]],
  ["src/a.py", ["def f():", "    pass"]],
  ["src/a.py", ["def g():", "    ..."]],
  ["src/a.py", ["@overload", "def f(x: int) -> int:", "    ..."]],
  ["src/a.pyi", ["def f() -> int:", "    ..."]],
  ["tests/test_b.py", ["def test_x():", "    pass"]],
  ["foo.test.ts", ["it(\"x\", () => {", "  // pending", "})"]],
  ["src/a.ts", ["try { x() } catch (e) {", "  // TODO later", "}"]],
  ["src/a.go", ["if err != nil {", "  // TODO", "}"]],
  ["src/a.go", ["if err != nil {", "}"]],
  ["src/a.ts", ["try { x() } catch (e) {", "} finally { x() }"]],
  ["foo.test.ts", ["jest.mock('a')", "jest.mock('b')", "jest.mock('c')", "expect(mock).toHaveBeenCalled()"]],
  ["src/a.ts", ["// stop-ai-slop-ignore-file integrity/lint-suppress", "const x = y as any"]],
  ["foo.test.ts", ["if (process.platform === \"win32\") {", "  process.exit(0)", "}"]],
  ["foo.test.ts", ["if (ready) {", "  process.exit(0)", "}"]],
  ["tests/test_g.py", ["if sys.platform == \"win32\":", "    sys.exit(0)"]],
  ["tests/test_h.py", ["if ready:", "    sys.exit(0)"]],
)
const rows = ["# path(hex)\tlines(hex)\ttarget\tignore-directives\tline~rule~severity~reason(hex)~fingerprint"]
for (const [file, lines] of cases) for (const targetLines of [null, new Set([1]), new Set([2])]) for (const ignoreDirectives of [false, true]) {
  const findings = checkIntegrityFile(file, lines, { onlyLines: targetLines, ignoreDirectives })
  const result = findings.map((f) => [f.lineNo, f.rule, f.severity, hex(f.reason ?? ""), fingerprint(f)].join("~")).join(";") || "-"
  rows.push([hex(file), hex(lines.join("\n")), targetLines === null ? "-" : [...targetLines].join(","), Number(ignoreDirectives), result].join("\t"))
}
const content = rows.join("\n") + "\n"
runGenerator({ name: "gen-integrity-file-fixtures", target, content })
