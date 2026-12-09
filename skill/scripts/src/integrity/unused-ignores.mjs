import { toRel } from "../runtime/paths.mjs"
import { UNSUPPRESSIBLE_RULES } from "../rules.mjs"
import { PROFILES, inlineMarkerAt, isCommentLine, profileFor, stripCommentMarker } from "../profiles.mjs"
import { makeLineClassifier } from "../runtime/classify.mjs"
import { directiveHead } from "../markers.mjs"
import { layeredKnownRule, parseDirective } from "../layers/shared/suppression.mjs"
import { RULE_BY_ID, DIRECTIVE_ONLY_RULE_IDS } from "../rules.mjs"


import { detectCommentSlop } from "../detect.mjs"
import { checkForbiddenCapabilities } from "../arch/advanced.mjs"
import { readScannable } from "../runtime/diskio.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { collectFiles } from "../runtime/git.mjs"
import { checkIntegrityFile } from "./checks.mjs"

function extractDirectives(lines, profile) {
  const classify = makeLineClassifier(profile)
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const kind = classify(raw)
    if (kind === "doc" || kind === "literal") continue
    let body = null
    if (isCommentLine(raw, profile)) body = stripCommentMarker(raw.trim())
    else {
      const m = inlineMarkerAt(raw, profile)
      if (m !== null) body = raw.slice(m.idx + m.marker.length)
    }
    if (body === null) continue
    const head = directiveHead(body)
    if (head === null) continue
    const parsed = parseDirective((head.kind === "next" ? "stop-ai-slop-ignore-next-line" : head.kind === "file" ? "stop-ai-slop-ignore-file" : "stop-ai-slop-ignore-line") + head.tail, layeredKnownRule)
    // dead directives (blanket, unknown ids) suppress nothing, so they are always unused
    const ids = parsed === null || !(parsed.valid || parsed.legacyOk) ? new Set() : parsed.ids
    out.push({ lineIdx: i, lineNo: i + 1, kind: head.kind, ids, raw })
  }
  return out
}

function neutralizeDirectiveLines(lines, directives, profile) {
  const byIdx = new Map(directives.map((d) => [d.lineIdx, d]))
  return lines.map((line, i) => {
    if (!byIdx.has(i)) return line
    if (isCommentLine(line, profile)) return ""
    const m = inlineMarkerAt(line, profile)
    if (m !== null) return line.slice(0, m.idx).trimEnd()
    return ""
  })
}

export function checkUnusedIgnoresFile(rel, lines, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  const profile = profileFor(normRel) ?? PROFILES.legacy
  const directives = extractDirectives(lines, profile)
  if (directives.length === 0) return []

  const neutralized = neutralizeDirectiveLines(lines, directives, profile)
  const commentFindings = detectCommentSlop(neutralized, profile, false, null, opts.commentOptions ?? null)
  const integrityFindings = checkIntegrityFile(normRel, neutralized, { ignoreDirectives: true })
  const allFindings = [...commentFindings, ...integrityFindings, ...(opts.extraFindings ?? [])]

  const findings = []
  for (const d of directives) {
    const matchesTarget = (f) => {
      if (UNSUPPRESSIBLE_RULES.has(f.rule)) return false
      if (!d.ids.has(f.rule)) return false
      if (d.kind === "file") return true
      if (d.kind === "line") return f.lineNo === d.lineNo
      if (d.kind === "next") return f.lineNo === d.lineNo + 1
      return false
    }
    if (!allFindings.some(matchesTarget)) {
      const scope = d.ids.size === 0 ? "no live rules" : [...d.ids].join(", ")
      findings.push({
        rel: normRel,
        rule: "integrity/unused-ignore",
        severity: "warning",
        lineNo: d.lineNo,
        lines: [d.raw],
        reason: `unused ${d.kind} directive (${scope})`,
      })
    }
  }
  return findings
}

export function checkUnusedIgnores(paths, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const capRules = Array.isArray(opts.forbiddenCapabilities) ? opts.forbiddenCapabilities : []
  const files = collectFiles(paths, root, excludePaths)
  const findings = []
  for (const file of files) {
    const text = readScannable(file)
    if (text === null) continue
    const rel = toRel(root, file)
    if (isGeneratedFile(rel, text, genCtx)) continue
    const lines = text.replaceAll("\r\n", "\n").split("\n")
    const extraFindings =
      capRules.length === 0 ? [] : checkForbiddenCapabilities([{ rel, text }], capRules, null)
    findings.push(...checkUnusedIgnoresFile(rel, lines, { ...opts, extraFindings }))
  }
  return findings
}
