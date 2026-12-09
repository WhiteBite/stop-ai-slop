#!/usr/bin/env node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkBrokenDocRefs } from "../src/drift/checks.mjs"
import { runGenerator } from "../lib/run-generator.mjs"
const target = fileURLToPath(new URL("../../../tests/oracle/v2-drift-docs.json", import.meta.url))
const cases = [
  { name: "docs", flags: ["--drift", "--format", "--strict"], files: {
    "package.json": '{"scripts":{"test":"node test","build":"node build"}}',
    "AGENTS.md": [
      "# Main", "[self](#main) [bad](#absent) [target](docs/guide.md#hello-world)",
      "[duplicate](docs/guide.md#hello-world-1) [wrong](docs/guide.md#nope)",
      "[русский](docs/guide.md#%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82-%D0%BC%D0%B8%D1%80)",
      "[url](https://example.org/a#bad) [absent](docs/no.md#bad)",
      "`src/code.ts#present` `src/code.ts#missing` `src/code.ts:12` `src/gone.ts:5:9`",
      "`docs/guide.md#hello-world` `docs/guide.md#Unknown` `other/no.ts`",
      "`npm run test` `npm run missing --x` `first npm run unknown second`",
      "`stop-ai-slop --drift --bad --strict` `npx stop-ai-slop --format=json --stale`",
      "`src/no.ts` stop-ai-slop-ignore-line: drift/broken-doc-ref",
      "```md", "`src/ignored.ts` [bad](#absent)", "```", "",
    ].join("\n"),
    "docs/guide.md": '# Hello World\n# Hello World\n# Привет, мир!\n## `Code` [link](other.md)\n```\n# hidden\n```\n[hidden](#hidden)\n[exists](#code-link)\n',
    "skill/SKILL.md": '[x](../docs/guide.md#missing)\n',
    "src/code.ts": 'export function present() {}\n',
  } },
  { name: "changed", changed: ["docs/a.md"], flags: [], files: { "AGENTS.md": '[bad](#no)\n', "docs/a.md": '[bad](#no)\n', "docs/b.md": '[bad](#no)\n' } },
  { name: "no-flags-no-scripts", files: { "AGENTS.md": '`npm run absent` `stop-ai-slop --bad` `x/unknown.ts`\n' } },
  { name: "symbols", files: { "src/a.js": 'const _a = 1; const a_b = 2; const price$ = 3;\n', "CLAUDE.md": '`src/a.js#_a` `src/a.js#a` `src/a.js#price$` `src/a.js#$bad`\n' } },
  { name: "symbol-strict", files: {
    "src/svc.ts": 'import { used } from "./x"\nused()\n// mentions commented\nexport function real() {}\nexport { real as aliased }\n',
    "src/x.ts": 'export function used() {}\n',
    "AGENTS.md": '`src/svc.ts#real` `src/svc.ts#aliased` `src/svc.ts#used` `src/svc.ts#commented`\n',
  } },
  { name: "symbol-implicit", files: {
    "src/eng.py": "def process():\n    pass\n",
    "src/util.go": "package util\n\nfunc Run() {}\n",
    "docs/guide.md": [
      "Uses `process()` from `src/eng.py` to drive work.",
      "Missing `vanished()` in `src/eng.py` here.",
      "Ambiguous `zzz()` across `src/eng.py` and `src/util.go` files.",
      "Qualified `os.path()` call near `src/eng.py` is not a plain identifier.",
    ].join("\n") + "\n",
  } },
  { name: "symbol-implicit-lenient", files: {
    "src/svc.ts": 'import { used } from "./x"\nused()\nexport function real() {}\n',
    "src/x.ts": 'export function used() {}\n',
    "CLAUDE.md": "The `used()` helper runs inside `src/svc.ts`.\n",
  } },
  { name: "symbol-other-ext", files: {
    "src/cfg.json": '{"name": 1}\n',
    "AGENTS.md": '`src/cfg.json#name` `src/cfg.json#absent`\n',
  } },
  { name: "fence-shell", flags: ["--staged"], files: {
    "package.json": '{"scripts":{"test":"node test"}}',
    "AGENTS.md": [
      "# Doc",
      "```bash",
      "npm run missing-script",
      "```",
      "```console",
      "$ npm run also-missing",
      "```",
      "```python",
      "npm run not-checked",
      "```",
      "```bash",
      "npm run <placeholder>",
      "# npm run commented",
      "stop-ai-slop --staged --bogus-flag",
      "```",
      "",
    ].join("\n"),
  } },
]
const root = mkdtempSync(join(tmpdir(), "slop-drift-docs-"))
try {
  for (const c of cases) {
    const dir = join(root, c.name)
    for (const [path, text] of Object.entries(c.files)) { const abs = join(dir, path); mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, text) }
    c.expected = checkBrokenDocRefs(dir, { changedFiles: c.changed ? new Set(c.changed) : null, knownFlags: c.flags ? new Set(c.flags) : null })
  }
  const content = JSON.stringify({ cases }) + "\n"
  runGenerator({ name: "gen-drift-doc-fixtures", target, content })
} finally { rmSync(root, { recursive: true, force: true }) }
