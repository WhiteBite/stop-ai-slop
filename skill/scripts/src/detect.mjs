import { RULE_BY_ID, UNSUPPRESSIBLE_RULES } from "./rules.mjs"
import { VEND_RULE_BY_ID } from "./layers/vend/rules.mjs"
import {
  AI_ATTRIBUTION,
  AI_CHAT_PREAMBLE,
  AI_PLAN_ACK,
  AI_PLAN_REFERENCE,
  AI_VOCAB_TOKENS,
  HEDGE_LANGUAGE,
  WHITELIST_PREFIX,
  ADVISORY_REF,
  BIDI,
  BIDI_ESCAPES,
  BIDI_MARK,
  BIDI_MARK_ESCAPES,
  CHANGELOG_STRONG,
  CJK_ADJACENT,
  GO_DECL_NAME,
  ISSUE_LINK,
  LONG_LINK,
  MARKDOWN_BOLD,
  MARKDOWN_LIST,
  MARKDOWN_TABLE,
  STEP_NUMBERED,
  STEP_WORD,
  STRIP_INVISIBLE,
  THIS_OPENER,
  TICKET_REF,
  TODO_WORD,
  WHY_MARKERS,
  directiveHead,
  isCrossFileRef,
  isLicenseRun,
  isObviousComment,
  isResearchCitation,
  normalizeTypography,
  stringSpanMask,
  weakMarkerHits,
  zeroWidthHit,
  ZWNJ_CHAR,
} from "./markers.mjs"
import { defaultKnownRule, directiveSuppresses, parseDirective, reasonRestatesLine, validateDirectivePositions } from "./layers/shared/suppression.mjs"
import {
  MAX_COMMENT_LENGTH,
  PROFILES,
  PROSE_PROFILES,
  SKIPPED_SEGMENTS,
  dividerReason,
  inlineComment,
  inlineMarkerAt,
  isCommentLine,
  isLocalePath,
  makeClassify,
  profileFor,
  stripCommentMarker,
} from "./profiles.mjs"

// hand-written files carry a few terse comments; generated ones narrate every few lines
const OBVIOUS_DENSITY = 0.02
const AI_VOCAB_MIN = 3
const QUOTED_COMMENT_SPAN = /"[^"\n]*"|(?<![A-Za-z0-9])'[^'\n]*'(?![A-Za-z0-9])/g
const blankQuotedSpans = (raw) => raw.replace(QUOTED_COMMENT_SPAN, '""')
const isUserScriptRun = (runLines) =>
  runLines.length >= 2 &&
  /^\/\/\s*==UserScript==\s*$/.test(runLines[0].trim()) &&
  /^\/\/\s*==\/UserScript==\s*$/.test(runLines[runLines.length - 1].trim())

const vendAwareKnownRule = (id) => defaultKnownRule(id) || VEND_RULE_BY_ID.has(id)
export function finding(id, lineNo, lines, reason) {
  const severity = RULE_BY_ID.get(id)?.severity ?? VEND_RULE_BY_ID.get(id)?.severity
  const v = { rule: id, lineNo, lines, severity }
  if (reason !== undefined) v.reason = reason
  return v
}
// honored only as the first token after a real comment marker; docstring/block-scalar are not comments
const directiveOf = (line, profile, cls) => {
  if (cls === null || cls === undefined || cls.doc || cls.literal === true) return null
  let body = null
  if (isCommentLine(line, profile)) body = stripCommentMarker(line.trim())
  else {
    const m = inlineMarkerAt(line, profile)
    if (m !== null) body = line.slice(m.idx + m.marker.length)
  }
  return body === null ? null : directiveHead(body)
}
export function fileSuppressIds(lines, profile = PROFILES.legacy, model = "legacy", diffMode = false) {
  const classify = makeClassify(profile)
  const clss = lines.map((l) => classify(l ?? ""))
  const parsed = []
  for (let i = 0; i < lines.length; i++) {
    const d = directiveOf(lines[i] ?? "", profile, clss[i])
    if (d === null || d.kind !== "file") continue
    const p = parseDirective("stop-ai-slop-ignore-file" + d.tail, vendAwareKnownRule)
    if (p !== null) parsed.push({ ...p, lineNo: i + 1 })
  }
  validateDirectivePositions(parsed)
  let scoped = null
  for (const p of parsed) {
    if (!directiveSuppresses(p, model, diffMode)) continue
    scoped = scoped === null ? new Set(p.ids) : new Set([...scoped, ...p.ids])
  }
  return scoped
}
export function fileSuppressions(lines, profile = PROFILES.legacy) {
  const classify = makeClassify(profile)
  const clss = lines.map((l) => classify(l ?? ""))
  return collectSuppressions(lines, clss, profile, false)
}
// post-image directives of a diff scan: strict validation, perLine keys are absolute line numbers
export function postImageSuppressions(lines, profile = PROFILES.legacy) {
  const classify = makeClassify(profile)
  const clss = lines.map((l) => classify(l ?? ""))
  return collectSuppressions(lines, clss, profile, true)
}
export function suppressedByPostImage(suppress, rule, lineNo) {
  if (UNSUPPRESSIBLE_RULES.has(rule)) return false
  if (suppress.fileScoped !== null && suppress.fileScoped.has(rule)) return true
  const s = suppress.perLine.get(lineNo)
  return s !== undefined && s !== null && s.has(rule)
}
export function collectSuppressions(lines, clss, profile = PROFILES.legacy, diffMode = false, directives = null, model = "legacy") {
  const dirs = directives ?? lines.map((l, i) => directiveOf(l ?? "", profile, clss[i]))
  const parsed = []
  for (let i = 0; i < lines.length; i++) {
    const d = dirs[i]
    if (d === null || d === undefined) continue
    const p = parseDirective((d.kind === "next" ? "stop-ai-slop-ignore-next-line" : d.kind === "file" ? "stop-ai-slop-ignore-file" : "stop-ai-slop-ignore-line") + d.tail, vendAwareKnownRule)
    if (p !== null) parsed.push({ ...p, lineNo: i + 1 })
  }
  validateDirectivePositions(parsed)
  // restating the suppressed line as the reason is gaming, not justification; strict/diff modes reject it
  for (const d of parsed) {
    if (!d.valid || d.kind === "file" || d.reason === null) continue
    // ignore-line shares its line with the suppressed code; the directive tail must not count as overlap
    const rawTarget = d.kind === "next" ? lines[d.lineNo] : lines[d.lineNo - 1]
    const target = typeof rawTarget === "string" ? rawTarget.split("stop-ai-slop-ignore-")[0] : ""
    if (reasonRestatesLine(d.reason, target ?? "")) {
      d.valid = false
      d.errors.push("restatement-reason")
    }
  }
  const perLine = new Map()
  let fileAll = false
  let fileScoped = null
  const selfSuppress = []
  for (const d of parsed) {
    const i = d.lineNo - 1
    if (!directiveSuppresses(d, model, diffMode)) {
      // diff scans and strict model surface invalid directives; legacy full-scan keeps them silently inert
      if (diffMode || model === "strict") selfSuppress.push(i + 1)
      continue
    }
    if (d.kind === "file") {
      fileScoped = fileScoped === null ? new Set(d.ids) : new Set([...fileScoped, ...d.ids])
    } else {
      perLine.set(d.kind === "next" ? i + 2 : i + 1, d.ids)
    }
  }
  return { fileAll, fileScoped, perLine, selfSuppress, parsed }
}
const scanContext = (addedLines, profile, diffMode, fileSuppress, options) => {
  const maxCommentLength = options?.maxLength ?? MAX_COMMENT_LENGTH
  const ticketRe = options?.ticketRe instanceof RegExp ? options.ticketRe : typeof options?.ticketPattern === "string" && options.ticketPattern !== "" ? new RegExp(options.ticketPattern) : null
  const rawLines = addedLines.map((l) => l ?? "")
  const lines = rawLines.map((l) => l.replace(STRIP_INVISIBLE, ""))
  const classify = makeClassify(profile)
  const clss = lines.map((l) => classify(l))
  const directives = lines.map((l, i) => directiveOf(l, profile, clss[i]))
  const suppress = collectSuppressions(lines, clss, profile, diffMode, directives, options?.suppressionModel ?? "legacy")
  const ctx = {
    profile,
    diffMode,
    fileSuppress,
    maxCommentLength,
    ticketRe,
    rawLines,
    lines,
    clss,
    directives,
    suppress,
    proseCjk: PROSE_PROFILES.has(profile),
    localeFile: typeof options?.filePath === "string" && isLocalePath(options.filePath),
    violations: [],
    obvious: [],
    codeLines: 0,
    aiVocab: new Set(),
    aiVocabLine: -1,
    userScriptLines: null,
  }
  ctx.push = (v) => {
    if (!UNSUPPRESSIBLE_RULES.has(v.rule)) {
      if (suppress.fileAll) return
      if (fileSuppress !== null && fileSuppress.has(v.rule)) return
      if (suppress.fileScoped !== null && suppress.fileScoped.has(v.rule)) return
      const s = suppress.perLine.get(v.lineNo)
      if (s === null || (s !== undefined && s.has(v.rule))) return
    }
    ctx.violations.push(v)
  }
  return ctx
}
const hitAiVocab = (ctx, text, i) => {
  for (const m of text.matchAll(AI_VOCAB_TOKENS)) {
    if (ctx.aiVocabLine === -1) ctx.aiVocabLine = i + 1
    ctx.aiVocab.add(m[0].toLowerCase())
  }
}
const testCommentLine = (ctx, raw, i, doc) => {
  const t = raw.trim()
  const unquoted = blankQuotedSpans(raw)
  if (CHANGELOG_STRONG.test(unquoted)) ctx.push(finding("changelog-marker", i + 1, [raw], "strong-marker"))
  const stripped = stripCommentMarker(t)
  // vend rules match normalized typography; core rules stay on raw text for Rust parity
  const vendText = normalizeTypography(stripped)
  const whitelisted = WHITELIST_PREFIX.test(stripped)
  if (!doc && AI_ATTRIBUTION.test(vendText)) ctx.push(finding("vend/ai-attribution", i + 1, [raw], "attribution"))
  else if (!doc && AI_CHAT_PREAMBLE.test(vendText)) ctx.push(finding("vend/ai-attribution", i + 1, [raw], "chat-preamble"))
  if (!doc && HEDGE_LANGUAGE.test(vendText)) ctx.push(finding("vend/hedge-language", i + 1, [raw]))
  if (!doc && !whitelisted && raw.length > ctx.maxCommentLength && !LONG_LINK.test(raw) && !WHY_MARKERS.test(stripped)) {
    ctx.push(finding("long-comment", i + 1, [raw]))
  }
  if (!doc && !whitelisted && STEP_NUMBERED.test(stripped)) {
    ctx.push(finding("vend/step-numbered", i + 1, [raw], STEP_WORD.test(stripped) ? "step-word" : "bare-number"))
  }
  const divider = dividerReason(t)
  if (divider !== null) ctx.push(finding("vend/section-divider", i + 1, [raw], divider))
  if (!doc && (MARKDOWN_BOLD.test(stripped) || MARKDOWN_LIST.test(stripped) || MARKDOWN_TABLE.test(stripped))) {
    ctx.push(finding("vend/markdown-in-comment", i + 1, [raw], MARKDOWN_BOLD.test(stripped) ? "bold" : MARKDOWN_LIST.test(stripped) ? "list" : "table"))
  }
  if (THIS_OPENER.test(stripped)) ctx.push(finding("vend/this-function-opener", i + 1, [raw]))
  const planReference = AI_PLAN_REFERENCE.test(stripped)
  if ((planReference || AI_PLAN_ACK.test(stripped)) && !(TODO_WORD.test(stripped) && (TICKET_REF.test(t) || ISSUE_LINK.test(t)))) {
    ctx.push(finding("vend/ai-plan-narration", i + 1, [raw], planReference ? "plan-reference" : "instruction-ack"))
  }
  if (TODO_WORD.test(stripped) && !TICKET_REF.test(t) && !ISSUE_LINK.test(t)) ctx.push(finding("vend/generic-todo", i + 1, [raw]))
  if (ctx.ticketRe !== null && !doc && ctx.ticketRe.test(stripped) && !TODO_WORD.test(stripped) && !ISSUE_LINK.test(t) && !ADVISORY_REF.test(t)) {
    ctx.push(finding("vend/ticket-ref", i + 1, [raw]))
  }
  if (!doc && isCrossFileRef(stripped)) ctx.push(finding("vend/cross-file-ref", i + 1, [raw]))
  if (!doc && isResearchCitation(stripped)) ctx.push(finding("vend/research-citation", i + 1, [raw]))
  return weakMarkerHits(unquoted)
}
const goDocRun = (profile, runLines, nextLine) => {
  if (profile.goDoc !== true) return false
  const m = GO_DECL_NAME.exec(nextLine ?? "")
  if (m === null) return false
  if (!runLines.every((l) => l.trim().startsWith("//"))) return false
  return (stripCommentMarker(runLines[0].trim()).split(/\s+/)[0] ?? "") === m[1]
}
const wrappedWhyRun = (runLines, maxCommentLength) => {
  if (runLines.length !== 2) return false
  const text = runLines.map((l) => stripCommentMarker(l.trim())).join(" ")
  return text.length <= maxCommentLength * 2 && WHY_MARKERS.test(text)
}
const blockContinuationRun = (runLines) => runLines.every((l) => l.trim().startsWith("*"))
const detectCommentRuns = (ctx) => {
  const userScriptLines = new Set()
  let runStart = -1
  for (let i = 0; i <= ctx.lines.length; i++) {
    const cls = i < ctx.lines.length ? ctx.clss[i] : null
    const inRun = cls !== null && cls.comment && !(i === 0 && (ctx.lines[0] ?? "").startsWith("#!"))
    if (inRun && runStart === -1) runStart = i
    if (!inRun && runStart !== -1) {
      const runLines = ctx.lines.slice(runStart, i)
      const isUserScript = isUserScriptRun(runLines)
      if (isUserScript) {
        for (let k = runStart; k < i; k++) userScriptLines.add(k)
      }
      if (i - runStart >= 2 && ctx.profile.noMultiLine !== true && !isLicenseRun(runLines) && !isUserScript && !goDocRun(ctx.profile, runLines, ctx.lines[i]) && !wrappedWhyRun(runLines, ctx.maxCommentLength) && !blockContinuationRun(runLines)) {
        ctx.push(finding("multi-line-comment", runStart + 1, runLines))
      }
      runStart = -1
    }
  }
  return userScriptLines
}
const detectSummaryHeader = (ctx) => {
  let headerEnd = 0
  while (headerEnd < ctx.lines.length) {
    const line = ctx.lines[headerEnd] ?? ""
    if (!ctx.clss[headerEnd].comment || ctx.directives[headerEnd] !== null || (headerEnd === 0 && line.startsWith("#!"))) break
    headerEnd++
  }
  const headerSlice = ctx.lines.slice(0, headerEnd)
  if (!ctx.diffMode && headerEnd >= 2 && ctx.profile.noSummaryHeader !== true && !isLicenseRun(headerSlice) && !isUserScriptRun(headerSlice) && !goDocRun(ctx.profile, headerSlice, ctx.lines[headerEnd])) {
    ctx.push(finding("vend/file-summary-header", 1, headerSlice))
  }
}
const checkObviousComment = (ctx, i, line) => {
  let j = i + 1
  while (j < ctx.lines.length && (ctx.lines[j] ?? "").trim() === "") j++
  const prevCls = i > 0 ? ctx.clss[i - 1] : null
  const nextCls = j < ctx.lines.length ? ctx.clss[j] : null
  if (
    nextCls !== null &&
    !nextCls.comment &&
    !nextCls.doc &&
    nextCls.literal !== true &&
    (prevCls === null || (!prevCls.comment && !prevCls.doc)) &&
    isObviousComment(stripCommentMarker(line.trim()), ctx.lines[j] ?? "")
  ) {
    ctx.obvious.push(finding("vend/obvious-comment", i + 1, [line]))
  }
}
const scanSecurityLine = (ctx, cls, rawLine, i) => {
  if (rawLine === "") return
  // locale files carry mandatory zero-width joiners (Persian ZWNJ) and CJK-latin adjacency by design
  const zwLine = ctx.localeFile ? rawLine.replaceAll(ZWNJ_CHAR, "") : rawLine
  if (zeroWidthHit(zwLine, ctx.diffMode ? -1 : i)) ctx.push(finding("vend/zero-width-chars", i + 1, [rawLine]))
  if (BIDI.test(rawLine) || BIDI_ESCAPES.test(stringSpanMask(rawLine))) ctx.push(finding("vend/bidi-controls", i + 1, [rawLine]))
  if (!cls.comment && !cls.doc && cls.literal !== true && !ctx.proseCjk) {
    const m = inlineMarkerAt(rawLine, ctx.profile)
    const codePart = m === null ? rawLine : rawLine.slice(0, m.idx)
    if (BIDI_MARK.test(codePart) || BIDI_MARK_ESCAPES.test(stringSpanMask(codePart))) ctx.push(finding("vend/bidi-controls", i + 1, [rawLine]))
    if (!ctx.localeFile && CJK_ADJACENT.test(codePart)) ctx.push(finding("vend/cjk-noise", i + 1, [rawLine]))
  }
}
export function detectSecuritySlop(addedLines, profile = PROFILES.legacy, diffMode = false, fileSuppress = null) {
  const ctx = scanContext(addedLines, profile, diffMode, fileSuppress, null)
  for (let i = 0; i < ctx.lines.length; i++) scanSecurityLine(ctx, ctx.clss[i], ctx.rawLines[i] ?? "", i)
  return ctx.violations
}
const scanLines = (ctx) => {
  let weakRun = 0
  let weakRunLine = -1
  const flushWeakRun = () => {
    if (weakRun >= 2) ctx.push(finding("changelog-marker", weakRunLine, [ctx.lines[weakRunLine - 1] ?? ""], "weak-marker-pair"))
    weakRun = 0
    weakRunLine = -1
  }
  for (let i = 0; i < ctx.lines.length; i++) {
    const line = ctx.lines[i] ?? ""
    const cls = ctx.clss[i]
    const rawLine = ctx.rawLines[i] ?? ""
    if (!cls.comment && !cls.doc && line.trim() !== "") ctx.codeLines++
    scanSecurityLine(ctx, cls, rawLine, i)
    if (cls.literal === true) continue
    if (ctx.userScriptLines.has(i)) continue
    if (ctx.directives[i] !== null) continue
    if (cls.comment || cls.doc) {
      const weak = testCommentLine(ctx, line, i, cls.doc)
      if (!cls.doc) hitAiVocab(ctx, line, i)
      if (weak > 0) {
        weakRun += weak
        if (weakRunLine === -1) weakRunLine = i + 1
      }
      if (cls.comment && !cls.doc && !ctx.proseCjk && !TODO_WORD.test(stripCommentMarker(line.trim()))) {
        checkObviousComment(ctx, i, line)
      }
    } else {
      flushWeakRun()
      const inline = inlineComment(line, ctx.profile)
      if (inline !== null && testCommentLine(ctx, inline, i, false) >= 2) ctx.push(finding("changelog-marker", i + 1, [inline], "inline-weak-marker-pair"))
      if (inline !== null) hitAiVocab(ctx, inline, i)
    }
  }
  flushWeakRun()
}
const emitDensityFindings = (ctx) => {
  if (ctx.obvious.length > 0 && ctx.codeLines > 0 && ctx.obvious.length / ctx.codeLines >= OBVIOUS_DENSITY) {
    for (const v of ctx.obvious) ctx.push(v)
  }
  if (ctx.aiVocab.size >= AI_VOCAB_MIN) ctx.push(finding("vend/ai-vocab-density", ctx.aiVocabLine, [ctx.lines[ctx.aiVocabLine - 1] ?? ""]))
}
export function detectCommentSlop(addedLines, profile = PROFILES.legacy, diffMode = false, fileSuppress = null, options = null) {
  const ctx = scanContext(addedLines, profile, diffMode, fileSuppress, options)
  for (const ln of ctx.suppress.selfSuppress) ctx.violations.push(finding("vend/self-suppression", ln, [ctx.lines[ln - 1] ?? ""]))
  ctx.userScriptLines = detectCommentRuns(ctx)
  detectSummaryHeader(ctx)
  scanLines(ctx)
  emitDensityFindings(ctx)
  return ctx.violations
}
export function multisetDiffLines(oldText, newText) {
  const remaining = new Map()
  for (const line of oldText.replaceAll("\r\n", "\n").split("\n")) {
    remaining.set(line, (remaining.get(line) ?? 0) + 1)
  }
  const added = []
  const lineNos = []
  const newLines = newText.replaceAll("\r\n", "\n").split("\n")
  for (let i = 0; i < newLines.length; i++) {
    const count = remaining.get(newLines[i]) ?? 0
    if (count > 0) remaining.set(newLines[i], count - 1)
    else {
      added.push(newLines[i])
      lineNos.push(i + 1)
    }
  }
  return { added, lineNos }
}
export function multisetDiff(oldText, newText) {
  return multisetDiffLines(oldText, newText).added
}
export function isCodePath(filePath, extraSkippedSegments = []) {
  const skipped = extraSkippedSegments.length === 0 ? SKIPPED_SEGMENTS : new Set([...SKIPPED_SEGMENTS, ...extraSkippedSegments])
  if (filePath.split(/[\\/]/).some((segment) => skipped.has(segment))) return false
  return profileFor(filePath) !== null
}

