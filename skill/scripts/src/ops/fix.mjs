import { SECURITY_RULES, FIXABLE_RULES } from "../rules.mjs"
import { PROFILES, inlineMarkerAt, isCommentLine, profileFor, stripCommentMarker } from "../profiles.mjs"
import { detectCommentSlop } from "../detect.mjs"
import { genContext, isGeneratedFile } from "../generated.mjs"
import { BLOCK_OPENER, COMMENT_LEAD_FIX, STEP_PREFIX_FIX, SUPPRESS_ANY, SUPPRESS_NEXT, stripBadInvisibles } from "../markers.mjs"
import { applyRuleConfig, configOptions, loadConfig } from "../runtime/config.mjs"
import { MAX_FIX_FILES, countFixBytes, readFixInput, validateFixPaths } from "./file-state/fix-input.mjs"
import { MAX_INSTALL_BYTES, modeOf, writeStableFile } from "./file-state/stable-file.mjs"
import { readBaselineForWrite } from "./file-state/baseline-storage.mjs"
import { collectFiles, gitToplevel, scanRel } from "../runtime/git.mjs"
import { checkProseText, isProseFile } from "../layers/prose/checks.mjs"
import { mergeFixPlans, planProseFixes } from "../layers/prose/autofix.mjs"
import { maskBaselined } from "../baseline.mjs"
import { failsGate, printFindings } from "../runtime/report.mjs"
import { sanitizeDiffPreviewLine, sanitizeRepoPath, UNTRUSTED_DIFF_NOTE } from "../runtime/diskio.mjs"
import { T } from "../runtime/i18n.mjs"

export function planFixes(lines, findings, profile) {
  const removed = new Set()
  const replaced = new Map()
  for (const f of findings) {
    if (!FIXABLE_RULES.has(f.rule)) continue
    const i = f.lineNo - 1
    const raw = lines[i] ?? ""
    if (SUPPRESS_ANY.test(raw)) continue
    if (f.rule === "multi-line-comment" || f.rule === "vend/file-summary-header") {
      for (let k = 0; k < f.lines.length; k++) {
        const ln = f.lineNo + k
        if (!SUPPRESS_ANY.test(lines[ln - 1] ?? "")) removed.add(ln)
      }
    } else if (f.rule === "changelog-marker" || f.rule === "vend/section-divider" || f.rule === "vend/cross-file-ref" || f.rule === "vend/obvious-comment") {
      const trimmed = raw.trim()
      if (BLOCK_OPENER.test(trimmed)) continue
      const inline = isCommentLine(trimmed, profile) ? null : inlineMarkerAt(raw, profile)
      if (inline !== null) replaced.set(f.lineNo, raw.slice(0, inline.idx).trimEnd())
      else removed.add(f.lineNo)
    } else if (f.rule === "vend/step-numbered") {
      if (isCommentLine(raw.trim(), profile)) {
        const stripped = stripCommentMarker(raw.trim())
        const m = STEP_PREFIX_FIX.exec(stripped)
        if (m === null) continue
        const rest = stripped.slice(m[0].length).trim()
        const lead = COMMENT_LEAD_FIX.exec(raw)
        if (rest === "") removed.add(f.lineNo)
        else if (lead !== null) replaced.set(f.lineNo, lead[0] + rest)
        continue
      }
      const inline = inlineMarkerAt(raw, profile)
      if (inline === null) continue
      const trimmedComment = raw.slice(inline.idx).trim()
      const stripped = stripCommentMarker(trimmedComment)
      const m = STEP_PREFIX_FIX.exec(stripped)
      if (m === null) continue
      const rest = stripped.slice(m[0].length).trim()
      const lead = raw.slice(0, inline.idx).trimEnd()
      if (rest === "") replaced.set(f.lineNo, lead)
      else {
        const marker = trimmedComment.slice(0, trimmedComment.indexOf(stripped)).trimEnd()
        replaced.set(f.lineNo, lead + " " + marker + " " + rest)
      }
    } else if (f.rule === "vend/zero-width-chars" || f.rule === "vend/bidi-controls") {
      const commentStart = isCommentLine(raw, profile) ? 0 : (inlineMarkerAt(raw, profile)?.idx ?? raw.length)
      const cleaned = stripBadInvisibles(raw, i, commentStart)
      if (cleaned !== raw) replaced.set(f.lineNo, cleaned)
    }
  }
  // a next-line directive whose target is being deleted would dangle
  for (const k of [...removed]) {
    if (!removed.has(k - 1) && SUPPRESS_NEXT.test(lines[k - 2] ?? "")) removed.add(k - 1)
  }
  return { removed, replaced }
}
export function applyPlan(lines, { removed, replaced }) {
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const ln = i + 1
    if (removed.has(ln)) continue
    out.push(replaced.get(ln) ?? lines[i])
  }
  return out
}
function scanFixableFile({ rel, text, lines, profile, options, config, generated, protectTerms }) {
  const comments = applyRuleConfig(
    detectCommentSlop(lines, profile, false, null, options).map((v) => ({ rel, ...v })),
    config,
  )
  const visibleComments = generated ? comments.filter((f) => SECURITY_RULES.has(f.rule)) : comments
  const prose = generated || !isProseFile(rel)
    ? []
    : applyRuleConfig(checkProseText(rel, text, { protectTerms }), config)
  return [...visibleComments, ...prose]
}

export function renderFixDiff(rel, lines, { removed, replaced }, context = 2) {
  const entries = []
  for (let i = 0; i < lines.length; i++) {
    const ln = i + 1
    if (removed.has(ln)) entries.push({ kind: "del", text: lines[i] })
    else if (replaced.has(ln) && replaced.get(ln) !== lines[i]) entries.push({ kind: "rep", text: lines[i], newText: replaced.get(ln) })
    else entries.push({ kind: "keep", text: lines[i] })
  }
  const changed = []
  entries.forEach((e, idx) => {
    if (e.kind !== "keep") changed.push(idx)
  })
  if (changed.length === 0) return ""
  const groups = []
  let cur = [changed[0]]
  for (let k = 1; k < changed.length; k++) {
    if (changed[k] - changed[k - 1] <= context * 2 + 1) cur.push(changed[k])
    else {
      groups.push(cur)
      cur = [changed[k]]
    }
  }
  groups.push(cur)
  const safeRel = sanitizeRepoPath(rel)
  const out = [`--- a/${safeRel}`, `+++ b/${safeRel}`]
  for (const g of groups) {
    const start = Math.max(0, g[0] - context)
    const end = Math.min(entries.length - 1, g[g.length - 1] + context)
    let oldCount = 0
    let newCount = 0
    const body = []
    for (let i = start; i <= end; i++) {
      const e = entries[i]
      if (e.kind === "keep") {
        body.push(" " + sanitizeDiffPreviewLine(e.text))
        oldCount++
        newCount++
      } else if (e.kind === "del") {
        body.push("-" + sanitizeDiffPreviewLine(e.text))
        oldCount++
      } else {
        body.push("-" + sanitizeDiffPreviewLine(e.text))
        body.push("+" + sanitizeDiffPreviewLine(e.newText))
        oldCount++
        newCount++
      }
    }
    let newStart = 1
    for (let i = 0; i < start; i++) if (entries[i].kind !== "del") newStart++
    out.push(`@@ -${start + 1},${oldCount} +${newStart},${newCount} @@`, ...body)
  }
  return out.join("\n")
}
export function cmdFix(paths, { dryRun = false, strict = false } = {}) {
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
    validateFixPaths(root, paths)
    files = collectFiles(paths, root, config?.excludePaths ?? []).sort()
    if (files.length > MAX_FIX_FILES) throw new Error("fix scope exceeds 10000 files")
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  const options = configOptions(config)
  const genCtx = genContext(root, config)
  const remaining = []
  let fixedOps = 0
  let fixedFiles = 0
  const previews = [], writes = []
  let total = 0
  try {
    for (const file of files) {
      const rel = scanRel(root, file)
      const { snapshot, text, eol, lines } = readFixInput(file, rel)
      total = countFixBytes(total, snapshot.bytes.length)
      const profile = profileFor(file) ?? PROFILES.legacy
      const generated = isGeneratedFile(rel, text, genCtx)
      const findings = scanFixableFile({ rel, text, lines, profile, options, config, generated, protectTerms: config?.proseProtectTerms ?? [] })
      if (findings.length === 0) continue
      const plan = mergeFixPlans(planFixes(lines, findings, profile), planProseFixes(lines, findings))
      const ops = plan.removed.size + [...plan.replaced].filter(([ln, v]) => v !== lines[ln - 1]).length
      if (ops === 0) {
        for (const f of findings) remaining.push({ rel, ...f })
        continue
      }
      const newLines = applyPlan(lines, plan), updated = newLines.join(eol)
      if (Buffer.byteLength(updated, "utf8") > MAX_INSTALL_BYTES) throw new Error(`${rel}: updated file exceeds 4 MiB`)
      if (!dryRun && (snapshot.info.mode & 0o222n) === 0n) throw new Error(`${rel}: target is read-only`)
      if (dryRun) previews.push(renderFixDiff(rel, lines, plan))
      else writes.push({ file, rel, snapshot, updated })
      fixedOps += ops
      fixedFiles++
      const rest = scanFixableFile({
        rel,
        text: updated,
        lines: newLines,
        profile,
        options,
        config,
        generated,
        protectTerms: config?.proseProtectTerms ?? [],
      })
      for (const f of rest) remaining.push({ rel, ...f })
    }
  } catch (error) {
    console.error(T("fixPreflightFailed", error instanceof Error ? error.message : String(error)))
    return 2
  }
  if (dryRun) {
    if (previews.length > 0) console.log(UNTRUSTED_DIFF_NOTE)
    for (const d of previews) console.log(d)
    console.log(T("fixDryRun", fixedOps, fixedFiles, remaining.length))
    return 0
  }
  let baseline
  try { baseline = readBaselineForWrite(root).baseline } catch (error) {
    console.error(T("fixBaselinePreflightFailed", error instanceof Error ? error.message : String(error)))
    return 2
  }
  for (const { file, rel, snapshot, updated } of writes) {
    try { writeStableFile(file, snapshot, updated, rel, modeOf(snapshot)) } catch (error) {
      console.error(T("fixWriteFailed", rel, error instanceof Error ? error.message : String(error)))
      return 2
    }
  }
  const fresh = maskBaselined(baseline, remaining)
  printFindings(fresh, "text", strict)
  console.log(T("fixApplied", fixedOps, fixedFiles))
  return failsGate(fresh, strict) ? 1 : 0
}
