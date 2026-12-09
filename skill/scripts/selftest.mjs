import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { runCorePart1 } from "./selftest/core-part1.mjs"
import { runCorePart2 } from "./selftest/core-part2.mjs"
import { runCorePart3 } from "./selftest/core-part3.mjs"

export async function cmdSelfTest() {
  const selfPath = resolve(dirname(fileURLToPath(import.meta.url)), "scan.mjs")
  const selfRoot = resolve(dirname(selfPath), "../..")
  if (!existsSync(join(selfRoot, "tests"))) {
    console.error("slop-gate: --self-test requires the source checkout; tests/ fixtures are not included in the npm package")
    return 2
  }
  const dir = mkdtempSync(join(tmpdir(), "slop-gate-"))
  let failures = 0
  let skips = 0
  const checkNames = []
  const skipNames = []
  const check = (name, ok, detail) => {
    if (ok === true && typeof detail === "string" && detail.startsWith("skip:")) {
      console.log(`SKIP ${name} — ${detail.slice(5).trim()}`)
      skipNames.push(name)
      skips++
      return
    }
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : " — " + JSON.stringify(detail)}`)
    checkNames.push(name)
    if (!ok) failures++
  }
  const skip = (name, reason) => check(name, true, `skip: ${reason}`)
  const runCli = (args, cwd, env) => {
    const mergedEnv = { ...(env ?? process.env) }
    if (mergedEnv.STOP_AI_SLOP_LANG === undefined) mergedEnv.STOP_AI_SLOP_LANG = "ru"
    const needsLocalFallback = (args.includes("--install") || args.includes("--install-hooks")) && !args.includes("--allow-local-paths")
    const cliArgs = needsLocalFallback ? [...args, "--allow-local-paths"] : args
    try {
      return {
        status: 0,
        out: execFileSync(process.execPath, [selfPath, ...cliArgs], { cwd, encoding: "utf8", stdio: "pipe", env: mergedEnv }),
      }
    } catch (error) {
      return { status: error.status ?? 1, out: `${error.stdout ?? ""}${error.stderr ?? ""}` }
    }
  }
  try {
    const { narrative, byRel } = await runCorePart1({ check, runCli, selfPath, dir })
    await runCorePart2({ check, skip, runCli, selfPath, dir, narrative, byRel })
    await runCorePart3({ check, skip, runCli, selfPath, dir, narrative, byRel })
    const checksDir = join(dirname(selfPath), "selftest", "checks")
    if (existsSync(checksDir)) {
      for (const entry of readdirSync(checksDir).sort()) {
        if (!entry.endsWith(".mjs")) continue
        const mod = await import(pathToFileURL(join(checksDir, entry)).href)
        await mod.default({ check, runCli, selfPath, selfRoot, dir, skip })
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  const jsonPath = process.env.STOP_AI_SLOP_SELFTEST_JSON
  if (jsonPath !== undefined && jsonPath !== "") {
    writeFileSync(jsonPath, JSON.stringify({ total: checkNames.length, failures, skips, names: checkNames, skipNames }) + "\n")
  }
  console.log(`self-test: ${checkNames.length - failures} PASS, ${skips} SKIP, ${failures} FAIL`)
  return failures === 0 ? 0 : 1
}
