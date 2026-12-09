import { isAbsolute, relative, resolve, sep } from "node:path"

const VALUE_FLAGS = new Set([
  "--format",
  "--lang",
  "--diff",
  "--explain",
  "--max-file-lines",
  "--max-dir-entries",
  "--max-function-lines",
  "--arch-engine",
  "--layers",
  "--clone-min-lines",
  "--before",
  "--kept",
  "--render",
  "--cdp",
  "--cmd",
  "--verify-timeout-ms",
  "--receipt",
  "--max-age",
  "--test-cmd",
  "--max-mutants",
  "--mutation-timeout-ms",
  "--old",
  "--new",
  "--cases",
  "--input",
  "--trend-file",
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
  "--key-out",
  "--keyring-out",
  "--import",
  "--path-base",
  "--hook-failure",
])

const REPEATABLE_VALUE_FLAGS = new Set(["--import"])

const BOOL_FLAGS = new Set([
  "--self-test",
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
  "--fix",
  "--fix-suggestions",
  "--dry-run",
  "--baseline-write",
  "--baseline-prune",
  "--allow-local-paths",
  "--reset",
  "--merge",
  "--force",
  "--bench",
  "--bench-write",
  "--detbench",
  "--audit",
  "--stdin-path",
  "--mcp",
  "--pre-tool",
  "--help",
  "--version",
  "--arch",
  "--integrity",
  "--drift",
  "--clones",
  "--harness",
  "--ui",
  "--verify",
  "--check-receipt",
  "--mutate",
  "--diff-test",
  "--prose",
  "--rhythm",
  "--pr-body",
  "--commit-msg",
  "--stop-check",
  "--no-receipt-required",
  "--prompt-guard",
  "--epistemic",
  "--hotspots",
  "--near-clones",
  "--trend",
  "--record",
  "--cache",
  "--terse",
  "--report-unused-ignores",
  "--attest",
  "--issue-challenge",
  "--dev-keygen",
])

export const CLI_SPEC = {
  legacyCommands: new Set(["scan"]),
  repeatableValueFlags: REPEATABLE_VALUE_FLAGS,
  valueFlags: VALUE_FLAGS,
  boolFlags: BOOL_FLAGS,
}

function lexArgv(argv) {
  const tokens = []
  const valuesSeen = new Set()
  let endOfOptions = false
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]
    if (!endOfOptions && raw === "--") {
      endOfOptions = true
      continue
    }
    if (!endOfOptions && raw === "scan") {
      if (i !== 0) return { error: "slop-gate: legacy scan command is only valid as the first argument" }
      tokens.push({ kind: "command", value: raw, index: i })
      continue
    }
    if (!endOfOptions && raw === "-h") {
      tokens.push({ kind: "flag", flag: "--help", index: i })
      continue
    }
    if (!endOfOptions && raw === "-V") {
      tokens.push({ kind: "flag", flag: "--version", index: i })
      continue
    }
    if (!endOfOptions && raw.startsWith("--")) {
      const eq = raw.indexOf("=")
      const flag = eq === -1 ? raw : raw.slice(0, eq)
      if (CLI_SPEC.valueFlags.has(flag)) {
        let value
        if (eq !== -1) value = raw.slice(eq + 1)
        else {
          value = argv[i + 1]
          if (value === undefined || value === "--" || value.startsWith("--")) return { error: `slop-gate: ${flag} requires a value${flag === "--diff" ? " (ref)" : ""}` }
          i++
        }
        if (!CLI_SPEC.repeatableValueFlags.has(flag)) {
          if (valuesSeen.has(flag)) return { error: `slop-gate: duplicate option ${flag}` }
          valuesSeen.add(flag)
        }
        tokens.push({ kind: "flag", flag, value, index: i })
        continue
      }
      if (CLI_SPEC.boolFlags.has(flag)) {
        if (eq !== -1) return { error: `slop-gate: ${flag} does not take a value` }
        tokens.push({ kind: "flag", flag, index: i })
        continue
      }
      return { error: `slop-gate: unknown flag ${flag} (help: --help)` }
    }
    tokens.push({ kind: "positional", value: endOfOptions && raw.startsWith("-") ? `./${raw}` : raw, index: i })
  }
  return { tokens }
}

function validateLexedValues(tokens) {
  const positiveInteger = (v) => Number.isInteger(Number(v)) && Number(v) > 0
  const rangedInteger = (min, max) => (v) => Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max
  const validators = new Map([
    ["--format", [(v) => FORMATS.has(v), "slop-gate: --format requires text, json, sarif or agent"]],
    ["--lang", [(v) => v === "ru" || v === "en", "slop-gate: --lang requires ru or en"]],
    ["--path-base", [(v) => v === "cwd" || v === "repo", "slop-gate: --path-base requires cwd or repo"]],
    ["--hook-failure", [(v) => v === "open" || v === "closed", "slop-gate: --hook-failure requires open or closed"]],
    ["--max-file-lines", [positiveInteger, "slop-gate: --max-file-lines requires a positive integer"]],
    ["--max-dir-entries", [positiveInteger, "slop-gate: --max-dir-entries requires a positive integer"]],
    ["--max-function-lines", [positiveInteger, "slop-gate: --max-function-lines requires a positive integer"]],
    ["--clone-min-lines", [(v) => Number.isInteger(Number(v)) && Number(v) >= 4, "slop-gate: --clone-min-lines requires an integer >= 4"]],
    ["--verify-timeout-ms", [rangedInteger(1, 1200000), "slop-gate: --verify-timeout-ms requires an integer between 1 and 1200000"]],
    ["--max-age", [(v) => Number.isFinite(Number(v)) && Number(v) > 0, "slop-gate: --max-age requires a positive number of seconds"]],
    ["--max-mutants", [rangedInteger(1, 1000), "slop-gate: --max-mutants requires an integer between 1 and 1000"]],
    ["--mutation-timeout-ms", [rangedInteger(1, 1200000), "slop-gate: --mutation-timeout-ms requires an integer between 1 and 1200000"]],
    ["--challenge-ttl-ms", [rangedInteger(1000, 86400000), "slop-gate: --challenge-ttl-ms requires an integer between 1000 and 86400000"]],
  ])
  for (const token of tokens) {
    if (token.kind !== "flag" || token.value === undefined) continue
    const validator = validators.get(token.flag)
    if (validator !== undefined && !validator[0](token.value)) return validator[1]
  }
  return null
}

export function tokenizeArgv(argv) {
  const lexed = lexArgv(argv)
  if (lexed.error) return lexed
  const invalid = validateLexedValues(lexed.tokens)
  if (invalid !== null) return { error: invalid }
  return lexed
}

export function normalizeArgv(argv) {
  const lexed = tokenizeArgv(argv)
  if (lexed.error) return argv
  const out = []
  for (const token of lexed.tokens) {
    if (token.kind === "flag") {
      out.push(token.flag)
      if (token.value !== undefined) out.push(token.value)
    } else out.push(token.value)
  }
  return out
}

export function argvFromTokens(tokens) {
  const out = []
  for (const token of tokens) {
    if (token.kind === "flag") {
      out.push(token.flag)
      if (token.value !== undefined) out.push(token.value)
    } else out.push(token.value)
  }
  return out
}

export function removeValueFlag(argv, flag) {
  const idx = argv.indexOf(flag)
  if (idx === -1) return { value: undefined, rest: argv }
  return { value: argv[idx + 1], rest: [...argv.slice(0, idx), ...argv.slice(idx + 2)] }
}

function cliRelativePath(value, cwd, root) {
  if (isAbsolute(value)) return value
  const abs = resolve(cwd, value)
  const rel = relative(root, abs)
  if (rel === "") return "."
  return rel.split(sep).join("/")
}

export function adaptTokensForPathBase(tokens, mode, pathBase, cwd, root) {
  if (pathBase !== "cwd") return tokens
  const spec = mode === "scan" ? { paths: "many" } : MODE_SPEC_BY_FLAG.get(mode)
  const hasPositionals = tokens.some((token) => token.kind === "positional")
  const scoped = tokens.some((token) => token.kind === "flag" && (token.flag === "--staged" || token.flag === "--diff"))
  const out = spec?.paths === "many" ? tokens.map((token) => token.kind !== "positional" ? token : { ...token, value: cliRelativePath(token.value, cwd, root) }) : [...tokens]
  if (spec?.paths === "many" && !scoped && !hasPositionals) out.push({ kind: "positional", value: cliRelativePath(".", cwd, root), index: -1 })
  return out
}

export const FORMATS = new Set(["text", "json", "sarif", "agent"])

const OUTPUT_FLAGS = ["--strict", "--annotations", "--terse", "--format"]
const SCOPE_FLAGS = ["--staged", "--diff"]
const ARCH_FLAGS = ["--max-file-lines", "--max-dir-entries", "--max-function-lines", "--arch-engine", "--layers"]
const SCAN_FLAGS = [...OUTPUT_FLAGS, "--fix-suggestions", "--cache", "--import", "--baseline-write", "--dry-run", "--force", "--merge", "--reset"]
const SCOPABLE_MODES = new Set(["--harness", "--arch", "--integrity", "--drift", "--clones", "--ui", "--prose", "--mutate"])

export const CLI_MODE_SPECS = [
  { flag: "--install", paths: "none", flags: ["--strict", "--hook-failure", "--allow-local-paths"] },
  { flag: "--install-hooks", paths: "none", flags: ["--epistemic", "--allow-local-paths"] },
  { flag: "--install-rules", paths: "none", flags: ["--allow-local-paths"] },
  { flag: "--uninstall", paths: "none", flags: [] },
  { flag: "--uninstall-hooks", paths: "none", flags: ["--epistemic"] },
  { flag: "--uninstall-rules", paths: "none", flags: [] },
  { flag: "--fix", paths: "many", flags: ["--strict", "--dry-run"] },
  { flag: "--harness", paths: "many", flags: [...OUTPUT_FLAGS, ...SCOPE_FLAGS, ...ARCH_FLAGS, "--clone-min-lines", "--hotspots"] },
  { flag: "--arch", paths: "many", flags: [...OUTPUT_FLAGS, ...SCOPE_FLAGS, ...ARCH_FLAGS, "--clone-min-lines", "--hotspots"] },
  { flag: "--integrity", paths: "many", flags: [...OUTPUT_FLAGS, ...SCOPE_FLAGS] },
  { flag: "--drift", paths: "many", flags: [...OUTPUT_FLAGS, ...SCOPE_FLAGS] },
  { flag: "--clones", paths: "many", flags: [...OUTPUT_FLAGS, ...SCOPE_FLAGS, "--clone-min-lines", "--near-clones"] },
  { flag: "--report-unused-ignores", paths: "many", flags: OUTPUT_FLAGS },
  { flag: "--ui", paths: "many", flags: [...OUTPUT_FLAGS, ...SCOPE_FLAGS, "--before", "--kept", "--render", "--cdp"] },
  { flag: "--verify", paths: "none", flags: ["--format", "--cmd", "--receipt", "--verify-timeout-ms", "--attest", "--attest-key", "--attest-key-id", "--attest-verifier", "--attest-policy", "--challenge"] },
  { flag: "--check-receipt", paths: "none", flags: [...OUTPUT_FLAGS, "--receipt", "--max-age", "--trusted-keyring", "--expect-cmd", "--expect-policy", "--expect-challenge", "--expect-verifier", "--expect-key-id", "--challenge-store"] },
  { flag: "--dev-keygen", paths: "none", flags: ["--attest-verifier", "--key-out", "--keyring-out"] },
  { flag: "--issue-challenge", paths: "none", flags: ["--challenge-store", "--challenge-ttl-ms"] },
  { flag: "--mutate", paths: "many", flags: [...OUTPUT_FLAGS, ...SCOPE_FLAGS, "--test-cmd", "--max-mutants", "--mutation-timeout-ms"] },
  { flag: "--diff-test", paths: "none", flags: [...OUTPUT_FLAGS, "--old", "--new", "--cases"] },
  { flag: "--prose", paths: "many", flags: [...OUTPUT_FLAGS, ...SCOPE_FLAGS, "--rhythm", "--pr-body", "--commit-msg", "--input"] },
  { flag: "--stop-check", paths: "none", flags: [...OUTPUT_FLAGS, "--input", "--receipt", "--max-age", "--no-receipt-required"] },
  { flag: "--prompt-guard", paths: "none", flags: ["--input"] },
  { flag: "--trend", paths: "many", flags: [...OUTPUT_FLAGS, ...ARCH_FLAGS, "--clone-min-lines", "--hotspots", "--record", "--trend-file"] },
  { flag: "--policy", paths: "none", flags: [] },
  { flag: "--doctor", paths: "none", flags: [] },
  { flag: "--ecosystem", paths: "none", flags: ["--format"] },
  { flag: "--audit", paths: "audit", flags: [] },
  { flag: "--baseline-prune", paths: "many", flags: [...OUTPUT_FLAGS, "--import"] },
  { flag: "--bench-write", paths: "none", flags: [] },
  { flag: "--bench", paths: "none", flags: [] },
  { flag: "--detbench", paths: "none", flags: [] },
  { flag: "--stdin-path", paths: "none", flags: ["--fix-suggestions"] },
  { flag: "--mcp", paths: "none", flags: [] },
  { flag: "--pre-tool", paths: "none", flags: [] },
  { flag: "--explain", paths: "none", flags: [] },
]
const MODE_SPEC_BY_FLAG = new Map(CLI_MODE_SPECS.map((spec) => [spec.flag, spec]))
const MODE_CANONICAL_ORDER = ["scan", ...CLI_MODE_SPECS.map((spec) => spec.flag), "--staged", "--diff"]
const META_FLAGS = new Set(["--help", "--version", "--lang", "--path-base", "--self-test"])

function validModeLabels(flag) {
  const labels = []
  if (SCAN_FLAGS.includes(flag)) labels.push("scan")
  for (const spec of CLI_MODE_SPECS) if (spec.flags.includes(flag)) labels.push(spec.flag)
  return labels.length === 0 ? "no mode" : labels.join(", ")
}

function conflictingError(a, b) {
  const rank = (mode) => {
    const idx = MODE_CANONICAL_ORDER.indexOf(mode)
    return idx === -1 ? MODE_CANONICAL_ORDER.length : idx
  }
  const ordered = [a, b].sort((x, y) => rank(x) - rank(y))
  return `slop-gate: conflicting modes: ${ordered[0]} and ${ordered[1]}`
}

export function validateCommandSemantics(tokens) {
  const explicitScan = tokens[0]?.kind === "command" && tokens[0].value === "scan"
  const flags = tokens.filter((token) => token.kind === "flag").map((token) => token.flag)
  const present = new Set(flags)
  const primary = CLI_MODE_SPECS.map((spec) => spec.flag).filter((flag) => present.has(flag))
  const scope = SCOPE_FLAGS.filter((flag) => present.has(flag))
  if (scope.length === 2) return { error: conflictingError("--staged", "--diff") }
  const scopeCapable = primary.filter((flag) => SCOPABLE_MODES.has(flag))
  const scanModeFlags = scope.length > 0 && scopeCapable.length === 0 ? scope : []
  const modes = [...(explicitScan ? ["scan"] : []), ...primary, ...scanModeFlags]
  if (modes.length > 1) {
    const ordered = [...modes].sort((a, b) => MODE_CANONICAL_ORDER.indexOf(a) - MODE_CANONICAL_ORDER.indexOf(b))
    return { error: conflictingError(ordered[0], ordered[1]) }
  }
  const mode = primary[0] ?? (scanModeFlags.length > 0 ? "scan-diff" : "scan")
  const spec = mode === "scan" ? { flag: "scan", paths: "many", flags: SCAN_FLAGS } : mode === "scan-diff" ? { flag: "scan-diff", paths: "none", flags: [...OUTPUT_FLAGS, "--fix-suggestions", "--import", ...scope] } : MODE_SPEC_BY_FLAG.get(mode)
  const allowed = new Set(spec.flags)
  if (mode === "scan") allowed.add("--staged").add("--diff")
  if (scopeCapable.includes(mode)) for (const flag of scope) allowed.add(flag)
  for (const flag of flags) {
    if (META_FLAGS.has(flag) || flag === mode) continue
    if (!allowed.has(flag)) return { error: `slop-gate: ${flag} is only valid with ${validModeLabels(flag)}` }
  }
  if (present.has("--dry-run") && mode !== "--fix" && !(mode === "scan" && present.has("--baseline-write"))) return { error: "slop-gate: --dry-run is only valid with --fix or --baseline-write" }
  for (const flag of ["--force", "--merge", "--reset"]) {
    if (present.has(flag) && !(mode === "scan" && present.has("--baseline-write"))) return { error: `slop-gate: ${flag} is only valid with --baseline-write` }
  }
  const positionals = tokens.filter((token) => token.kind === "positional").map((token) => token.value)
  if (mode === "--audit") {
    if (positionals.length > 1) return { error: "slop-gate: --audit accepts at most one positive integer" }
    if (positionals.length === 1 && (!Number.isInteger(Number(positionals[0])) || Number(positionals[0]) <= 0)) return { error: "slop-gate: --audit accepts at most one positive integer" }
  } else if (spec.paths === "none" && positionals.length > 0) {
    return { error: `slop-gate: ${mode} does not accept positional arguments` }
  }
  return { mode, explicitScan, positionals, scope }
}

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

export function consumeFlagValue(argv, flag) {
  const idx = argv.indexOf(flag)
  if (idx === -1) return { found: false, value: null, rest: argv }
  const value = argv[idx + 1]
  if (value === undefined || value.startsWith("--")) return { found: true, value: undefined, rest: argv }
  return { found: true, value, rest: [...argv.slice(0, idx), ...argv.slice(idx + 2)] }
}

