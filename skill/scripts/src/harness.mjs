import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { gitDiffRef, gitStagedDiff, gitToplevel, collectFiles, scanFiles, parseUnifiedDiff, consecutiveRuns } from "./git.mjs"
import { applyRuleConfig, configOptions, loadConfig } from "./config.mjs"
import { genContext, isGeneratedFile } from "./generated.mjs"
import { loadBaseline, maskBaselined } from "./baseline.mjs"
import { failsGate, printFindings } from "./report.mjs"
import { supportsColor } from "./picture.mjs"
import { SECURITY_RULES } from "./rules.mjs"
import { CLI_SKIPPED_SEGMENTS, PROFILES, profileFor } from "./profiles.mjs"
import { detectCommentSlop, fileSuppressIds, isCodePath } from "./detect.mjs"
import { readDisk } from "./diskio.mjs"
import { isExcludedPath } from "./paths.mjs"
import { checkIntegrityDiff, checkIntegrityFiles, parseDiffChanges } from "./integrity/checks.mjs"
import { checkArch, DEFAULT_MAX_DIR_ENTRIES, DEFAULT_MAX_FILE_SLOC, isDeslopPleaseAvailable, runDeslopPleaseBridge } from "./arch/checks.mjs"
import { checkDrift } from "./drift/checks.mjs"
import { T } from "./i18n.mjs"

function resolveDiffInput(root, { staged = false, diffRef = null } = {}) {
  if (!staged && !diffRef) return { diff: null, changedFiles: null, notRepo: false }
  const diff = staged ? gitStagedDiff(root) : gitDiffRef(diffRef, root)
  if (diff === null) return { diff: null, changedFiles: null, notRepo: true }
  const changes = parseDiffChanges(diff)
  const changedFiles = new Set()
  for (const [rel, entry] of changes) {
    if (!entry.isDeleted) changedFiles.add(rel)
  }
  return { diff, changedFiles, notRepo: false }
}

function loadLayersArg(root, layersArg) {
  if (!layersArg) return []
  const trimmed = layersArg.trim()
  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed)
    if (!Array.isArray(parsed)) throw new Error("--layers must be a JSON array")
    return parsed
  }
  const abs = resolve(root, trimmed)
  if (!existsSync(abs)) throw new Error(T("pathMissing", trimmed))
  const parsed = JSON.parse(readFileSync(abs, "utf8"))
  if (!Array.isArray(parsed)) throw new Error("--layers file must contain a JSON array")
  return parsed
}

function commentFindingsFromDiff(diffText, root, config, genCtx) {
  const findings = []
  const excludePaths = config?.excludePaths ?? []
  const options = configOptions(config)
  for (const [file, lines] of parseUnifiedDiff(diffText)) {
    if (!isCodePath(file, [...CLI_SKIPPED_SEGMENTS])) continue
    if (isExcludedPath(file, excludePaths)) continue
    const disk = readDisk(resolve(root, file))
    if (typeof disk === "string" && disk.slice(0, 8192).includes("\u0000")) continue
    const profile = profileFor(file) ?? PROFILES.legacy
    const fileIds = fileSuppressIds(lines.map((l) => l.text), profile)
    const visible = []
    for (const run of consecutiveRuns(lines)) {
      for (const v of detectCommentSlop(run.map((r) => r.text), profile, true, fileIds, options)) {
        visible.push({ rel: file, ...v, lineNo: run[0].lineNo + v.lineNo - 1 })
      }
    }
    const genText = typeof disk === "string" ? disk : lines.map((l) => l.text).join("\n")
    for (const v of isGeneratedFile(file, genText, genCtx) ? visible.filter((f) => SECURITY_RULES.has(f.rule)) : visible) {
      findings.push(v)
    }
  }
  const baseline = loadBaseline(root)
  return maskBaselined(baseline, applyRuleConfig(findings, config))
}

export function cmdArch(paths, opts = {}) {
  const root = gitToplevel(process.cwd())
  let config
  try {
    config = loadConfig(root)
  } catch (error) {
    console.error(error.message)
    return 2
  }
  let layers = []
  try {
    layers = loadLayersArg(root, opts.layers)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  let diffInfo
  try {
    diffInfo = resolveDiffInput(root, opts)
  } catch (error) {
    console.error(T("gitError", error.message))
    return 2
  }
  if (diffInfo.notRepo) {
    console.log(opts.staged ? T("notGitStaged") : T("notGitDiff"))
    return 0
  }

  const engine = opts.archEngine ?? "native"
  let findings = []
  if (engine === "deslop-please" || (engine === "auto" && isDeslopPleaseAvailable())) {
    const bridged = runDeslopPleaseBridge(root)
    if (bridged !== null) {
      findings = bridged
    } else if (engine === "deslop-please") {
      console.error("slop-gate: deslop-please not found in PATH")
      return 2
    }
  }

  if (findings.length === 0 && engine !== "deslop-please") {
    try {
      findings = checkArch(paths, root, {
        excludePaths: config?.excludePaths ?? [],
        genCtx: genContext(root, config),
        maxFileLines: opts.maxFileLines ?? DEFAULT_MAX_FILE_SLOC,
        maxDirEntries: opts.maxDirEntries ?? DEFAULT_MAX_DIR_ENTRIES,
        changedFiles: diffInfo.changedFiles,
        layers,
        color: opts.format === "text" && supportsColor(),
      })
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      return 2
    }
  }

  printFindings(findings, opts.format ?? "text", opts.strict === true, opts.annotations === true)
  return failsGate(findings, opts.strict === true) ? 1 : 0
}

export function cmdIntegrity(paths, opts = {}) {
  const root = gitToplevel(process.cwd())
  let config
  try {
    config = loadConfig(root)
  } catch (error) {
    console.error(error.message)
    return 2
  }
  let diffInfo
  try {
    diffInfo = resolveDiffInput(root, opts)
  } catch (error) {
    console.error(T("gitError", error.message))
    return 2
  }
  if (diffInfo.notRepo) {
    console.log(opts.staged ? T("notGitStaged") : T("notGitDiff"))
    return 0
  }

  const excludePaths = config?.excludePaths ?? []
  const genCtx = genContext(root, config)
  let findings
  try {
    findings =
      diffInfo.diff !== null
        ? checkIntegrityDiff(diffInfo.diff, root, { excludePaths, genCtx })
        : checkIntegrityFiles(paths, root, { excludePaths, genCtx })
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }

  printFindings(findings, opts.format ?? "text", opts.strict === true, opts.annotations === true)
  return failsGate(findings, opts.strict === true) ? 1 : 0
}

export function cmdDrift(paths, opts = {}) {
  const root = gitToplevel(process.cwd())
  let config
  try {
    config = loadConfig(root)
  } catch (error) {
    console.error(error.message)
    return 2
  }
  let diffInfo
  try {
    diffInfo = resolveDiffInput(root, opts)
  } catch (error) {
    console.error(T("gitError", error.message))
    return 2
  }
  if (diffInfo.notRepo) {
    console.log(opts.staged ? T("notGitStaged") : T("notGitDiff"))
    return 0
  }

  let findings
  try {
    findings = checkDrift(paths, root, {
      excludePaths: config?.excludePaths ?? [],
      genCtx: genContext(root, config),
      changedFiles: diffInfo.changedFiles,
    })
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }

  printFindings(findings, opts.format ?? "text", opts.strict === true, opts.annotations === true)
  return failsGate(findings, opts.strict === true) ? 1 : 0
}

export function cmdHarness(paths, opts = {}) {
  const root = gitToplevel(process.cwd())
  let config
  try {
    config = loadConfig(root)
  } catch (error) {
    console.error(error.message)
    return 2
  }
  let layers = []
  try {
    layers = loadLayersArg(root, opts.layers)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  let diffInfo
  try {
    diffInfo = resolveDiffInput(root, opts)
  } catch (error) {
    console.error(T("gitError", error.message))
    return 2
  }
  if (diffInfo.notRepo) {
    console.log(opts.staged ? T("notGitStaged") : T("notGitDiff"))
    return 0
  }

  const excludePaths = config?.excludePaths ?? []
  const genCtx = genContext(root, config)
  const findings = []

  try {
    if (diffInfo.diff !== null) {
      findings.push(...commentFindingsFromDiff(diffInfo.diff, root, config, genCtx))
      findings.push(...checkIntegrityDiff(diffInfo.diff, root, { excludePaths, genCtx }))
    } else {
      const files = collectFiles(paths, root, excludePaths)
      const commentRaw = applyRuleConfig(scanFiles(files, root, configOptions(config), genCtx), config)
      findings.push(...maskBaselined(loadBaseline(root), commentRaw))
      findings.push(...checkIntegrityFiles(paths, root, { excludePaths, genCtx }))
    }
    findings.push(
      ...checkArch(paths, root, {
        excludePaths,
        genCtx,
        maxFileLines: opts.maxFileLines ?? DEFAULT_MAX_FILE_SLOC,
        maxDirEntries: opts.maxDirEntries ?? DEFAULT_MAX_DIR_ENTRIES,
        changedFiles: diffInfo.changedFiles,
        layers,
        color: opts.format === "text" && supportsColor(),
      }),
    )
    findings.push(
      ...checkDrift(paths, root, {
        excludePaths,
        genCtx,
        changedFiles: diffInfo.changedFiles,
      }),
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }

  printFindings(findings, opts.format ?? "text", opts.strict === true, opts.annotations === true)
  return failsGate(findings, opts.strict === true) ? 1 : 0
}
