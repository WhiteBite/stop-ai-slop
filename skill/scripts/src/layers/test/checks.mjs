import { emitScanWarning } from "../../runtime/diskio.mjs"
import { isExcludedPath, toRel } from "../../runtime/paths.mjs"
import { collectMatchingFiles } from "../../runtime/paths.mjs"
import { CLI_SKIPPED_SEGMENTS } from "../../profiles.mjs"
import { readScannable } from "../../runtime/diskio.mjs"
import { isGeneratedFile } from "../../generated.mjs"
import { layeredKnownRule, parseDirective } from "../shared/suppression.mjs"
import { currentLang } from "../../runtime/i18n.mjs"
import { blankJsCommentsStrings, blankPyCommentsStrings, extractTestBlocks, findJsAsserts, findJsModuleMocks, findPyAsserts, findPyModulePatches, firstArg, frameworkHints, isExtractionCoverageRelevant, isTestFilePath, sameAtom, SNAPSHOT_MATCHERS, subjectOfTestFile } from "./extract.mjs"

export { isTestFilePath, isExtractionCoverageRelevant } from "./extract.mjs"

export function collectTestFiles(paths, root, excludePaths = []) {
  return collectMatchingFiles(paths, root, isTestFilePath, excludePaths, CLI_SKIPPED_SEGMENTS)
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
const PY_SELF_TAUTO_RE = /\bassert\s+([A-Za-z_]\w*(?:\.\w+)*)\s*(?:==|is)\s+([A-Za-z_]\w*(?:\.\w+)*)\b/
const PY_ASSERT_TRUE_RE = /\bassert\s+(?:True|1)\s*(?:$|[,)#])/

// no-assertion exemptions: smoke/bench markers in the test name, documented in ignoreWhen
const NAME_EXEMPT_RE = /(?:smoke|probe|sanity|ping|bench|perf)/i
// userland assert helpers count as assertions: conservative whitelist, prefix + capital (js) or prefix_snake (py)
const JS_USERLAND_ASSERT_RE = /\b(?:assert|expect|verify|check|validate)[A-Z][\w$]*\s*\(/
const PY_USERLAND_ASSERT_RE = /\b(?:assert|expect|verify|check|validate)_[a-z]\w*\s*\(/
// RTL throwing lookups (getBy*/findBy* on screen/within) throw on absence, so they are assertion evidence
// even when the result is never used — accepted imprecision, documented in TECH_DEBT
const JS_RTL_THROWING_QUERY_RE = /\b(?:screen|within\s*\([^)]*\))\s*\.\s*(?:get|find)By[A-Z]\w*\s*\(/
const EXPECT_ASSERTIONS_RE = /\bexpect\s*\.\s*(?:assertions|hasAssertions)\s*\(/
// longest names first so assert_called_once_with is not eaten by the assert_called prefix
// the (?![\w]...) guard blocks prefix backtracking: assert_called_once must not match inside assert_called_once_with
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

function isWeakPyAssertion(a) {
  const scan = (a.scan ?? "").trim()
  if (a.kind === "unittest") {
    if (/\bself\s*\.\s*assert(?:IsNotNone|NotNull)\s*\(/.test(scan)) return true
    if (/\bself\s*\.\s*assertTrue\s*\(\s*[^,]+?\s+is\s+not\s+None\s*\)/.test(scan)) return true
    if (/\bself\s*\.\s*assertTrue\s*\(\s*[^,]+?\s*!=\s*None\s*\)/.test(scan)) return true
    if (/\bself\s*\.\s*assertTrue\s*\(\s*len\s*\([^)]*\)\s*(?:>|!=)\s*0\s*\)/.test(scan)) return true
    return false
  }
  if (a.kind !== "py-assert") return false
  let expr = scan.replace(/^assert\s+/, "").trim()
  expr = expr.split(",")[0].trim()
  while (/^\((.*)\)$/.test(expr)) expr = expr.replace(/^\((.*)\)$/, "$1").trim()
  // weak means pure existence: non-None checks or bare truthiness; isinstance/predicates are behavior contracts
  if (/^[A-Za-z_]\w*(?:\s*\.\s*\w+)*\s+is\s+not\s+None$/.test(expr)) return true
  if (/^[A-Za-z_]\w*(?:\s*\.\s*\w+)*\s*!=\s*None$/.test(expr)) return true
  if (/^len\s*\([^)]*\)\s*(?:>|!=)\s*0$/.test(expr)) return true
  return /^(?:not\s+)?[A-Za-z_]\w*$/.test(expr)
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
  const close = balancedClose(scanFull, open, "(", ")")
  if (close === -1) return false
  let pos = close + 1
  for (let steps = 0; steps < 8; steps++) {
    const seg = /^\s*\.\s*([A-Za-z_$][\w$]*)/.exec(scanFull.slice(pos, pos + 200))
    if (seg === null) return false
    if (seg[1] === "resolves" || seg[1] === "rejects") return true
    const afterName = pos + seg[0].length
    const call = /^\s*\(/.exec(scanFull.slice(afterName, afterName + 32))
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
  if (/(?:\bawait|\breturn)\s*$/.test(before)) return true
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

function hasExpectAssertionContract(block) {
  for (const line of block.bodyLines) {
    if (/\bexpect\s*\.\s*hasAssertions\s*\(/.test(line.scan)) return true
    const m = /\bexpect\s*\.\s*assertions\s*\(\s*([^),\s]+)/.exec(line.scan)
    if (m !== null && (!/^\d+$/.test(m[1]) || Number.parseInt(m[1], 10) > 0)) return true
  }
  return false
}

function blockHasAssertionEvidence(block, lang) {
  if (block.asserts.length > 0) return true
  for (const line of block.bodyLines) {
    const scan = line.scan ?? ""
    if (lang === "js") {
      if (EXPECT_ASSERTIONS_RE.test(scan)) return true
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
  const scanFull = extraction.lang === "js" ? blankJsCommentsStrings(text) : null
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
  const structuralScan = analysis.lang === "js" ? blankJsCommentsStrings(text) : blankPyCommentsStrings(text)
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
        if (a.kind !== "py-assert") continue
        if (PY_ASSERT_TRUE_RE.test(a.scan)) {
          push("test/tautology", a.lineNo, "assert True is always green")
          continue
        }
        const m = PY_SELF_TAUTO_RE.exec(a.scan)
        if (m !== null && m[1] === m[2]) {
          push("test/tautology", a.lineNo, `assert ${m[1]} compared with itself`)
        }
      }
    }

    if (!NAME_EXEMPT_RE.test(block.name) && !blockHasAssertionEvidence(block, analysis.lang)) {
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
        push("test/unawaited-assertion", a.lineNo, ".resolves/.rejects assertion is neither awaited nor returned, so its rejection cannot fail the test")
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

    if (block.asserts.length > 0 && block.asserts.every((a) => isSnapshotAssert(a, analysis.lang))) {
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
  return { testFiles: 0, extractedBlocks: 0, unextractedFiles: [], failedBlocks: 0 }
}

// Zero-signal files are not coverage gaps; signal-bearing files with zero blocks are extraction failures.
// member calls (regex.test(...)) are never runner signals — same precision class as the extractor callee guard
const JS_SIGNAL_RE = /(?<![\w.])(?:it|test|describe|context|specify|suite)(?:\s*\.\s*\w+)*\s*\(|from\s+['"](?:vitest|jest|mocha|ava|node:test)['"]|require\(\s*['"](?:vitest|jest|mocha|ava|node:test)['"]/
const PY_SIGNAL_RE = /^\s*(?:def\s+test_|class\s+Test|import\s+pytest|from\s+pytest|import\s+unittest)/m

export function analyzeTestFiles(files, root, { excludePaths = [], genCtx = null, scanContext = null } = {}) {
  const coverage = emptyTestCoverage()
  const analyses = []
  for (const file of files) {
    const rel = scanContext ? scanContext.scanRel(file) : toRel(root, file)
    if (!isTestFilePath(rel) || isExcludedPath(rel, excludePaths)) continue
    // the extraction engine targets JS/TS/Python only; other-language tests are out of layer scope, not coverage gaps
    if (!/\.(?:[cm]?[jt]sx?|py)$/i.test(rel)) continue
    if (!isExtractionCoverageRelevant(rel)) continue
    const text = scanContext ? scanContext.text(file) : readScannable(file)
    if (typeof text !== "string") continue
    const generated = scanContext ? scanContext.generated(file, "scan") : isGeneratedFile(rel, text, genCtx)
    if (generated) continue
    coverage.testFiles++
    const analysis = analyzeTestFile(rel, text)
    coverage.extractedBlocks += analysis.blocks.filter((b) => b.kind === "test").length
    coverage.failedBlocks += analysis.failed
    if (analysis.blocks.length === 0) {
      // signals must live in real code: strings and comments mentioning it( are not runner usage
      const signalText = analysis.lang === "py" ? blankPyCommentsStrings(text) : blankJsCommentsStrings(text)
      const signal = analysis.lang === "py" ? PY_SIGNAL_RE.test(signalText) : JS_SIGNAL_RE.test(signalText)
      if (signal) coverage.unextractedFiles.push(rel)
    }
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
  if (coverage.unextractedFiles.length === 0) return
  const n = coverage.unextractedFiles.length
  const sample = coverage.unextractedFiles.slice(0, 5).join(", ")
  const message =
    currentLang() === "en"
      ? `slop-gate: test-layer extraction found 0 test blocks in ${n} signal-bearing test file(s) (${sample}) — custom runners may be uncovered`
      : `slop-gate: test-слой извлёк 0 тестовых блоков в ${n} файле(ах) с сигналами тестов (${sample}) — кастомные раннеры могут остаться без покрытия`
  emitScanWarning("test-unextracted", message, String(n))
}
