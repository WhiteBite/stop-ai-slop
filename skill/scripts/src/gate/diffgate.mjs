import { join } from "node:path"
import { isExcludedPath } from "../runtime/paths.mjs"
import { CLI_SKIPPED_SEGMENTS, inlineMarkerAt, isCommentLine } from "../profiles.mjs"
import { detectCommentSlop, detectSecuritySlop, fileSuppressIds, isCodePath, postImageSuppressions, suppressedByPostImage } from "../detect.mjs"
import { parseDirective } from "../layers/shared/suppression.mjs"
import { readDisk } from "../runtime/diskio.mjs"
import { applyRuleConfig, configOptions } from "../runtime/config.mjs"
import { loadBaseline, parseBaselineText } from "../baseline.mjs"
import { createScanCoverage, dedupeFindings, failsGate, findingDedupKey, mergeTestCoverage, noteFileScanned, noteFileSkipped, printFindings } from "../runtime/report.mjs"
import { printFixSuggestions } from "../ops/fixsuggest.mjs"
import { consecutiveRuns, generatedVisible, parseUnifiedDiff, scanProfile } from "../runtime/git.mjs"
import { loadMergedImportFindings } from "../ops/import.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { T } from "../runtime/i18n.mjs"
import { analyzeTestFiles, checkTestFile, emitTestCoverageWarning, isTestFilePath } from "../layers/test/checks.mjs"
import { checkChmodWorldWritable, checkComposeObsoleteVersion, checkGhaTemplateInjection, isComposeFilePath, isDockerfilePath, isGhaWorkflowPath, isShellScriptPath, workflowShellLines } from "../layers/infra/checks.mjs"
import { appendScanAudit, scanAuditEnabled } from "./audit.mjs"

const DIRECTIVE_TOKEN = "stop-ai-slop-ignore-"
// counterfactual rescan neutralizes directive lines so nothing inside the run can suppress
const neutralizeDirectives = (runLines, profile) =>
  runLines.map((line) => {
    if (!line.includes(DIRECTIVE_TOKEN)) return line
    if (isCommentLine(line, profile)) return ""
    const m = inlineMarkerAt(line, profile)
    if (m !== null) return line.slice(0, m.idx).trimEnd()
    return line
  })

const directiveOnLine = (line, profile) => {
  if (!line.includes(DIRECTIVE_TOKEN)) return null
  let body = null
  if (isCommentLine(line, profile)) body = line.trim().replace(/^(?:\/\/+|#+|--+|;+|%+|\/\*+|\*+|<!--+)\s*/, "")
  else {
    const m = inlineMarkerAt(line, profile)
    if (m !== null) body = line.slice(m.idx + m.marker.length)
  }
  return body === null ? null : parseDirective(body)
}

export function collectDiffFindings(diffText, root, config = null, genCtx = null, scan = null, coverage = null, baselinePolicy = null) {
  const findings = []
  const excludePaths = config?.excludePaths ?? []
  const options = configOptions(config)
  for (const [file, lines] of parseUnifiedDiff(diffText)) {
    if (!isCodePath(file, [...CLI_SKIPPED_SEGMENTS])) {
      noteFileSkipped(coverage, "nonCode")
      continue
    }
    if (isExcludedPath(file, excludePaths)) {
      noteFileSkipped(coverage, "excluded")
      continue
    }
    const abs = join(root, file)
    let disk = null, inputSkipped = null
    if (scan !== null) {
      try {
        const input = scan.record(abs)
        disk = input.rawText
        inputSkipped = input.skipped ?? null
      } catch (error) {
        if (error?.code !== "ENOENT") throw error
      }
    } else disk = readDisk(abs)
    if (typeof disk === "string" && disk.slice(0, 8192).includes("\u0000")) {
      noteFileSkipped(coverage, "binary")
      continue
    }
    const profile = scanProfile(file)
    const fileOptions = { ...(options ?? {}), filePath: file }
    const genText = typeof disk === "string" ? disk : lines.map((l) => l.text).join("\n")
    const generated = isGeneratedFile(file, genText, genCtx)
    // inputSkipped means the full post-image rule set did not run; added diff lines still scan.
    if (inputSkipped !== null) noteFileSkipped(coverage, inputSkipped === "nul" ? "binary" : inputSkipped)
    else if (generated) noteFileSkipped(coverage, "generatedExempt")
    else noteFileScanned(coverage)
    // post-image directives use absolute line numbers, so pre-existing valid suppressions cover added lines
    const diskLines = typeof disk === "string" ? disk.replaceAll("\r\n", "\n").split("\n") : null
    const postImage = diskLines === null ? null : postImageSuppressions(diskLines, profile)
    const fallbackIds = fileSuppressIds(lines.map((l) => l.text), profile, "legacy", true)
    const fileIds = postImage !== null && postImage.fileScoped !== null ? postImage.fileScoped : fallbackIds
    const addedLineNos = new Set(lines.map((l) => l.lineNo))
    const outsideKeys = new Set()
    if (diskLines !== null) {
      const postImageFindings = generated ? detectSecuritySlop(diskLines, profile, false, null) : detectCommentSlop(diskLines, profile, false, null, fileOptions)
      for (const pf of postImageFindings) {
        if (!addedLineNos.has(pf.lineNo)) outsideKeys.add(findingDedupKey({ rel: file, ...pf }))
      }
    }
    const visible = []
    const suppressed = []
    for (const run of consecutiveRuns(lines)) {
      const runLines = run.map((r) => r.text)
      const detected = generated ? detectSecuritySlop(runLines, profile, true, fileIds) : detectCommentSlop(runLines, profile, true, fileIds, fileOptions)
      const runVisible = []
      for (const v of detected) {
        const absNo = run[0].lineNo + v.lineNo - 1
        if (v.rule !== "vend/self-suppression" && postImage !== null && suppressedByPostImage(postImage, v.rule, absNo)) {
          suppressed.push({ ...v, lineNo: absNo })
          continue
        }
        runVisible.push({ rel: file, ...v, lineNo: absNo })
      }
      if (!generated) {
        // counterfactual: same lines with directives neutralized - what fires when nothing suppresses
        const counterfactual = detectCommentSlop(neutralizeDirectives(runLines, profile), profile, true, null, fileOptions)
        const visibleKeys = new Set(runVisible.map((v) => `${v.rule} ${v.lineNo}`))
        for (const cf of counterfactual) {
          if (cf.rule === "vend/self-suppression") continue
          const absNo = run[0].lineNo + cf.lineNo - 1
          if (!visibleKeys.has(`${cf.rule} ${absNo}`) && !suppressed.some((x) => x.rule === cf.rule && x.lineNo === absNo)) {
            suppressed.push({ ...cf, lineNo: absNo })
          }
        }
      }
      for (const v of runVisible) {
        if (!outsideKeys.has(findingDedupKey(v))) visible.push(v)
      }
    }
    for (const v of generatedVisible(visible, file, genText, genCtx)) {
      findings.push(v)
    }
    // test-layer rules evaluate the post-image file, scoped to lines this diff actually added
    if (!generated && typeof disk === "string" && isTestFilePath(file)) {
      const memoryScan = { scanRel: () => file, text: () => disk, generated: () => false }
      const testInput = analyzeTestFiles([abs], root, { excludePaths, genCtx, scanContext: memoryScan })
      mergeTestCoverage(coverage, testInput.coverage)
      emitTestCoverageWarning(testInput.coverage)
      for (const tf of checkTestFile(file, disk, { onlyLines: addedLineNos, analysis: testInput.analyses[0]?.analysis })) {
        findings.push(tf)
      }
    }
    if (!generated && typeof disk === "string" && isComposeFilePath(file)) {
      findings.push(...checkComposeObsoleteVersion(file, disk, { onlyLines: addedLineNos }))
    }
    if (!generated && typeof disk === "string" && isGhaWorkflowPath(file)) {
      findings.push(...checkGhaTemplateInjection(file, disk, { onlyLines: addedLineNos }))
      const shellLines = workflowShellLines(disk.replaceAll("\r\n", "\n").split("\n"))
      findings.push(...checkChmodWorldWritable(file, disk, { onlyLines: addedLineNos, shellLines }))
    }
    if (!generated && typeof disk === "string" && !isGhaWorkflowPath(file) && !isComposeFilePath(file) && (isDockerfilePath(file) || isShellScriptPath(file))) {
      findings.push(...checkChmodWorldWritable(file, disk, { onlyLines: addedLineNos }))
    }
    if (!generated) {
      for (const x of suppressed) {
        findings.push({ rel: file, rule: "vend/suppression-used", severity: "advisory", lineNo: x.lineNo, lines: x.lines, reason: T("diffSuppressedReason", x.rule) })
      }
      for (const l of lines) {
        const d = directiveOnLine(l.text, profile)
        if (d !== null && d.valid) {
          findings.push({ rel: file, rule: "vend/suppression-added", severity: "advisory", lineNo: l.lineNo, lines: [l.text], reason: T("diffSuppressionAddedReason", [...d.ids].join(", "), d.reason ?? "") })
        }
      }
    }
  }
  // Validate metadata even though new diff lines cannot consume old baseline entries.
  // Under --policy-ref the base version is the one that will govern after merge, so it is the one validated.
  if (baselinePolicy === null) loadBaseline(root)
  else if (baselinePolicy.baselineText !== null) parseBaselineText(baselinePolicy.baselineText, baselinePolicy.baselineLabel)
  return dedupeFindings(applyRuleConfig(findings, config))
}

export function runDiffGate(diffText, root, strict, format = "text", config = null, genCtx = null, annotations = false, fixSuggestions = false, terse = false, importPaths = [], baselinePolicy = null) {
  const coverage = createScanCoverage(config, { includeDiffOnly: true })
  coverage.scope = "diff"
  let diffFindings
  try { diffFindings = collectDiffFindings(diffText, root, config, genCtx, null, coverage, baselinePolicy) } catch (error) {
    console.error(T("diffScanFailed", error instanceof Error ? error.message : String(error)))
    return 2
  }
  let imported = []
  if (importPaths.length > 0 || (config?.importReports?.length ?? 0) > 0) {
    try {
      imported = loadMergedImportFindings(root, config, importPaths)
    } catch (error) {
      console.error(T("slopError", error instanceof Error ? error.message : String(error)))
      return 2
    }
  }
  const fresh = [...diffFindings, ...imported]
  if (scanAuditEnabled()) appendScanAudit("diff", coverage?.files.scanned ?? 0, diffFindings)
  printFindings(fresh, format, strict, annotations, { terse, coverage })
  if (fixSuggestions) printFixSuggestions(root, fresh, format)
  return failsGate(fresh, strict) ? 1 : 0
}
