import { execFileSync } from "node:child_process"
import { accessSync, constants, existsSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { T } from "../runtime/i18n.mjs"
import { GIT_OPTIONS, isNotARepoError } from "../runtime/git.mjs"
import { parseConfigText } from "../runtime/config.mjs"
import { parseBaselineText } from "../baseline.mjs"
import { sanitizeQuotedSnippet } from "../runtime/report.mjs"
import { agentHookPath, agentHookSurfaces, hooksDirFor, SLOP_GATE_ID } from "./install.mjs"
import { isDeslopPleaseAvailable } from "../arch/checks.mjs"
import { extractCliPath } from "../../vendor/harness-kit/src/index.mjs"
import { doctorGitHook, doctorHookConfig, doctorPackage, readDoctorText } from "./doctor-files.mjs"
import { findDoctorPlugin } from "./doctor-plugins.mjs"

const GIT_HOOK_CHECKS = [
  { label: "pre-commit", invocation: /node\s+"([^"]+)"\s+--staged/, suffix: "\s+--staged" },
  { label: "commit-msg", invocation: /node\s+"([^"]+)"\s+--prose\s+--commit-msg\s+--input/, suffix: "\s+--prose\s+--commit-msg\s+--input" },
]

function extractGitHookScanner(text, invocation, suffix) {
  const direct = extractCliPath(text, invocation)
  if (direct !== null) return direct
  const precommit = suffix.includes("--staged")
  const tracked = text.match(precommit ? /node\s+(\.?\/[^\s"]+scan\.mjs)\s+--staged/ : /node\s+(\.?\/[^\s"]+scan\.mjs)\s+--prose\s+--commit-msg\s+--input/)
  if (tracked !== null) return tracked[1]
  const portable = text.match(precommit ? /(npx --no-install stop-ai-slop|pnpm exec stop-ai-slop|yarn stop-ai-slop)\s+--staged/ : /(npx --no-install stop-ai-slop|pnpm exec stop-ai-slop|yarn stop-ai-slop)\s+--prose\s+--commit-msg\s+--input/)
  return portable === null ? null : "<portable>"
}

function doctorOpencodePlugin(info, bad) {
  const opencodeDir = join(homedir(), ".config", "opencode")
  let stub = null
  let pluginDirSeen = false
  for (const name of ["plugins", "plugin"]) {
    const dir = join(opencodeDir, name)
    try {
      const found = findDoctorPlugin(dir)
      if (found !== null) { stub = found; break }
      if (existsSync(dir)) pluginDirSeen = true
    } catch (error) {
      bad(T("doctorPluginBad", sanitizeQuotedSnippet(error instanceof Error ? error.message : String(error), 200)))
    }
  }
  if (stub !== null) info(T("doctorPluginFound", sanitizeQuotedSnippet(stub, 200)))
  else if (pluginDirSeen) info(T("doctorPluginNone"))
}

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
    gitVersion = execFileSync("git", ["--version"], { ...GIT_OPTIONS, encoding: "utf8", maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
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
      ...GIT_OPTIONS,
      maxBuffer: 1024 * 1024,
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim()
  } catch (error) {
    if (!isNotARepoError(error)) bad(T("doctorGitRootLookupFailed", sanitizeQuotedSnippet(error.message ?? String(error), 200)))
    toplevel = null
  }
  if (toplevel === null) info(T("doctorRepoNone"))
  else ok(T("doctorRepoOk", toplevel))
  const root = toplevel ?? process.cwd()

  if (toplevel !== null) {
    let hooksDir = null, hooksError = false
    try { hooksDir = hooksDirFor(root) } catch (error) { hooksError = true; bad(T("doctorHooksPathLookupFailed", sanitizeQuotedSnippet(error.message ?? String(error), 200))) }
    if (!hooksError && hooksDir === null) {
      info(T("doctorHooksAbsent"))
    } else if (hooksDir !== null) {
      for (const hookCheck of GIT_HOOK_CHECKS) {
        const hookPath = join(hooksDir, hookCheck.label)
        try {
          const finding = doctorGitHook(hookPath, hookCheck.label, SLOP_GATE_ID, (text) => extractGitHookScanner(text, hookCheck.invocation, hookCheck.suffix), (scanner) => scanner.startsWith("./") || scanner.startsWith("../") ? join(root, scanner) : scanner)
          if (finding.status === "missing") info(T("doctorHookAbsent", hookCheck.label))
          else if (finding.status === "ok") {
            ok(T("doctorHookOk", hookCheck.label, sanitizeQuotedSnippet(finding.detail, 200)))
            if (finding.detail !== "<portable>" && finding.detail !== null && (isAbsolute(finding.detail) || /^[A-Za-z]:[\/]/.test(finding.detail))) info(T("doctorLegacyCommand", `${hookCheck.label} hook`))
          }
          else if (finding.status === "stale" && finding.detail !== null) bad(T("doctorHookBroken", hookCheck.label, sanitizeQuotedSnippet(finding.detail, 200)))
          else bad(T("doctorHookUnparsed", hookCheck.label, sanitizeQuotedSnippet(hookPath, 200)))
        } catch {
          bad(T("doctorHookUnparsed", hookCheck.label, sanitizeQuotedSnippet(hookPath, 200)))
        }
      }
    }
  }

  let nativeLauncherPresent = false
  let surfaces = []
  try { surfaces = agentHookSurfaces() } catch (error) { bad(sanitizeQuotedSnippet(error instanceof Error ? error.message : String(error), 200)) }
  for (const surface of surfaces) {
    let finding
    try {
      finding = doctorHookConfig(join(root, surface.path), {
        ...surface,
        kind: "hook-config",
        identify: (command) => agentHookPath(command, surface.modes) !== null,
        extract: (command) => {
          const path = agentHookPath(command, surface.modes)
          // Native launcher, bounded supervisor and its Node fallback must exist.
          if (path?.endsWith("/pre-tool-native.sh")) {
            nativeLauncherPresent = true
            if (existsSync(path)) {
              const supervisor = path.replace(/pre-tool-native\.sh$/, "pre-tool-supervisor.mjs")
              return existsSync(supervisor) ? path.replace(/pre-tool-native\.sh$/, "scan.mjs") : supervisor
            }
          }
          return typeof path === "string" && (path.startsWith("./") || path.startsWith("../")) ? join(root, path) : path
        },
      })
    } catch (error) {
      bad(T("doctorAgentUnreadable", surface.id, surface.path, sanitizeQuotedSnippet(error instanceof Error ? error.message : String(error), 200)))
      continue
    }
    if (finding.status === "absent") continue
    if (finding.status === "ok") ok(T("doctorAgentOk", surface.id, surface.path))
    else if (finding.status === "missing") info(T("doctorAgentAbsent", surface.id, surface.path))
    else if (finding.status === "stale") bad(T("doctorAgentStale", surface.id, surface.path, sanitizeQuotedSnippet(finding.detail ?? "?", 200)))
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

  try {
    const pkgStatus = doctorPackage(join(root, "package.json"))
    if (pkgStatus === true) ok(T("doctorPkgOk"))
    else if (pkgStatus === false) bad(T("doctorPkgMissing"))
  } catch (error) {
    bad(T("doctorPkgUnreadable", sanitizeQuotedSnippet(error instanceof Error ? error.message : String(error), 200)))
  }

  const configPath = join(root, ".stop-ai-slop.yaml")
  try {
    const text = readDoctorText(configPath, ".stop-ai-slop.yaml")
    if (text !== null) { parseConfigText(text, configPath); ok(T("doctorConfigOk")) }
  } catch (error) {
    bad(T("doctorConfigBad", sanitizeQuotedSnippet(error instanceof Error ? error.message : String(error), 200)))
  }

  try {
    const text = readDoctorText(join(root, "stop-ai-slop.baseline.txt"), "baseline")
    if (text !== null) {
      const baseline = parseBaselineText(text)
      info(T("doctorBaseline", baseline.fp.size > 0 ? baseline.fp.size : baseline.legacy.size))
    }
  } catch (error) {
    bad(T("doctorBaselineBad", sanitizeQuotedSnippet(error instanceof Error ? error.message : String(error), 200)))
  }

  doctorOpencodePlugin(info, bad)

  try {
    if (isDeslopPleaseAvailable()) info(T("doctorDeslopOk"))
    else info(T("doctorDeslopNone"))
  } catch (error) { bad(sanitizeQuotedSnippet(error.message ?? String(error), 200)) }

  return failed ? 1 : 0
}
