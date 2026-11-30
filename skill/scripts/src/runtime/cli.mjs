import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { HELP_EN, HELP_RU } from "../../messages.mjs"
import { gitDiffRef, gitStagedDiff, gitToplevel, collectFiles, scanFiles } from "./git.mjs"
import { runDiffGate } from "../gate/diffgate.mjs"
import { applyRuleConfig, configOptions, loadConfig } from "./config.mjs"
import { genContext } from "../generated.mjs"
import { baselineKey, fingerprint, loadBaseline, maskBaselined, writeBaselineFile } from "../baseline.mjs"
import { cmdExplain, cmdPolicy, failsGate, printFindings, toolVersion } from "./report.mjs"
import { printFixSuggestions } from "../ops/fixsuggest.mjs"
import { currentLang, resolveLang, setLang, T } from "./i18n.mjs"
import { cmdInstall, cmdInstallHooks, cmdInstallRules } from "../ops/install.mjs"
import { cmdFix } from "../ops/fix.mjs"
import { cmdAudit } from "../gate/audit.mjs"
import { cmdMcp } from "../gate/mcp.mjs"
import { cmdPreTool, cmdStdinPath } from "../gate/pretool.mjs"
import { cmdBench } from "../ops/bench.mjs"
import { cmdDetBench } from "../ops/detbench.mjs"
import { cmdDoctor } from "../ops/doctor.mjs"
import { cmdArch, cmdClones, cmdDrift, cmdHarness, cmdIntegrity, cmdUnusedIgnores } from "./harness.mjs"
import { scanFilesCached } from "../ops/cache.mjs"

const VALUE_FLAGS = new Set([
  "--format",
  "--lang",
  "--diff",
  "--explain",
  "--audit",
  "--max-file-lines",
  "--max-dir-entries",
  "--arch-engine",
  "--layers",
  "--clone-min-lines",
])

export function normalizeArgv(argv) {
  const out = []
  for (const arg of argv) {
    if (arg === "-V") {
      out.push("--version")
      continue
    }
    if (arg === "-h") {
      out.push("--help")
      continue
    }
    const eq = arg.indexOf("=")
    if (eq > 2 && arg.startsWith("--")) {
      const flag = arg.slice(0, eq)
      if (VALUE_FLAGS.has(flag)) {
        out.push(flag, arg.slice(eq + 1))
        continue
      }
    }
    out.push(arg)
  }
  return out
}

function countStaleBaseline(baseline, findings) {
  if (baseline.fp.size > 0) {
    const live = new Set(findings.map(fingerprint))
    let stale = 0
    for (const fp of baseline.fp) if (!live.has(fp)) stale++
    return stale
  }
  if (baseline.legacy.size > 0) {
    const live = new Set(findings.map(baselineKey))
    let stale = 0
    for (const k of baseline.legacy) if (!live.has(k)) stale++
    return stale
  }
  return 0
}

export function cmdScan(paths, { writeBaseline = false, strict = false, prune = false, format = "text", annotations = false, fixSuggestions = false, cache = false, terse = false } = {}) {
  const root = gitToplevel(process.cwd())
  let config
  try {
    config = loadConfig(root)
  } catch (error) {
    console.error(error.message)
    return 2
  }
  let files
  try {
    files = collectFiles(paths, root, config?.excludePaths ?? [])
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  const useCache = cache || process.env.STOP_AI_SLOP_CACHE === "1"
  const rawFindings = useCache
    ? scanFilesCached(files, root, configOptions(config), genContext(root, config)).findings
    : scanFiles(files, root, configOptions(config), genContext(root, config))
  const findings = applyRuleConfig(rawFindings, config)
  if (writeBaseline) {
    const n = writeBaselineFile(root, findings)
    console.log(T("baselineWritten", n))
    return 0
  }
  if (prune) {
    const baseline = loadBaseline(root)
    if (baseline.fp.size > 0) {
      const n = writeBaselineFile(root, findings.filter((f) => baseline.fp.has(fingerprint(f))))
      console.log(T("baselinePruned", baseline.fp.size - n))
      return 0
    }
    const keys = new Set(findings.map(baselineKey))
    const kept = [...baseline.legacy].filter((k) => keys.has(k)).sort()
    const body = ["# slop-gate baseline: relpath:line", ...kept].join("\n") + "\n"
    writeFileSync(join(root, "stop-ai-slop.baseline.txt"), body)
    console.log(T("baselinePruned", baseline.legacy.size - kept.length))
    return 0
  }
  const baseline = loadBaseline(root)
  const fresh = maskBaselined(baseline, findings)
  printFindings(fresh, format, strict, annotations, { terse })
  if (format === "text" && paths.length === 1 && paths[0] === ".") {
    const stale = countStaleBaseline(baseline, findings)
    if (stale > 0) console.log(T("baselineStale", stale))
  }
  if (fixSuggestions) printFixSuggestions(root, fresh, format)
  return failsGate(fresh, strict) ? 1 : 0
}

export function cmdStaged(strict = false, format = "text", annotations = false, fixSuggestions = false, terse = false) {
  const root = gitToplevel(process.cwd())
  let config
  try {
    config = loadConfig(root)
  } catch (error) {
    console.error(error.message)
    return 2
  }
  let diff
  try {
    diff = gitStagedDiff(root)
  } catch (error) {
    console.error(T("gitError", error.message))
    return 2
  }
  if (diff === null) {
    console.log(T("notGitStaged"))
    return 0
  }
  return runDiffGate(diff, root, strict, format, config, genContext(root, config), annotations, fixSuggestions, terse)
}

export function cmdDiff(ref, strict = false, format = "text", annotations = false, fixSuggestions = false, terse = false) {
  const root = gitToplevel(process.cwd())
  let config
  try {
    config = loadConfig(root)
  } catch (error) {
    console.error(error.message)
    return 2
  }
  let diff
  try {
    diff = gitDiffRef(ref, root)
  } catch (error) {
    console.error(T("gitError", error.message))
    return 2
  }
  if (diff === null) {
    console.log(T("notGitDiff"))
    return 0
  }
  return runDiffGate(diff, root, strict, format, config, genContext(root, config), annotations, fixSuggestions, terse)
}

export const KNOWN_FLAGS = new Set([
  "--self-test",
  "--explain",
  "--policy",
  "--strict",
  "--annotations",
  "--doctor",
  "--install",
  "--install-hooks",
  "--install-rules",
  "--staged",
  "--diff",
  "--fix",
  "--fix-suggestions",
  "--dry-run",
  "--baseline-write",
  "--baseline-prune",
  "--bench",
  "--bench-write",
  "--detbench",
  "--audit",
  "--stdin-path",
  "--mcp",
  "--pre-tool",
  "--format",
  "--lang",
  "--help",
  "--version",
  "--arch",
  "--integrity",
  "--drift",
  "--clones",
  "--harness",
  "--cache",
  "--terse",
  "--report-unused-ignores",
  "--max-file-lines",
  "--max-dir-entries",
  "--arch-engine",
  "--layers",
  "--clone-min-lines",
])

export const FORMATS = new Set(["text", "json", "sarif", "agent"])

export function parseFormat(argv) {
  const idx = argv.indexOf("--format")
  if (idx === -1) return { format: "text", rest: argv }
  const value = argv[idx + 1]
  if (value === undefined || value.startsWith("--") || !FORMATS.has(value)) {
    console.error("slop-gate: --format требует значение text, json, sarif или agent")
    return null
  }
  return { format: value, rest: [...argv.slice(0, idx), ...argv.slice(idx + 2)] }
}

function consumeFlagValue(argv, flag) {
  const idx = argv.indexOf(flag)
  if (idx === -1) return { found: false, value: null, rest: argv }
  const value = argv[idx + 1]
  if (value === undefined || value.startsWith("--")) return { found: true, value: undefined, rest: argv }
  return { found: true, value, rest: [...argv.slice(0, idx), ...argv.slice(idx + 2)] }
}

function parseHarnessOpts(argv, base) {
  let rest = argv
  const staged = rest.includes("--staged")
  if (staged) rest = rest.filter((a) => a !== "--staged")

  const diffOpt = consumeFlagValue(rest, "--diff")
  if (diffOpt.found && diffOpt.value === undefined) {
    console.error(T("diffNeedsRef"))
    return null
  }
  rest = diffOpt.rest

  const maxLinesOpt = consumeFlagValue(rest, "--max-file-lines")
  if (maxLinesOpt.found && (!Number.isInteger(Number(maxLinesOpt.value)) || Number(maxLinesOpt.value) <= 0)) {
    console.error("slop-gate: --max-file-lines требует положительное целое число")
    return null
  }
  rest = maxLinesOpt.rest

  const maxDirOpt = consumeFlagValue(rest, "--max-dir-entries")
  if (maxDirOpt.found && (!Number.isInteger(Number(maxDirOpt.value)) || Number(maxDirOpt.value) <= 0)) {
    console.error("slop-gate: --max-dir-entries требует положительное целое число")
    return null
  }
  rest = maxDirOpt.rest

  const engineOpt = consumeFlagValue(rest, "--arch-engine")
  if (engineOpt.found && !["native", "auto", "deslop-please"].includes(engineOpt.value)) {
    console.error("slop-gate: --arch-engine требует native, auto или deslop-please")
    return null
  }
  rest = engineOpt.rest

  const layersOpt = consumeFlagValue(rest, "--layers")
  if (layersOpt.found && layersOpt.value === undefined) {
    console.error("slop-gate: --layers требует JSON-массив или путь к файлу")
    return null
  }
  rest = layersOpt.rest

  const cloneMinOpt = consumeFlagValue(rest, "--clone-min-lines")
  if (cloneMinOpt.found && (!Number.isInteger(Number(cloneMinOpt.value)) || Number(cloneMinOpt.value) < 4)) {
    console.error("slop-gate: --clone-min-lines требует целое число >= 4")
    return null
  }
  rest = cloneMinOpt.rest

  return {
    rest,
    opts: {
      ...base,
      staged,
      diffRef: diffOpt.found ? diffOpt.value : null,
      maxFileLines: maxLinesOpt.found ? Number(maxLinesOpt.value) : undefined,
      maxDirEntries: maxDirOpt.found ? Number(maxDirOpt.value) : undefined,
      archEngine: engineOpt.found ? engineOpt.value : undefined,
      layers: layersOpt.found ? layersOpt.value : undefined,
      cloneMinLines: cloneMinOpt.found ? Number(cloneMinOpt.value) : undefined,
    },
  }
}

export function cmdUsage() {
  console.log((currentLang() === "en" ? HELP_EN : HELP_RU).join("\n"))
  return 0
}

export const positionalPaths = (argv) => {
  const paths = argv.filter((a) => a !== "scan" && !a.startsWith("--"))
  return paths.length > 0 ? paths : ["."]
}

export const MODES = [
  ["--version", () => (console.log(toolVersion()), 0)],
  ["--install", (argv, { strict }) => cmdInstall(strict)],
  ["--install-hooks", () => cmdInstallHooks()],
  ["--install-rules", () => cmdInstallRules()],
  ["--fix", (argv, { strict }) => cmdFix(positionalPaths(argv), { dryRun: argv.includes("--dry-run"), strict })],
  [
    "--harness",
    (argv, base) => {
      const parsed = parseHarnessOpts(argv, base)
      return parsed === null ? 2 : cmdHarness(positionalPaths(parsed.rest), parsed.opts)
    },
  ],
  [
    "--arch",
    (argv, base) => {
      const parsed = parseHarnessOpts(argv, base)
      return parsed === null ? 2 : cmdArch(positionalPaths(parsed.rest), parsed.opts)
    },
  ],
  [
    "--integrity",
    (argv, base) => {
      const parsed = parseHarnessOpts(argv, base)
      return parsed === null ? 2 : cmdIntegrity(positionalPaths(parsed.rest), parsed.opts)
    },
  ],
  [
    "--drift",
    (argv, base) => {
      const parsed = parseHarnessOpts(argv, base)
      return parsed === null ? 2 : cmdDrift(positionalPaths(parsed.rest), parsed.opts)
    },
  ],
  [
    "--clones",
    (argv, base) => {
      const parsed = parseHarnessOpts(argv, base)
      return parsed === null ? 2 : cmdClones(positionalPaths(parsed.rest), parsed.opts)
    },
  ],
  [
    "--report-unused-ignores",
    (argv, base) => {
      const parsed = parseHarnessOpts(argv, base)
      return parsed === null ? 2 : cmdUnusedIgnores(positionalPaths(parsed.rest), parsed.opts)
    },
  ],
  ["--staged", (argv, { strict, format, annotations, fixSuggestions, terse }) => cmdStaged(strict, format, annotations, fixSuggestions, terse)],
  [
    "--diff",
    (argv, { strict, format, annotations, fixSuggestions, terse }) => {
      const ref = argv[argv.indexOf("--diff") + 1]
      if (ref === undefined || ref.startsWith("--")) {
        console.error("slop-gate: --diff требует ref (например, main)")
        return 2
      }
      return cmdDiff(ref, strict, format, annotations, fixSuggestions, terse)
    },
  ],
  ["--help", () => cmdUsage()],
  ["--policy", () => cmdPolicy()],
  ["--doctor", () => cmdDoctor()],
  [
    "--audit",
    (argv) => {
      const n = Number(argv[argv.indexOf("--audit") + 1])
      return cmdAudit(Number.isInteger(n) && n > 0 ? n : 20)
    },
  ],
  ["--baseline-prune", (argv) => cmdScan(positionalPaths(argv), { prune: true })],
  ["--bench-write", () => cmdBench(true)],
  ["--bench", () => cmdBench(false)],
  ["--detbench", () => cmdDetBench()],
  ["--stdin-path", (argv) => cmdStdinPath(argv.includes("--fix-suggestions"))],
  ["--mcp", () => cmdMcp()],
  ["--pre-tool", () => cmdPreTool()],
]

export function main(argv) {
  argv = normalizeArgv(argv)
  if (argv.includes("--self-test")) return import("../../selftest.mjs").then((m) => m.cmdSelfTest())
  const lang = resolveLang(argv)
  if (lang.error) {
    console.error(T("langNeedsValue"))
    return 2
  }
  setLang(lang.lang)
  const langIdx = argv.indexOf("--lang")
  if (langIdx !== -1) argv = [...argv.slice(0, langIdx), ...argv.slice(langIdx + 2)]
  const explainIdx = argv.indexOf("--explain")
  if (explainIdx !== -1) {
    const ruleId = argv[explainIdx + 1]
    if (ruleId === undefined || ruleId.startsWith("--")) {
      console.error(T("explainNeedsId"))
      return 2
    }
    return cmdExplain(ruleId)
  }
  const strict = argv.includes("--strict")
  const annotations = argv.includes("--annotations")
  const fixSuggestions = argv.includes("--fix-suggestions")
  const terse = argv.includes("--terse")
  const parsed = parseFormat(argv)
  if (parsed === null) return 2
  const { format } = parsed
  argv = parsed.rest
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (VALUE_FLAGS.has(a)) {
      i++
      continue
    }
    if (a.startsWith("--") && !KNOWN_FLAGS.has(a) && a !== "--lang") {
      console.error(T("unknownFlag", a))
      return 2
    }
  }
  for (const [flag, run] of MODES) {
    if (argv.includes(flag)) return run(argv, { strict, format, annotations, fixSuggestions, terse })
  }
  return cmdScan(positionalPaths(argv), {
    writeBaseline: argv.includes("--baseline-write"),
    strict,
    format,
    annotations,
    fixSuggestions,
    cache: argv.includes("--cache"),
    terse,
  })
}
