import { emitScanWarning } from "../../runtime/diskio.mjs"
import { isExcludedPath, toRel } from "../../runtime/paths.mjs"
import { collectMatchingFiles } from "../../runtime/paths.mjs"
import { CLI_SKIPPED_SEGMENTS } from "../../profiles.mjs"
import { readScannable } from "../../runtime/diskio.mjs"
import { isGeneratedFile } from "../../generated.mjs"
import { layeredKnownRule, parseDirective } from "../shared/suppression.mjs"
import { currentLang } from "../../runtime/i18n.mjs"
import { blankJsCommentsStrings, blankPyCommentsStrings, detectJsBlankerDesync, extractTestBlocks, findJsAsserts, findJsModuleMocks, findPyAsserts, findPyModulePatches, firstArg, frameworkHints, hasStrongTestFileName, isExtractionCoverageRelevant, isPotentialTestFilePath, isTestFilePath, sameAtom, SNAPSHOT_MATCHERS, subjectOfTestFile } from "./extract.mjs"

export { isTestFilePath, isExtractionCoverageRelevant, hasStrongTestFileName } from "./extract.mjs"

export function collectTestFiles(paths, root, excludePaths = []) {
  return collectMatchingFiles(paths, root, isPotentialTestFilePath, excludePaths, CLI_SKIPPED_SEGMENTS)
}

const directiveCoverage = (raw, ruleId) => {
  const start = raw.indexOf("stop-ai-slop-ignore-")
  if (start === -1) return null
  const d = parseDirective(raw.slice(start), layeredKnownRule)
  if (d === null || !(d.valid || d.legacyOk)) return null
  return d
}

function suppressed(lines, idx, ruleId, fileCache) {
  if (!fileCache.has(ruleId)) {
    let fileWide = false
    const limit = Math.min(lines.length, 25)
    for (let i = 0; i < limit; i++) {
      const d = directiveCoverage(lines[i] ?? "", ruleId)
      if (d !== null && d.kind === "file" && d.ids.has(ruleId)) { fileWide = true; break }
    }
    fileCache.set(ruleId, fileWide)
  }
  if (fileCache.get(ruleId)) return true
  const check = (raw, kinds) => {
    if (!raw) return false
    const d = directiveCoverage(raw, ruleId)
    return d !== null && kinds.includes(d.kind) && d.ids.has(ruleId)
  }
  if (check(lines[idx], ["line", "file"])) return true
  if (idx > 0 && check(lines[idx - 1], ["next", "file"])) return true
  return false
}

const EQUALITY_MATCHERS = new Set(["toBe", "toEqual", "toStrictEqual", "toBeEqual", "eql", "equal"])

// no-assertion exemptions: smoke/bench markers in the test name, documented in ignoreWhen
const NAME_EXEMPT_RE = /(?:smoke|probe|sanity|ping|bench|perf)/i
// userland assert helpers count as assertions: conservative whitelist, prefix + capital (js) or prefix_snake (py)
const JS_USERLAND_ASSERT_RE = /\b(?:assert|expect|verify|check|validate)[A-Z][\w$]*\s*\(/
const PY_USERLAND_ASSERT_RE = /\b(?:assert|expect|verify|check|validate)_[a-z]\w*\s*\(/
// RTL throwing lookups count as assertion evidence even when unused; see TECH_DEBT
const JS_RTL_THROWING_QUERY_RE = /\b(?:screen|within\s*\([^)]*\))\s*\.\s*(?:get|find)By[A-Z]\w*\s*\(/
const JS_SCREEN_FIND_BY_RE = /(?<![\w$.])screen\s*\.\s*findBy[A-Z]\w*\s*\(/g
const EXPECT_ASSERTIONS_RE = /(?<![\w$])expect\s*\.\s*(?:assertions|hasAssertions)\s*\(/
const EXPECT_ASSERTION_COUNT_RE = /(?<![\w$])expect\s*\.\s*assertions\s*\(\s*([^),\s]+)/
// Longest names first plus the lookahead guard prevent assert_called prefix backtracking into longer mock assertions
const PY_BARE_MOCK_ASSERT_RE = /\.(assert_called_once_with|assert_called_once|assert_called_with|assert_not_called|assert_any_call|assert_has_calls|assert_called)(?![\w]|\s*\()/
const JS_STORED_EXPECT_RE = /\b(?:const|let|var)\s+[\w$]+\s*=\s*expect\s*\(/
const JS_WEAK_MATCHERS = new Set(["toBeDefined", "toBeTruthy", "toBeExists", "toExist", "toBePresent"])
const JS_FAKE_TIMERS_RE = /\b(?:vi|jest|sinon)\s*\.\s*useFakeTimers\s*\(/
const PY_FAKE_TIME_RE = /\b(?:freezegun|freeze_time|time_machine)\b/
const NUMERIC_LITERAL = String.raw`(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?`
const JS_AWAIT_SLEEP_RE = new RegExp(String.raw`\bawait\s+sleep\s*\(\s*${NUMERIC_LITERAL}\s*\)`)
const JS_PROMISE_SLEEP_RE = new RegExp(String.raw`\bawait\s+new\s+Promise\s*\(\s*\(?\s*([A-Za-z_$][\w$]*)(?:\s*,\s*[A-Za-z_$][\w$]*)?\s*\)?\s*=>\s*(?:\{\s*)?setTimeout\s*\(\s*\1\s*,\s*${NUMERIC_LITERAL}\s*\)`, "g")
const JS_WAIT_TIMEOUT_RE = new RegExp(String.raw`\b(?:page|frame)\s*\.\s*waitForTimeout\s*\(\s*${NUMERIC_LITERAL}\s*\)`)
const JS_NAMED_DELAY_RE = new RegExp(String.raw`\bawait\s+(?:delay|wait|pause)\s*\(\s*${NUMERIC_LITERAL}\s*\)`)
const JS_CY_WAIT_RE = new RegExp(String.raw`\bcy\s*\.\s*wait\s*\(\s*${NUMERIC_LITERAL}\s*\)`)
const PY_FIXED_SLEEP_RE = new RegExp(String.raw`(?<!\.)\b(?:time\.sleep|asyncio\.sleep|sleep)\s*\(\s*${NUMERIC_LITERAL}\s*\)`)

function lineNoAtOffset(text, offset) {
  let line = 1
  for (let k = 0; k < offset; k++) if (text[k] === "\n") line++
  return line
}

function balancedClose(scan, open, openCh, closeCh) {
  let depth = 0
  for (let i = open; i < scan.length; i++) {
    if (scan[i] === openCh) depth++
    else if (scan[i] === closeCh) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function lineStartOffsets(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1)
  return starts
}

function assertionSites(block, lang, lineStarts) {
  const byLine = new Map(block.bodyLines.map((line) => [line.lineNo, line]))
  const sites = block.asserts.map((a) => ({ ...a, scan: a.scan ?? byLine.get(a.lineNo)?.scan ?? "", weak: false, userland: false }))
  for (const line of block.bodyLines) {
    const re = lang === "js" ? JS_USERLAND_ASSERT_RE : PY_USERLAND_ASSERT_RE
    const m = re.exec(line.scan)
    if (m === null) continue
    const base = lineStarts?.[line.lineNo - 1] ?? 0
    sites.push({ kind: "userland", lineNo: line.lineNo, scan: line.scan.trim(), text: line.text.trim(), offset: base + m.index, weak: false, userland: true })
  }
  sites.sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0) || a.lineNo - b.lineNo)
  return sites
}

function markWeakAssertions(sites, lang) {
  for (const a of sites) {
    if (lang === "js") a.weak = isWeakJsAssertion(a)
    else a.weak = isWeakPyAssertion(a)
  }
  return sites
}

function isWeakJsAssertion(a) {
  const scan = a.scan ?? ""
  if (a.kind === "expect") {
    if (a.invoked === true && JS_WEAK_MATCHERS.has(a.matcherName ?? "")) return true
    return a.invoked === true && a.negated === true && (a.matcherName === "toBeNull" || a.matcherName === "toBeUndefined")
  }
  if (a.kind === "ava") return /\bt\s*\.\s*truthy\s*\(/.test(scan)
  if (a.kind === "assert-call") {
    // truthiness of a bare identifier is weak; attribute access is a boolean contract of the object
    if (/\bassert(?:\s*\.\s*ok)?\s*\(\s*[A-Za-z_$][\w$]*\s*\)/.test(scan)) return true
    if (/\bassert(?:\s*\.\s*ok)?\s*\([^)]*(?:!=|!==)\s*null\s*\)/.test(scan)) return true
    if (/\bassert\s*\.\s*(?:notEqual|notStrictEqual)\s*\([^,]+,\s*null\s*\)/.test(scan)) return true
  }
  if (a.userland) {
    if (/\bassertNotNull\s*\(/.test(scan)) return true
    if (/\bassertTrue\s*\([^)]*(?:!=|!==)\s*null\s*\)/.test(scan)) return true
  }
  return false
}

const PY_WEAK_UNITTEST_RES = [
  /\bself\s*\.\s*assert(?:IsNotNone|NotNull)\s*\(/,
  /\bself\s*\.\s*assertTrue\s*\(\s*[^,]+?\s+is\s+not\s+None\s*\)/,
  /\bself\s*\.\s*assertTrue\s*\(\s*[^,]+?\s*!=\s*None\s*\)/,
  /\bself\s*\.\s*assertTrue\s*\(\s*len\s*\([^)]*\)\s*(?:>|!=)\s*0\s*\)/,
]
const PY_ASSERT_NON_NONE_RE = /^[A-Za-z_]\w*(?:\s*\.\s*\w+)*\s+is\s+not\s+None$/
const PY_ASSERT_NE_NONE_RE = /^[A-Za-z_]\w*(?:\s*\.\s*\w+)*\s*!=\s*None$/
const PY_ASSERT_LEN_NONEMPTY_RE = /^len\s*\([^)]*\)\s*(?:>|!=)\s*0$/
const PY_ASSERT_BARE_IDENTIFIER_RE = /^(?:not\s+)?[A-Za-z_]\w*$/

function isWeakPyAssertion(a) {
  const scan = (a.scan ?? "").trim()
  if (a.kind === "unittest") return PY_WEAK_UNITTEST_RES.some((re) => re.test(scan))
  if (a.kind !== "py-assert") return false
  let expr = scan.replace(/^assert\s+/, "").trim()
  expr = expr.split(",")[0].trim()
  while (/^\((.*)\)$/.test(expr)) expr = expr.replace(/^\((.*)\)$/, "$1").trim()
  // weak means pure existence: non-None checks or bare truthiness; isinstance/predicates are behavior contracts
  if (PY_ASSERT_NON_NONE_RE.test(expr)) return true
  if (PY_ASSERT_NE_NONE_RE.test(expr)) return true
  if (PY_ASSERT_LEN_NONEMPTY_RE.test(expr)) return true
  return PY_ASSERT_BARE_IDENTIFIER_RE.test(expr)
}

function splitPyTopLevelCommas(text) {
  const parts = []
  let depth = 0
  let start = 0
  let quote = null
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote !== null) {
      if (c === "\\") i++
      else if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'") { quote = c; continue }
    if (c === "#") break
    if (c === "(" || c === "[" || c === "{") depth++
    else if (c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1)
    else if (c === "," && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts
}

function splitPyComparison(text) {
  let depth = 0
  let quote = null
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote !== null) {
      if (c === "\\") i++
      else if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'") { quote = c; continue }
    if (c === "#") return null
    if (c === "(" || c === "[" || c === "{") { depth++; continue }
    if (c === ")" || c === "]" || c === "}") { depth = Math.max(0, depth - 1); continue }
    if (depth !== 0) continue
    if (c === "=" && text[i + 1] === "=") return [text.slice(0, i).trim(), text.slice(i + 2).trim()]
    if (c === "i" && text.slice(i, i + 2) === "is" && !/[\w]/.test(text[i - 1] ?? "") && !/[\w]/.test(text[i + 2] ?? "")) {
      const rest = text.slice(i + 2)
      if (!/^\s+not\b/.test(rest)) return [text.slice(0, i).trim(), rest.trim()]
    }
  }
  return null
}

function stripPyOuterParens(atom) {
  let out = atom.trim()
  for (;;) {
    if (!out.startsWith("(") || !out.endsWith(")")) return out
    const inner = out.slice(1, -1).trim()
    const parts = splitPyTopLevelCommas(inner)
    if (parts.length !== 1) return out
    out = inner
  }
}

const PY_TAUTO_ATOM_RE = /^(?:True|False|None|[+-]?\d[\d_]*(?:\.\d[\d_]*)?|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[A-Za-z_]\w*(?:\.\w+)*)$/

function samePyAtom(left, right) {
  const a = stripPyOuterParens(left)
  const b = stripPyOuterParens(right)
  return a !== "" && a === b && PY_TAUTO_ATOM_RE.test(a)
}

function pyParenInner(text, open) {
  let depth = 0
  let quote = null
  for (let i = open; i < text.length; i++) {
    const c = text[i]
    if (quote !== null) {
      if (c === "\\") i++
      else if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'") { quote = c; continue }
    if (c === "(") depth++
    else if (c === ")") {
      depth--
      if (depth === 0) return text.slice(open + 1, i)
    }
  }
  return ""
}

function pyTautologyReason(a) {
  const original = (a.text ?? "").trim()
  if (a.kind === "py-assert") {
    const expr = splitPyTopLevelCommas(original.replace(/^assert\s+/, ""))[0] ?? ""
    const atom = stripPyOuterParens(expr)
    if (/^(?:True|1)$/.test(atom)) return "assertion of a constant truthy literal is always green"
    const comparison = splitPyComparison(expr)
    if (comparison !== null && samePyAtom(comparison[0], comparison[1])) return `assert ${stripPyOuterParens(comparison[0]).slice(0, 40)} compared with itself`
    return null
  }
  if (a.kind !== "unittest") return null
  const m = /^\s*self\s*\.\s*(assertTrue|assertFalse|assertEqual|assertIs)\s*\(/.exec(original)
  if (m === null) return null
  const inner = pyParenInner(original, m[0].length - 1)
  const args = splitPyTopLevelCommas(inner)
  if (m[1] === "assertTrue" && /^(?:True|1)$/.test(stripPyOuterParens(args[0] ?? ""))) return "self.assertTrue constant literal is always green"
  if ((m[1] === "assertTrue" || m[1] === "assertFalse")) {
    const comparison = splitPyComparison(args[0] ?? "")
    if (comparison !== null && samePyAtom(comparison[0], comparison[1])) return `self.${m[1]} of a same-atom comparison has a predetermined outcome`
  }
  if ((m[1] === "assertEqual" || m[1] === "assertIs") && args.length >= 2 && samePyAtom(args[0], args[1])) return `self.${m[1]} compares a value with itself`
  return null
}

function collectJsCatchRegions(scanFull, block) {
  const regions = []
  if (block.bodyOpen === -1 || block.bodyClose === -1) return regions
  const re = new RegExp(String.raw`\bcatch\s*(?:\([^)]*\))?\s*\{`, "g")
  re.lastIndex = block.bodyOpen
  let m
  while ((m = re.exec(scanFull)) !== null && m.index < block.bodyClose) {
    const open = m.index + m[0].length - 1
    const close = balancedClose(scanFull, open, "{", "}")
    if (close === -1 || close > block.bodyClose) continue
    const inner = scanFull.slice(open + 1, close)
    regions.push({ start: m.index, end: close, empty: inner.replace(/[\s;]/g, "") === "", lineNo: lineNoAtOffset(scanFull, m.index) })
    re.lastIndex = open + 1
  }
  return regions
}

function collectPyExceptRegions(block) {
  const regions = []
  const lines = block.bodyLines
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)except\s*\*?(?:\s+[^:]*)?:\s*(.*)$/.exec(lines[i].scan)
    if (m === null) continue
    const indent = m[1].length
    const body = []
    if (m[2].trim() !== "") {
      body.push(m[2].trim())
      regions.push({ startLine: lines[i].lineNo, endLine: lines[i].lineNo, empty: body.every((s) => s === "pass"), lineNo: lines[i].lineNo })
      continue
    }
    let end = i
    for (let j = i + 1; j < lines.length; j++) {
      const scan = lines[j].scan
      if (scan.trim() === "") { end = j; continue }
      const ind = scan.length - scan.trimStart().length
      if (ind <= indent) break
      body.push(scan.trim())
      end = j
    }
    regions.push({ startLine: lines[i].lineNo, endLine: lines[end]?.lineNo ?? lines[i].lineNo, empty: body.length > 0 && body.every((s) => s === "pass"), lineNo: lines[i].lineNo })
  }
  return regions
}

function insideJsRegions(site, regions, scanFull) {
  if (typeof site.offset === "number") return regions.some((r) => site.offset >= r.start && site.offset <= r.end)
  return regions.some((r) => lineNoAtOffset(scanFull, r.start) <= site.lineNo && site.lineNo <= lineNoAtOffset(scanFull, r.end))
}

function insidePyRegions(site, regions) {
  return regions.some((r) => site.lineNo >= r.startLine && site.lineNo <= r.endLine)
}

function expectChainHasAsyncModifier(scanFull, a) {
  if (a.kind !== "expect" || typeof a.offset !== "number") return false
  const open = scanFull.indexOf("(", a.offset)
  if (open === -1 || open > a.offset + 32) return false
  if (/\bexpect\s*\.\s*(?:poll|element)\s*$/.test(scanFull.slice(a.offset, open))) return true
  const close = balancedClose(scanFull, open, "(", ")")
  if (close === -1) return false
  let pos = close + 1
  for (let steps = 0; steps < 8; steps++) {
    const seg = /^\s*(?:\?\s*\.|!\s*\.|\.)\s*([A-Za-z_$][\w$]*)/.exec(scanFull.slice(pos, pos + 200))
    if (seg === null) return false
    if (seg[1] === "resolves" || seg[1] === "rejects") return true
    const afterName = pos + seg[0].length
    const call = /^\s*(?:\?\s*\.\s*|!\s*)?\(/.exec(scanFull.slice(afterName, afterName + 32))
    if (call === null) { pos = afterName; continue }
    const callOpen = afterName + call[0].length - 1
    const callClose = balancedClose(scanFull, callOpen, "(", ")")
    if (callClose === -1) return false
    pos = callClose + 1
  }
  return false
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function asyncAssertionHeld(scanFull, block, a) {
  const before = scanFull.slice(Math.max(block.bodyOpen, a.offset - 180), a.offset)
  // a dotted member prefix (globalThis.) between await/return and expect does not break the hold
  if (/(?:\bawait|\breturn)\s+(?:[A-Za-z_$][\w$]*\s*(?:\?\s*)?\.\s*)*$/.test(before)) return true
  // direct element of an awaited/returned aggregation is held, including parenthesized await (Promise.all([...]))
  if (/\b(?:await|return)\s+(?:\(\s*)*Promise\s*\.\s*(?:all|allSettled)\s*\(\s*(?:\(\s*)?\[[^\]]*$/.test(before)) return true
  // expression-body arrow tests return their body implicitly: it("x", () => expect(p).rejects...)
  if (scanFull[block.bodyOpen] !== "{" && /^[\s(]*$/.test(scanFull.slice(block.bodyOpen, a.offset))) return true
  const assign = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)(?:\s*:\s*[^=;]+)?\s*=\s*$/.exec(before)
  if (assign === null) return false
  const rest = scanFull.slice(a.offset, block.bodyClose + 1)
  const name = escapeRegExp(assign[1])
  return new RegExp(String.raw`\b(?:await|return)\s+(?:${name}\b|Promise\s*\.\s*(?:all|allSettled)\s*\([^)]*\b${name}\b)`).test(rest)
}

function collectJsTimerRanges(scanFull, block) {
  const ranges = []
  const re = /\bset(?:Timeout|Interval)\s*\(/g
  re.lastIndex = block.bodyOpen
  let m
  while ((m = re.exec(scanFull)) !== null && m.index < block.bodyClose) {
    const open = m.index + m[0].length - 1
    const close = balancedClose(scanFull, open, "(", ")")
    if (close === -1 || close > block.bodyClose) continue
    ranges.push({ start: m.index, end: close })
    re.lastIndex = open + 1
  }
  return ranges
}

function blockUsesDoneCallback(scanFull, block, lineStarts) {
  const blockStart = lineStarts?.[block.startLine - 1] ?? Math.max(0, block.bodyOpen - 320)
  const header = scanFull.slice(blockStart, block.bodyOpen)
  return /\b(?:done|cb)\b/.test(header)
}

function fixedSleepHits(block, lang) {
  const hits = []
  if (lang === "js") {
    const joined = block.bodyLines.map((l) => l.scan).join("\n")
    JS_PROMISE_SLEEP_RE.lastIndex = 0
    let m
    while ((m = JS_PROMISE_SLEEP_RE.exec(joined)) !== null) {
      const relative = lineNoAtOffset(joined, m.index) - 1
      hits.push({ lineNo: (block.bodyLines[0]?.lineNo ?? 1) + relative, kind: "setTimeout promise" })
    }
    for (const line of block.bodyLines) {
      if (JS_AWAIT_SLEEP_RE.test(line.scan)) hits.push({ lineNo: line.lineNo, kind: "await sleep" })
      if (JS_WAIT_TIMEOUT_RE.test(line.scan)) hits.push({ lineNo: line.lineNo, kind: "waitForTimeout" })
      if (JS_NAMED_DELAY_RE.test(line.scan)) hits.push({ lineNo: line.lineNo, kind: "named delay" })
      if (JS_CY_WAIT_RE.test(line.scan)) hits.push({ lineNo: line.lineNo, kind: "cy.wait" })
    }
  } else {
    for (const line of block.bodyLines) {
      if (PY_FIXED_SLEEP_RE.test(line.scan)) hits.push({ lineNo: line.lineNo, kind: "sleep" })
    }
  }
  hits.sort((a, b) => a.lineNo - b.lineNo)
  return hits.filter((hit, idx) => idx === 0 || hit.lineNo !== hits[idx - 1].lineNo || hit.kind !== hits[idx - 1].kind)
}

function memberAccessBefore(text, index) {
  let pos = index - 1
  while (pos >= 0 && /\s/.test(text[pos])) pos--
  if (text[pos] !== ".") return false
  // globalThis.expect is the canonical runner binding in globals mode, unlike obj.expect
  let start = pos - 1
  while (start >= 0 && /\s/.test(text[start])) start--
  const wordEnd = start + 1
  while (start >= 0 && /[\w$]/.test(text[start])) start--
  return text.slice(start + 1, wordEnd) !== "globalThis"
}

function nonMemberRegexTest(re, text) {
  const scanRe = new RegExp(re.source, "g")
  let m
  while ((m = scanRe.exec(text)) !== null) {
    if (!memberAccessBefore(text, m.index)) return true
  }
  return false
}

function hasExpectAssertionContract(block) {
  for (const line of block.bodyLines) {
    if (nonMemberRegexTest(/\bexpect\s*\.\s*hasAssertions\s*\(/, line.scan)) return true
    const assertionsRe = new RegExp(EXPECT_ASSERTION_COUNT_RE.source, "g")
    let m
    while ((m = assertionsRe.exec(line.scan)) !== null) {
      if (!memberAccessBefore(line.scan, m.index) && (!/^\d+$/.test(m[1]) || Number.parseInt(m[1], 10) > 0)) return true
    }
  }
  return false
}

function blockHasAssertionEvidence(block, lang) {
  if (block.asserts.length > 0) return true
  for (const line of block.bodyLines) {
    const scan = line.scan ?? ""
    if (lang === "js") {
      if (nonMemberRegexTest(EXPECT_ASSERTIONS_RE, scan)) return true
      if (JS_USERLAND_ASSERT_RE.test(scan)) return true
      if (JS_RTL_THROWING_QUERY_RE.test(scan)) return true
    } else {
      if (PY_USERLAND_ASSERT_RE.test(scan)) return true
    }
  }
  return false
}

function isSnapshotAssert(a, lang) {
  if (lang === "js") return a.kind === "expect" && a.invoked === true && SNAPSHOT_MATCHERS.has(a.matcherName ?? "")
  if (a.kind === "py-assert") return /\bassert_snapshot\b/.test(a.scan) || /==\s*snapshot\b|\bsnapshot\s*==/.test(a.scan)
  return false
}

// Extraction runs once per file; every test rule consumes the shared block+assert primitives.
export function analyzeTestFile(rel, text) {
  const normRel = String(rel).replaceAll("\\", "/")
  const extraction = extractTestBlocks(text, normRel)
  const scanFull = extraction.lang === "js" ? blankJsCommentsStrings(text, { rel: normRel }) : null
  const blocks = extraction.blocks.map((block) => ({
    ...block,
    asserts: extraction.lang === "py" ? findPyAsserts(block) : findJsAsserts(block, scanFull, text),
  }))
  return { rel: normRel, lang: extraction.lang, blocks, failed: extraction.failed, frameworks: frameworkHints(text, extraction.lang) }
}

export function checkTestFile(rel, text, opts = {}) {
  const analysis = opts.analysis ?? analyzeTestFile(rel, text)
  const normRel = analysis.rel
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const lineStarts = lineStartOffsets(text)
  const structuralScan = analysis.lang === "js" ? blankJsCommentsStrings(text, { rel: normRel }) : blankPyCommentsStrings(text)
  const fakeTimerEnvironment = analysis.lang === "js" ? JS_FAKE_TIMERS_RE.test(structuralScan) : PY_FAKE_TIME_RE.test(text.slice(0, 4096))
  const fileCache = new Map()
  const onlyLines = opts.onlyLines instanceof Set ? opts.onlyLines : null
  const findings = []
  const push = (rule, lineNo, reason) => {
    if (onlyLines !== null && !onlyLines.has(lineNo)) return
    if (suppressed(lines, lineNo - 1, rule, fileCache)) return
    findings.push({ rel: normRel, rule, severity: "warning", lineNo, lines: [lines[lineNo - 1] ?? ""], reason })
  }

  for (const block of analysis.blocks) {
    if (block.focused) {
      push("test/focused-test", block.startLine, `focused ${block.callee} (.only/fit/fdescribe) skips the rest of the suite`)
    }
    // suite containers span nested test bodies: assertion rules consume only leaf test blocks or findings duplicate
    if (block.kind !== "test") continue
    if (analysis.lang === "js") {
      for (const a of block.asserts) {
        // negated equality asserts difference — the opposite of a tautology
        if (a.kind !== "expect" || a.invoked !== true || a.negated === true || !EQUALITY_MATCHERS.has(a.matcherName ?? "")) continue
        if (sameAtom(a.expectArgScan ?? "", firstArg(a.matcherArgScan ?? ""))) {
          push("test/tautology", a.lineNo, `expect(${a.expectArgScan.slice(0, 40)}).${a.matcherName}(same) compares a value with itself`)
        }
      }
    } else {
      for (const a of block.asserts) {
        const reason = pyTautologyReason(a)
        if (reason !== null) push("test/tautology", a.lineNo, reason)
      }
    }

    if (block.extracted !== false && block.hypothesis !== true && !NAME_EXEMPT_RE.test(block.name) && !blockHasAssertionEvidence(block, analysis.lang)) {
      push("test/no-assertion", block.startLine, `test "${block.name.slice(0, 60)}" body contains no assertion`)
    }

    const sites = markWeakAssertions(assertionSites(block, analysis.lang, lineStarts), analysis.lang)
    if (sites.length === 1 && sites[0].weak === true) {
      push("test/sole-weak-assertion", sites[0].lineNo, "the only assertion in this test is an existence/truthiness check, not a behavior contract")
    }

    if (analysis.lang === "js") {
      const regions = collectJsCatchRegions(structuralScan, block)
      // empty catch is slop only without assertions outside it; otherwise catch{} is best-effort cleanup
      const assertionOutside = sites.some((site) => !insideJsRegions(site, regions, structuralScan))
      for (const region of regions.filter((r) => r.empty)) {
        if (assertionOutside) continue
        push("test/swallowed-assertion", region.lineNo, "empty catch inside a test swallows the failure signal")
      }
      const counted = sites.length > 0 && !hasExpectAssertionContract(block)
      if (counted && sites.every((site) => insideJsRegions(site, regions, structuralScan))) {
        push("test/swallowed-assertion", sites[0].lineNo, "every assertion in this test is inside catch — if nothing throws, the test passes vacuously")
      }
    } else {
      const regions = collectPyExceptRegions(block)
      const assertionOutside = sites.some((site) => !insidePyRegions(site, regions))
      for (const region of regions.filter((r) => r.empty)) {
        if (assertionOutside) continue
        push("test/swallowed-assertion", region.lineNo, "empty except/pass inside a test swallows the failure signal")
      }
      if (sites.length > 0 && sites.every((site) => insidePyRegions(site, regions))) {
        push("test/swallowed-assertion", sites[0].lineNo, "every assertion in this test is inside except — if nothing raises, the test passes vacuously")
      }
    }

    if (analysis.lang === "js") {
      for (const a of block.asserts) {
        if (!expectChainHasAsyncModifier(structuralScan, a)) continue
        if (asyncAssertionHeld(structuralScan, block, a)) continue
        push("test/unawaited-assertion", a.lineNo, "async expect assertion is neither awaited nor returned, so its completion cannot fail the test")
      }
      JS_SCREEN_FIND_BY_RE.lastIndex = block.bodyOpen
      let findBy
      while ((findBy = JS_SCREEN_FIND_BY_RE.exec(structuralScan)) !== null && findBy.index < block.bodyClose) {
        const site = { offset: findBy.index }
        if (asyncAssertionHeld(structuralScan, block, site)) continue
        push("test/unawaited-assertion", lineNoAtOffset(structuralScan, findBy.index), "screen.findBy* promise is neither awaited nor returned, so its rejection cannot fail the test")
      }
      if (!fakeTimerEnvironment && !blockUsesDoneCallback(structuralScan, block, lineStarts)) {
        const timerRanges = collectJsTimerRanges(structuralScan, block)
        for (const a of block.asserts) {
          if (a.kind !== "expect" || typeof a.offset !== "number") continue
          const range = timerRanges.find((r) => a.offset >= r.start && a.offset <= r.end)
          if (range === undefined) continue
          // awaited outer statements hold timers; top-level ';'/newlines delimit multiline await expressions
          const slice = structuralScan.slice(Math.max(block.bodyOpen + 1, range.start - 400), range.start)
          let depth = 0
          let boundary = -1
          for (let k = 0; k < slice.length; k++) {
            const ch = slice[k]
            if (ch === "(" || ch === "[") depth++
            else if (ch === ")" || ch === "]") depth--
            else if ((ch === ";" || ch === "\n") && depth <= 0) boundary = k
          }
          if (/\bawait\b/.test(slice.slice(boundary + 1))) continue
          push("test/unawaited-assertion", a.lineNo, "expect inside a timer callback runs after the test has completed unless done or fake timers hold it open")
        }
      }
    }

    if (!fakeTimerEnvironment) {
      for (const hit of fixedSleepHits(block, analysis.lang)) {
        push("test/fixed-sleep", hit.lineNo, `fixed literal-duration ${hit.kind} in the test body; wait for a condition or control time deterministically`)
      }
    }

    if (analysis.lang === "js") {
      for (const a of block.asserts) {
        if (a.kind !== "expect" || a.bare !== true) continue
        // stored-for-later expect objects are a documented residual FP; the simple assignment case is cheap to spare
        const lineScan = block.bodyLines.find((l) => l.lineNo === a.lineNo)?.scan ?? lines[a.lineNo - 1] ?? ""
        if (JS_STORED_EXPECT_RE.test(lineScan)) continue
        push("test/bare-expect", a.lineNo, `expect(...) chain ends without invoking a matcher — the assertion never runs`)
      }
    } else {
      for (const line of block.bodyLines) {
        if (PY_BARE_MOCK_ASSERT_RE.test(line.scan)) {
          push("test/bare-expect", line.lineNo, "mock.assert_* referenced without calling it — the verification never runs")
        }
      }
    }

    if (block.extracted !== false && block.asserts.length > 0 && block.asserts.every((a) => isSnapshotAssert(a, analysis.lang))) {
      push("test/snapshot-only", block.asserts[0].lineNo, `all ${block.asserts.length} assertion(s) in this test are snapshot matchers`)
    }
  }

  const subject = subjectOfTestFile(normRel)
  if (subject !== null && subject !== "") {
    if (analysis.lang === "js") {
      for (const mock of findJsModuleMocks(text)) {
        if (mock.basename === subject) {
          push("test/mocked-subject", mock.lineNo, `mock target "${mock.target}" resolves to the module under test itself (${subject})`)
        }
      }
    } else {
      for (const patch of findPyModulePatches(text)) {
        // python fires only on whole-module substitution; attribute patches are the recommended idiom (TECH_DEBT)
        if (patch.target === subject) {
          push("test/mocked-subject", patch.lineNo, `patch target "${patch.target}" replaces the module under test itself (${subject}) wholesale`)
        }
      }
    }
  }
  return findings
}

export function emptyTestCoverage() {
  return { testFiles: 0, extractedBlocks: 0, unextractedBlocks: 0, pendingBlocks: 0, unresolvedBlocks: 0, unresolvedBlockFiles: [], unextractedFiles: [], failedBlocks: 0, failedBlockFiles: [], desyncedFiles: [] }
}

// Only real runner signals make zero-block files coverage gaps; member calls like regex.test(...) never count
const JS_SIGNAL_RE = /(?<![\w.])(?:it|test|describe|context|specify|suite)(?:\s*\??\s*\.\s*\w+)*\s*(?:\?\s*\.\s*)?\(|\bglobalThis\s*(?:\?\s*)?\.\s*(?:it|test|describe|context|specify|suite)(?![\w$])|from\s+['"](?:vitest|jest|mocha|ava|node:test)['"]|require\(\s*['"](?:vitest|jest|mocha|ava|node:test)['"]/
const JS_RAW_SIGNAL_RE = /^\s*(?:it|test|describe|context|specify|suite)(?:\s*\??\s*\.\s*\w+)*\s*(?:\?\s*\.\s*)?\(|^\s*globalThis\s*(?:\?\s*)?\.\s*(?:it|test|describe|context|specify|suite)(?![\w$])|^\s*import\b[^\n]*\bfrom\s*['"](?:vitest|jest|mocha|ava|node:test)['"]|^\s*(?:const|let|var)\b[^\n]*require\(\s*['"](?:vitest|jest|mocha|ava|node:test)['"]/m
const PY_SIGNAL_RE = /^\s*(?:def\s+test_|class\s+Test|import\s+pytest|from\s+pytest|import\s+unittest)/m

// blanking wipes string literals, so import signals match raw text — censorship there breaks the import
const JS_IMPORT_SIGNAL_RE = /(?:^|\n)\s*import\b[^\n]*\bfrom\s*['"](?:vitest|jest|mocha|ava|node:test)['"]|(?:^|\n)\s*(?:const|let|var)\b[^\n]*require\(\s*['"](?:vitest|jest|mocha|ava|node:test)['"]/

function runnerSignals(text, lang) {
  const signalText = lang === "py" ? blankPyCommentsStrings(text) : blankJsCommentsStrings(text)
  const re = lang === "py" ? PY_SIGNAL_RE : JS_SIGNAL_RE
  const importSignal = lang !== "py" && JS_IMPORT_SIGNAL_RE.test(text)
  return { blanked: re.test(signalText) || importSignal, raw: lang === "py" ? re.test(text) : JS_RAW_SIGNAL_RE.test(text) }
}

export function analyzeTestFiles(files, root, { excludePaths = [], genCtx = null, scanContext = null } = {}) {
  const coverage = emptyTestCoverage()
  const analyses = []
  for (const file of files) {
    const rel = scanContext ? scanContext.scanRel(file) : toRel(root, file)
    if (isExcludedPath(rel, excludePaths)) continue
    // the extraction engine targets JS/TS/Python only; other-language tests are out of layer scope, not coverage gaps
    if (!/\.(?:[cm]?[jt]sx?|py)$/i.test(rel)) continue
    if (!isPotentialTestFilePath(rel)) continue
    const text = scanContext ? scanContext.text(file) : readScannable(file)
    if (typeof text !== "string") continue
    if (!isTestFilePath(rel, text) || !isExtractionCoverageRelevant(rel, text)) continue
    const generated = scanContext ? scanContext.generated(file, "scan") : isGeneratedFile(rel, text, genCtx)
    if (generated) continue
    coverage.testFiles++
    const analysis = analyzeTestFile(rel, text)
    const testBlocks = analysis.blocks.filter((b) => b.kind === "test")
    const extractedTestBlocks = testBlocks.filter((b) => b.extracted === true).length
    coverage.extractedBlocks += extractedTestBlocks
    coverage.unextractedBlocks += analysis.blocks.filter((b) => b.extracted === false).length
    coverage.pendingBlocks += analysis.blocks.filter((b) => b.pending === true).length
    const unresolvedBlocks = analysis.blocks.filter((b) => b.unresolved === true)
    const unresolved = unresolvedBlocks.length
    coverage.unresolvedBlocks += unresolved
    if (unresolved > 0) coverage.unresolvedBlockFiles.push({ rel, count: unresolved, lines: unresolvedBlocks.map((b) => b.startLine) })
    coverage.failedBlocks += analysis.failed
    if (analysis.failed > 0) coverage.failedBlockFiles.push({ rel, count: analysis.failed })
    const signals = runnerSignals(text, analysis.lang)
    const desync = analysis.lang === "js" ? detectJsBlankerDesync(text, { rel }) : null
    const degradedRawSignal = signals.raw && (desync !== null || analysis.failed > 0)
    const signal = signals.blanked || degradedRawSignal
    if (desync !== null) {
      coverage.desyncedFiles.push({ rel, kind: desync.kind, lineNo: lineNoAtOffset(text, desync.offset) })
    }
    // naming keys coverage: zero extracted bodies in a runner-named file degrades even when content is censored
    const pendingOnly = testBlocks.length > 0 && testBlocks.every((b) => b.pending === true)
    const namingDegraded = extractedTestBlocks === 0 && !pendingOnly && hasStrongTestFileName(rel)
    // raw text is only a second-pass probe when extraction already shows structural degradation
    const signalDegraded = (analysis.blocks.length === 0 || (unresolved > 0 && extractedTestBlocks === 0)) && signal
    if (namingDegraded || signalDegraded) coverage.unextractedFiles.push(rel)
    analyses.push({ analysis, text })
  }
  return { coverage, analyses }
}

export function checkTestFiles(files, root, opts = {}) {
  const { coverage, analyses } = analyzeTestFiles(files, root, opts)
  const findings = []
  for (const { analysis, text } of analyses) {
    findings.push(...checkTestFile(analysis.rel, text, { ...opts, analysis }))
  }
  return { findings, coverage }
}

export function emitTestCoverageWarning(coverage) {
  if (coverage.unextractedFiles.length > 0) {
    const n = coverage.unextractedFiles.length
    const sample = coverage.unextractedFiles.slice(0, 5).join(", ")
    const message =
      currentLang() === "en"
        ? `slop-gate: test-layer extraction found 0 test blocks in ${n} runner-collected test file(s) (${sample}) — coverage degrades by file naming, content censorship cannot hide it`
        : `slop-gate: test-слой извлёк 0 тестовых блоков в ${n} runner-именованных тестовых файле(ах) (${sample}) — покрытие деградирует по имени файла, цензура контента это не скрывает`
    emitScanWarning("test-unextracted", message, String(n))
  }
  if (coverage.unresolvedBlocks > 0) {
    const sample = coverage.unresolvedBlockFiles.slice(0, 5).map((f) => `${f.rel}:${(f.lines ?? []).join("+")}`).join(", ")
    const message =
      currentLang() === "en"
        ? `slop-gate: ${coverage.unresolvedBlocks} executable test callback(s) are not inline-extractable (${sample}) — bodies are outside rule coverage`
        : `slop-gate: ${coverage.unresolvedBlocks} исполняемых test-callback(ов) не извлекаются inline (${sample}) — тела вне покрытия правил`
    emitScanWarning("test-unresolved-blocks", message, String(coverage.unresolvedBlocks))
  }
  if (coverage.failedBlocks > 0) {
    const sample = coverage.failedBlockFiles.slice(0, 5).map((f) => f.rel).join(", ")
    const message =
      currentLang() === "en"
        ? `slop-gate: ${coverage.failedBlocks} test block extraction failure(s) in ${coverage.failedBlockFiles.length} file(s) (${sample})`
        : `slop-gate: ${coverage.failedBlocks} ошибок извлечения test-блоков в ${coverage.failedBlockFiles.length} файле(ах) (${sample})`
    emitScanWarning("test-extraction-failed", message, String(coverage.failedBlocks))
  }
  if (coverage.desyncedFiles.length > 0) {
    const sample = coverage.desyncedFiles.slice(0, 5).map((f) => `${f.rel}:${f.kind}`).join(", ")
    const message =
      currentLang() === "en"
        ? `slop-gate: test scanner hit an unterminated or lexically uncertain construct (${sample}) — extraction coverage is degraded`
        : `slop-gate: test-сканер встретил незавершённую или лексически неопределённую конструкцию (${sample}) — покрытие извлечения деградировано`
    emitScanWarning("test-blanker-desync", message, String(coverage.desyncedFiles.length))
  }
}
