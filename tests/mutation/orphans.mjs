#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createMutationWorkspace } from "../../skill/scripts/src/layers/verify/mutation-workspace.mjs"

const outer = mkdtempSync(join(tmpdir(), "slop-mutation-orphans-"))
const parent = join(outer, "tmp")
const root = join(outer, "project")
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const nodeCommand = process.platform === "win32" ? `"${process.execPath}"` : `'${process.execPath.replaceAll("'", "'\\''")}'`
const cmd = `${nodeCommand} check.mjs`
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const savedEnv = {}
mkdirSync(parent)
mkdirSync(root)
try {
  for (const key of ["TMPDIR", "TMP", "TEMP"]) {
    savedEnv[key] = process.env[key]
    process.env[key] = parent
  }
  writeFileSync(join(root, "app.js"), "const x = 1 === 1;\n")
  writeFileSync(join(root, "check.mjs"), "setTimeout(() => {}, 250)\n")
  // Two live runs must keep each other's workspaces: sweep only reclaims dead owners.
  const concurrent = [0, 1].map(() => new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, "--mutate", "--test-cmd", cmd, "app.js"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    child.stdout.on("data", (data) => { stdout += data })
    child.stderr.resume()
    child.once("close", (code) => resolve({ code, stdout }))
  }))
  for (const run of await Promise.all(concurrent)) {
    assert.equal(run.code, 0, run.stdout)
    assert.match(run.stdout, /survived/)
  }
  assert.equal(readFileSync(join(root, "app.js"), "utf8"), "const x = 1 === 1;\n")
  assert.ok(!readdirSync(parent).some((name) => name.startsWith("slop-mutation-")), "completed runs must not leak workspaces")

  const deadPids = []
  function deadPid() {
    for (let attempt = 0; attempt < 50; attempt++) {
      const pid = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" }).pid
      try { process.kill(pid, 0) } catch (error) { if (error.code === "ESRCH") { deadPids.push(pid); return pid } }
    }
    throw new Error("could not obtain a dead pid")
  }
  const fake = (name, owner) => {
    const dir = join(parent, name)
    mkdirSync(dir, { recursive: true })
    if (owner !== null) writeFileSync(join(dir, "owner"), `${owner}\n`)
    writeFileSync(join(dir, "payload"), "x")
    return dir
  }
  const orphan = fake("slop-mutation-dead", deadPid())
  const live = fake("slop-mutation-live", process.pid)
  const noOwner = fake("slop-mutation-noowner", null)
  const badOwner = fake("slop-mutation-bad", "not-a-pid")
  const bigOwner = join(parent, "slop-mutation-bigowner")
  mkdirSync(bigOwner)
  writeFileSync(join(bigOwner, "owner"), "9".repeat(100))
  const plainFile = join(parent, "slop-mutation-plain")
  writeFileSync(plainFile, "x")
  const ws1 = createMutationWorkspace(root)
  const dir1 = dirname(ws1.seed)
  assert.equal(readFileSync(join(dir1, "owner"), "utf8").trim(), String(process.pid))
  const ws2 = createMutationWorkspace(root)
  try {
    assert.ok(!existsSync(orphan), "dead-owner workspace must be swept")
    for (const kept of [live, noOwner, badOwner, bigOwner, plainFile, dir1]) assert.ok(existsSync(kept), `${kept} must survive the sweep`)
    if (process.platform !== "win32") {
      const link = join(parent, "slop-mutation-link")
      symlinkSync(dir1, link, "dir")
      createMutationWorkspace(root).dispose()
      assert.ok(existsSync(link), "symlinked workspace entries must be skipped")
      rmSync(link)
    }
  } finally {
    ws1.dispose()
    ws2.dispose()
  }
  for (const kept of [live, noOwner, badOwner, bigOwner, plainFile]) rmSync(kept, { recursive: true, force: true })

  if (process.platform !== "win32") {
    // SIGKILL leaves no finally block; the next run must reclaim the orphaned tree.
    const slow = `${nodeCommand} -e "setTimeout(() => {}, 15000)"`
    const victim = spawn(process.execPath, [cli, "--mutate", "--test-cmd", slow, "app.js"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] })
    victim.stdout.resume()
    victim.stderr.resume()
    let victimDir = null
    for (let attempt = 0; attempt < 200 && !victimDir; attempt++) {
      const name = readdirSync(parent).find((entry) => entry.startsWith("slop-mutation-") && existsSync(join(parent, entry, "owner")))
      if (name) victimDir = join(parent, name)
      else await delay(50)
    }
    assert.ok(victimDir, "mutation workspace must appear before the kill")
    assert.equal(readFileSync(join(victimDir, "owner"), "utf8").trim(), String(victim.pid))
    victim.kill("SIGKILL")
    await new Promise((resolve) => victim.once("close", resolve))
    try { process.kill(victim.pid, 0); assert.fail("victim pid must be dead") } catch (error) { assert.equal(error.code, "ESRCH") }
    const next = spawnSync(process.execPath, [cli, "--mutate", "--test-cmd", "exit 0", "app.js"], { cwd: root, encoding: "utf8", timeout: 30000 })
    assert.equal(next.status, 0, next.stderr)
    assert.ok(!existsSync(victimDir), "the next run must sweep the SIGKILL orphan")
    assert.ok(!readdirSync(parent).some((name) => name.startsWith("slop-mutation-")))
  }
  console.log("Node mutation lifecycle: concurrent runs, dead-owner sweep and SIGKILL reclamation passed")
} finally {
  for (const key of ["TMPDIR", "TMP", "TEMP"]) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  rmSync(outer, { recursive: true, force: true })
}
