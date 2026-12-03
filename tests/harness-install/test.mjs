import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

const cli = resolve("skill/scripts/scan.mjs")
const dir = mkdtempSync(join(tmpdir(), "slop-harness-compat-"))
const put = (rel, data) => { const file = join(dir, rel); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data, null, 2)) }
const get = (rel) => JSON.parse(readFileSync(join(dir, rel), "utf8"))
const run = (args) => { const r = spawnSync(process.execPath, [cli, "--lang", "en", ...args], { cwd: dir, encoding: "utf8" }); if (r.error) throw r.error; return r }
const assert = (ok, detail) => { if (!ok) throw new Error(detail) }
const group = (command) => ({ matcher: "Write|Edit|MultiEdit|write_file|replace|apply_patch", hooks: [{ type: "command", command }] })
const foreign = [
  'node "/another/tool.mjs" --pre-tool',
  'node "/another/scan.mjs" --pre-tool',
  'node "/old/path/scan.mjs" --pre-tool',
  'node "/another/tool.mjs" --stop-check',
  'npx another-tool --pre-tool',
  'echo before && node "/another/tool.mjs" --pre-tool',
  `node "${cli.replaceAll("\\", "/")}" --pre-tool --custom`,
]
const legacy = 'node "/old/stop-ai-slop/skill/scripts/scan.mjs" --pre-tool'
try {
  const mixed = { matcher: "Write|Edit|MultiEdit|write_file|replace|apply_patch", hooks: [{ type: "command", command: legacy }, { type: "command", command: "shared-tool --pre-tool" }] }
  put(".codex/hooks.json", { hooks: { PreToolUse: [...foreign.map(group), group(legacy), mixed] }, other: { keep: true } })
  put(".devin/hooks.v1.json", { PreToolUse: [group(foreign[0]), { hooks: [{ type: "command", command: legacy }] }] })
  put(".claude/settings.json", { hooks: { Stop: [group(foreign[3])] } })
  const first = run(["--install-hooks", "--epistemic"])
  assert(first.status === 0, `install failed: ${first.stderr}`)
  const codex = get(".codex/hooks.json")
  const commands = codex.hooks.PreToolUse.flatMap((e) => e.hooks.map((h) => h.command))
  assert([...foreign, "shared-tool --pre-tool"].every((cmd) => commands.includes(cmd)), `foreign Codex hooks lost: ${JSON.stringify(commands)}`)
  assert(!commands.includes(legacy) && commands.filter((cmd) => cmd === `node "${cli.replaceAll("\\", "/")}" --pre-tool`).length === 1, `legacy not refreshed: ${JSON.stringify(commands)}`)
  assert(codex.other.keep === true, "foreign top-level data lost")
  const devinCommands = get(".devin/hooks.v1.json").PreToolUse.flatMap((e) => e.hooks.map((h) => h.command))
  assert(devinCommands.includes(foreign[0]) && !devinCommands.includes(legacy), `foreign Devin hook lost: ${JSON.stringify(devinCommands)}`)
  const claudeCommands = get(".claude/settings.json").hooks.Stop.flatMap((e) => e.hooks.map((h) => h.command))
  assert(claudeCommands.includes(foreign[3]) && claudeCommands.length === 2, `foreign Claude hook lost: ${JSON.stringify(claudeCommands)}`)
  const files = [".codex/hooks.json", ".devin/hooks.v1.json", ".claude/settings.json", ".github/hooks/stop-ai-slop.json"]
  const snapshot = files.map((p) => readFileSync(join(dir, p), "utf8"))
  const second = run(["--install-hooks", "--epistemic"])
  assert(second.status === 0 && files.every((p, i) => readFileSync(join(dir, p), "utf8") === snapshot[i]), "repeat install is not idempotent")
  const healthy = run(["--doctor"])
  assert(healthy.status === 0 && ["codex", "devin", "copilot", "claude"].every((id) => healthy.stdout.includes(`✓ ${id}:`)), `doctor failed: ${healthy.stdout} ${healthy.stderr}`)
  assert(files.every((p, i) => readFileSync(join(dir, p), "utf8") === snapshot[i]), "doctor changed a hook file")
  for (const [index, id] of [[0, "codex"], [1, "devin"], [2, "claude"], [3, "copilot"]]) {
    const config = JSON.parse(snapshot[index])
    const entries = index === 0 ? config.hooks.PreToolUse : index === 1 ? config.PreToolUse : index === 2 ? config.hooks.Stop : config.hooks.preToolUse
    const staleEntry = index === 3 ? { ...entries[0], command: legacy } : group(legacy.replace("--pre-tool", index === 2 ? "--stop-check" : "--pre-tool"))
    entries.push(staleEntry)
    put(files[index], config)
    const before = files.map((p) => readFileSync(join(dir, p), "utf8"))
    const result = run(["--doctor"])
    assert(result.status === 1 && result.stdout.includes(`✗ ${id}:`) && result.stdout.includes("/old/stop-ai-slop/"), `doctor missed stale ${id} alongside healthy: ${result.stdout}`)
    assert(files.every((p, i) => readFileSync(join(dir, p), "utf8") === before[i]), `doctor changed ${id} config`)
    put(files[index], "{ broken JSON")
    const broken = run(["--doctor"])
    assert(broken.status === 1 && broken.stdout.includes(`✗ ${id}:`), `doctor missed invalid ${id}: ${broken.stdout}`)
    assert(readFileSync(join(dir, files[index]), "utf8") === "{ broken JSON", `doctor rewrote invalid ${id}`)
    put(files[index], snapshot[index])
  }
  const copilot = get(files[3])
  copilot.hooks.preToolUse[0].command = legacy
  put(files[3], copilot)
  const stale = run(["--doctor"])
  assert(stale.status === 1 && stale.stdout.includes("✗ copilot:") && stale.stdout.includes("/old/stop-ai-slop/"), `stale path not found: ${stale.stdout}`)
  put(files[3], "{ broken JSON")
  const broken = run(["--doctor"])
  assert(broken.status === 1 && broken.stdout.includes("✗ copilot:") && broken.stdout.includes("invalid JSON"), `invalid config not found: ${broken.stdout}`)
  put(files[3], { version: 1, hooks: { preToolUse: [{ command: foreign[0] }] } })
  const unrelated = run(["--doctor"])
  assert(unrelated.status === 0 && unrelated.stdout.includes("! copilot: no recognized"), `foreign config misclassified: ${unrelated.stdout}`)
  console.log("harness install: foreign hooks, legacy refresh, idempotence and read-only doctor across four surfaces passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
