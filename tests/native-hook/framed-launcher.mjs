#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
if (process.platform === "win32") { console.log("framed launcher: POSIX only; skipped"); process.exit(0) }
const root = fileURLToPath(new URL("../..", import.meta.url))
const binary = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const scanner = join(root, "skill/scripts/scan.mjs"), launcher = join(root, "skill/scripts/pre-tool-native.sh")
const dir = mkdtempSync(join(tmpdir(), "slop-framed-")), project = join(dir, "project"); mkdirSync(project)
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", STOP_AI_SLOP_NO_BREAKER: "1", TMPDIR: dir }
function run(cmd, args, input, extra = {}) {
  const r = spawnSync(cmd, args, { cwd: project, input, env: { ...env, ...extra }, encoding: "utf8", timeout: 20000 })
  assert.equal(r.error, undefined, r.error?.message); assert.equal(r.signal, null)
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}
const cases = [
  { arg: [], node: "--pre-tool", mode: "--pre-tool-native-framed", frame: "stop-ai-slop-pre-tool-frame-v1", input: JSON.stringify({ tool_name: "Write", tool_input: { file_path: "file.js", content: "export const a = 1;" } }) },
  { arg: ["--prompt-guard"], node: "--prompt-guard", mode: "--prompt-guard-native-framed", frame: "stop-ai-slop-prompt-guard-frame-v1", input: JSON.stringify({ prompt: "isn't that right?" }) },
  { arg: ["--stop-check"], node: "--stop-check", mode: "--stop-check-native-framed", frame: "stop-ai-slop-stop-guard-frame-v1", input: JSON.stringify({ commands: ["git commit --no-verify"] }) },
]
try {
  const wrapper = join(dir, "wrapper"), log = join(dir, "exec.log")
  writeFileSync(wrapper, '#!/bin/sh\nprintf "%s\\n" "$1" >> "$EXEC_LOG"\nexec "$REAL_NATIVE" "$@"\n', { mode: 0o755 })
  for (const c of cases) {
    const expected = run(process.execPath, [scanner, c.node], c.input)
    const output = run("sh", [launcher, ...c.arg], c.input, { STOP_AI_SLOP_NATIVE_BIN: wrapper, EXEC_LOG: log, REAL_NATIVE: binary })
    assert.deepEqual(output, expected, `actual native ${c.node}`)
  }
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), cases.map((c) => c.mode), "one native process per event")
  const fake = join(dir, "fake")
  for (const c of cases) {
    const expected = run(process.execPath, [scanner, c.node], c.input)
    for (const script of [
      'echo "garbage"; echo "untrusted error" >&2; exit 0',
      'echo "garbage"; echo "untrusted error" >&2; exit 2',
      'printf "stop-ai-slop-pre-tool-frame-v1\\npartial\\n"; echo "untrusted error" >&2; exit 75',
      'printf "stop-ai-slop-pre-tool-frame-v1\\npartial\\n"; echo "untrusted error" >&2; exit 0',
      'printf "stop-ai-slop-pre-tool-frame-v1"; echo "untrusted error" >&2; exit 0',
    ]) {
      writeFileSync(fake, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
      const actual = run("sh", [launcher, ...c.arg], c.input, { STOP_AI_SLOP_NATIVE_BIN: fake })
      assert.equal(actual.status, 2, `fail closed ${c.node}: ${script}`)
      assert.equal(actual.stdout, ""); assert.match(actual.stderr, /native invalid frame/)
    }
    writeFileSync(fake, `#!/bin/sh\nprintf '${c.frame}\\n'\nexit 75\n`, { mode: 0o755 })
    assert.deepEqual(run("sh", [launcher, ...c.arg], c.input, { STOP_AI_SLOP_NATIVE_BIN: fake }), expected, `clean delegation ${c.node}`)
  }
  writeFileSync(fake, '#!/bin/sh\nprintf "stop-ai-slop-prompt-guard-frame-v1\\nhello\\n\\n"\nprintf "warning\\n" >&2\nexit 0\n', { mode: 0o755 })
  assert.deepEqual(run("sh", [launcher, "--prompt-guard"], "x", { STOP_AI_SLOP_NATIVE_BIN: fake }), { status: 0, stdout: "hello\n\n", stderr: "warning\n" })
  writeFileSync(fake, '#!/bin/sh\nprintf "stop-ai-slop-stop-guard-frame-v1\\nblocked\\n"\nexit 1\n', { mode: 0o755 })
  assert.deepEqual(run("sh", [launcher, "--stop-check"], "x", { STOP_AI_SLOP_NATIVE_BIN: fake }), { status: 1, stdout: "blocked\n", stderr: "" })
  assert.ok(!readdirSync(dir).some((name) => name.startsWith("stop-ai-slop-hook.")), "temporary files cleaned")
  console.log("framed launcher: single native process, clean delegation, fail-closed frames, status and output checks passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
