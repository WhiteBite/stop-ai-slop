import { assertStagedConsistency } from "../gate/staged-consistency.mjs"
import { resolve } from "node:path"
import { HELP_EN, HELP_RU } from "../../messages.mjs"
import { gitDiffRef, gitStagedDiff, gitToplevel, collectFiles, scanFiles } from "./git.mjs"
import { runDiffGate } from "../gate/diffgate.mjs"
import { applyRuleConfig, configOptions, loadConfig } from "./config.mjs"
import { genContext } from "../generated.mjs"
import { loadPolicyFromRef, policyGenContext } from "../gate/policy.mjs"
import { baselineKey, fingerprint, loadBaseline, maskBaselined, renderBaselineFile, renderMergedBaselineFile } from "../baseline.mjs"
import { cmdExplain, cmdPolicy, createScanCoverage, failsGate, mergeTestCoverage, printFindings, toolVersionLine } from "./report.mjs"
import { printFixSuggestions } from "../ops/fixsuggest.mjs"
import { currentLang, emitInfraError, ERROR_CODES, infraError, resolveLang, setLang, T } from "./i18n.mjs"
import { commitBaseline, readBaselineForWrite } from "../ops/file-state/baseline-storage.mjs"
import { checkTestFiles, emitTestCoverageWarning } from "../layers/test/checks.mjs"
import { checkInfraFiles } from "../layers/infra/checks.mjs"
import { appendScanAudit, cmdAudit, scanAuditEnabled } from "../gate/audit.mjs"
import { cmdPreTool, cmdStdinPath } from "../gate/pretool.mjs"
import { loadMergedImportFindings } from "../ops/import.mjs"
import { adaptTokensForPathBase, argvFromTokens, CLI_MODE_SPECS, CLI_SPEC, consumeFlagValue, parseFormat, removeValueFlag, renderSubcommandHelp, tokenizeArgv, validateCommandSemantics } from "../gate/cli-spec.mjs"
export { CLI_SPEC, normalizeArgv, tokenizeArgv, validateCommandSemantics } from "../gate/cli-spec.mjs"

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

export function cmdScan(paths, { writeBaseline = false, strict = false, prune = false, format = "text", annotations = false, fixSuggestions = false, terse = false, importPaths = [], baselineForce = false, baselineMerge = false, baselineReset = false, baselineDryRun = false, explicitPaths = false } = {}) {
  const root = gitToplevel(process.cwd())
  let config
  try {
    config = loadConfig(root)
  } catch (error) {
    emitInfraError(error, format)
    return 2
  }
  if (writeBaseline && explicitPaths && !baselineMerge) {
    console.error(T("baselineScopedNeedsMerge"))
    return 2
  }
  const coverage = createScanCoverage(config)
  let baselineWrite
  if (writeBaseline || prune) {
    try { baselineWrite = readBaselineForWrite(root, { resetMalformed: baselineForce && baselineReset }) } catch (error) {
      emitInfraError(error, format, T("baselinePreflightFailed", error instanceof Error ? error.message : String(error)))
      return 2
    }
    if (writeBaseline && baselineWrite.snapshot !== null && !baselineForce && !baselineDryRun) {
      const entries = baselineWrite.baseline.fp.size > 0 ? baselineWrite.baseline.fp.size : baselineWrite.baseline.legacy.size
      console.error(T("baselineExists", entries))
      return 2
    }
  }
  let files
  try {
    files = collectFiles(paths, root, config?.excludePaths ?? [], { coverage })
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "EACCES" || error?.code === "EPERM") {
      emitInfraError(infraError(ERROR_CODES.inputFileUnreadable, T("pathMissingInput", error.path ?? paths[0] ?? ".", error.message)), format)
    } else {
      emitInfraError(error, format)
    }
    return 2
  }
  const genCtx = genContext(root, config)
  const rawFindings = scanFiles(files, root, configOptions(config), genCtx, null, coverage)
  const testLayer = checkTestFiles(files, root, { excludePaths: config?.excludePaths ?? [], genCtx })
  rawFindings.push(...testLayer.findings)
  mergeTestCoverage(coverage, testLayer.coverage)
  emitTestCoverageWarning(testLayer.coverage)
  rawFindings.push(...checkInfraFiles(files, root, { excludePaths: config?.excludePaths ?? [], genCtx }))
  const findings = applyRuleConfig(rawFindings, config)
  if (scanAuditEnabled()) appendScanAudit("scan", coverage?.files.scanned ?? files.length, findings)
  if (writeBaseline || prune) {
    try {
      const baseline = baselineWrite.baseline
      if (writeBaseline || baseline.fp.size > 0) {
        const selected = writeBaseline ? findings : findings.filter((f) => baseline.fp.has(fingerprint(f)))
        const rendered = writeBaseline && baselineMerge && !baselineReset && baselineWrite.snapshot !== null
          ? renderMergedBaselineFile(baselineWrite.text, selected, paths)
          : renderBaselineFile(selected)
        const { body, count } = rendered
        if (writeBaseline && baselineDryRun) {
          console.log(T("baselineDryRun", count, "write"))
          return 0
        }
        commitBaseline(root, baselineWrite.snapshot, body)
        console.log(writeBaseline ? T("baselineWritten", count) : T("baselinePruned", baseline.fp.size - count))
      } else {
        const keys = new Set(findings.map(baselineKey))
        const kept = [...baseline.legacy].filter((k) => keys.has(k)).sort()
        const body = ["# slop-gate baseline: relpath:line", ...kept].join("\n") + "\n"
        commitBaseline(root, baselineWrite.snapshot, body)
        console.log(T("baselinePruned", baseline.legacy.size - kept.length))
      }
      return 0
    } catch (error) {
      emitInfraError(error, format, T("baselineWriteFailed", error instanceof Error ? error.message : String(error)))
      return 2
    }
  }
  let baseline
  try { baseline = loadBaseline(root) } catch (error) {
    emitInfraError(error, format, T("baselineReadFailedCli", error instanceof Error ? error.message : String(error)))
    return 2
  }
  let imported = []
  if (importPaths.length > 0 || (config?.importReports?.length ?? 0) > 0) {
    try {
      imported = loadMergedImportFindings(root, config, importPaths)
    } catch (error) {
      emitInfraError(error, format, T("slopError", error instanceof Error ? error.message : String(error)))
      return 2
    }
  }
  const fresh = [...maskBaselined(baseline, findings), ...imported]
  printFindings(fresh, format, strict, annotations, { terse, coverage })
  if (format === "text" && paths.length === 1 && paths[0] === ".") {
    const stale = countStaleBaseline(baseline, findings)
    if (stale > 0) console.log(T("baselineStale", stale))
  }
  if (fixSuggestions) printFixSuggestions(root, fresh, format)
  return failsGate(fresh, strict) ? 1 : 0
}

export async function cmdStaged(strict = false, format = "text", annotations = false, fixSuggestions = false, terse = false, importPaths = []) {
  const root = gitToplevel(process.cwd())
  let config
  try {
    config = loadConfig(root)
  } catch (error) {
    emitInfraError(error, format)
    return 2
  }
  let diff
  try {
    diff = gitStagedDiff(root)
    if (diff !== null) {
      const { parseDiffChanges } = await import("../integrity/checks.mjs")
      assertStagedConsistency(root, parseDiffChanges(diff))
    }
  } catch (error) {
    emitInfraError(error, format, T("gitError", error.message))
    return 2
  }
  if (diff === null) {
    console.log(T("notGitStaged"))
    return 0
  }
  return runDiffGate(diff, root, strict, format, config, genContext(root, config), annotations, fixSuggestions, terse, importPaths)
}

export function cmdDiff(ref, strict = false, format = "text", annotations = false, fixSuggestions = false, terse = false, importPaths = [], policyRef = null) {
  const root = gitToplevel(process.cwd())
  let policy = null
  if (policyRef !== null) {
    try {
      policy = loadPolicyFromRef(root, policyRef)
    } catch (error) {
      emitInfraError(error, format, T("gitError", error.message))
      return 2
    }
    if (policy === null) {
      console.log(T("notGitDiff"))
      return 0
    }
  }
  let config
  try {
    config = policy !== null ? policy.config : loadConfig(root)
  } catch (error) {
    emitInfraError(error, format)
    return 2
  }
  let diff
  try {
    diff = gitDiffRef(ref, root)
  } catch (error) {
    emitInfraError(error, format, T("gitError", error.message))
    return 2
  }
  if (diff === null) {
    console.log(T("notGitDiff"))
    return 0
  }
  const genCtx = policy !== null ? policyGenContext(policy, config) : genContext(root, config)
  const baselinePolicy = policy === null ? null : { baselineText: policy.baselineText, baselineLabel: policy.baselineLabel }
  return runDiffGate(diff, root, strict, format, config, genCtx, annotations, fixSuggestions, terse, importPaths, baselinePolicy)
}

export const KNOWN_FLAGS = new Set([
  "--self-test",
  "--explain",
  "--policy",
  "--strict",
  "--annotations",
  "--doctor",
  "--ecosystem",
  "--install",
  "--install-hooks",
  "--install-rules",
  "--uninstall",
  "--uninstall-hooks",
  "--uninstall-rules",
  "--staged",
  "--diff",
  "--fix",
  "--fix-suggestions",
  "--dry-run",
  "--baseline-write",
  "--baseline-prune",
  "--force",
  "--merge",
  "--reset",
  "--allow-local-paths",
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
  "--ui",
  "--before",
  "--kept",
  "--render",
  "--cdp",
  "--verify",
  "--cmd",
  "--verify-timeout-ms",
  "--check-receipt",
  "--receipt",
  "--max-age",
  "--mutate",
  "--test-cmd",
  "--max-mutants",
  "--mutation-timeout-ms",
  "--prose",
  "--rhythm",
  "--pr-body",
  "--commit-msg",
  "--stop-check",
  "--no-receipt-required",
  "--epistemic",
  "--input",
  "--hotspots",
  "--near-clones",
  "--terse",
  "--report-unused-ignores",
  "--max-file-lines",
  "--max-dir-entries",
  "--max-function-lines",
  "--arch-engine",
  "--layers",
  "--clone-min-lines",
  "--import",
  "--path-base",
  "--hook-failure",
  "--policy-ref",
])

const HARNESS_FLAG_SPECS = [
  { flag: "--diff", key: "diffRef", fallback: null, msg: () => T("diffNeedsRef") },
  { flag: "--policy-ref", key: "policyRef", fallback: null, msg: () => T("diffNeedsRef") },
  {
    flag: "--max-file-lines",
    key: "maxFileLines",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) > 0,
    msg: () => T("harnessPositiveIntegerRu", "--max-file-lines"),
  },
  {
    flag: "--max-dir-entries",
    key: "maxDirEntries",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) > 0,
    msg: () => T("harnessPositiveIntegerRu", "--max-dir-entries"),
  },
  {
    flag: "--max-function-lines",
    key: "maxFunctionLines",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) > 0,
    msg: () => T("harnessPositiveIntegerRu", "--max-function-lines"),
  },
  {
    flag: "--arch-engine",
    key: "archEngine",
    valid: (v) => ["native", "auto", "deslop-please"].includes(v),
    msg: () => T("archEngineRequiresRu"),
  },
  { flag: "--layers", key: "layers", msg: () => T("layersRequiresRu") },
  {
    flag: "--clone-min-lines",
    key: "cloneMinLines",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) >= 4,
    msg: () => T("cloneMinLinesRequiresRu"),
  },
  { flag: "--before", key: "uiBefore", fallback: null, msg: () => T("uiSnapshotPathRequiresRu", "--before") },
  { flag: "--kept", key: "uiKept", fallback: null, msg: () => T("uiSnapshotPathRequiresRu", "--kept") },
  { flag: "--render", key: "uiRender", fallback: null, msg: () => T("renderRequiresRu") },
  { flag: "--cdp", key: "uiCdp", fallback: null, msg: () => T("cdpRequiresRu") },
  { flag: "--cmd", key: "verifyCmd", fallback: null, msg: () => T("cmdRequiresRu") },
  {
    flag: "--verify-timeout-ms",
    key: "verifyTimeoutMs",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 1200000,
    msg: () => T("integerRangeRequiresEn", "--verify-timeout-ms", 1, 1200000),
  },
  { flag: "--receipt", key: "receiptPath", fallback: null, msg: () => T("receiptRequiresRu") },
  {
    flag: "--max-age",
    key: "maxAgeSec",
    parse: Number,
    valid: (v) => Number.isFinite(Number(v)) && Number(v) > 0,
    msg: () => T("maxAgeRequiresRu"),
  },
  { flag: "--test-cmd", key: "testCmd", fallback: null, msg: () => T("testCmdRequiresRu") },
  {
    flag: "--max-mutants",
    key: "maxMutants",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 1000,
    msg: () => T("integerRangeRequiresEn", "--max-mutants", 1, 1000),
  },
  {
    flag: "--mutation-timeout-ms",
    key: "mutationTimeoutMs",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 1200000,
    msg: () => T("integerRangeRequiresEn", "--mutation-timeout-ms", 1, 1200000),
  },
  { flag: "--input", key: "inputPath", fallback: null, msg: () => T("inputRequiresRu") },
]

const HARNESS_BOOL_FLAGS = [
  ["--staged", "staged"],
  ["--rhythm", "proseRhythm"],
  ["--pr-body", "prBody"],
  ["--commit-msg", "commitMsg"],
  ["--no-receipt-required", "noReceiptRequired"],
  ["--hotspots", "hotspots"],
  ["--near-clones", "nearClones"],
]

function parseHarnessOpts(argv, base) {
  let rest = argv
  const opts = { ...base }
  for (const [flag, key] of HARNESS_BOOL_FLAGS) {
    const present = rest.includes(flag)
    opts[key] = present
    if (present) rest = rest.filter((a) => a !== flag)
  }
  for (const spec of HARNESS_FLAG_SPECS) {
    const res = consumeFlagValue(rest, spec.flag)
    if (res.found) {
      const ok = res.value !== undefined && (spec.valid ? spec.valid(res.value) : true)
      if (!ok) {
        console.error(spec.msg())
        return null
      }
      opts[spec.key] = spec.parse ? spec.parse(res.value) : res.value
    } else if ("fallback" in spec) {
      opts[spec.key] = spec.fallback
    }
    rest = res.rest
  }
  return { rest, opts }
}

export function cmdUsage() {
  const lang = currentLang()
  console.log([...(lang === "en" ? HELP_EN : HELP_RU), ...renderSubcommandHelp(lang)].join("\n"))
  return 0
}

export const positionalPaths = (argv) => {
  const paths = argv.filter((a) => a !== "scan" && !a.startsWith("--"))
  return paths.length > 0 ? paths : ["."]
}

// Mode modules load lazily so hook invocations skip the harness/ops module graph
const harnessMode =
  (exportName, withPaths = true) =>
  async (argv, base) => {
    const parsed = parseHarnessOpts(argv, base)
    if (parsed === null) return 2
    const fn = (await import("./harness.mjs"))[exportName]
    return withPaths ? fn(positionalPaths(parsed.rest), parsed.opts) : fn(parsed.opts)
  }

async function verifyMode(argv, base) {
  const allowed = new Set(["--verify", "--cmd", "--receipt", "--verify-timeout-ms"])
  const values = new Set(["--cmd", "--receipt", "--verify-timeout-ms"])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith("--") || !allowed.has(arg)) {
      console.error(T("unsupportedVerifyArgument", arg))
      return 2
    }
    if (values.has(arg)) i++
  }
  if (base.format !== "text") {
    console.error(T("verifyTextOnly"))
    return 2
  }
  const parsed = parseHarnessOpts(argv, base)
  if (parsed === null) return 2
  if (parsed.rest.some((arg) => arg !== "--verify")) {
    console.error(T("verifyDuplicateOption"))
    return 2
  }
  return (await import("./harness.mjs")).cmdVerify(parsed.opts)
}

async function mutationMode(argv, base) {
  const allowed = new Set(["--mutate", "--staged", "--diff", "--test-cmd", "--max-mutants", "--mutation-timeout-ms", "--strict", "--annotations", "--terse"])
  const values = new Set(["--diff", "--test-cmd", "--max-mutants", "--mutation-timeout-ms"])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith("--")) continue
    if (!allowed.has(arg)) {
      console.error(T("unsupportedMutateOption", arg))
      return 2
    }
    if (values.has(arg)) i++
  }
  const parsed = parseHarnessOpts(argv, base)
  if (parsed === null) return 2
  const { rest, opts } = parsed
  const unsupported = rest.filter((arg) => arg.startsWith("--") && !["--mutate", "--strict", "--annotations", "--terse"].includes(arg))
  const paths = rest.filter((arg) => arg !== "scan" && !arg.startsWith("--"))
  if (unsupported.length || (argv.includes("--diff") && !opts.diffRef) || (opts.staged && opts.diffRef) || ((opts.staged || opts.diffRef) && paths.length)) {
    console.error(T("mutateScopeCombination"))
    return 2
  }
  return (await import("./harness.mjs")).cmdMutate(paths.length ? paths : ["."], opts)
}

function installOptions(argv) {
  const idx = argv.indexOf("--hook-failure")
  return { allowLocalPaths: argv.includes("--allow-local-paths"), hookFailure: idx === -1 ? "closed" : argv[idx + 1] }
}

export const MODES = [
  ["--version", () => (console.log(toolVersionLine()), 0)],
  ["--install", async (argv, { strict }) => (await import("../ops/install.mjs")).cmdInstall(strict, installOptions(argv))],
  ["--install-hooks", async (argv) => (await import("../ops/install.mjs")).cmdInstallHooks(argv.includes("--epistemic"), installOptions(argv))],
  ["--install-rules", async () => (await import("../ops/install.mjs")).cmdInstallRules()],
  ["--uninstall", async () => (await import("../ops/uninstall.mjs")).cmdUninstall()],
  ["--uninstall-hooks", async (argv) => (await import("../ops/uninstall.mjs")).cmdUninstallHooks(argv.includes("--epistemic"))],
  ["--uninstall-rules", async () => (await import("../ops/uninstall.mjs")).cmdUninstallRules()],
  ["--fix", async (argv, { strict }) => (await import("../ops/fix.mjs")).cmdFix(positionalPaths(argv), { dryRun: argv.includes("--dry-run"), strict })],
  ["--harness", harnessMode("cmdHarness")],
  ["--arch", harnessMode("cmdArch")],
  ["--integrity", harnessMode("cmdIntegrity")],
  ["--drift", harnessMode("cmdDrift")],
  ["--clones", harnessMode("cmdClones")],
  ["--report-unused-ignores", harnessMode("cmdUnusedIgnores")],
  ["--ui", harnessMode("cmdUi")],
  ["--verify", verifyMode],
  ["--check-receipt", harnessMode("cmdCheckReceipt", false)],
  ["--mutate", mutationMode],
  ["--prose", harnessMode("cmdProse")],
  ["--stop-check", harnessMode("cmdStopCheck", false)],
  ["--staged", (argv, { strict, format, annotations, fixSuggestions, terse, importPaths }) => cmdStaged(strict, format, annotations, fixSuggestions, terse, importPaths)],
  [
    "--diff",
    (argv, { strict, format, annotations, fixSuggestions, terse, importPaths }) => {
      const ref = argv[argv.indexOf("--diff") + 1]
      if (ref === undefined || ref.startsWith("--")) {
        console.error(T("diffRequiresRefRu"))
        return 2
      }
      let policyRef = null
      const policyIdx = argv.indexOf("--policy-ref")
      if (policyIdx !== -1) {
        const value = argv[policyIdx + 1]
        if (value === undefined || value.startsWith("--")) {
          console.error(T("diffRequiresRefRu"))
          return 2
        }
        policyRef = value
      }
      return cmdDiff(ref, strict, format, annotations, fixSuggestions, terse, importPaths, policyRef)
    },
  ],
  ["--help", () => cmdUsage()],
  ["--policy", () => cmdPolicy()],
  ["--doctor", async () => (await import("../ops/doctor.mjs")).cmdDoctor()],
  ["--ecosystem", async (argv, { format }) => (await import("../ops/ecosystem.mjs")).cmdEcosystem({ format })],
  [
    "--audit",
    (argv) => {
      const n = Number(argv[argv.indexOf("--audit") + 1])
      return cmdAudit(Number.isInteger(n) && n > 0 ? n : 20)
    },
  ],
  ["--baseline-prune", (argv) => cmdScan(positionalPaths(argv), { prune: true })],
  ["--bench-write", async () => (await import("../ops/bench.mjs")).cmdBench(true)],
  ["--bench", async () => (await import("../ops/bench.mjs")).cmdBench(false)],
  ["--detbench", async () => (await import("../ops/detbench.mjs")).cmdDetBench()],
  ["--stdin-path", (argv) => cmdStdinPath(argv.includes("--fix-suggestions"))],
  ["--mcp", async () => (await import("../gate/mcp.mjs")).cmdMcp()],
  ["--pre-tool", () => cmdPreTool()],
]

function prepareImportPaths(argv) {
  const importPaths = []
  const rest = [...argv]
  for (let i = rest.length - 1; i >= 0; i--) {
    if (rest[i] !== "--import") continue
    const value = rest[i + 1]
    if (value === undefined || value.startsWith("--")) {
      console.error(T("importRequiresPathRu"))
      return null
    }
    importPaths.unshift(value)
    rest.splice(i, 2)
  }
  if (importPaths.length > 0) {
    const importModes = new Set(["--staged", "--diff", "--baseline-prune"])
    const clash = MODES.find(([flag]) => rest.includes(flag) && !importModes.has(flag))
    if (clash !== undefined) {
      console.error(T("importModeConflictRu", clash[0]))
      return null
    }
  }
  return { argv: rest, importPaths }
}

export function main(argv) {
  const lexed = tokenizeArgv(argv)
  if (lexed.error) {
    console.error(lexed.error)
    return 2
  }
  argv = argvFromTokens(lexed.tokens)
  if (argv.includes("--self-test")) return import("../../selftest.mjs").then((m) => m.cmdSelfTest())
  const lang = resolveLang(argv)
  if (lang.error) {
    console.error(T("langNeedsValue"))
    return 2
  }
  setLang(lang.lang)
  const langIdx = argv.indexOf("--lang")
  if (langIdx !== -1) argv = [...argv.slice(0, langIdx), ...argv.slice(langIdx + 2)]
  if (argv.includes("--help")) return cmdUsage()
  if (argv.includes("--version")) {
    console.log(toolVersionLine())
    return 0
  }
  const pathBaseFlag = removeValueFlag(argv, "--path-base")
  const envPathBase = process.env.STOP_AI_SLOP_PATH_BASE
  const pathBase = pathBaseFlag.value ?? (envPathBase === undefined || envPathBase === "" ? "cwd" : envPathBase)
  if (pathBase !== "cwd" && pathBase !== "repo") {
    console.error(T("pathBaseEnvRequires"))
    return 2
  }
  const semantic = validateCommandSemantics(lexed.tokens)
  if (semantic.error) {
    console.error(semantic.error)
    return 2
  }
  const cwd = process.cwd()
  const modeSpec = semantic.mode === "scan" || semantic.mode === "scan-diff" ? null : CLI_MODE_SPECS.find((spec) => spec.flag === semantic.mode)
  const rootNeeded = semantic.mode === "scan" || modeSpec?.paths === "many"
  let root
  try { root = gitToplevel(cwd) } catch (error) {
    if (rootNeeded) throw error
    // Modes without path adaptation resolve git roots in handlers that own the error taxonomy.
    root = cwd
  }
  if (pathBase === "cwd" && resolve(cwd) !== resolve(root)) console.error(T("pathBaseCwd", cwd, root))
  argv = argvFromTokens(adaptTokensForPathBase(lexed.tokens, semantic.mode, pathBase, cwd, root))
  const langIdxAfterAdapt = argv.indexOf("--lang")
  if (langIdxAfterAdapt !== -1) argv = [...argv.slice(0, langIdxAfterAdapt), ...argv.slice(langIdxAfterAdapt + 2)]
  argv = removeValueFlag(argv, "--path-base").rest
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
  const imports = prepareImportPaths(argv)
  if (imports === null) return 2
  argv = imports.argv
  const { importPaths } = imports
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (CLI_SPEC.valueFlags.has(a)) {
      i++
      continue
    }
    if (a.startsWith("--") && !KNOWN_FLAGS.has(a) && a !== "--lang") {
      console.error(T("unknownFlag", a))
      return 2
    }
  }
  if ((argv.includes("--verify-timeout-ms") || argv.includes("--cmd")) && !argv.includes("--verify")) {
    console.error(T("verifyCmdRequireVerify"))
    return 2
  }
  if (argv.includes("--verify") && MODES.some(([flag]) => flag !== "--verify" && argv.includes(flag))) {
    console.error(T("verifyModeCombination"))
    return 2
  }
  if (argv.includes("--mutation-timeout-ms") && !argv.includes("--mutate")) {
    console.error(T("mutationTimeoutRequiresMutate"))
    return 2
  }
  if (argv.includes("--mutate") && MODES.some(([flag]) => !["--mutate", "--staged", "--diff"].includes(flag) && argv.includes(flag))) {
    console.error(T("mutateModeCombination"))
    return 2
  }
  for (const [flag, run] of MODES) {
    if (argv.includes(flag)) return run(argv, { strict, format, annotations, fixSuggestions, terse, knownFlags: KNOWN_FLAGS, importPaths })
  }
  return cmdScan(positionalPaths(argv), {
    writeBaseline: argv.includes("--baseline-write"),
    strict,
    format,
    annotations,
    fixSuggestions,
    terse,
    importPaths,
    baselineForce: argv.includes("--force"),
    baselineMerge: argv.includes("--merge"),
    baselineReset: argv.includes("--reset"),
    baselineDryRun: argv.includes("--dry-run"),
    explicitPaths: semantic.positionals.length > 0,
  })
}
