import { execFileSync } from "node:child_process"
import { accessSync, constants, existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { T } from "../runtime/i18n.mjs"
import { loadConfig } from "../runtime/config.mjs"
import { loadBaseline } from "../baseline.mjs"
import { sanitizeQuotedSnippet } from "../runtime/report.mjs"
import { agentHookPath, agentHookSurfaces, hooksDirFor, SLOP_GATE_ID } from "./install.mjs"
import { isDeslopPleaseAvailable } from "../arch/checks.mjs"
import { checkInstall, extractCliPath } from "../../vendor/harness-kit/src/index.mjs"

const HOOK_INVOCATION_RE = /node\s+"([^"]+)"\s+--staged/

export function cmdDoctor() {
  let failed = false
  const ok = (text) => console.log(`✓ ${text}`)
  const bad = (text) => {
    failed = true
    console.log(`✗ ${text}`)
  }
  const info = (text) => console.log(`! ${text}`)

  const nodeMajor = Number(process.versions.node.split(".")[0])
  if (nodeMajor >= 18) ok(T("doctorNodeOk", process.versions.node))
  else bad(T("doctorNodeOld", process.versions.node))

  let gitVersion = null
  try {
    gitVersion = execFileSync("git", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
      .trim()
      .replace(/^git version /, "")
  } catch {
    gitVersion = null
  }
  if (gitVersion === null) bad(T("doctorGitMissing"))
  else ok(T("doctorGitOk", gitVersion))

  let toplevel = null
  try {
    toplevel = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim()
  } catch {
    toplevel = null
  }
  if (toplevel === null) info(T("doctorRepoNone"))
  else ok(T("doctorRepoOk", toplevel))
  const root = toplevel ?? process.cwd()

  if (toplevel !== null) {
    const hooksDir = hooksDirFor(root)
    if (hooksDir === null) {
      info(T("doctorHookAbsent"))
    } else {
      let scannerPath = null
      const surface = {
        id: "git",
        kind: "marker-block",
        path: join(hooksDir, "pre-commit"),
        variant: "shell-block",
        markerId: SLOP_GATE_ID,
        extract: (text) => {
          scannerPath = extractCliPath(text, HOOK_INVOCATION_RE)
          return scannerPath
        },
      }
      const [finding] = checkInstall(root, { surfaces: [surface] })
      if (finding.status === "missing") info(T("doctorHookAbsent"))
      else if (finding.status === "ok") ok(T("doctorHookOk", scannerPath))
      else if (finding.status === "stale" && finding.detail === null) bad(T("doctorHookUnparsed", surface.path))
      else if (finding.status === "broken") bad(T("doctorHookUnparsed", surface.path))
      else bad(T("doctorHookBroken", finding.detail))
    }
  }

  let nativeLauncherPresent = false
  for (const surface of agentHookSurfaces()) {
    if (!existsSync(join(root, surface.path))) continue
    let finding
    try {
      ;[finding] = checkInstall(root, { surfaces: [{
        ...surface,
        kind: "hook-config",
        identify: (command) => agentHookPath(command, surface.modes) !== null,
        extract: (command) => {
          const path = agentHookPath(command, surface.modes)
          // Native launcher and its Node fallback must both exist.
          if (path?.endsWith("/pre-tool-native.sh")) {
            nativeLauncherPresent = true
            if (existsSync(path)) return path.replace(/pre-tool-native\.sh$/, "scan.mjs")
          }
          return path
        },
      }] })
    } catch (error) {
      bad(T("doctorAgentUnreadable", surface.id, surface.path, error instanceof Error ? error.message : String(error)))
      continue
    }
    if (finding.status === "ok") ok(T("doctorAgentOk", surface.id, surface.path))
    else if (finding.status === "missing") info(T("doctorAgentAbsent", surface.id, surface.path))
    else if (finding.status === "stale") bad(T("doctorAgentStale", surface.id, surface.path, finding.detail ?? "?"))
    else bad(T("doctorAgentBroken", surface.id, surface.path))
  }

  if (nativeLauncherPresent) {
    const binary = process.env.STOP_AI_SLOP_NATIVE_BIN
    if (process.platform === "win32") info(T("doctorNativeWindows"))
    else if (!binary) info(T("doctorNativeUnset"))
    else {
      const display = sanitizeQuotedSnippet(binary, 120)
      try {
        if (!statSync(binary).isFile()) throw new Error("not a file")
        accessSync(binary, constants.X_OK)
        info(T("doctorNativeFound", display))
      } catch {
        info(T("doctorNativeMissing", display))
      }
    }
  }

  const pkgPath = join(root, "package.json")
  if (existsSync(pkgPath)) {
    let scripts = null
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"))
      if (typeof pkg === "object" && pkg !== null && !Array.isArray(pkg) && typeof pkg.scripts === "object" && pkg.scripts !== null) {
        scripts = pkg.scripts
      }
    } catch {
      scripts = null
    }
    if (scripts !== null && typeof scripts["stop-ai-slop"] === "string" && typeof scripts["stop-ai-slop:all"] === "string") ok(T("doctorPkgOk"))
    else bad(T("doctorPkgMissing"))
  }

  if (existsSync(join(root, ".stop-ai-slop.yaml"))) {
    try {
      loadConfig(root)
      ok(T("doctorConfigOk"))
    } catch (error) {
      bad(T("doctorConfigBad", error instanceof Error ? error.message : String(error)))
    }
  }

  if (existsSync(join(root, "stop-ai-slop.baseline.txt"))) {
    const baseline = loadBaseline(root)
    info(T("doctorBaseline", baseline.fp.size > 0 ? baseline.fp.size : baseline.legacy.size))
  }

  const pluginsDir = join(homedir(), ".config", "opencode", "plugins")
  if (existsSync(pluginsDir)) {
    const stub = readdirSync(pluginsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".ts"))
      .find((e) => readFileSync(join(pluginsDir, e.name), "utf8").includes("comment-gate.ts"))
    if (stub === undefined) info(T("doctorPluginNone"))
    else info(T("doctorPluginFound", stub.name))
  }

  if (isDeslopPleaseAvailable()) info(T("doctorDeslopOk"))
  else info(T("doctorDeslopNone"))

  return failed ? 1 : 0
}
