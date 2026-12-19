import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const TARGETS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"]
const dir = mkdtempSync(join(tmpdir(), "slop-shim-test-"))

const meta = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
assert.deepEqual(Object.keys(meta.optionalDependencies ?? {}).sort(), TARGETS.map((t) => `@stop-ai-slop/${t}`).sort(), "optionalDependencies must cover the full native target matrix")
for (const [name, version] of Object.entries(meta.optionalDependencies)) assert.equal(version, meta.version, `${name} version must match the main package version`)
assert.equal(meta.bin["stop-ai-slop"], "bin/stop-ai-slop.mjs", "bin entry must be the shim")

const pkg = join(dir, "node_modules", "stop-ai-slop")
mkdirSync(join(pkg, "bin"), { recursive: true })
mkdirSync(join(pkg, "skill", "scripts"), { recursive: true })
mkdirSync(join(pkg, "skill", "scripts", "src", "gate"), { recursive: true })
copyFileSync(join(root, "bin", "stop-ai-slop.mjs"), join(pkg, "bin", "stop-ai-slop.mjs"))
copyFileSync(join(root, "skill", "scripts", "src", "gate", "hook-delegation.mjs"), join(pkg, "skill", "scripts", "src", "gate", "hook-delegation.mjs"))
writeFileSync(join(pkg, "skill", "scripts", "scan.mjs"), [
  'const i = process.argv.indexOf("--exit-code")',
  'if (i !== -1) process.exit(Number(process.argv[i + 1]))',
  'console.log("node-fallback")'
].join("\n"))
const shim = join(pkg, "bin", "stop-ai-slop.mjs")

const run = (env = {}, args = []) => spawnSync(process.execPath, [shim, ...args], { encoding: "utf8", env: { ...process.env, ...env } })

function mockBinary(target) {
  const file = target.startsWith("win32-") ? "stop-ai-slop.exe" : "stop-ai-slop"
  const binDir = join(dir, "node_modules", "@stop-ai-slop", target, "bin")
  mkdirSync(binDir, { recursive: true })
  writeFileSync(join(binDir, "..", "package.json"), JSON.stringify({ name: `@stop-ai-slop/${target}`, version: meta.version, os: [target.split("-")[0]], cpu: [target.split("-")[1]] }))
  const path = join(binDir, file)
  try {
    linkSync(process.execPath, path)
  } catch {
    copyFileSync(process.execPath, path)
  }
  return path
}

try {
  const missing = run({ STOP_AI_SLOP_PLATFORM_KEY: "linux-x64" }, ["--version"])
  assert.equal(missing.status, 0, missing.stderr)
  assert.match(missing.stdout, /node-fallback/, "missing platform package must fall back to Node")
  assert.match(missing.stderr, /@stop-ai-slop\/linux-x64 is not installed/, "fallback must be loud")

  const silent = run({ STOP_AI_SLOP_NO_NATIVE: "1" }, ["--version"])
  assert.match(silent.stdout, /node-fallback/)
  assert.equal(silent.stderr.trim(), "", "explicit opt-out must silence the fallback warning")

  const host = `${process.platform}-${process.arch}`
  for (const target of TARGETS) {
    const file = target.startsWith("win32-") ? "stop-ai-slop.exe" : "stop-ai-slop"
    if (target === host) {
      mockBinary(target)
    } else {
      const binDir = join(dir, "node_modules", "@stop-ai-slop", target, "bin")
      mkdirSync(binDir, { recursive: true })
      writeFileSync(join(binDir, "..", "package.json"), JSON.stringify({ name: `@stop-ai-slop/${target}`, version: meta.version }))
      writeFileSync(join(binDir, file), "cross-platform mock cannot exec on this host")
    }
  }
  for (const target of TARGETS) {
    const native = run({ STOP_AI_SLOP_PLATFORM_KEY: target }, ["--version"])
    if (target === host) {
      assert.equal(native.status, 0, `${target}: ${native.stderr}`)
      assert.match(native.stdout, /^v\d+\.\d+\.\d+/, `${target} must exec the platform binary (node mock prints its version)`)
      assert.ok(!native.stdout.includes("node-fallback"), `${target} must not fall back`)
    } else {
      assert.match(native.stderr, /failed to start/, `${target} resolution must reach the mock binary (exec itself is impossible cross-platform)`)
      assert.ok(!native.stderr.includes("is not installed"), `${target} must resolve its platform package`)
    }
  }

  const code = run({ STOP_AI_SLOP_PLATFORM_KEY: host }, ["-e", "process.exit(42)"])
  assert.equal(code.status, 42, "native exit code must be forwarded")

  const fallbackCode = run({ STOP_AI_SLOP_NO_NATIVE: "1" }, ["--exit-code", "7"])
  assert.equal(fallbackCode.status, 7, "Node fallback exit code must be forwarded")

  const winTarget = host
  const file = winTarget.startsWith("win32-") ? "stop-ai-slop.exe" : "stop-ai-slop"
  const broken = join(dir, "node_modules", "@stop-ai-slop", winTarget, "bin", file)
  writeFileSync(broken, "this is not an executable")
  const corrupt = run({ STOP_AI_SLOP_PLATFORM_KEY: winTarget }, ["--version"])
  assert.match(corrupt.stdout, /node-fallback/, "corrupt native binary must fall back to Node")
  assert.match(corrupt.stderr, /failed to start/, "corrupt-binary fallback must be loud")
  rmSync(broken, { force: true })

  const override = run({ STOP_AI_SLOP_NATIVE_BIN: process.execPath, STOP_AI_SLOP_PLATFORM_KEY: "linux-riscv64" }, ["--version"])
  assert.match(override.stdout, /^v\d+\.\d+\.\d+/, "STOP_AI_SLOP_NATIVE_BIN override must win over platform resolution")

  const badOverride = run({ STOP_AI_SLOP_NATIVE_BIN: join(dir, "does-not-exist") }, ["--version"])
  assert.match(badOverride.stdout, /node-fallback/, "missing override binary must fall back")
  assert.match(badOverride.stderr, /does not exist/, "missing override binary must be loud")

  const unsupported = run({ STOP_AI_SLOP_PLATFORM_KEY: "linux-riscv64" }, ["--version"])
  assert.match(unsupported.stdout, /node-fallback/)
  assert.match(unsupported.stderr, /no native build exists for linux-riscv64/)

  assert.ok(existsSync(join(root, "skill", "scripts", "scan.mjs")), "shim fallback target must exist in the repo")
  console.log("npm native shim: matrix resolution, loud fallback, opt-out, override and exit-code forwarding passed")
} finally {
  rmSync(dir, { recursive: true, force: true })
}
