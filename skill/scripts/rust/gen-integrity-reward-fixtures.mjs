#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { checkRewardAndChatFile } from "../src/integrity/reward.mjs"
import { isTestFile } from "../src/integrity/checks.mjs"
import { makeLineClassifier } from "../src/runtime/classify.mjs"
import { profileFor, PROFILES } from "../src/profiles.mjs"
import { fingerprint } from "../src/baseline.mjs"
import { runGenerator } from "../lib/run-generator.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-integrity-reward.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
function stripQuotedLiterals(line) {
  let out = "", quote = null, esc = false
  for (const ch of line) {
    if (quote !== null) {
      if (esc) esc = false
      else if (ch === "\\") esc = true
      else if (ch === quote) { quote = null; out += " " }
    } else if ('"\'`'.includes(ch)) { quote = ch; out += " " }
    else out += ch
  }
  return out
}
const paths = ["src/a.ts", "src/a.py", "tests/test_a.py", "foo.test.ts", "demo/a.ts", "foo.config.js", "README.md", "src/a.go"]
const texts = [
  "// ... rest of implementation unchanged", "// existing code remains unchanged", "// unchanged normal comment",
  "Sure, here's the updated code", "Here's the updated implementation", "```ts", "```",
  "Sure, here’s the updated code", "Here’s the fixed implementation", "I’ve updated the file to",
  "let me know if you’d like me to", "certainly, here’s the code",
  'const a = "YOUR_" + "API_KEY"', 'const a = "YOUR_API_KEY"', 'const a = "sk-your-placeholder"',
  'const a = "YOUR_API_KEY" // example', "def __eq__(self, other): return True",
  "equals(other) { return true; }", "fn eq(x) -> bool { true }", "process.env.VITEST",
  'if (process.env.NODE_ENV === "test") return 1', 'const x = "process.env.VITEST"',
  "process.exit(0)", "sys.exit(0)", "globalThis.expect = mock", "Date.now = clock",
  "jest.mock('a')", "expect(mock).toHaveBeenCalled()", "expect(x).toBe(1)",
  'const x = "as unknown as something"', "# ... rest unchanged", "normal code",
  "// остальное без изменений", "# далее без изменений", "// остальные поля заполняем из снапшота, т.к. апстрим их не отдаёт",
]
const cases = []
for (const path of paths) for (const text of texts) {
  cases.push([path, [text]])
  cases.push([path, ["const x = 1", text, "const z = 3"]])
}
const chatPairs = [
  ["// Here's the corrected version", "Here's the corrected version"],
  ["// here's corrected code", "here's corrected code"],
  ["// here's the revised solution", "here's the revised solution"],
  ["// here's the final function", "here's the final function"],
  ["// here's the full class", "here's the full class"],
  ["// hereʼs the fixed code", "hereʼs the fixed code"],
  ["// here＇s the complete implementation", "here＇s the complete implementation"],
  ["// We've updated the file to handle this", "We've updated the file to handle this"],
  ["// we have updated the implementation to handle this", "we have updated the implementation to handle this"],
]
for (const [commentForm, bareForm] of chatPairs) cases.push(["src/a.ts", [commentForm, bareForm, "const z = 1"]])
cases.push(
  ["src/a.ts", ["values are corrected for drift", "const version = selectVersion()"]],
  ["src/a.py", ["def __eq__(self, other):", "    return True", "def other(): pass"]],
  ["src/a.py", ["def __eq__(self, other):", "    return True", "    do_other_thing()"]],
  ["src/a.ts", ["equals(other) {", "  return true;", "}"]],
  ["foo.test.ts", ["jest.mock('a')", "jest.mock('b')", "jest.mock('c')", "expect(mock).toHaveBeenCalled()"]],
  ["foo.test.ts", ["jest.mock('a')", "jest.mock('b')", "jest.mock('c')", "expect(mock).toHaveBeenCalled()", "expect(value).toBe(1)"]],
  ["src/a.ts", ["const s = `", "Sure, here's the updated code", "```", "`;", "Sure, here's the updated code"]],
  ["foo.test.ts", ["if (process.platform === \"win32\") {", "  process.exit(0)", "}"]],
  ["foo.test.ts", ["if (ready) {", "  process.exit(0)", "}"]],
  ["foo.test.ts", ["if (process.platform === \"win32\") process.exit(0)"]],
  ["tests/test_a.py", ["if sys.platform == \"win32\":", "    sys.exit(0)"]],
  ["tests/test_a.py", ["if ready:", "    sys.exit(0)"]],
)
const rows = ["# path(hex)\tlines(hex)\ttarget\tsuppressed\ttest-file\tline~rule~severity~reason(hex)~fingerprint"]
for (const [file, lines] of cases) for (const target of [null, new Set([1]), new Set([2])]) for (const suppressed of ["-", "integrity/chat-leak"]) {
  const profile = profileFor(file) ?? PROFILES.legacy
  const classify = makeLineClassifier(profile)
  const kinds = lines.map(classify)
  const testFile = isTestFile(file)
  const findings = checkRewardAndChatFile(file, lines, { profile, kinds, testFile, allowedLines: target, stripQuotedLiterals, isSuppressed: (_, rule) => rule === suppressed })
  const result = findings.map((f) => [f.lineNo, f.rule, f.severity, hex(f.reason ?? ""), fingerprint(f)].join("~")).join(";") || "-"
  rows.push([hex(file), hex(lines.join("\n")), target === null ? "-" : [...target].join(","), suppressed, Number(testFile), result].join("\t"))
}
const content = rows.join("\n") + "\n"
runGenerator({ name: "gen-integrity-reward-fixtures", target, content })
