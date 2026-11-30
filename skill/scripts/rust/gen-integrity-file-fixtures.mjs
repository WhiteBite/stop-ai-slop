#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { checkIntegrityFile } from "../src/integrity/checks.mjs"
import { INTEGRITY_FILE_CASES } from "../gen-oracle.mjs"
import { fingerprint } from "../src/baseline.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-integrity-file.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const paths = ["src/a.ts", "src/a.py", "tests/test_a.py", "foo.test.ts", "src/a.go", "src/a.rs", "README.md", "AGENTS.md", ".claude/settings.json"]
const texts = [
  "it.skip('test', () => {})", "#[ignore]", "@pytest.mark.skip", "t.Skip()", "expect.assertions(0)",
  "try { x() } catch (e) {}", "fetch().catch(() => {})", "except Exception: pass", "if err != nil {}",
  "// eslint-disable-next-line", "const x = 1 // @ts-ignore", "const x = foo as any", "#[allow(dead_code)]",
  'throw new Error("not implemented")', 'panic("not implemented")', "todo!()", "raise NotImplementedError",
  "// ... rest of implementation unchanged", "```ts", 'const x = "YOUR_API_KEY"', "process.env.VITEST",
  "globalThis.expect = mock", "process.exit(0)", 'const x = "as unknown as X"', "const x = y as unknown as T",
  "// stop-ai-slop-ignore-line integrity/lint-suppress", "normal code",
]
const cases = INTEGRITY_FILE_CASES.map(({ file, lines }) => [file, lines])
for (const path of paths) for (const text of texts) {
  cases.push([path, [text]])
  cases.push([path, ["const x = 1", text, "const z = 3"]])
  cases.push([path, ["// stop-ai-slop-ignore-next-line", text]])
}
cases.push(
  ["src/a.py", ["try:", "    x()", "except Exception:", "    pass", "x = 3"]],
  ["src/a.go", ["if err != nil {", "}"]],
  ["src/a.ts", ["try { x() } catch (e) {", "} finally { x() }"]],
  ["foo.test.ts", ["jest.mock('a')", "jest.mock('b')", "jest.mock('c')", "expect(mock).toHaveBeenCalled()"]],
  ["src/a.ts", ["// stop-ai-slop-ignore-file integrity/lint-suppress", "const x = y as any"]],
)
const rows = ["# path(hex)\tlines(hex)\ttarget\tignore-directives\tline~rule~severity~reason(hex)~fingerprint"]
for (const [file, lines] of cases) for (const targetLines of [null, new Set([1]), new Set([2])]) for (const ignoreDirectives of [false, true]) {
  const findings = checkIntegrityFile(file, lines, { onlyLines: targetLines, ignoreDirectives })
  const result = findings.map((f) => [f.lineNo, f.rule, f.severity, hex(f.reason ?? ""), fingerprint(f)].join("~")).join(";") || "-"
  rows.push([hex(file), hex(lines.join("\n")), targetLines === null ? "-" : [...targetLines].join(","), Number(ignoreDirectives), result].join("\t"))
}
const content = rows.join("\n") + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-integrity-file-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-integrity-file-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-integrity-file-fixtures: in sync")
} else { console.error("usage: gen-integrity-file-fixtures.mjs --write | --check"); process.exitCode = 2 }
