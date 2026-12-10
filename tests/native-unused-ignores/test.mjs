#!/usr/bin/env node
// Differential: Node vs native --report-unused-ignores on a fixture corpus.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const cli = resolve("skill/scripts/scan.mjs")
const dir = mkdtempSync(join(tmpdir(), "slop-native-unused-"))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(executable, args, cwd) {
  const out = spawnSync(executable, args, { cwd, env, encoding: "utf8", timeout: 30000 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return out
}
let cases = 0
function compare(label, args, cwd) {
  const node = run(process.execPath, [cli, ...args], cwd)
  const rust = run(native, args, cwd)
  cases++
  assert.equal(rust.status, node.status, `${label} status\nnode: ${node.status} rust: ${rust.status}\nnode-out: ${node.stdout}\nrust-out: ${rust.stdout}`)
  assert.equal(rust.stdout, node.stdout, `${label} stdout\nnode:\n${node.stdout}\nrust:\n${rust.stdout}`)
  assert.equal(rust.stderr, node.stderr, `${label} stderr\nnode:\n${node.stderr}\nrust:\n${rust.stderr}`)
}
function fixture(name, files, config = null) {
  const root = join(dir, name)
  mkdirSync(root, { recursive: true })
  spawnSync("git", ["init", "-q"], { cwd: root, env })
  for (const [file, text] of Object.entries(files)) {
    const abs = join(root, file)
    mkdirSync(resolve(abs, ".."), { recursive: true })
    writeFileSync(abs, text)
  }
  if (config !== null) writeFileSync(join(root, ".stop-ai-slop.yaml"), config)
  return root
}
const R = "-- a legitimate reason"
try {
  // 1. used vs unused next-line directives
  const basic = fixture("basic", {
    "stale.ts": `// stop-ai-slop-ignore-next-line vend/step-numbered ${R}\nexport const x = 1\n`,
    "used.ts": `// stop-ai-slop-ignore-next-line multi-line-comment ${R}\n// alpha beta\n// gamma delta\nexport const y = 1\n`,
    "both.ts": `// stop-ai-slop-ignore-next-line multi-line-comment ${R}\n// alpha beta\n// gamma delta\n// stop-ai-slop-ignore-next-line vend/changelog-marker ${R}\nexport const z = 1\n`,
  })
  for (const format of ["text", "json", "sarif", "agent"]) compare(`basic ${format}`, ["--report-unused-ignores", ".", "--format", format], basic)
  compare("basic strict", ["--report-unused-ignores", ".", "--strict"], basic)
  compare("basic terse agent", ["--report-unused-ignores", ".", "--format", "agent", "--terse"], basic)

  // 2. line and file kinds, inline directives
  const kinds = fixture("kinds", {
    "inline.ts": `const a = 1 // stop-ai-slop-ignore-line vend/step-numbered ${R}\nconst b = 2 // step 1: inline trailing\n// stop-ai-slop-ignore-line vend/step-numbered ${R}\n`,
    "file.ts": `// stop-ai-slop-ignore-file multi-line-comment ${R}\n// alpha beta\n// gamma delta\nconst c = 1\n// more words\n// even more\n`,
    "fileunused.ts": `// stop-ai-slop-ignore-file vend/step-numbered, integrity/empty-catch ${R}\nexport const d = 1\n`,
  })
  compare("kinds", ["--report-unused-ignores", "."], kinds)
  compare("kinds json", ["--report-unused-ignores", ".", "--format", "json"], kinds)

  // 3. malformed directives: blanket, unknown ids, weak reason, missing reason, too many ids
  const malformed = fixture("malformed", {
    "blanket.ts": `// stop-ai-slop-ignore-next-line ${R}\nexport const x = 1\n`,
    "unknown.ts": `// stop-ai-slop-ignore-next-line vend/not-a-rule ${R}\nexport const x = 1\n`,
    "weak.ts": `// stop-ai-slop-ignore-next-line multi-line-comment -- no\n// alpha beta\n// gamma delta\n`,
    "noreason.ts": `// stop-ai-slop-ignore-next-line multi-line-comment\n// alpha beta\n// gamma delta\n`,
    "toomany.ts": `// stop-ai-slop-ignore-next-line multi-line-comment, vend/step-numbered, vend/changelog-marker, integrity/empty-catch ${R}\n// alpha beta\n// gamma delta\n`,
  })
  compare("malformed", ["--report-unused-ignores", "."], malformed)
  compare("malformed json", ["--report-unused-ignores", ".", "--format", "json"], malformed)

  // 4. layered namespaced ids: integrity rules fired in the neutralized integrity recheck
  const layered = fixture("layered", {
    "catch.ts": `// stop-ai-slop-ignore-next-line integrity/empty-catch ${R}\ntry { go() } catch (e) {}\n`,
    "unusedcatch.ts": `// stop-ai-slop-ignore-next-line integrity/empty-catch ${R}\nexport const x = 1\n`,
    "testskip.test.ts": `// stop-ai-slop-ignore-next-line integrity/test-skip ${R}\nit.skip("x", () => {})\n`,
  })
  compare("layered", ["--report-unused-ignores", ".", "--format", "json"], layered)

  // 5. multiple languages
  const polyglot = fixture("polyglot", {
    "a.py": `# stop-ai-slop-ignore-next-line multi-line-comment ${R}\n# alpha beta\n# gamma delta\nx = 1\n`,
    "b.py": `# stop-ai-slop-ignore-next-line vend/step-numbered ${R}\ny = 2\n`,
    "c.go": `// stop-ai-slop-ignore-next-line integrity/empty-catch ${R}\npackage main\n`,
    "d.rs": `// stop-ai-slop-ignore-next-line vend/step-numbered ${R}\nfn main() {}\n`,
    "e.yaml": `# stop-ai-slop-ignore-next-line vend/step-numbered ${R}\nkey: value\n`,
    "f.py": `x = 1  # stop-ai-slop-ignore-line vend/step-numbered ${R}\n`,
    "block.ts": `/* stop-ai-slop-ignore-next-line vend/step-numbered ${R} */\nexport const q = 1\n`,
  })
  compare("polyglot", ["--report-unused-ignores", ".", "--format", "json"], polyglot)

  // 6. directives in docstrings/literals are not extracted
  const docs = fixture("docs", {
    "doc.py": `"""\nstop-ai-slop-ignore-next-line vend/step-numbered ${R}\n"""\nx = 1\n`,
    "lit.yaml": "key: |\n  stop-ai-slop-ignore-next-line vend/step-numbered -- reason text here\n",
  })
  compare("docs", ["--report-unused-ignores", ".", "--format", "json"], docs)

  // 7. unsuppressible security rules never count as use
  const unsup = fixture("unsup", {
    "zw.ts": `// stop-ai-slop-ignore-next-line vend/zero-width-chars ${R}\nconst r = 1​ + 2\n`,
  })
  compare("unsuppressible", ["--report-unused-ignores", ".", "--format", "json"], unsup)

  // 8. strict and legacy suppression model configs
  const strictCfg = fixture("strictcfg", {
    "weak.ts": `// stop-ai-slop-ignore-next-line multi-line-comment -- no\n// alpha beta\n// gamma delta\n`,
  }, "suppressionModel: strict\n")
  compare("strict model", ["--report-unused-ignores", ".", "--format", "json"], strictCfg)
  const legacyCfg = fixture("legacycfg", {
    "weak.ts": `// stop-ai-slop-ignore-next-line multi-line-comment -- no\n// alpha beta\n// gamma delta\n`,
  })
  compare("legacy model", ["--report-unused-ignores", ".", "--format", "json"], legacyCfg)

  // 9. capability interplay: directive suppressing arch/forbidden-capability
  const cap = fixture("cap", {
    "src/env.ts": `// stop-ai-slop-ignore-next-line arch/forbidden-capability ${R}\nconst v = process.env.X\n`,
    "src/plain.ts": `const w = process.env.Y\n`,
  }, 'archForbiddenCapabilities:\n  - match: "src/**"\n    forbid: [process.env]\n')
  compare("capability", ["--report-unused-ignores", ".", "--format", "json"], cap)

  // 10. file directive beyond the head window and duplicates (positions not validated in extraction)
  const positions = fixture("positions", {
    "late.ts": `${"export const padding = 1\n".repeat(26)}// stop-ai-slop-ignore-file multi-line-comment ${R}\n// alpha beta\n// gamma delta\n`,
    "dup.ts": `// stop-ai-slop-ignore-file multi-line-comment ${R}\n// stop-ai-slop-ignore-file vend/step-numbered ${R}\n// alpha beta\n// gamma delta\n`,
  })
  compare("positions", ["--report-unused-ignores", ".", "--format", "json"], positions)

  // 11. no directives at all: clean exit, empty findings
  const clean = fixture("clean", { "plain.ts": "export const x = 1\n" })
  compare("clean", ["--report-unused-ignores", "."], clean)
  compare("clean json", ["--report-unused-ignores", ".", "--format", "json"], clean)

  // 12. scoped path argument and non-repo directory
  compare("scoped", ["--report-unused-ignores", "stale.ts"], basic)
  const plainDir = join(dir, "plain")
  mkdirSync(plainDir, { recursive: true })
  writeFileSync(join(plainDir, "stale.ts"), `// stop-ai-slop-ignore-next-line vend/step-numbered ${R}\nexport const x = 1\n`)
  compare("non-repo", ["--report-unused-ignores", "."], plainDir)

  // 13. generated files are skipped
  const gen = fixture("gen", {
    "gen.ts": `// @generated\n// stop-ai-slop-ignore-next-line vend/step-numbered ${R}\nexport const x = 1\n`,
  })
  compare("generated", ["--report-unused-ignores", ".", "--format", "json"], gen)

  console.log(`native unused-ignores: ${cases} differential cases byte-identical (status/stdout/stderr)`)
} finally { rmSync(dir, { recursive: true, force: true }) }
