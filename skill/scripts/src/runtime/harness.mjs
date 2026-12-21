import { assertStagedConsistency } from "../gate/staged-consistency.mjs"
import { resolve } from "node:path"
import { gitDiffRef, gitStagedDiff, gitToplevel, scanFiles } from "./git.mjs"
import { collectDiffFindings } from "../gate/diffgate.mjs"
import { applyRuleConfig, configOptions, loadConfig } from "./config.mjs"
import { genContext } from "../generated.mjs"
import { loadPolicyFromRef, policyGenContext } from "../gate/policy.mjs"
import { loadBaseline, maskBaselined } from "../baseline.mjs"
import { createScanCoverage, failsGate, mergeTestCoverage, printFindings } from "./report.mjs"
import { supportsColor } from "./picture.mjs"
import { checkIntegrityDiff, checkIntegrityFiles, parseDiffChanges } from "../integrity/checks.mjs"
import { checkUnusedIgnores } from "../integrity/unused-ignores.mjs"
import { checkArch, DEFAULT_MAX_DIR_ENTRIES, DEFAULT_MAX_FILE_SLOC, DEFAULT_MAX_FUNCTION_SLOC, isDeslopPleaseAvailable, runDeslopPleaseBridge } from "../arch/checks.mjs"
import { checkDrift } from "../drift/checks.mjs"
import { checkClones, computeCloneMetrics, DEFAULT_CLONE_MIN_LINES } from "../clone/checks.mjs"
import { checkUi, collectUiFiles } from "../layers/ui/checks.mjs"
import { captureUiSnapshot, compareUiSnapshots, loadUiSnapshot, writeUiSnapshot } from "../layers/ui/snapshot.mjs"
import { runCdpRenderAudit } from "../layers/ui/render.mjs"
import { checkReceipt, runVerifyCommand } from "../layers/verify/receipt.mjs"
import { runMutationTest } from "../layers/verify/mutate.mjs"
import { selectMutationChanges } from "../layers/verify/mutation-diff.mjs"
import { checkProse, checkProseText } from "../layers/prose/checks.mjs"
import { checkTestFiles, emitTestCoverageWarning } from "../layers/test/checks.mjs"
import { checkMetaArtifactText } from "../layers/meta/checks.mjs"
import { evaluateStopCheck } from "../integrity/stop-check.mjs"
import { T } from "./i18n.mjs"
import { readInputStream } from "../gate/input.mjs"
import { readRequiredUtf8Text } from "../ops/file-state/text-snapshot.mjs"
import { createScanContext } from "./scan-context.mjs"

function resolveDiffInput(root, { staged = false, diffRef = null } = {}) {
  if (!staged && !diffRef) return { diff: null, changedFiles: null, notRepo: false }
  const diff = staged ? gitStagedDiff(root) : gitDiffRef(diffRef, root)
  if (diff === null) return { diff: null, changedFiles: null, notRepo: true }
  const changes = parseDiffChanges(diff)
  if (staged) assertStagedConsistency(root, changes)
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
    if (Buffer.byteLength(trimmed, "utf8") > 4 * 1024 * 1024 || trimmed.includes("\0")) throw new Error("--layers input exceeds limits or contains NUL")
    const parsed = JSON.parse(trimmed)
    if (!Array.isArray(parsed)) throw new Error("--layers must be a JSON array")
    return parsed
  }
  const abs = resolve(root, trimmed)
  const parsed = JSON.parse(readRequiredUtf8Text(abs, "--layers file").replace(/^\ufeff/, ""))
  if (!Array.isArray(parsed)) throw new Error("--layers file must contain a JSON array")
  return parsed
}

function prepareContext(opts, needLayers = false) {
  const root = gitToplevel(process.cwd())
  let policy = null
  if (opts.policyRef) {
    try {
      policy = loadPolicyFromRef(root, opts.policyRef)
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      return { exit: 2 }
    }
  }
  let config
  try {
    config = policy !== null ? policy.config : loadConfig(root)
  } catch (error) {
    console.error(error.message)
    return { exit: 2 }
  }
  let layers = []
  if (needLayers) {
    try {
      layers = opts.layers ? loadLayersArg(root, opts.layers) : (config?.archLayers ?? [])
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      return { exit: 2 }
    }
  }
  let diffInfo
  try {
    diffInfo = resolveDiffInput(root, opts)
  } catch (error) {
    console.error(T("gitError", error.message))
    return { exit: 2 }
  }
  if (diffInfo.notRepo) {
    console.log(opts.staged ? T("notGitStaged") : T("notGitDiff"))
    return { exit: 0 }
  }
  return { exit: null, root, config, layers, diffInfo, excludePaths: config?.excludePaths ?? [], genCtx: policy !== null ? policyGenContext(policy, config) : genContext(root, config), policy }
}

function finishHarness(findings, config, opts, coverage = null) {
  const configured = applyRuleConfig(findings, config)
  printFindings(configured, opts.format ?? "text", opts.strict === true, opts.annotations === true, { terse: opts.terse === true, coverage })
  return failsGate(configured, opts.strict === true) ? 1 : 0
}

function archOptions(ctx, opts) {
  return {
    excludePaths: ctx.excludePaths,
    genCtx: ctx.genCtx,
    maxFileLines: opts.maxFileLines ?? ctx.config?.archMaxFileLines ?? DEFAULT_MAX_FILE_SLOC,
    maxDirEntries: opts.maxDirEntries ?? ctx.config?.archMaxDirEntries ?? DEFAULT_MAX_DIR_ENTRIES,
    maxFunctionLines: opts.maxFunctionLines ?? ctx.config?.archMaxFunctionLines ?? DEFAULT_MAX_FUNCTION_SLOC,
    allowCycles: ctx.config?.archAllowCycles ?? [],
    changedFiles: ctx.diffInfo.changedFiles,
    layers: ctx.layers,
    forbiddenCapabilities: ctx.config?.archForbiddenCapabilities ?? [],
    hotspots: opts.hotspots === true,
    color: opts.format === "text" && supportsColor(),
  }
}

export function cmdArch(paths, opts = {}) {
  const ctx = prepareContext(opts, true)
  if (ctx.exit !== null) return ctx.exit
  const engine = opts.archEngine ?? "native"
  let findings = []
  if (engine === "deslop-please" || (engine === "auto" && isDeslopPleaseAvailable())) {
    const bridged = runDeslopPleaseBridge(ctx.root)
    if (bridged !== null) findings = bridged
    else if (engine === "deslop-please") {
      console.error(T("deslopMissing"))
      return 2
    }
  }
  if (findings.length === 0 && engine !== "deslop-please") {
    try {
      const aOpts = archOptions(ctx, opts)
      if (opts.hotspots === true) {
        const cm = computeCloneMetrics(paths, ctx.root, {
          excludePaths: ctx.excludePaths,
          genCtx: ctx.genCtx,
          minLines: opts.cloneMinLines ?? ctx.config?.cloneMinLines ?? DEFAULT_CLONE_MIN_LINES,
        })
        aOpts.cloneDensityPct = cm.cloneDensityPct
      }
      findings = checkArch(paths, ctx.root, aOpts)
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      return 2
    }
  }
  return finishHarness(findings, ctx.config, opts)
}

export function cmdIntegrity(paths, opts = {}) {
  const ctx = prepareContext(opts, false)
  if (ctx.exit !== null) return ctx.exit
  try {
    const findings =
      ctx.diffInfo.diff !== null
        ? checkIntegrityDiff(ctx.diffInfo.diff, ctx.root, { excludePaths: ctx.excludePaths, genCtx: ctx.genCtx })
        : checkIntegrityFiles(paths, ctx.root, { excludePaths: ctx.excludePaths, genCtx: ctx.genCtx })
    return finishHarness(findings, ctx.config, opts)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
}

export function cmdDrift(paths, opts = {}) {
  const ctx = prepareContext(opts, false)
  if (ctx.exit !== null) return ctx.exit
  try {
    const findings = checkDrift(paths, ctx.root, {
      excludePaths: ctx.excludePaths,
      genCtx: ctx.genCtx,
      changedFiles: ctx.diffInfo.changedFiles,
      knownFlags: opts.knownFlags,
      contextTokenWarn: ctx.config?.contextTokenWarn ?? undefined,
      contextTokenError: ctx.config?.contextTokenError ?? undefined,
      metaArtifactPaths: ctx.config?.metaArtifactPaths ?? [],
    })
    return finishHarness(findings, ctx.config, opts)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
}

export function cmdClones(paths, opts = {}) {
  const ctx = prepareContext(opts, false)
  if (ctx.exit !== null) return ctx.exit
  try {
    const findings = checkClones(paths, ctx.root, {
      excludePaths: ctx.excludePaths,
      genCtx: ctx.genCtx,
      minLines: opts.cloneMinLines ?? ctx.config?.cloneMinLines ?? DEFAULT_CLONE_MIN_LINES,
      changedFiles: ctx.diffInfo.changedFiles,
      detectDrift: opts.nearClones === true,
    })
    return finishHarness(findings, ctx.config, opts)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
}

export function cmdUnusedIgnores(paths, opts = {}) {
  const ctx = prepareContext(opts, false)
  if (ctx.exit !== null) return ctx.exit
  try {
    const findings = checkUnusedIgnores(paths, ctx.root, {
      excludePaths: ctx.excludePaths,
      genCtx: ctx.genCtx,
      commentOptions: configOptions(ctx.config),
      forbiddenCapabilities: ctx.config?.archForbiddenCapabilities ?? [],
    })
    return finishHarness(findings, ctx.config, opts)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
}

export function cmdUi(paths, opts = {}) {
  const ctx = prepareContext(opts, false)
  if (ctx.exit !== null) return ctx.exit
  if (opts.uiBefore) {
    try {
      const files = collectUiFiles(paths, ctx.root, ctx.excludePaths)
      const snapshot = captureUiSnapshot(files, ctx.root)
      const outPath = resolve(ctx.root, opts.uiBefore)
      writeUiSnapshot(outPath, snapshot)
      console.log(T("uiSnapshotWritten", opts.uiBefore, Object.keys(snapshot.files).length))
      return 0
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      return 2
    }
  }
  const findings = []
  try {
    findings.push(
      ...checkUi(paths, ctx.root, {
        excludePaths: ctx.excludePaths,
        genCtx: ctx.genCtx,
        changedFiles: ctx.diffInfo.changedFiles,
        uiAllowTokens: ctx.config?.uiAllowTokens ?? [],
      }),
    )
    if (opts.uiKept) {
      const beforePath = resolve(ctx.root, opts.uiKept)
      const beforeSnap = loadUiSnapshot(beforePath)
      const files = collectUiFiles(paths, ctx.root, ctx.excludePaths)
      const afterSnap = captureUiSnapshot(files, ctx.root)
      findings.push(...compareUiSnapshots(beforeSnap, afterSnap))
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  if (opts.uiRender) {
    return runCdpRenderAudit(opts.uiRender, { cdpUrl: opts.uiCdp ?? null })
      .then((renderFindings) => finishHarness([...findings, ...renderFindings], ctx.config, opts))
      .catch((error) => {
        console.error(error instanceof Error ? error.message : String(error))
        return 2
      })
  }
  return finishHarness(findings, ctx.config, opts)
}

export async function cmdVerify(opts = {}) {
  const ctx = prepareContext(opts, false)
  if (ctx.exit !== null) return ctx.exit
  if (!opts.verifyCmd) {
    console.error(T("verifyRequiresCmd"))
    return 2
  }
  try {
    const res = await runVerifyCommand(opts.verifyCmd, ctx.root, {
      excludePaths: ctx.excludePaths,
      receiptPath: opts.receiptPath ?? null,
      timeoutMs: opts.verifyTimeoutMs,
    })
    if (res.stdout) process.stdout.write(res.stdout)
    if (res.stderr) process.stderr.write(res.stderr)
    console.log(
      T("verifyReceiptSummary", res.exitCode === 0 ? "PASS" : "FAIL", res.exitCode, res.receipt.treeHash.slice(0, 12), res.receipt.fileCount, opts.receiptPath ?? ".stop-ai-slop/receipt.json"),
    )
    return res.exitCode === 0 ? 0 : 1
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
}

export function cmdCheckReceipt(opts = {}) {
  const ctx = prepareContext(opts, false)
  if (ctx.exit !== null) return ctx.exit
  try {
    const res = checkReceipt(ctx.root, {
      excludePaths: ctx.excludePaths,
      receiptPath: opts.receiptPath ?? null,
      maxAgeSec: opts.maxAgeSec,
    })
    // An explicit receipt check must not turn an invalid receipt into success.
    return finishHarness(res.findings, null, opts)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
}

export async function cmdMutate(paths, opts = {}) {
  const ctx = prepareContext({ ...opts, staged: false, diffRef: null }, false)
  if (ctx.exit !== null) return ctx.exit
  try {
    const res = await runMutationTest(paths, ctx.root, {
      testCmd: opts.testCmd,
      maxMutants: opts.maxMutants,
      timeoutMs: opts.mutationTimeoutMs,
      excludePaths: ctx.excludePaths,
      selection: selectMutationChanges(ctx.root, { staged: opts.staged, diffRef: opts.diffRef, excludePaths: ctx.excludePaths }),
      staged: opts.staged,
    })
    if (opts.format === "text" || opts.format === undefined) {
      if (res.noop) console.log(T("mutateNoop"))
      if (res.scopedLines !== null && res.scopedLines !== undefined && !res.noop) {
        console.log(T("mutateTotal", res.total, res.scopedLines))
      }
      if (res.truncated) {
        console.log(T("mutateTruncated", res.total))
      }
      if (!res.noop) console.log(T("mutateSummary", res.killed, res.total, res.score, res.survived))
    }
    return finishHarness(res.findings, ctx.config, opts)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
}

export async function cmdProse(paths, opts = {}) {
  if (opts.prBody === true && opts.commitMsg === true) {
    console.error(T("conflictingModes", "--pr-body", "--commit-msg"))
    return 2
  }
  const ctx = prepareContext(opts, false)
  if (ctx.exit !== null) return ctx.exit
  const proseOpts = {
    excludePaths: ctx.excludePaths,
    genCtx: ctx.genCtx,
    changedFiles: ctx.diffInfo.changedFiles,
    protectTerms: ctx.config?.proseProtectTerms ?? [],
    rhythm: opts.proseRhythm === true || ctx.config?.proseRhythm === true,
    prBody: opts.prBody === true,
    commitMsg: opts.commitMsg === true,
  }
  try {
    const checkRawArtifact = (rel, text) => {
      const findings = checkProseText(rel, text, proseOpts)
      const metaKind = opts.commitMsg === true ? "commit" : opts.prBody === true ? "pr" : null
      if (metaKind !== null) findings.push(...checkMetaArtifactText(rel, text, { kind: metaKind }))
      return findings
    }
    let findings
    if ((opts.prBody || opts.commitMsg) && opts.inputPath) {
      const abs = resolve(ctx.root, opts.inputPath)
      findings = checkRawArtifact(opts.inputPath, readRequiredUtf8Text(abs, "--input file"))
    } else if ((opts.prBody || opts.commitMsg) && paths.length === 1 && paths[0] === ".") {
      const stdinText = await readInputStream(process.stdin)
      findings = checkRawArtifact(opts.prBody ? "<pr-body>" : "<commit-msg>", stdinText)
    } else {
      findings = checkProse(paths, ctx.root, proseOpts)
    }
    return finishHarness(findings, ctx.config, opts)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
}

export async function cmdStopCheck(opts = {}) {
  const ctx = prepareContext(opts, false)
  if (ctx.exit !== null) return ctx.exit
  try {
    const raw = opts.inputPath ? readRequiredUtf8Text(resolve(ctx.root, opts.inputPath), "--input file") : await readInputStream(process.stdin)
    const res = evaluateStopCheck(raw, ctx.root, {
      excludePaths: ctx.excludePaths,
      receiptPath: opts.receiptPath ?? null,
      maxAgeSec: opts.maxAgeSec,
      requireReceipt: opts.noReceiptRequired !== true,
    })
    return finishHarness(res.findings, ctx.config, opts)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
}

export function cmdHarness(paths, opts = {}) {
  const ctx = prepareContext(opts, true)
  if (ctx.exit !== null) return ctx.exit
  const findings = []
  const coverage = createScanCoverage(ctx.config, {
    harnessLayers: ["test", "integrity", "arch", "drift", "clone"],
    includeDiffOnly: ctx.diffInfo.diff !== null,
  })
  const scanContext = createScanContext({ paths, root: ctx.root, excludePaths: ctx.excludePaths, genCtx: ctx.genCtx, options: configOptions(ctx.config), coverage })
  try {
    if (ctx.diffInfo.diff !== null) {
      findings.push(...collectDiffFindings(ctx.diffInfo.diff, ctx.root, ctx.config, ctx.genCtx, scanContext, coverage, ctx.policy === null || ctx.policy === undefined ? null : { baselineText: ctx.policy.baselineText, baselineLabel: ctx.policy.baselineLabel }))
      findings.push(...checkIntegrityDiff(ctx.diffInfo.diff, ctx.root, { excludePaths: ctx.excludePaths, genCtx: ctx.genCtx, scanContext }))
    } else {
      const files = scanContext.codeFiles()
      const commentRaw = applyRuleConfig(scanFiles(files, ctx.root, scanContext.detectOptions, ctx.genCtx, scanContext, coverage), ctx.config)
      findings.push(...maskBaselined(loadBaseline(ctx.root), commentRaw))
      findings.push(...checkIntegrityFiles(paths, ctx.root, { excludePaths: ctx.excludePaths, genCtx: ctx.genCtx, scanContext }))
      const testLayer = checkTestFiles(files, ctx.root, { excludePaths: ctx.excludePaths, genCtx: ctx.genCtx, scanContext })
      findings.push(...testLayer.findings)
      mergeTestCoverage(coverage, testLayer.coverage)
      emitTestCoverageWarning(testLayer.coverage)
    }
    findings.push(...checkArch(paths, ctx.root, { ...archOptions(ctx, opts), scanContext }))
    findings.push(
      ...checkDrift(paths, ctx.root, {
        excludePaths: ctx.excludePaths,
        genCtx: ctx.genCtx,
        changedFiles: ctx.diffInfo.changedFiles,
        knownFlags: opts.knownFlags,
        contextTokenWarn: ctx.config?.contextTokenWarn ?? undefined,
        contextTokenError: ctx.config?.contextTokenError ?? undefined,
        metaArtifactPaths: ctx.config?.metaArtifactPaths ?? [],
        scanContext,
      }),
    )
    findings.push(
      ...checkClones(paths, ctx.root, {
        excludePaths: ctx.excludePaths,
        genCtx: ctx.genCtx,
        minLines: opts.cloneMinLines ?? ctx.config?.cloneMinLines ?? DEFAULT_CLONE_MIN_LINES,
        changedFiles: ctx.diffInfo.changedFiles,
        scanContext,
      }),
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  return finishHarness(findings, ctx.config, opts, coverage)
}
