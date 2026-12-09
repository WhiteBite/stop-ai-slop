import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export default async function ({ check, runCli }) {
  const work = mkdtempSync(join(tmpdir(), "slop-gate-warnings-"))
  try {
    const nulDir = join(work, "nulfiles")
    mkdirSync(nulDir, { recursive: true })
    writeFileSync(join(nulDir, "clean.ts"), "const x = 1\n")
    writeFileSync(join(nulDir, "binary.ts"), Buffer.concat([Buffer.from("const x = 1\n"), Buffer.from([0]), Buffer.from("rest\n")]))

    const json = runCli(["scan", ".", "--format", "json"], nulDir)
    let warnings = []
    try {
      warnings = JSON.parse(json.out).warnings ?? []
    } catch {
      warnings = []
    }
    check(
      "warnings-channel: NUL-файл попадает в rdjson warnings [file-nul-skipped]",
      warnings.some((w) => w.code === "file-nul-skipped"),
      `exit ${json.status}: ${json.out.slice(0, 300)}`,
    )

    const cleanJson = runCli(["scan", "clean.ts", "--format", "json"], nulDir)
    let cleanParsed = {}
    try {
      cleanParsed = JSON.parse(cleanJson.out)
    } catch {
      cleanParsed = {}
    }
    check(
      "warnings-channel: чистый скан не тащит пустой ключ warnings в rdjson",
      cleanJson.status === 0 && !("warnings" in cleanParsed),
      `exit ${cleanJson.status}: ${cleanJson.out.slice(0, 200)}`,
    )

    const sarif = runCli(["scan", ".", "--format", "sarif"], nulDir)
    let notifications = []
    try {
      notifications = JSON.parse(sarif.out).runs?.[0]?.invocations?.[0]?.toolExecutionNotifications ?? []
    } catch {
      notifications = []
    }
    check(
      "warnings-channel: SARIF invocations.toolExecutionNotifications несёт scan-degradation",
      notifications.some((n) => n.properties?.code === "file-nul-skipped" && n.level === "warning"),
      `exit ${sarif.status}: ${sarif.out.slice(0, 300)}`,
    )

    const agent = runCli(["scan", ".", "--format", "agent"], nulDir, { ...process.env, STOP_AI_SLOP_LANG: "en" })
    check(
      "warnings-channel: agent-формат открывается видимым WARN-блоком",
      agent.out.includes("file-nul-skipped") && agent.out.split("\n")[0].startsWith("SCAN WARNINGS"),
      `exit ${agent.status}: ${agent.out.slice(0, 300)}`,
    )

    const text = runCli(["scan", "."], nulDir, { ...process.env, STOP_AI_SLOP_LANG: "en" })
    check(
      "warnings-channel: text-формат показывает блок предупреждений в stdout",
      text.out.includes("SCAN WARNINGS") && text.out.includes("[file-nul-skipped]"),
      `exit ${text.status}: ${text.out.slice(0, 300)}`,
    )

    const legacyDir = join(work, "legacy")
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(join(legacyDir, "a.ts"), "const x = 1\n")
    writeFileSync(join(legacyDir, ".stop-ai-slop.yaml"), "configVersion: 2\nbogusKey: true\n")
    const legacy = runCli(["scan", ".", "--format", "json"], legacyDir)
    let legacyWarnings = []
    try {
      legacyWarnings = JSON.parse(legacy.out).warnings ?? []
    } catch {
      legacyWarnings = []
    }
    check(
      "warnings-channel: неизвестный ключ legacy-конфига — config-key-unknown в rdjson, скан не падает",
      legacy.status === 0 && legacyWarnings.some((w) => w.code === "config-key-unknown"),
      `exit ${legacy.status}: ${legacy.out.slice(0, 300)}`,
    )
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
