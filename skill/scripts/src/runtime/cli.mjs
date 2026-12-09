import { assertStagedConsistency } from "../gate/staged-consistency.mjs"
import { resolve } from "node:path"
import { HELP_EN, HELP_RU } from "../../messages.mjs"
import { gitDiffRef, gitStagedDiff, gitToplevel, collectFiles, scanFiles } from "./git.mjs"
import { runDiffGate } from "../gate/diffgate.mjs"
import { applyRuleConfig, configOptions, loadConfig } from "./config.mjs"
import { genContext } from "../generated.mjs"
import { baselineKey, fingerprint, loadBaseline, maskBaselined, renderBaselineFile, renderMergedBaselineFile } from "../baseline.mjs"
import { cmdExplain, cmdPolicy, failsGate, printFindings, toolVersion } from "./report.mjs"
import { printFixSuggestions } from "../ops/fixsuggest.mjs"
import { currentLang, resolveLang, setLang, T } from "./i18n.mjs"
import { commitBaseline, readBaselineForWrite } from "../ops/file-state/baseline-storage.mjs"
import { cmdAudit } from "../gate/audit.mjs"
import { cmdPreTool, cmdStdinPath } from "../gate/pretool.mjs"
import { loadMergedImportFindings } from "../ops/import.mjs"
import { writeFileSync } from "node:fs"
import { adaptTokensForPathBase, argvFromTokens, CLI_SPEC, consumeFlagValue, parseFormat, removeValueFlag, renderSubcommandHelp, tokenizeArgv, validateCommandSemantics } from "../gate/cli-spec.mjs"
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

export function cmdScan(paths, { writeBaseline = false, strict = false, prune = false, format = "text", annotations = false, fixSuggestions = false, cache = false, terse = false, importPaths = [], baselineForce = false, baselineMerge = false, baselineReset = false, baselineDryRun = false, explicitPaths = false } = {}) {
  const root = gitToplevel(process.cwd())
  let config
  try {
    config = loadConfig(root)
  } catch (error) {
    console.error(error.message)
    return 2
  }
  if (writeBaseline && explicitPaths && !baselineMerge) {
    console.error(T("baselineScopedNeedsMerge"))
    return 2
  }
  let baselineWrite
  if (writeBaseline || prune) {
    try { baselineWrite = readBaselineForWrite(root, { resetMalformed: baselineForce && baselineReset }) } catch (error) {
      console.error(`slop-gate: baseline preflight failed: ${error instanceof Error ? error.message : String(error)}`)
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
    files = collectFiles(paths, root, config?.excludePaths ?? [])
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  const rawFindings = scanFiles(files, root, configOptions(config), genContext(root, config))
  const findings = applyRuleConfig(rawFindings, config)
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
      console.error(`slop-gate: baseline write failed: ${error instanceof Error ? error.message : String(error)}`)
      return 2
    }
  }
  let baseline
  try { baseline = loadBaseline(root) } catch (error) {
    console.error(`slop-gate: baseline read failed: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  let imported = []
  if (importPaths.length > 0 || (config?.importReports?.length ?? 0) > 0) {
    try {
      imported = loadMergedImportFindings(root, config, importPaths)
    } catch (error) {
      console.error(`slop-gate: ${error instanceof Error ? error.message : String(error)}`)
      return 2
    }
  }
  const fresh = [...maskBaselined(baseline, findings), ...imported]
  printFindings(fresh, format, strict, annotations, { terse })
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
    console.error(error.message)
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
    console.error(T("gitError", error.message))
    return 2
  }
  if (diff === null) {
    console.log(T("notGitStaged"))
    return 0
  }
  return runDiffGate(diff, root, strict, format, config, genContext(root, config), annotations, fixSuggestions, terse, importPaths)
}

export function cmdDiff(ref, strict = false, format = "text", annotations = false, fixSuggestions = false, terse = false, importPaths = []) {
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
  return runDiffGate(diff, root, strict, format, config, genContext(root, config), annotations, fixSuggestions, terse, importPaths)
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
  "--diff-test",
  "--old",
  "--new",
  "--cases",
  "--prose",
  "--rhythm",
  "--pr-body",
  "--commit-msg",
  "--stop-check",
  "--no-receipt-required",
  "--prompt-guard",
  "--epistemic",
  "--input",
  "--hotspots",
  "--near-clones",
  "--trend",
  "--record",
  "--trend-file",
  "--cache",
  "--terse",
  "--report-unused-ignores",
  "--attest",
  "--attest-key",
  "--attest-key-id",
  "--attest-verifier",
  "--attest-policy",
  "--challenge",
  "--challenge-ttl-ms",
  "--challenge-store",
  "--trusted-keyring",
  "--expect-cmd",
  "--expect-policy",
  "--expect-challenge",
  "--expect-verifier",
  "--expect-key-id",
  "--issue-challenge",
  "--dev-keygen",
  "--key-out",
  "--keyring-out",
  "--max-file-lines",
  "--max-dir-entries",
  "--max-function-lines",
  "--arch-engine",
  "--layers",
  "--clone-min-lines",
  "--import",
  "--path-base",
  "--hook-failure",
])

const HARNESS_FLAG_SPECS = [
  { flag: "--diff", key: "diffRef", fallback: null, msg: () => T("diffNeedsRef") },
  {
    flag: "--max-file-lines",
    key: "maxFileLines",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) > 0,
    msg: () => "slop-gate: --max-file-lines требует положительное целое число",
  },
  {
    flag: "--max-dir-entries",
    key: "maxDirEntries",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) > 0,
    msg: () => "slop-gate: --max-dir-entries требует положительное целое число",
  },
  {
    flag: "--max-function-lines",
    key: "maxFunctionLines",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) > 0,
    msg: () => "slop-gate: --max-function-lines требует положительное целое число",
  },
  {
    flag: "--arch-engine",
    key: "archEngine",
    valid: (v) => ["native", "auto", "deslop-please"].includes(v),
    msg: () => "slop-gate: --arch-engine требует native, auto или deslop-please",
  },
  { flag: "--layers", key: "layers", msg: () => "slop-gate: --layers требует JSON-массив или путь к файлу" },
  {
    flag: "--clone-min-lines",
    key: "cloneMinLines",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) >= 4,
    msg: () => "slop-gate: --clone-min-lines требует целое число >= 4",
  },
  { flag: "--before", key: "uiBefore", fallback: null, msg: () => "slop-gate: --before требует путь к JSON-файлу снапшота" },
  { flag: "--kept", key: "uiKept", fallback: null, msg: () => "slop-gate: --kept требует путь к JSON-файлу снапшота" },
  { flag: "--render", key: "uiRender", fallback: null, msg: () => "slop-gate: --render требует http(s) URL" },
  { flag: "--cdp", key: "uiCdp", fallback: null, msg: () => "slop-gate: --cdp требует ws:// URL" },
  { flag: "--cmd", key: "verifyCmd", fallback: null, msg: () => 'slop-gate: --cmd требует команду ("npm test")' },
  {
    flag: "--verify-timeout-ms",
    key: "verifyTimeoutMs",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 1200000,
    msg: () => "slop-gate: --verify-timeout-ms requires an integer between 1 and 1200000",
  },
  { flag: "--receipt", key: "receiptPath", fallback: null, msg: () => "slop-gate: --receipt требует путь к файлу квитанции" },
  {
    flag: "--max-age",
    key: "maxAgeSec",
    parse: Number,
    valid: (v) => Number.isFinite(Number(v)) && Number(v) > 0,
    msg: () => "slop-gate: --max-age требует положительное число секунд",
  },
  { flag: "--test-cmd", key: "testCmd", fallback: null, msg: () => 'slop-gate: --test-cmd требует команду тестов' },
  {
    flag: "--max-mutants",
    key: "maxMutants",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 1000,
    msg: () => "slop-gate: --max-mutants requires an integer between 1 and 1000",
  },
  {
    flag: "--mutation-timeout-ms",
    key: "mutationTimeoutMs",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 1200000,
    msg: () => "slop-gate: --mutation-timeout-ms requires an integer between 1 and 1200000",
  },
  { flag: "--old", key: "diffOld", fallback: null, msg: () => "slop-gate: --old требует <file.mjs#exportName>" },
  { flag: "--new", key: "diffNew", fallback: null, msg: () => "slop-gate: --new требует <file.mjs#exportName>" },
  { flag: "--cases", key: "casesFile", fallback: null, msg: () => "slop-gate: --cases требует путь к JSON-файлу кейсов" },
  { flag: "--input", key: "inputPath", fallback: null, msg: () => "slop-gate: --input требует путь к файлу" },
  { flag: "--trend-file", key: "trendFile", fallback: null, msg: () => "slop-gate: --trend-file требует путь к JSONL-файлу" },
  { flag: "--attest-key", key: "attestKey", fallback: null, msg: () => "slop-gate: --attest-key требует путь к файлу ключа верификатора" },
  { flag: "--attest-key-id", key: "attestKeyId", fallback: null, msg: () => "slop-gate: --attest-key-id требует id ключа" },
  { flag: "--attest-verifier", key: "attestVerifier", fallback: null, msg: () => "slop-gate: --attest-verifier требует id верификатора" },
  { flag: "--attest-policy", key: "attestPolicy", fallback: null, msg: () => "slop-gate: --attest-policy требует <id>@<version>" },
  { flag: "--challenge", key: "challenge", fallback: null, msg: () => "slop-gate: --challenge требует 64-hex nonce из --issue-challenge" },
  {
    flag: "--challenge-ttl-ms",
    key: "challengeTtlMs",
    parse: Number,
    valid: (v) => Number.isInteger(Number(v)) && Number(v) >= 1000 && Number(v) <= 86400000,
    msg: () => "slop-gate: --challenge-ttl-ms requires an integer between 1000 and 86400000",
  },
  { flag: "--challenge-store", key: "challengeStore", fallback: null, msg: () => "slop-gate: --challenge-store требует каталог хранилища challenge" },
  { flag: "--trusted-keyring", key: "trustedKeyring", fallback: null, msg: () => "slop-gate: --trusted-keyring требует путь к keyring верификатора" },
  { flag: "--expect-cmd", key: "expectCmd", fallback: null, msg: () => "slop-gate: --expect-cmd требует ожидаемую команду" },
  { flag: "--expect-policy", key: "expectPolicy", fallback: null, msg: () => "slop-gate: --expect-policy требует <id>@<version>" },
  { flag: "--expect-challenge", key: "expectChallenge", fallback: null, msg: () => "slop-gate: --expect-challenge требует 64-hex nonce" },
  { flag: "--expect-verifier", key: "expectVerifier", fallback: null, msg: () => "slop-gate: --expect-verifier требует id верификатора" },
  { flag: "--expect-key-id", key: "expectKeyId", fallback: null, msg: () => "slop-gate: --expect-key-id требует id ключа" },
  { flag: "--key-out", key: "keyOut", fallback: null, msg: () => "slop-gate: --key-out требует путь к файлу ключа" },
  { flag: "--keyring-out", key: "keyringOut", fallback: null, msg: () => "slop-gate: --keyring-out требует путь к файлу keyring" },
]

const HARNESS_BOOL_FLAGS = [
  ["--staged", "staged"],
  ["--rhythm", "proseRhythm"],
  ["--pr-body", "prBody"],
  ["--commit-msg", "commitMsg"],
  ["--no-receipt-required", "noReceiptRequired"],
  ["--hotspots", "hotspots"],
  ["--near-clones", "nearClones"],
  ["--record", "trendRecord"],
  ["--attest", "attest"],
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
  const allowed = new Set(["--verify", "--cmd", "--receipt", "--verify-timeout-ms", "--attest", "--attest-key", "--attest-key-id", "--attest-verifier", "--attest-policy", "--challenge"])
  const values = new Set(["--cmd", "--receipt", "--verify-timeout-ms", "--attest-key", "--attest-key-id", "--attest-verifier", "--attest-policy", "--challenge"])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith("--") || !allowed.has(arg)) {
      console.error(`slop-gate: unsupported --verify argument: ${arg}`)
      return 2
    }
    if (values.has(arg)) i++
  }
  if (base.format !== "text") {
    console.error("slop-gate: --verify supports text output only")
    return 2
  }
  const parsed = parseHarnessOpts(argv, base)
  if (parsed === null) return 2
  if (parsed.rest.some((arg) => arg !== "--verify")) {
    console.error("slop-gate: duplicate or unsupported --verify option")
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
      console.error(`slop-gate: unsupported --mutate option: ${arg}`)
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
    console.error("slop-gate: --mutate does not combine scope flags, paths, or other modes")
    return 2
  }
  return (await import("./harness.mjs")).cmdMutate(paths.length ? paths : ["."], opts)
}

function installOptions(argv) {
  const idx = argv.indexOf("--hook-failure")
  return { allowLocalPaths: argv.includes("--allow-local-paths"), hookFailure: idx === -1 ? "closed" : argv[idx + 1] }
}

export const MODES = [
  ["--version", () => (console.log(toolVersion()), 0)],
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
  [
    "--dev-keygen",
    async (argv) => {
      const { generateDevKeypair, keyringEntry, keyringJson, trustedKeyFileJson } = await import("../layers/verify/trusted.mjs")
      const valueOf = (flag) => {
        const idx = argv.indexOf(flag)
        if (idx === -1) return undefined
        const value = argv[idx + 1]
        return value === undefined || value.startsWith("--") ? undefined : value
      }
      const verifierIdx = argv.indexOf("--attest-verifier")
      const verifierId = verifierIdx === -1 ? undefined : argv[verifierIdx + 1]
      if (verifierId === undefined || verifierId.startsWith("--")) {
        console.error("slop-gate: --dev-keygen requires --attest-verifier <id>")
        return 2
      }
      try {
        const pair = generateDevKeypair()
        const keyPath = resolve(process.cwd(), valueOf("--key-out"))
        writeFileSync(keyPath, trustedKeyFileJson({ keyId: pair.keyId, privateKey: pair.privateKey }), { flag: "wx", mode: 0o600 })
        const keyring = keyringJson({ [pair.keyId]: keyringEntry({ verifierId, publicKey: pair.publicKey }) })
        const keyringPath = valueOf("--keyring-out")
        if (keyringPath !== undefined) {
          writeFileSync(resolve(process.cwd(), keyringPath), JSON.stringify(keyring, null, 2) + "\n", { flag: "wx", mode: 0o600 })
        } else {
          console.log(JSON.stringify(keyring))
        }
        console.error(`slop-gate: dev keypair written (keyId=${pair.keyId}); this key is for development and tests only`)
        return 0
      } catch (error) {
        console.error(`slop-gate: ${error instanceof Error ? error.message : String(error)}`)
        return 2
      }
    },
  ],
  [
    "--issue-challenge",
    async (argv) => {
      const storeIdx = argv.indexOf("--challenge-store")
      const storeDir = storeIdx === -1 ? undefined : argv[storeIdx + 1]
      if (storeDir === undefined || storeDir.startsWith("--")) {
        console.error("slop-gate: --issue-challenge requires --challenge-store <dir>")
        return 2
      }
      const ttlIdx = argv.indexOf("--challenge-ttl-ms")
      const ttlMs = ttlIdx === -1 ? undefined : Number(argv[ttlIdx + 1])
      try {
        const { issueChallenge } = await import("../layers/verify/trusted.mjs")
        const issued = issueChallenge(resolve(process.cwd(), storeDir), ttlMs === undefined ? {} : { ttlMs })
        console.log(JSON.stringify(issued))
        return 0
      } catch (error) {
        console.error(`slop-gate: ${error instanceof Error ? error.message : String(error)}`)
        return 2
      }
    },
  ],
  ["--mutate", mutationMode],
  ["--diff-test", harnessMode("cmdDiffTest", false)],
  ["--prose", harnessMode("cmdProse")],
  ["--stop-check", harnessMode("cmdStopCheck", false)],
  ["--prompt-guard", harnessMode("cmdPromptGuard", false)],
  ["--trend", harnessMode("cmdTrend")],
  ["--staged", (argv, { strict, format, annotations, fixSuggestions, terse, importPaths }) => cmdStaged(strict, format, annotations, fixSuggestions, terse, importPaths)],
  [
    "--diff",
    (argv, { strict, format, annotations, fixSuggestions, terse, importPaths }) => {
      const ref = argv[argv.indexOf("--diff") + 1]
      if (ref === undefined || ref.startsWith("--")) {
        console.error("slop-gate: --diff требует ref (например, main)")
        return 2
      }
      return cmdDiff(ref, strict, format, annotations, fixSuggestions, terse, importPaths)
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
      console.error("slop-gate: --import требует путь к JSON-отчёту сканера")
      return null
    }
    importPaths.unshift(value)
    rest.splice(i, 2)
  }
  if (importPaths.length > 0) {
    const importModes = new Set(["--staged", "--diff", "--baseline-prune"])
    const clash = MODES.find(([flag]) => rest.includes(flag) && !importModes.has(flag))
    if (clash !== undefined) {
      console.error(`slop-gate: --import работает только со scan, --staged и --diff (конфликт с ${clash[0]})`)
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
    console.log(toolVersion())
    return 0
  }
  const pathBaseFlag = removeValueFlag(argv, "--path-base")
  const envPathBase = process.env.STOP_AI_SLOP_PATH_BASE
  const pathBase = pathBaseFlag.value ?? (envPathBase === undefined || envPathBase === "" ? "cwd" : envPathBase)
  if (pathBase !== "cwd" && pathBase !== "repo") {
    console.error("slop-gate: STOP_AI_SLOP_PATH_BASE requires cwd or repo")
    return 2
  }
  const semantic = validateCommandSemantics(lexed.tokens)
  if (semantic.error) {
    console.error(semantic.error)
    return 2
  }
  const cwd = process.cwd()
  const root = gitToplevel(cwd)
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
    console.error("slop-gate: --cmd and --verify-timeout-ms require --verify")
    return 2
  }
  if (argv.includes("--verify") && MODES.some(([flag]) => flag !== "--verify" && argv.includes(flag))) {
    console.error("slop-gate: --verify cannot be combined with another mode")
    return 2
  }
  const attestFlags = ["--attest", "--attest-key", "--attest-key-id", "--attest-policy", "--challenge"]
  if (!argv.includes("--verify") && attestFlags.some((flag) => argv.includes(flag))) {
    console.error("slop-gate: attestation flags require --verify")
    return 2
  }
  if (!argv.includes("--verify") && !argv.includes("--dev-keygen") && argv.includes("--attest-verifier")) {
    console.error("slop-gate: --attest-verifier requires --verify or --dev-keygen")
    return 2
  }
  const trustedFlags = ["--trusted-keyring", "--expect-cmd", "--expect-policy", "--expect-challenge", "--expect-verifier", "--expect-key-id"]
  if (!argv.includes("--check-receipt") && trustedFlags.some((flag) => argv.includes(flag))) {
    console.error("slop-gate: trusted receipt flags require --check-receipt")
    return 2
  }
  if (!argv.includes("--check-receipt") && !argv.includes("--issue-challenge") && argv.includes("--challenge-store")) {
    console.error("slop-gate: --challenge-store requires --check-receipt or --issue-challenge")
    return 2
  }
  if (argv.includes("--issue-challenge") && !argv.includes("--challenge-store")) {
    console.error("slop-gate: --issue-challenge requires --challenge-store <dir>")
    return 2
  }
  if (!argv.includes("--dev-keygen") && (argv.includes("--key-out") || argv.includes("--keyring-out"))) {
    console.error("slop-gate: --key-out and --keyring-out require --dev-keygen")
    return 2
  }
  if (argv.includes("--dev-keygen") && !argv.includes("--key-out")) {
    console.error("slop-gate: --dev-keygen requires --key-out <path>")
    return 2
  }
  if (argv.includes("--mutation-timeout-ms") && !argv.includes("--mutate")) {
    console.error("slop-gate: --mutation-timeout-ms requires --mutate")
    return 2
  }
  if (argv.includes("--mutate") && MODES.some(([flag]) => !["--mutate", "--staged", "--diff"].includes(flag) && argv.includes(flag))) {
    console.error("slop-gate: --mutate cannot be combined with another mode")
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
    cache: argv.includes("--cache"),
    terse,
    importPaths,
    baselineForce: argv.includes("--force"),
    baselineMerge: argv.includes("--merge"),
    baselineReset: argv.includes("--reset"),
    baselineDryRun: argv.includes("--dry-run"),
    explicitPaths: semantic.positionals.length > 0,
  })
}
