#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { closeSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
if (process.platform !== "linux") { console.log("native source security: Linux test skipped"); process.exit(0) }
const root = mkdtempSync(join(tmpdir(), "slop-native-scan-")), cli = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(dir, args, input, extra = {}) { const r = spawnSync(cli, args, { cwd: dir, env: { ...env, ...extra }, input, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); assert.equal(r.signal, null); return r }
function mcp(dir) {
  const input = [ { jsonrpc: "2.0", id: 99, method: "initialize", params: { protocolVersion: "2025-11-25" } }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slop_scan", arguments: {} } } ].map(JSON.stringify).join("\n") + "\n"
  const r = run(dir, ["--mcp"], input); assert.equal(r.status, 0, r.stderr); return r.stdout.trim().split("\n").map(JSON.parse).find((reply) => reply.id === 1).result
}
try {
  for (const kind of ["fifo", "symlink", "dangling", "hardlink", "oversize"]) {
    const dir = join(root, kind); mkdirSync(dir); const file = join(dir, "bad.ts"), foreign = join(root, `${kind}.foreign`); writeFileSync(foreign, "foreign\n")
    if (kind === "fifo") assert.equal(spawnSync("mkfifo", [file]).status, 0)
    if (kind === "symlink") symlinkSync(foreign, file)
    if (kind === "dangling") symlinkSync(join(root, "missing"), file)
    if (kind === "hardlink") linkSync(foreign, file)
    if (kind === "oversize") { closeSync(openSync(file, "w")); truncateSync(file, 4 * 1024 * 1024 + 1) }
    assert.equal(run(dir, ["scan"]).status, 2, kind); assert.equal(mcp(dir).isError, true, kind)
    const payload = JSON.stringify({ tool_input: { file_path: "bad.ts" } })
    assert.equal(run(dir, ["--stdin-path"], payload).status, 2, kind)
    assert.equal(readFileSync(foreign, "utf8"), "foreign\n")
  }
  const excluded = join(root, "excluded"); mkdirSync(excluded); writeFileSync(join(excluded, ".stop-ai-slop.yaml"), "excludePaths:\n  - bad.ts\n")
  assert.equal(spawnSync("mkfifo", [join(excluded, "bad.ts")]).status, 0); assert.equal(run(excluded, ["scan"]).status, 0)
  const deep = join(root, "deep"); mkdirSync(deep); let at = deep
  for (let i = 0; i < 65; i++) { at = join(at, "d"); mkdirSync(at) }
  assert.equal(run(deep, ["scan"]).status, 2); assert.match(run(deep, ["scan"]).stderr, /depth 64/)
  const many = join(root, "many"); mkdirSync(many)
  for (let i = 0; i < 10001; i++) writeFileSync(join(many, `${i}.ts`), "")
  assert.match(run(many, ["scan"]).stderr, /10000 files/)
  const huge = join(root, "huge"); mkdirSync(huge)
  for (let i = 0; i < 65; i++) { const file = join(huge, `${String(i).padStart(3, "0")}.ts`); closeSync(openSync(file, "w")); truncateSync(file, 4 * 1024 * 1024) }
  const large = run(huge, ["scan"]); assert.equal(large.status, 2); assert.match(large.stderr, /256 MiB/)
  const gitdir = join(root, "git-fixture"), bin = join(root, "bin"), listing = join(root, "listing"); mkdirSync(gitdir); mkdirSync(bin)
  writeFileSync(join(gitdir, "a.ts"), "const x = 1\n")
  writeFileSync(join(bin, "git"), '#!/bin/sh\nif [ "$1" = "rev-parse" ]; then printf "%s\\n" "$PWD"; else /bin/cat "$LISTING"; fi\n', { mode: 0o755 })
  const gitEnv = { PATH: bin, LISTING: listing }
  for (const text of ["../foreign.ts\0", "/absolute.ts\0", "folder/../a.ts\0", "a.ts", "a.ts\0".repeat(100001)]) {
    writeFileSync(listing, text); const result = run(gitdir, ["scan"], undefined, gitEnv); assert.equal(result.status, 2, text.slice(0, 40)); assert.match(result.stderr, /git file listing/)
  }
  writeFileSync(listing, "a.ts\0"); assert.equal(run(gitdir, ["scan"], undefined, gitEnv).status, 0)
  writeFileSync(join(bin, "git"), '#!/bin/sh\nif [ "$1" = "rev-parse" ]; then printf "%s\\n" "$PWD"; else /usr/bin/head -c 34000000 /dev/zero; fi\n', { mode: 0o755 })
  assert.match(run(gitdir, ["scan"], undefined, gitEnv).stderr, /git stdout exceeds limit/)
  writeFileSync(join(bin, "git"), '#!/bin/sh\n/usr/bin/head -c 70000 /dev/zero\n', { mode: 0o755 })
  assert.match(run(gitdir, ["scan"], undefined, gitEnv).stderr, /git stdout exceeds limit/)
  const marker = join(root, "descendant-marker")
  writeFileSync(join(bin, "git"), `#!/bin/sh\n(/bin/sleep 12; echo bad > "${marker}") &\nexit 0\n`, { mode: 0o755 })
  const timeout = run(gitdir, ["scan"], undefined, gitEnv); assert.equal(timeout.status, 2); assert.match(timeout.stderr, /git timed out/)
  await new Promise(resolve => setTimeout(resolve, 2300))
  const { existsSync } = await import("node:fs"); assert.ok(!existsSync(marker), "timed-out Git process group survived")
  console.log("native L1: bounded source, traversal, scope and Git path validation passed")
} finally { rmSync(root, { recursive: true, force: true }) }
