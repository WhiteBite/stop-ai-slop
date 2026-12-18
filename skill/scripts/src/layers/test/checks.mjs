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
const JS_USERLAND_ASSERT_RE = /\b(?:assert|expect|verify|check)[A-Z][\w$]*\s*\(/
const PY_USERLAND_ASSERT_RE = /\b(?:assert|expect|verify|check)_[a-z]\w*\s*\(/
const EXPECT_ASSERTIONS_RE = /\bexpect\s*\.\s*(?:assertions|hasAssertions)\s*\(/
// longest names first so assert_called_once_with is not eaten by the assert_called prefix
// the (?![\w]...) guard blocks prefix backtracking: assert_called_once must not match inside assert_called_once_with
const PY_BARE_MOCK_ASSERT_RE = /\.(assert_called_once_with|assert_called_once|assert_called_with|assert_not_called|assert_any_call|assert_has_calls|assert_called)(?![\w]|\s*\()/
const JS_STORED_EXPECT_RE = /\b(?:const|let|var)\s+[\w$]+\s*=\s*expect\s*\(/

function blockHasAssertionEvidence(block, lang) {
  if (block.asserts.length > 0) return true
  for (const line of block.bodyLines) {
    const scan = line.scan ?? ""
    if (lang === "js") {
      if (EXPECT_ASSERTIONS_RE.test(scan)) return true
      if (JS_USERLAND_ASSERT_RE.test(scan)) return true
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
        if (patch.head === subject) {
          push("test/mocked-subject", patch.lineNo, `patch target "${patch.target}" is the module under test itself (${subject})`)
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
