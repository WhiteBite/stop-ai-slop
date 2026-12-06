#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
if (process.platform === "win32") { console.log("native doctor: POSIX launcher only; skipped"); process.exit(0) }
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "slop-native-doctor-")), marker = join(dir, "executed")
const env = { ...process.env, STOP_AI_SLOP_LANG: "en" }
delete env.STOP_AI_SLOP_NATIVE_BIN
function run(args, extra = {}) { const r = spawnSync(process.execPath, [cli, ...args], { cwd: dir, env: { ...env, ...extra }, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
try {
  assert.equal(run(["--install-hooks", "--epistemic"], { STOP_AI_SLOP_EXPERIMENTAL_NATIVE: "1" }).status, 0)
  const files = [".codex/hooks.json", ".devin/hooks.v1.json", ".github/hooks/stop-ai-slop.json", ".claude/settings.json"]
  const snapshot = files.map((file) => readFileSync(join(dir, file), "utf8"))
  let r = run(["--doctor"]); assert.equal(r.status, 0); assert.match(r.stdout, /native launcher: STOP_AI_SLOP_NATIVE_BIN is unset/)
  r = run(["--doctor"], { STOP_AI_SLOP_NATIVE_BIN: join(dir, "missing") }); assert.equal(r.status, 0); assert.match(r.stdout, /missing or not executable/)
  r = run(["--doctor"], { STOP_AI_SLOP_NATIVE_BIN: dir }); assert.equal(r.status, 0); assert.match(r.stdout, /missing or not executable/)
  const fake = join(dir, "binary with spaces")
  writeFileSync(fake, '#!/bin/sh\nprintf "executed" > "$DOCTOR_MARKER"\n', { mode: 0o755 })
  r = run(["--doctor"], { STOP_AI_SLOP_NATIVE_BIN: fake, DOCTOR_MARKER: marker }); assert.equal(r.status, 0); assert.match(r.stdout, /executable file .* exists/); assert.match(r.stdout, /protocol, trust and harness environment not verified/)
  assert.equal(existsSync(marker), false, "doctor must not execute the binary")
  assert.deepEqual(files.map((file) => readFileSync(join(dir, file), "utf8")), snapshot, "doctor must not edit hooks")
  writeFileSync(fake, "plain non executable file", { mode: 0o644 }); const { chmodSync } = await import("node:fs"); chmodSync(fake, 0o644)
  r = run(["--doctor"], { STOP_AI_SLOP_NATIVE_BIN: fake }); assert.match(r.stdout, /missing or not executable/)
  r = run(["--doctor"], { STOP_AI_SLOP_NATIVE_BIN: "bad\x1b[31m" }); assert.doesNotMatch(r.stdout, /\x1b/)
  assert.equal(run(["--install-hooks", "--epistemic"], { STOP_AI_SLOP_EXPERIMENTAL_NATIVE: "0" }).status, 0)
  assert.deepEqual(files.map((file) => readFileSync(join(dir, file), "utf8")), snapshot, "mode switch must preserve unowned hooks")
  r = run(["--doctor"], { STOP_AI_SLOP_NATIVE_BIN: fake }); assert.match(r.stdout, /native launcher:/)
  for (const file of files) rmSync(join(dir, file))
  assert.equal(run(["--install-hooks", "--epistemic"], { STOP_AI_SLOP_EXPERIMENTAL_NATIVE: "0" }).status, 0)
  r = run(["--doctor"], { STOP_AI_SLOP_NATIVE_BIN: fake }); assert.doesNotMatch(r.stdout, /native launcher:/)
  console.log("native doctor: passive binary diagnostics, fallback, no execution, sanitization and read-only hooks passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
