#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
if (process.platform === "win32") { console.log("native replay security: POSIX only; skipped"); process.exit(0) }
const root = mkdtempSync(join(tmpdir(), "slop-native-replay-")), launcher = resolve("skill/scripts/pre-tool-native.sh"), native = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const scannerLog = join(root, "scanner.log"), observer = join(root, "observer.cjs"), marker = join(root, "marker"), state = join(root, "state")
writeFileSync(observer, `if (process.argv[1]?.endsWith('/scan.mjs')) require('node:fs').appendFileSync(process.env.TEST_SCANNER_LOG, 'scanner\\n')`)
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", STOP_AI_SLOP_STATE: state, STOP_AI_SLOP_NO_BREAKER: "0", NODE_OPTIONS: `--require=${JSON.stringify(observer)}`, TEST_SCANNER_LOG: scannerLog }
const payload = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "a.ts", content: "// one\n// two\n" } })
function run(binary, input = payload, extra = {}) { const r = spawnSync("sh", [launcher], { cwd: root, env: { ...env, ...extra, STOP_AI_SLOP_NATIVE_BIN: binary }, input, encoding: "utf8", timeout: 15000 }); assert.equal(r.error, undefined, r.error?.message); assert.equal(r.signal, null); return r }
function removeLog() { rmSync(scannerLog, { force: true }) }
try {
  const fake = join(root, "fake-native")
  for (const action of ["exit 99", "echo bad; exit 0", "echo bad >&2; exit 75", "echo 'stop-ai-slop-pre-tool-frame-v1'; echo partial; exit 75"]) {
    removeLog(); rmSync(marker, { force: true }); rmSync(state, { force: true })
    writeFileSync(fake, `#!/bin/sh\ntouch "${marker}"\nprintf 'native-side-effect\n' > "${state}"\n${action}\n`, { mode: 0o755 })
    const r = run(fake); assert.equal(r.status, 2, action); assert.equal(r.stdout, ""); assert.match(r.stderr, /native invalid frame/)
    assert.ok(existsSync(marker)); assert.equal(readFileSync(state, "utf8"), "native-side-effect\n")
    assert.ok(!existsSync(scannerLog), `must not replay ${action}`)
  }
  rmSync(state, { force: true })
  writeFileSync(fake, '#!/bin/sh\nprintf "stop-ai-slop-pre-tool-frame-v1\\n"\nexit 75\n', { mode: 0o755 })
  const delegated = run(fake); assert.equal(delegated.status, 2); assert.match(delegated.stderr, /multi-line-comment/); assert.ok(existsSync(scannerLog))
  removeLog(); writeFileSync(state, "{}\n"); chmodSync(state, 0o444)
  const readonly = run(native); assert.equal(readonly.status, 2); assert.match(readonly.stderr, /state write failed/); assert.match(readonly.stderr, /multi-line-comment/)
  assert.ok(!existsSync(scannerLog)); assert.equal(readFileSync(state, "utf8"), "{}\n"); chmodSync(state, 0o644); rmSync(state)
  // Even a successful leader must not leave background children with closed pipes.
  rmSync(marker, { force: true }); writeFileSync(fake, `#!/bin/sh\n(/bin/sleep 1; touch "${marker}") >/dev/null 2>&1 &\nprintf 'stop-ai-slop-pre-tool-frame-v1\\n'\nexit 0\n`, { mode: 0o755 })
  assert.equal(run(fake).status, 0); await new Promise(resolve => setTimeout(resolve, 1300)); assert.ok(!existsSync(marker), "successful native left a descendant running")
  // Native Git remains inside the launcher's group, so interruption kills its children too.
  const bin = join(root, "bin"), started = join(root, "started"); mkdirSync(bin); rmSync(marker, { force: true })
  writeFileSync(join(bin, "git"), `#!/bin/sh\ntouch "${started}"\n(/bin/sleep 1; touch "${marker}") &\nwait\n`, { mode: 0o755 })
  const child = spawn("sh", [launcher], { cwd: root, env: { ...env, PATH: `${bin}:${process.env.PATH}`, STOP_AI_SLOP_NATIVE_BIN: native }, stdio: ["pipe", "ignore", "pipe"] })
  child.stderr.resume(); child.stdin.end(payload); const exited = once(child, "exit")
  const until = Date.now() + 5000
  while (!existsSync(started) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(existsSync(started), "native did not spawn Git"); child.kill("SIGTERM")
  const [status] = await exited; assert.equal(status, 2)
  await new Promise(resolve => setTimeout(resolve, 1300)); assert.ok(!existsSync(marker), "interrupted native left Git descendant running")
  console.log("native replay: no retry after uncertain effects, clean delegation and descendant cleanup passed")
} finally { rmSync(root, { recursive: true, force: true }) }
