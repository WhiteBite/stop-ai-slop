import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const git = (cwd, args) =>
  execFileSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    stdio: "pipe",
  })

export default async function ({ check, runCli }) {
  const dir = mkdtempSync(join(tmpdir(), "slop-gate-eco-"))
  try {
    git(dir, ["init", "-q", "-b", "main"])
    writeFileSync(join(dir, "package.json"), '{"name":"t","version":"0.0.0"}\n')
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "init"])

    writeFileSync(join(dir, "AGENTS.md"), "x".repeat(9000) + "\n")
    const ctx = runCli(["--ecosystem"], dir)
    check(
      "ecosystem: AGENTS.md сверх warn-бюджета → info-находка [context], exit 0",
      ctx.status === 0 && ctx.out.includes("[context]") && ctx.out.includes("ecosystem audit"),
      `exit ${ctx.status}: ${ctx.out.slice(0, 300)}`,
    )

    const installed = runCli(["--install-hooks"], dir)
    const healthy = runCli(["--ecosystem"], dir)
    check(
      "ecosystem: после --install-hooks хуки всех адаптеров чистые, exit 0",
      installed.status === 0 && healthy.status === 0 && !healthy.out.includes("[hooks]"),
      `install exit ${installed.status}; ecosystem exit ${healthy.status}: ${healthy.out.slice(0, 300)}`,
    )

    const hookPath = join(dir, ".codex", "hooks.json")
    const hookDoc = JSON.parse(readFileSync(hookPath, "utf8"))
    const group = hookDoc.hooks.PreToolUse[0]
    group.hooks.push({ type: "command", command: "echo foreign-hook" })
    group.hooks[0].command = 'node "C:/fake/stop-ai-slop/scripts/scan.mjs" --pre-tool'
    writeFileSync(hookPath, JSON.stringify(hookDoc, null, 2) + "\n")
    const broken = runCli(["--ecosystem"], dir)
    check(
      "ecosystem: битый путь сканера → ✗ [hooks] exit 1; чужой хук → info [hooks]",
      broken.status === 1 && broken.out.includes("[hooks]") && broken.out.includes("сканер не найден") && broken.out.includes("чужих hook-команд"),
      `exit ${broken.status}: ${broken.out.slice(0, 400)}`,
    )

    const fakeBin = "D:/fake/stop-ai-slop/scripts/scan.mjs"
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { "stop-ai-slop": { command: "node", args: [fakeBin, "--mcp"] } } }) + "\n")
    mkdirSync(join(dir, ".cursor"), { recursive: true })
    writeFileSync(join(dir, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { "stop-ai-slop": { command: "node", args: [fakeBin, "--mcp"] } } }) + "\n")
    const mcp = runCli(["--ecosystem"], dir)
    check(
      "ecosystem: MCP stop-ai-slop в двух файлах с битым бинарём → ✗ + warning о дубликате, exit 1",
      mcp.status === 1 &&
        mcp.out.includes("файл не найден") &&
        mcp.out.includes("зарегистрирован в нескольких файлах"),
      `exit ${mcp.status}: ${mcp.out.slice(0, 400)}`,
    )

    const json = runCli(["--ecosystem", "--format", "json"], dir)
    let parsed = null
    try {
      parsed = JSON.parse(json.out)
    } catch {
      parsed = null
    }
    check(
      "ecosystem: --format json отдаёт валидный отчёт с counts и ok=false",
      json.status === 1 && parsed !== null && parsed.ok === false && parsed.counts.error > 0 && Array.isArray(parsed.findings),
      `exit ${json.status}: ${json.out.slice(0, 300)}`,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
