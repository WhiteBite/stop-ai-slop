import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const binDir = dirname(process.execPath)
const npm = [process.env.npm_execpath, join(binDir, "../lib/node_modules/npm/bin/npm-cli.js"), join(binDir, "node_modules/npm/bin/npm-cli.js")].find((p) => p && existsSync(p))
if (!npm) throw new Error("npm CLI not found alongside Node; set npm_execpath")
const workspace = resolve(".")
const dir = mkdtempSync(join(tmpdir(), "slop-npm-install-"))
const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" } })
  if (r.error || r.status !== 0) throw new Error(`${cmd}: ${r.stderr || r.stdout || r.error}`)
  return r.stdout
}
try {
  const packed = JSON.parse(run(process.execPath, [npm, "pack", "--json", "--ignore-scripts", "--pack-destination", dir], workspace))
  const tarball = join(dir, packed[0].filename)
  const project = join(dir, "project")
  mkdirSync(project)
  run(process.execPath, [npm, "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock", "--prefix", project, tarball], project)
  const pkg = join(project, "node_modules/stop-ai-slop")
  const meta = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"))
  const scanner = join(pkg, meta.bin["stop-ai-slop"])
  const kit = join(pkg, "skill/scripts/vendor/harness-kit")
  const verify = await import(pathToFileURL(join(pkg, "skill/scripts/selftest/checks/vendor-kit.mjs")).href)
  const problems = verify.verifyVendor(kit)
  if (problems.length) throw new Error(`installed kit is invalid: ${problems.join("; ")}`)
  if (JSON.parse(readFileSync(join(kit, "harness-kit.lock"), "utf8")).kitVersion !== "2.0.0") throw new Error("unexpected packaged kit version")
  const version = run(process.execPath, [scanner, "--version"], project).trim()
  if (version !== meta.version) throw new Error(`installed version ${version} != ${meta.version}`)
  mkdirSync(join(project, ".codex"))
  const configPath = join(project, ".codex/hooks.json")
  const foreign = "other-tool --pre-tool"
  writeFileSync(configPath, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command: foreign }] }] } }))
  run(process.execPath, [scanner, "--install-hooks"], project)
  const entries = JSON.parse(readFileSync(configPath, "utf8")).hooks.PreToolUse.flatMap((entry) => entry.hooks.map((hook) => hook.command))
  if (!entries.includes(foreign) || !entries.some((cmd) => cmd.includes(scanner.replaceAll("\\", "/")) && cmd.endsWith("--pre-tool"))) throw new Error(`packaged install mismatch: ${JSON.stringify(entries)}`)
  if (process.platform !== "win32") {
    const launcher = join(pkg, "skill/scripts/pre-tool-native.sh")
    if (!existsSync(launcher)) throw new Error("native launcher missing from npm package")
    const config = JSON.parse(readFileSync(configPath, "utf8"))
    config.hooks.PreToolUse = config.hooks.PreToolUse.filter((entry) => !entry.hooks.some((hook) => hook.command === `node "${scanner.replaceAll("\\", "/")}" --pre-tool`))
    writeFileSync(configPath, JSON.stringify(config))
    const nativeInstall = spawnSync(process.execPath, [scanner, "--install-hooks"], { cwd: project, encoding: "utf8", env: { ...process.env, STOP_AI_SLOP_EXPERIMENTAL_NATIVE: "1" } })
    if (nativeInstall.status !== 0) throw new Error(`native opt-in install: ${nativeInstall.stderr}`)
    const commands = JSON.parse(readFileSync(configPath, "utf8")).hooks.PreToolUse.flatMap((entry) => entry.hooks.map((hook) => hook.command))
    const nativeCommand = commands.find((cmd) => cmd.includes("pre-tool-native.sh"))
    if (!nativeCommand || !commands.includes(foreign)) throw new Error("native opt-in lost foreign hook or launcher")
    const payload = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "a.ts", content: "// first\n// second" } })
    const hook = spawnSync("sh", ["-c", nativeCommand], { cwd: project, input: payload, encoding: "utf8", env: { ...process.env, STOP_AI_SLOP_NATIVE_BIN: "", STOP_AI_SLOP_NO_BREAKER: "1" } })
    if (hook.status !== 2 || !hook.stderr.includes("multi-line-comment")) throw new Error(`packaged launcher fallback failed: ${hook.status} ${hook.stderr}`)
    const epistemicInstall = spawnSync(process.execPath, [scanner, "--install-hooks", "--epistemic"], { cwd: project, encoding: "utf8", env: { ...process.env, STOP_AI_SLOP_EXPERIMENTAL_NATIVE: "1" } })
    if (epistemicInstall.status !== 0) throw new Error(`prompt launcher install: ${epistemicInstall.stderr}`)
    const claude = JSON.parse(readFileSync(join(project, ".claude/settings.json"), "utf8"))
    const promptCmd = claude.hooks.UserPromptSubmit.flatMap((entry) => entry.hooks).map((hook) => hook.command).find((cmd) => cmd.includes("pre-tool-native.sh"))
    if (!promptCmd?.endsWith("--prompt-guard")) throw new Error("prompt launcher missing from packaged install")
    const prompt = spawnSync("sh", ["-c", promptCmd], { cwd: project, input: JSON.stringify({ prompt: "Isn't that right?" }), encoding: "utf8", env: { ...process.env, STOP_AI_SLOP_NATIVE_BIN: "" } })
    if (prompt.status !== 0 || !JSON.parse(prompt.stdout).hookSpecificOutput?.additionalContext?.includes("EPISTEMIC GUARD")) throw new Error(`prompt fallback failed: ${prompt.status} ${prompt.stderr}`)
  }
  console.log("npm package: offline install, vendor integrity, hook coexistence and native launcher fallback passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
