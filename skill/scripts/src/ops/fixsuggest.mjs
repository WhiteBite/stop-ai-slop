import { resolve } from "node:path"
import { FIXABLE_RULES } from "../rules.mjs"
import { PROFILES, profileFor } from "../profiles.mjs"
import { planFixes } from "./fix.mjs"
import { mergeFixPlans, planProseFixes } from "../layers/prose/autofix.mjs"
import { readScannable } from "../runtime/diskio.mjs"
import { neutralizeUntrustedText, sanitizeRepoPath, stripControlChars } from "../runtime/report.mjs"

// from/to are repo-controlled lines in an agent-consumed channel: strip controls, then iterative redaction because one-pass redaction can manufacture new matches across the seam.
function safeFixField(value) {
  if (typeof value !== "string") return value
  return neutralizeUntrustedText(stripControlChars(value))
}

export function fixSuggestions(root, findings) {
  const byRel = new Map()
  for (const f of findings) {
    if (!FIXABLE_RULES.has(f.rule) && f.rule !== "prose/chat-artifact" && f.rule !== "prose/ai-rhetoric" && f.rule !== "prose/ai-fingerprint") continue
    const list = byRel.get(f.rel)
    if (list === undefined) byRel.set(f.rel, [f])
    else list.push(f)
  }
  const out = []
  for (const [rel, fileFindings] of byRel) {
    const text = readScannable(resolve(root, rel))
    if (text === null) continue
    const lines = text.replaceAll("\r\n", "\n").split("\n")
    const plan = mergeFixPlans(planFixes(lines, fileFindings, profileFor(rel) ?? PROFILES.legacy), planProseFixes(lines, fileFindings))
    for (const f of fileFindings) {
      if (f.lineNo < 1 || f.lineNo > lines.length) continue
      if (f.rule === "multi-line-comment" || f.rule === "vend/file-summary-header") {
        const run = []
        for (let k = 0; k < f.lines.length; k++) {
          const ln = f.lineNo + k
          if (ln > lines.length || !plan.removed.has(ln)) {
            run.length = 0
            break
          }
          run.push(lines[ln - 1])
        }
        if (run.length > 0) out.push({ file: sanitizeRepoPath(rel), line: f.lineNo, rule: f.rule, kind: "delete-run", from: safeFixField(run.join("\n")), to: null })
      } else if (plan.removed.has(f.lineNo)) {
        out.push({ file: sanitizeRepoPath(rel), line: f.lineNo, rule: f.rule, kind: "delete-line", from: safeFixField(lines[f.lineNo - 1]), to: null })
      } else if (plan.replaced.has(f.lineNo) && plan.replaced.get(f.lineNo) !== lines[f.lineNo - 1]) {
        out.push({ file: sanitizeRepoPath(rel), line: f.lineNo, rule: f.rule, kind: "replace-line", from: safeFixField(lines[f.lineNo - 1]), to: safeFixField(plan.replaced.get(f.lineNo)) })
      }
    }
  }
  return out.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1))
}

export function printFixSuggestions(root, findings, format = "text") {
  const line = `fix-suggestions: ${JSON.stringify(fixSuggestions(root, findings))}`
  if (format === "text") console.log(line)
  else process.stderr.write(line + "\n")
}
