#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const sourceBinary = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const dir = mkdtempSync(join(tmpdir(), "slop-native-install-"))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
const exeName = process.platform === "win32" ? "stop-ai-slop.exe" : "stop-ai-slop"
const binDir = join(dir, "bin with space")
mkdirSync(binDir, { recursive: true })
const bin = join(binDir, exeName)
copyFileSync(sourceBinary, bin)
if (process.platform !== "win32") chmodSync(bin, 0o755)
const shellPath = bin.replaceAll("\\", "/")
const shellCommand = `"${shellPath}"`
function run(cwd, args, input = "") {
  const out = spawnSync(bin, args, { cwd, env, input, encoding: "utf8", timeout: 30000 })
  assert.equal(out.error, undefined, out.error?.message)
  assert.equal(out.signal, null)
  return out
}
function git(cwd, args, input = "") {
  const out = spawnSync("git", args, { cwd, env, input, encoding: "utf8", timeout: 30000 })
  assert.equal(out.error, undefined, out.error?.message)
  return out
}
function repo(name) {
  const path = join(dir, name)
  mkdirSync(path, { recursive: true })
  assert.equal(git(path, ["init", "-q"]).status, 0)
  assert.equal(git(path, ["config", "user.name", "Native Test"]).status, 0)
  assert.equal(git(path, ["config", "user.email", "native@example.invalid"]).status, 0)
  return path
}
function read(path) { return readFileSync(path, "utf8") }
function write(path, text) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text) }
function golden(name) { return read(join(root, "tests/native-install", name)).replaceAll("{{CMD}}", shellCommand) }
try {
  const plain = repo("plain")
  let out = run(plain, ["--install"])
  assert.equal(out.status, 2)
  assert.match(out.stderr, /allow-local-paths/)
  assert.equal(existsSync(join(plain, ".git/hooks/pre-commit")), false)
  out = run(plain, ["--install", "--allow-local-paths"])
  assert.equal(out.status, 0, out.stderr)
  assert.equal(read(join(plain, ".git/hooks/pre-commit")), golden("golden-pre-commit.sh"))
  assert.equal(read(join(plain, ".git/hooks/commit-msg")), golden("golden-commit-msg.sh"))
  const installedBytes = [read(join(plain, ".git/hooks/pre-commit")), read(join(plain, ".git/hooks/commit-msg"))]
  out = run(plain, ["--install", "--allow-local-paths"])
  assert.equal(out.status, 0, out.stderr)
  assert.deepEqual([read(join(plain, ".git/hooks/pre-commit")), read(join(plain, ".git/hooks/commit-msg"))], installedBytes)
  out = run(plain, ["--doctor"])
  assert.equal(out.status, 0, `${out.stdout}\n${out.stderr}`)
  assert.match(out.stdout, /native binary:/)
  assert.match(out.stdout, /pre-commit: scanner path exists/)
  assert.match(out.stdout, /commit-msg: scanner path exists/)
  write(join(plain, "clean.js"), "const answer = 42\n")
  assert.equal(git(plain, ["add", "clean.js"]).status, 0)
  assert.equal(git(plain, ["commit", "-q", "-m", "add clean file"]).status, 0)
  write(join(plain, "slop.js"), "// first narrative\n// second narrative\nconst x = 1\n")
  assert.equal(git(plain, ["add", "slop.js"]).status, 0)
  const blocked = git(plain, ["commit", "-q", "-m", "add slop"])
  assert.notEqual(blocked.status, 0)
  assert.match(`${blocked.stdout}\n${blocked.stderr}`, /multi-line-comment/)
  out = run(plain, ["--uninstall"])
  assert.equal(out.status, 0, out.stderr)
  assert.equal(existsSync(join(plain, ".git/hooks/pre-commit")), false)
  assert.equal(existsSync(join(plain, ".git/hooks/commit-msg")), false)
  assert.equal(git(plain, ["commit", "-q", "-m", "add slop"]).status, 0)

  const foreign = repo("foreign")
  write(join(foreign, ".git/hooks/pre-commit"), "#!/bin/sh\necho foreign-before\n")
  out = run(foreign, ["--install", "--allow-local-paths"])
  assert.equal(out.status, 0, out.stderr)
  let hook = read(join(foreign, ".git/hooks/pre-commit"))
  assert.match(hook, /^#!\/bin\/sh\necho foreign-before\n# >>> slop-gate >>>/)
  hook = hook.replace(" --staged\n", " --staged # user-edit\n")
  write(join(foreign, ".git/hooks/pre-commit"), hook)
  out = run(foreign, ["--uninstall"])
  assert.equal(out.status, 0, out.stderr)
  assert.equal(read(join(foreign, ".git/hooks/pre-commit")), hook)

  const pkg = repo("package")
  write(join(pkg, "package.json"), '{"name":"x"}')
  out = run(pkg, ["--install"])
  assert.equal(out.status, 0, out.stderr)
  assert.equal(read(join(pkg, "package.json")), '{"name":"x","scripts":{"stop-ai-slop":"stop-ai-slop --staged","stop-ai-slop:all":"stop-ai-slop scan"}}')
  assert.match(read(join(pkg, ".git/hooks/pre-commit")), /npx --no-install stop-ai-slop --staged/)
  out = run(pkg, ["--uninstall"])
  assert.equal(out.status, 0, out.stderr)
  assert.equal(read(join(pkg, "package.json")), '{"name":"x","scripts":{}}')

  const conflict = repo("conflict")
  write(join(conflict, "package.json"), '{"name":"x","scripts":{"stop-ai-slop":"echo foreign"}}')
  out = run(conflict, ["--install"])
  assert.equal(out.status, 2)
  assert.match(out.stderr, /script conflict/)
  assert.equal(existsSync(join(conflict, ".git/hooks/pre-commit")), false)

  const typedConflict = repo("typed-conflict")
  write(join(typedConflict, "package.json"), '{"name":"x","scripts":{"stop-ai-slop":0}}')
  out = run(typedConflict, ["--install"])
  assert.equal(out.status, 2)
  assert.match(out.stderr, /script conflict/)
  assert.equal(read(join(typedConflict, "package.json")), '{"name":"x","scripts":{"stop-ai-slop":0}}')

  const duplicate = repo("duplicate")
  const duplicateText = '{"name":"one","name":"two"}' + String.fromCharCode(10)
  write(join(duplicate, "package.json"), duplicateText)
  out = run(duplicate, ["--install"])
  assert.equal(out.status, 2)
  assert.match(out.stderr, /duplicate JSON key/)
  assert.equal(read(join(duplicate, "package.json")), duplicateText)
  assert.equal(existsSync(join(duplicate, ".git/hooks/pre-commit")), false)

  const legacy = repo("legacy")
  const legacyScanner = "/old/stop-ai-slop/skill/scripts/scan.mjs"
  write(join(legacy, ".git/hooks/pre-commit"), `#!/bin/sh
# >>> slop-gate >>>
if [ ! -f "${legacyScanner}" ]; then
  echo "slop-gate: сканер не найден: ${legacyScanner} — запустите --install заново" >&2
  exit 2
fi
node "${legacyScanner}" --staged
# <<< slop-gate <<<
`)
  out = run(legacy, ["--uninstall"])
  assert.equal(out.status, 0, out.stderr)
  assert.equal(existsSync(join(legacy, ".git/hooks/pre-commit")), false)

  const open = repo("open")
  out = run(open, ["--install", "--allow-local-paths", "--strict", "--hook-failure", "open"])
  assert.equal(out.status, 0, out.stderr)
  hook = read(join(open, ".git/hooks/pre-commit"))
  assert.match(hook, /--staged --strict 2>&1\)/)
  assert.match(hook, /hook-failure=open/)
  out = run(open, ["--doctor"])
  assert.equal(out.status, 0, `${out.stdout}
${out.stderr}`)
  assert.match(out.stdout, /pre-commit: scanner path exists/)
  out = run(open, ["--install", "--allow-local-paths"])
  assert.equal(out.status, 0, out.stderr)
  assert.equal(read(join(open, ".git/hooks/pre-commit")), golden("golden-pre-commit.sh"))

  const cross = repo("cross")
  const nodeCli = join(root, "skill/scripts/scan.mjs")
  const nodeInstall = spawnSync(process.execPath, [nodeCli, "--install", "--allow-local-paths"], { cwd: cross, env, encoding: "utf8", timeout: 30000 })
  assert.equal(nodeInstall.status, 0, nodeInstall.stderr)
  assert.match(read(join(cross, ".git/hooks/pre-commit")), /node ".*scan\.mjs" --staged/)
  out = run(cross, ["--uninstall"])
  assert.equal(out.status, 0, out.stderr)
  assert.equal(existsSync(join(cross, ".git/hooks/pre-commit")), false)
  assert.equal(existsSync(join(cross, ".git/hooks/commit-msg")), false)

  const malformed = repo("malformed")
  const malformedText = '{"hooks":{"PreToolUse":[],"\u0050reToolUse":[]}}' + String.fromCharCode(10)
  write(join(malformed, ".claude/settings.json"), malformedText)
  out = run(malformed, ["--install-hooks", "--epistemic"])
  assert.equal(out.status, 0, out.stderr)
  assert.equal(read(join(malformed, ".claude/settings.json")), malformedText)
  assert.equal(existsSync(join(malformed, ".opencode/plugin/stop-ai-slop.ts")), true)

  const agents = repo("agents")
  write(join(agents, ".claude/settings.json"), '{"hooks":{"PreToolUse":[{"matcher":"foreign","hooks":[{"type":"command","command":"foreign-tool"}]}]},"other":true}\n')
  out = run(agents, ["--install-hooks"])
  assert.equal(out.status, 0, out.stderr)
  assert.equal(existsSync(join(agents, ".opencode/plugin/stop-ai-slop.ts")), true)
  let claudeText = read(join(agents, ".claude/settings.json"))
  assert.equal(claudeText, '{"hooks":{"PreToolUse":[{"matcher":"foreign","hooks":[{"type":"command","command":"foreign-tool"}]}]},"other":true}\n')
  out = run(agents, ["--install-hooks", "--epistemic"])
  assert.equal(out.status, 0, out.stderr)
  const claude = JSON.parse(read(join(agents, ".claude/settings.json")))
  assert.equal(claude.other, true)
  assert.equal(claude.hooks.PreToolUse[0].hooks[0].command, "foreign-tool")
  const preEntry = claude.hooks.PreToolUse.at(-1).hooks[0]
  const stopEntry = claude.hooks.Stop.at(-1).hooks[0]
  assert.equal(preEntry.type, "command")
  assert.equal(preEntry.onFailure, "block")
  assert.match(preEntry.command, /--pre-tool-native$/)
  assert.match(stopEntry.command, /--stop-check-native$/)
  assert.equal(stopEntry.onFailure, "block")
  const pluginCopy = join(dir, "generated-plugin.mjs")
  write(pluginCopy, read(join(agents, ".opencode/plugin/stop-ai-slop.ts")))
  const pluginModule = await import(pathToFileURL(pluginCopy).href)
  const pluginHooks = await pluginModule.CommentGate()
  await assert.rejects(
    pluginHooks["tool.execute.before"]({ tool: "Write" }, { args: { file_path: "x.js", content: "// one narrative\n// two narrative\nconst x = 1\n" } }),
    /multi-line-comment/
  )
  const agentBytes = [read(join(agents, ".claude/settings.json")), read(join(agents, ".opencode/plugin/stop-ai-slop.ts"))]
  out = run(agents, ["--install-hooks", "--epistemic"])
  assert.equal(out.status, 0, out.stderr)
  assert.deepEqual([read(join(agents, ".claude/settings.json")), read(join(agents, ".opencode/plugin/stop-ai-slop.ts"))], agentBytes)
  out = run(agents, ["--doctor"])
  assert.equal(out.status, 0, `${out.stdout}\n${out.stderr}`)
  assert.match(out.stdout, /claude: 2 stop-ai-slop hook commands resolve/)
  assert.match(out.stdout, /opencode: project plugin/)
  write(join(agents, ".claude/settings.json"), '{"hooks":{},"hooks":{}}\n')
  out = run(agents, ["--doctor"])
  assert.equal(out.status, 1)
  assert.match(out.stdout, /claude: invalid JSON/)
  write(join(agents, ".claude/settings.json"), agentBytes[0])
  out = run(agents, ["--uninstall-hooks"])
  assert.equal(out.status, 0, out.stderr)
  assert.equal(existsSync(join(agents, ".opencode/plugin/stop-ai-slop.ts")), false)
  assert.equal(existsSync(join(agents, ".claude/settings.json")), true)
  out = run(agents, ["--uninstall-hooks", "--epistemic"])
  assert.equal(out.status, 0, out.stderr)
  const remaining = JSON.parse(read(join(agents, ".claude/settings.json")))
  assert.equal(remaining.other, true)
  assert.equal(remaining.hooks.PreToolUse.length, 1)
  assert.equal(remaining.hooks.PreToolUse[0].hooks[0].command, "foreign-tool")
  assert.equal(remaining.hooks.Stop, undefined)

  for (const flag of ["--install-rules", "--uninstall-rules"]) {
    out = run(agents, [flag])
    assert.equal(out.status, 2)
    assert.match(out.stderr, /not implemented in the native installer/)
  }
  console.log("native install: golden git hooks, end-to-end commit gate, ownership-aware uninstall, package scripts, Claude/OpenCode scope and doctor passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
