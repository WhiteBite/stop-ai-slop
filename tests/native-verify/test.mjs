#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, linkSync, mkdtempSync, realpathSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
if (process.platform === "win32") {
  const repo = fileURLToPath(new URL("../..", import.meta.url)), cli = resolve(process.argv[2] ?? "target/debug/stop-ai-slop.exe")
  const nodeCli = join(repo, "skill/scripts/scan.mjs"), dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-native-verify-win-"))), root = join(dir, "project with space")
  mkdirSync(root)
  const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL" }
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
  const run = (binary, args, cwd = root, timeout = 30000) => {
    const out = spawnSync(binary, args, { cwd, env, encoding: "utf8", timeout, maxBuffer: 12 * 1024 * 1024 })
    assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
    return out
  }
  const verify = (cmd, ...extra) => run(cli, ["--verify", "--cmd", cmd, ...extra])
  const check = () => run(cli, ["--check-receipt"])
  const file = join(root, ".stop-ai-slop", "receipt.json")
  const sentinel = join(root, "sentinel")
  try {
    writeFileSync(join(root, "code.js"), "const value = 42\r\n")
    let out = verify("echo hello & echo problem 1>&2")
    assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /hello/); assert.match(out.stderr, /problem/)
    let saved = JSON.parse(readFileSync(file, "utf8")); assert.equal(saved.exitCode, 0); assert.deepEqual(saved.outputTail, ["hello", "problem"])
    assert.equal(check().status, 0)
    assert.equal(run(process.execPath, [nodeCli, "--check-receipt"]).status, 0, "Node must accept native v1 receipt")
    const claim = JSON.stringify({ message: "all tests pass" })
    const stop = spawnSync(cli, ["--stop-check-native"], { cwd: root, env, input: claim, encoding: "utf8", timeout: 15000 })
    assert.equal(stop.status, 0, stop.stderr)
    out = verify('findstr /C:"\\"version\\":0" .stop-ai-slop\\receipt.json >nul && echo pending observed')
    assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /pending observed/)
    out = verify("echo failed 1>&2 & exit /b 7"); assert.equal(out.status, 1); assert.match(out.stderr, /failed/)
    saved = JSON.parse(readFileSync(file, "utf8")); assert.equal(saved.exitCode, 7); assert.equal(check().status, 1)
    assert.equal(run(process.execPath, [nodeCli, "--check-receipt"]).status, 1)
    assert.equal(verify("exit /b 0").status, 0); assert.equal(check().status, 0)
    out = verify("exit /b 0", "--receipt", ".stop-ai-slop\\custom.json"); assert.equal(out.status, 0, out.stderr)
    assert.equal(run(cli, ["--check-receipt", "--receipt", ".stop-ai-slop\\custom.json"]).status, 0)
    assert.equal(check().status, 1, "custom verification must invalidate the old default receipt")
    const before = readFileSync(file)
    for (const args of [["--verify"], ["--verify", "--cmd", "exit /b 0", "--fix"], ["--fix", "--verify", "--cmd", "exit /b 0"], ["--verify", "--cmd", "exit /b 0", "--check-receipt"], ["--verify", "--cmd", "exit /b 0", "--format", "json"], ["--cmd", "exit /b 0"], ["--verify", "--cmd", "exit /b 0", "--verify-timeout-ms", "0"]]) {
      assert.equal(run(cli, args).status, 2, args.join(" ")); assert.deepEqual(readFileSync(file), before)
    }
    for (const path of ["outside.json", "../outside.json", ".stop-ai-slop/sub/file", join(dir, "outside.json")]) {
      assert.equal(verify(`echo x>"${sentinel}"`, "--receipt", path).status, 2); assert.ok(!existsSync(sentinel))
    }
    writeFileSync(join(root, "big.bin"), Buffer.alloc(4 * 1024 * 1024 + 1))
    assert.equal(verify(`echo x>"${sentinel}"`).status, 2); assert.ok(!existsSync(sentinel)); assert.deepEqual(readFileSync(file), before)
    rmSync(join(root, "big.bin"))
    writeFileSync(join(root, ".stop-ai-slop.yaml"), "unsupportedOption: true\n")
    assert.equal(verify(`echo x>"${sentinel}"`).status, 2); assert.ok(!existsSync(sentinel)); rmSync(join(root, ".stop-ai-slop.yaml"))
    const mark = join(dir, "surviving-child")
    out = verify(`cmd /c "ping -n 3 127.0.0.1 >nul & echo bad > \\"${mark}\\""`, "--verify-timeout-ms", "300")
    assert.equal(out.status, 2); assert.match(out.stderr, /timed out/); assert.equal(check().status, 1)
    assert.equal(JSON.parse(readFileSync(file, "utf8")).version, 0)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2600); assert.ok(!existsSync(mark), "process-tree child survived timeout")
    out = verify(`"${process.execPath}" -e "process.stdout.write('x'.repeat(9*1024*1024))"`, "--verify-timeout-ms", "10000")
    assert.equal(out.status, 2); assert.match(out.stderr, /exceeds 8 MiB/); assert.equal(check().status, 1)
    out = verify("echo {\"version\":1}>.stop-ai-slop\\receipt.json")
    assert.equal(out.status, 2); assert.match(out.stderr, /pending receipt changed/)
    out = verify("echo changed>.stop-ai-slop\\receipt.json", "--receipt", ".stop-ai-slop\\custom.json")
    assert.equal(out.status, 2); assert.match(out.stderr, /pending default receipt changed/)
    assert.equal(readFileSync(file, "utf8").trim(), "changed")
    assert.equal(JSON.parse(readFileSync(join(root, ".stop-ai-slop", "custom.json"), "utf8")).version, 0)
    out = verify("del .stop-ai-slop\\receipt.json", "--receipt", ".stop-ai-slop\\custom.json")
    assert.equal(out.status, 2); assert.match(out.stderr, /pending default receipt removed/)
    assert.equal(JSON.parse(readFileSync(join(root, ".stop-ai-slop", "custom.json"), "utf8")).version, 0)
    rmSync(file, { force: true })
    out = verify("exit /b 0"); assert.equal(out.status, 0, out.stderr); assert.equal(check().status, 0)
    console.log("native verify: Windows receipts, quoting, spaces, backslashes, CRLF, timeout tree kill, limits and tamper checks passed")
  } finally { rmSync(dir, { recursive: true, force: true }) }
  process.exit(0)
}
const repo = fileURLToPath(new URL("../..", import.meta.url)), cli = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const nodeCli = join(repo, "skill/scripts/scan.mjs"), dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-native-verify-"))), root = join(dir, "project")
mkdirSync(root)
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(binary, args, cwd = root, timeout = 30000) {
  const out = spawnSync(binary, args, { cwd, env, encoding: "utf8", timeout, maxBuffer: 12 * 1024 * 1024 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return out
}
const verify = (cmd, ...extra) => run(cli, ["--verify", "--cmd", cmd, ...extra])
const check = () => run(cli, ["--check-receipt"])
const file = join(root, ".stop-ai-slop", "receipt.json")
const sentinel = join(root, "sentinel")
try {
  writeFileSync(join(root, "code.js"), "const value = 42\n")
  let out = verify("printf 'hello\\n'; printf 'problem\\n' >&2")
  assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /hello/); assert.match(out.stderr, /problem/)
  let saved = JSON.parse(readFileSync(file, "utf8")); assert.equal(saved.exitCode, 0); assert.deepEqual(saved.outputTail, ["hello", "problem"])
  assert.equal(check().status, 0)
  assert.equal(run(process.execPath, [nodeCli, "--check-receipt"]).status, 0, "Node must accept native v1 receipt")
  assert.ok(Number.isFinite(Date.parse(saved.createdAt))); assert.ok(Math.abs(Date.now() - Date.parse(saved.createdAt)) < 30000)
  const claim = JSON.stringify({ message: "all tests pass" })
  const stop = spawnSync(cli, ["--stop-check-native"], { cwd: root, env, input: claim, encoding: "utf8", timeout: 15000 })
  assert.equal(stop.status, 0, stop.stderr)
  out = verify("grep -q '\"version\":0' .stop-ai-slop/receipt.json && printf 'pending observed\n'")
  assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /pending observed/)
  out = verify("exec 1>&- 2>&-; sleep 0.05; exit 0"); assert.equal(out.status, 0, out.stderr)
  out = verify("echo failed >&2; exit 7"); assert.equal(out.status, 1); assert.match(out.stderr, /failed/)
  saved = JSON.parse(readFileSync(file, "utf8")); assert.equal(saved.exitCode, 7); assert.equal(check().status, 1)
  assert.equal(run(process.execPath, [nodeCli, "--check-receipt"]).status, 1)
  out = verify("kill -9 $$"); assert.equal(out.status, 1); assert.equal(check().status, 1)
  assert.equal(verify("exit 0").status, 0); assert.equal(check().status, 0)
  out = verify("exit 0", "--receipt", ".stop-ai-slop/custom.json"); assert.equal(out.status, 0, out.stderr)
  assert.equal(run(cli, ["--check-receipt", "--receipt", ".stop-ai-slop/custom.json"]).status, 0)
  assert.equal(check().status, 1, "custom verification must invalidate the old default receipt")
  const before = readFileSync(file)
  for (const args of [["--verify"], ["--verify", "--cmd", "exit 0", "--fix"], ["--fix", "--verify", "--cmd", "exit 0"], ["--verify", "--cmd", "exit 0", "--check-receipt"], ["--verify", "--cmd", "exit 0", "--format", "json"], ["--cmd", "exit 0"], ["--verify", "--cmd", "exit 0", "--verify-timeout-ms", "0"]]) {
    assert.equal(run(cli, args).status, 2, args.join(" ")); assert.deepEqual(readFileSync(file), before)
  }
  for (const path of ["outside.json", "../outside.json", ".stop-ai-slop/sub/file", join(dir, "outside.json")]) {
    assert.equal(verify(`touch "${sentinel}"`, "--receipt", path).status, 2); assert.ok(!existsSync(sentinel))
  }
  writeFileSync(join(root, "big.bin"), Buffer.alloc(4 * 1024 * 1024 + 1))
  assert.equal(verify(`touch "${sentinel}"`).status, 2); assert.ok(!existsSync(sentinel)); assert.deepEqual(readFileSync(file), before)
  rmSync(join(root, "big.bin"))
  const workspaceLink = join(root, "workspace-link")
  symlinkSync(join(dir, "missing"), workspaceLink)
  assert.equal(verify(`touch "${sentinel}"`).status, 2); assert.ok(!existsSync(sentinel)); assert.deepEqual(readFileSync(file), before)
  rmSync(workspaceLink)
  out = verify("ln -s missing workspace-link"); assert.equal(out.status, 2); assert.match(out.stderr, /unsupported receipt workspace entry/)
  assert.equal(JSON.parse(readFileSync(file, "utf8")).version, 0); rmSync(workspaceLink)
  assert.equal(verify("exit 0", "--receipt", ".stop-ai-slop/custom.json").status, 0)
  assert.deepEqual(readFileSync(file), before)
  writeFileSync(join(root, ".stop-ai-slop.yaml"), "unsupportedOption: true\n")
  assert.equal(verify(`touch "${sentinel}"`).status, 2); assert.ok(!existsSync(sentinel)); rmSync(join(root, ".stop-ai-slop.yaml"))
  rmSync(file); const protectedFile = join(dir, "protected"); writeFileSync(protectedFile, "unchanged")
  symlinkSync(protectedFile, file); assert.equal(verify(`touch "${sentinel}"`).status, 2); assert.ok(!existsSync(sentinel)); assert.equal(readFileSync(protectedFile, "utf8"), "unchanged")
  rmSync(file); linkSync(protectedFile, file); assert.equal(verify(`touch "${sentinel}"`).status, 2); assert.ok(!existsSync(sentinel)); assert.equal(readFileSync(protectedFile, "utf8"), "unchanged")
  rmSync(file); const backup = join(dir, "stopdir"); rmSync(join(root, ".stop-ai-slop"), { recursive: true }); mkdirSync(backup); symlinkSync(backup, join(root, ".stop-ai-slop"))
  assert.equal(verify(`touch "${sentinel}"`).status, 2); assert.ok(!existsSync(sentinel)); rmSync(join(root, ".stop-ai-slop"))
  assert.equal(verify("exit 0").status, 0)
  const mark = join(dir, "surviving-child")
  out = verify(`sh -c 'sleep 1; echo bad > "${mark}"' & wait`, "--verify-timeout-ms", "100")
  assert.equal(out.status, 2); assert.match(out.stderr, /timed out/); assert.equal(check().status, 1)
  assert.equal(JSON.parse(readFileSync(file, "utf8")).version, 0)
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1300); assert.ok(!existsSync(mark), "same-group child survived timeout")
  out = verify(`"${process.execPath}" -e 'process.stdout.write("x".repeat(9*1024*1024))'`, "--verify-timeout-ms", "10000")
  assert.equal(out.status, 2); assert.match(out.stderr, /exceeds 8 MiB/); assert.equal(check().status, 1)
  out = verify(`printf '{"version":1}' > .stop-ai-slop/receipt.json`)
  assert.equal(out.status, 2); assert.match(out.stderr, /pending receipt changed/)
  out = verify(`printf 'changed' > .stop-ai-slop/receipt.json`, "--receipt", ".stop-ai-slop/custom.json")
  assert.equal(out.status, 2); assert.match(out.stderr, /pending default receipt changed/)
  assert.equal(readFileSync(file, "utf8"), "changed")
  assert.equal(JSON.parse(readFileSync(join(root, ".stop-ai-slop", "custom.json"), "utf8")).version, 0)
  out = verify(`rm .stop-ai-slop/receipt.json`, "--receipt", ".stop-ai-slop/custom.json")
  assert.equal(out.status, 2); assert.match(out.stderr, /pending default receipt removed/)
  assert.equal(JSON.parse(readFileSync(join(root, ".stop-ai-slop", "custom.json"), "utf8")).version, 0)
  out = verify("touch .stop-ai-slop.yaml; printf 'unsupported: x\\n' > .stop-ai-slop.yaml")
  assert.equal(out.status, 2); assert.equal(JSON.parse(readFileSync(file, "utf8")).version, 0)
  rmSync(join(root, ".stop-ai-slop.yaml"))
  out = verify("exit 0"); assert.equal(out.status, 0, out.stderr); assert.equal(check().status, 0)
  console.log("native verify: Node-compatible receipts, failures, preflight, timeout, process group, limits and tamper checks passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
