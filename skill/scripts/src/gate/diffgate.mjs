import { join } from "node:path"
import { SECURITY_RULES } from "../rules.mjs"
import { isExcludedPath } from "../runtime/paths.mjs"
import { CLI_SKIPPED_SEGMENTS, PROFILES, profileFor } from "../profiles.mjs"
import { detectCommentSlop, fileSuppressIds, isCodePath } from "../detect.mjs"
import { readDisk } from "../runtime/diskio.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { applyRuleConfig, configOptions } from "../runtime/config.mjs"
import { loadBaseline } from "../baseline.mjs"
import { failsGate, printFindings } from "../runtime/report.mjs"
import { printFixSuggestions } from "../ops/fixsuggest.mjs"
import { consecutiveRuns, parseUnifiedDiff } from "../runtime/git.mjs"

export function collectDiffFindings(diffText, root, config = null, genCtx = null) {
  const findings = []
  const excludePaths = config?.excludePaths ?? []
  const options = configOptions(config)
  for (const [file, lines] of parseUnifiedDiff(diffText)) {
    if (!isCodePath(file, [...CLI_SKIPPED_SEGMENTS])) continue
    if (isExcludedPath(file, excludePaths)) continue
    const disk = readDisk(join(root, file))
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
  // Validate metadata even though new diff lines cannot consume old baseline entries.
  loadBaseline(root)
  return applyRuleConfig(findings, config)
}

export function runDiffGate(diffText, root, strict, format = "text", config = null, genCtx = null, annotations = false, fixSuggestions = false, terse = false) {
  let fresh
  try { fresh = collectDiffFindings(diffText, root, config, genCtx) } catch (error) {
    console.error(`slop-gate: diff scan failed: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  printFindings(fresh, format, strict, annotations, { terse })
  if (fixSuggestions) printFixSuggestions(root, fresh, format)
  return failsGate(fresh, strict) ? 1 : 0
}
