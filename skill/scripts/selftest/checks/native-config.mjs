import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export default function run({ check, skip, selfRoot }) {
  const native = [join(selfRoot, "target/debug/stop-ai-slop"), join(selfRoot, "target/debug/stop-ai-slop.exe")].find(existsSync)
  if (native === undefined) {
    skip("native-config: strict suppression model", "target/debug/stop-ai-slop is not built")
    return
  }
  const dir = mkdtempSync(join(tmpdir(), "slop-native-config-"))
  try {
    const source = [
      "// stop-ai-slop-ignore-next-line vend/step-numbered",
      "// Step 1: explain migration",
      "const x = 1",
      "",
    ].join("\n")
    writeFileSync(join(dir, "a.ts"), source)
    writeFileSync(join(dir, ".stop-ai-slop.yaml"), "suppressionModel: strict\n")
    const env = { ...process.env, STOP_AI_SLOP_LANG: "en" }
    const strict = spawnSync(native, ["scan", "."], { cwd: dir, env, encoding: "utf8", timeout: 30000 })
    check(
      "native-config: strict suppression rejects missing reasons",
      strict.status === 1 && strict.stdout.includes("vend/self-suppression") && strict.stdout.includes("vend/step-numbered"),
      `exit ${strict.status}: ${strict.stdout} ${strict.stderr}`,
    )
    writeFileSync(join(dir, ".stop-ai-slop.yaml"), "suppressionModel: legacy\n")
    const legacy = spawnSync(native, ["scan", "."], { cwd: dir, env, encoding: "utf8", timeout: 30000 })
    check(
      "native-config: legacy suppression keeps reasonless scoped directives",
      legacy.status === 1 && !legacy.stdout.includes("vend/self-suppression") && !legacy.stdout.includes("vend/step-numbered"),
      `exit ${legacy.status}: ${legacy.stdout} ${legacy.stderr}`,
    )
    writeFileSync(join(dir, ".stop-ai-slop.yaml"), "unknownOption: true\n")
    const unknown = spawnSync(native, ["scan", "."], { cwd: dir, env, encoding: "utf8", timeout: 30000 })
    check(
      "native-config: modern unknown keys fail closed",
      unknown.status === 2 && unknown.stderr.includes('unknown config key "unknownOption"') && unknown.stderr.includes("SLOP-E-CONFIG-KEY-UNKNOWN"),
      `exit ${unknown.status}: ${unknown.stdout} ${unknown.stderr}`,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
