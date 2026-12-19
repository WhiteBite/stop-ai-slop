import { isHarnessConfig, isBaselineFile } from "./file-policy.mjs"
export { HARNESS_CONFIG_RE, BASELINE_FILE_RE, isHarnessConfig, isBaselineFile } from "./file-policy.mjs"
import { join } from "node:path"
import { isExcludedPath, toRel } from "../runtime/paths.mjs"
import { CLI_SKIPPED_SEGMENTS, PROFILES, PROSE_PROFILES, inlineMarkerAt, profileFor, stripCommentMarker } from "../profiles.mjs"
import { cutInlineComment, makeLineClassifier, stripQuotedLiterals } from "../runtime/classify.mjs"
import { isCodePath } from "../detect.mjs"
import { readScannable, readScannableSnapshot } from "../runtime/diskio.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { assertScanCount, collectFiles, countScanBytes, diffHeaderPath } from "../runtime/git.mjs"
import { checkRulesBackdoorFile, collectSupplyChainFiles, isInstructionFile, isSupplyChainTarget } from "./security.mjs"
import { checkRewardAndChatFile } from "./reward.mjs"
import { checkTrustFile, collectTrustFiles, isTrustTarget } from "./trust.mjs"
import { checkTypeDisciplineLines } from "./type-discipline.mjs"
import { layeredKnownRule, parseDirective } from "../layers/shared/suppression.mjs"
import { RULE_BY_ID, DIRECTIVE_ONLY_RULE_IDS } from "../rules.mjs"
import { DIFF_ONLY_RULE_IDS } from "../runtime/harness-rules.mjs"



export const TEST_FILE_RE =
  /(?:^|\/)(?:tests?|__tests__|spec|specs|selftest)\/|(?:\.test|\.spec|_test|_spec|Test|Spec)\.[^./]+$|(?:^|\/)tests?_[^/]+\.py$/i


export const GUARDRAIL_LINE_RE = /\b(?:stop-ai-slop|never|do\s+not|must\s+not|forbidden|required|prohibited|always\s+run|не\s+удаля|запрещ)\b/i

export const IGNORE_DIRECTIVE_RE = /stop-ai-slop-ignore-(?:line|next-line|file)(?:\s+([a-z0-9_/, -]+))?/i

// skipif/skipIf/skipUnless carry a mandatory condition argument — environment-gated skips are the legitimate idiom
export const TEST_SKIP_RES = [
  /\b(?:it|test|describe|suite|context|specify)\.(?:skip|only|todo|fixme)\s*\(/,
  /^\s*(?:xdescribe|xit|xtest|fdescribe|fit)\s*\(/,
  /^\s*@pytest\.mark\.(?:skip|xfail)\b/,
  /\bpytest\.(?:skip|xfail)\s*\(/,
  /^\s*@unittest\.skip\b/,
  /^\s*#\[ignore(?:\s*=\s*"[^"]*")?\]/,
  /\bt\.(?:Skip|Skipf|SkipNow)\s*\(/,
  /^\s*@(?:Disabled|Ignore)\b/,
  /\bexpect\.assertions\s*\(\s*0\s*\)/,
]

export const LINT_SUPPRESS_COMMENT_RES = [
  /eslint-disable(?:-next-line|-line)?\b/,
  /@ts-ignore\b/,
  /@ts-nocheck\b/,
  /@ts-expect-error\s*$/,
  /#\s*type:\s*ignore\b/,
  /#\s*noqa\b/,
  /#\s*pragma:\s*no\s+cover\b/,
  /#\s*pylint:\s*disable=/,
  /\/\/\s*nolint\b/,
  // keyword aliases are interchangeable in ast-v8-to-istanbul (vitest v8 provider); `line` kept as harmless superset
  /\b(?:istanbul|v8|c8|node:coverage)\s+ignore\s+(?:next|line|file|if|else|start|stop)\b/,
  /\bnode:coverage\s+(?:disable|enable)\b/,
]

export const LINT_SUPPRESS_CODE_RES = [
  /^\s*#!?\[allow\((?:clippy::|warnings\b|dead_code\b|unused)/,
  /^\s*@Suppress(?:Warnings)?\s*\(/,
]

export const STUB_CODE_RES = [
  /\b(?:todo|unimplemented)!\s*\(/,
  /\braise\s+NotImplementedError\b/,
]

export const STUB_THROW_RES = [
  /\bthrow\s+(?:new\s+)?(?:Error|UnsupportedOperationException|NotImplementedException|RuntimeException)\s*\(\s*["'`][^"'`]*(?:not\s+implemented|todo|unimplemented|fixme)[^"'`]*["'`]/i,
  /\bpanic\s*\(\s*"[^"]*(?:not\s+implemented|todo|unimplemented)[^"]*"\s*\)/i,
]

export const DEBUG_RESIDUE_RE = /\bdebugger\s*(?:;|$)/

export const PY_DEBUG_RESIDUE_RES = [
  /\bbreakpoint\s*\(\s*\)/,
  /\b(?:pdb|ipdb)\s*\.\s*set_trace\s*\(/,
  /^\s*import\s+(?:pdb|ipdb)\b/,
  /^\s*from\s+(?:pdb|ipdb)\s+import\b/,
]

export const EMPTY_TEST_INLINE_RES = [
  /\b(?:it|test|specify)\s*\(.*=>\s*\{\s*\}\s*\)\s*\)?\s*;?\s*$/,
  /\b(?:it|test|specify)\s*\(.*function\s*(?:[A-Za-z_$][\w$]*)?\s*\([^)]*\)\s*\{\s*\}\s*\)\s*\)?\s*;?\s*$/,
]

export const EMPTY_TEST_OPEN_RES = [
  /\b(?:it|test|specify)\s*\(.*=>\s*\{\s*$/,
  /\b(?:it|test|specify)\s*\(.*function\s*(?:[A-Za-z_$][\w$]*)?\s*\([^)]*\)\s*\{\s*$/,
]

export const EMPTY_TEST_CLOSE_RE = /^\s*\}\s*\)\s*;?\s*$/

export const PY_TEST_DEF_INLINE_RE = /^\s*(?:async\s+)?def\s+test\w*\s*\([^)]*\)\s*:\s*(?:pass|\.\.\.)\s*(?:#.*)?$/
export const PY_TEST_DEF_OPEN_RE = /^\s*(?:async\s+)?def\s+test\w*\s*\([^)]*\)\s*:\s*(?:#.*)?$/
export const PY_DEF_INLINE_PASS_RE = /^\s*(?:async\s+)?def\s+[A-Za-z_]\w*\s*\([^)]*\)\s*:\s*(?:pass|\.\.\.)\s*(?:#.*)?$/
export const PY_DEF_OPEN_RE = /^\s*(?:async\s+)?def\s+[A-Za-z_]\w*\s*\([^)]*\)\s*:\s*(?:#.*)?$/
export const PY_PASS_STMT_RE = /^\s*(?:pass|\.\.\.)\s*(?:#.*)?$/
export const PY_STUB_DECORATOR_RE = /^\s*@\s*(?:overload|abstractmethod|abstract|type_check_only|no_type_check)\b/

export const JS_TS_EXT_RE = /\.(?:[cm]?[jt]sx?)$/i

export const TEST_SLEEP_RES = [
  /\bawait\s+sleep\s*\(/,
  /\bawait\s+new\s+Promise\b.*\bsetTimeout\s*\(/,
  /\btime\.[sS]leep\s*\(/,
  /\bawait\s+asyncio\.sleep\s*\(/,
]

export const EXPECT_CALL_RE = /\bexpect\s*\(/
// Supertest-style `.expect(200)` is not the assertion global; only a bare `expect(` opens a matcher chain.
export function findExpectOpen(bare) {
  let from = 0
  for (;;) {
    const idx = bare.indexOf("expect", from)
    if (idx === -1) return -1
    const prevOk = idx === 0 || !/[\w.]/.test(bare[idx - 1])
    if (prevOk) {
      const tail = bare.slice(idx + "expect".length)
      const trimmed = tail.replace(/^\s+/, "")
      if (trimmed.startsWith("(")) return bare.length - trimmed.length
    }
    from = idx + 1
  }
}
export const EXPECT_MATCHER_RE =
  /\.\s*(?:not\s*\.\s*)?(?:to[A-Z]\w*|(?:to|be|been|is|and|has|with|that|which|of|same|but|does|still|also)\s*\.)/

export const SNAPSHOT_ASSERT_RE =
  /\.(?:toMatchSnapshot|toMatchInlineSnapshot|toThrowErrorMatchingSnapshot|toThrowErrorMatchingInlineSnapshot)\s*\(|\bassertSnapshot\s*\(/

export const STRICT_ASSERT_RE =
  /\.(?:toBe|toEqual|toStrictEqual|toBeCloseTo|toHaveLength|toContain|toBeGreaterThan|toBeGreaterThanOrEqual|toBeLessThan|toBeLessThanOrEqual|toMatchObject|toHaveProperty|toSatisfy)\s*\(|\bassert(?:Equals?|NotEquals?|AlmostEquals?|DictEqual|ListEqual|TupleEqual|SetEqual|MultiLineEqual|Regex|CountEqual|SequenceEqual)\s*\(|\bassert\.(?:strictEqual|deepStrictEqual|deepEqual|notStrictEqual|notDeepStrictEqual)\s*\(/

export const WEAK_ASSERT_RE =
  /\.(?:toBeDefined|toBeTruthy|toBeFalsy|toBeNull|toBeUndefined|toBeNaN)\s*\(|\bexpect\s*\.\s*(?:any|anything|objectContaining|arrayContaining|stringContaining|stringMatching)\s*\(|\bassert(?:True|False|IsNotNone|IsNone|In|NotIn)\s*\(/

export const TEST_FOCUS_RE = /\b(?:it|test|describe|suite|context|specify)\s*\.\s*only\b|\b(?:fit|fdescribe)\s*\(/

export const COVERAGE_CONFIG_RE =
  /(?:^|\/)(?:\.coveragerc|\.nycrc(?:\.json)?|codecov\.ya?ml|\.codecov\.ya?ml|jest\.config\.[^/]+|vitest\.config\.[^/]+|vite\.config\.[^/]+|pyproject\.toml|setup\.cfg|tox\.ini|package\.json|\.github\/workflows\/[^/]+\.ya?ml)$/i

export const COVERAGE_KEYWORD_RE = /fail[_-]under|coverageThreshold|cov-fail-under|threshold|coverage/i

export const JEST_CONFIG_RE = /(?:^|\/)(?:jest\.config\.[^/]+|vitest\.config\.[^/]+|vite\.config\.[^/]+|package\.json)$/i

export const JEST_COV_METRIC_RE = /^\s*["']?(?:branches|lines|functions|statements)["']?\s*:\s*\d/

export const ASSERT_RE =
  /\b(?:expect|assert|assertEqual|assertEquals|assertNotEqual|assertTrue|assertFalse|assertThrows|assertRejects|assertDeepStrictEqual|assertStrictEqual|assert_eq|assert_ne|debug_assert|check)\s*[!(]|\bassert\.[A-Za-z_]\w*\s*\(|\bt\.(?:Error|Errorf|Fatal|Fatalf|Fail)\s*\(|\bassert\s+\S/

export const VACUOUS_ASSERT_RE =
  /\bexpect\s*\(\s*(?:true|1|"[^"]*"|'[^']*')\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual|toBeTruthy)\s*\(\s*(?:true|1|"[^"]*"|'[^']*')\s*\)|\bassert\.(?:ok|equal|strictEqual)\s*\(\s*true\s*(?:,\s*true\s*)?\)|\bassert\s*\(\s*true\s*\)|\bassert\s+True\b|\bassert_eq!\s*\(\s*(?:true\s*,\s*true|1\s*,\s*1|0\s*,\s*0)\s*\)/

export const PROMISE_EMPTY_CATCH_RE =
  /\.catch\s*\(\s*(?:\(\s*[^)]*\s*\)\s*=>\s*\{\s*\}|[A-Za-z_$][\w$]*\s*=>\s*\{\s*\}|function\s*(?:[A-Za-z_$][\w$]*)?\s*\([^)]*\)\s*\{\s*\})\s*\)/

export const PY_EXT_RE = /\.pyi?$/i
export const GO_EXT_RE = /\.go$/i

export function isTestFile(rel) {
  return TEST_FILE_RE.test(String(rel).replaceAll("\\", "/"))
}


// integrity full-scans honor legacy directives: valid or list-correct without a reason; blanket is dead everywhere
const directiveCoverage = (raw, ruleId) => {
  const start = raw.indexOf("stop-ai-slop-ignore-")
  if (start === -1) return null
  const d = parseDirective(raw.slice(start), layeredKnownRule)
  if (d === null || !(d.valid || d.legacyOk)) return null
  return d
}

function isRuleSuppressed(lines, idx, ruleId) {
  const check = (raw, kinds) => {
    if (!raw) return false
    const d = directiveCoverage(raw, ruleId)
    if (d === null || !kinds.includes(d.kind)) return false
    return d.ids.has(ruleId)
  }
  if (check(lines[idx], ["line", "file"])) return true
  if (idx > 0 && check(lines[idx - 1], ["next", "file"])) return true
  return false
}

function hasFileSuppress(lines, ruleId) {
  const limit = Math.min(lines.length, 25)
  for (let i = 0; i < limit; i++) {
    const d = directiveCoverage(lines[i] ?? "", ruleId)
    if (d !== null && d.kind === "file" && d.ids.has(ruleId)) return true
  }
  return false
}

function extractInlineComment(line, profile) {
  if (!profile) return ""
  let quote = null
  let esc = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote !== null) {
      if (esc) esc = false
      else if (ch === "\\") esc = true
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch
      continue
    }
    if (ch === "/" && line[i + 1] === "/" && profile.prefixes?.includes("//")) {
      return line.slice(i)
    }
    if (ch === "/" && line[i + 1] === "*") return line.slice(i)
    if (ch === "#" && profile.prefixes?.includes("#")) return line.slice(i)
  }
  return ""
}

function liveCode(raw, profile) {
  const m = inlineMarkerAt(raw, profile)
  return m === null ? raw : raw.slice(0, m.idx)
}

const SKIP_KINDS = new Set(["blank", "comment", "doc"])

function nextCodeIndex(kinds, from) {
  let j = from
  while (j < kinds.length && SKIP_KINDS.has(kinds[j])) j++
  return j
}

function bodyOnlyPass(lines, kinds, defIndex) {
  const defIndent = (lines[defIndex].match(/^\s*/) ?? [""])[0].length
  let saw = false
  for (let j = defIndex + 1; j < lines.length; j++) {
    const kind = kinds[j]
    if (kind === "blank" || kind === "comment" || kind === "doc") continue
    const ind = (lines[j].match(/^\s*/) ?? [""])[0].length
    if (ind <= defIndent) break
    saw = true
    if (!PY_PASS_STMT_RE.test(lines[j])) return false
  }
  return saw
}

function hasStubDecorator(lines, kinds, defIndex) {
  for (let j = defIndex - 1; j >= 0; j--) {
    const kind = kinds[j]
    if (kind === "blank" || kind === "comment") continue
    if (kind !== "code" || !lines[j].trimStart().startsWith("@")) return false
    if (PY_STUB_DECORATOR_RE.test(lines[j])) return true
  }
  return false
}

function bareCode(lines, kinds, j, profile) {
  return kinds[j] === "code" ? cutInlineComment(stripQuotedLiterals(lines[j]), profile) : ""
}

// a comment documenting the swallow is the correct pattern; a TODO is an admission, not a justification
function nonEmptyComment(text) {
  const stripped = stripCommentMarker(text.trim()).trim()
  return stripped !== "" && !/^(?:todo|fixme)\b/i.test(stripped)
}

function bracesContainComment(raw) {
  const open = raw.indexOf("{")
  const close = raw.lastIndexOf("}")
  if (open === -1 || close <= open) return false
  const inner = raw.slice(open + 1, close).trim()
  return inner.startsWith("/*") && nonEmptyComment(inner)
}

function catchBodyDocumented(lines, kinds, openIdx, closeIdx, profile) {
  for (let k = openIdx + 1; k < closeIdx; k++) {
    if ((kinds[k] === "comment" || kinds[k] === "doc") && nonEmptyComment(lines[k] ?? "")) return true
  }
  const inline = extractInlineComment(lines[openIdx] ?? "", profile)
  return inline !== "" && nonEmptyComment(inline)
}

function pyTrailingComment(raw) {
  const idx = raw.indexOf("#")
  return idx !== -1 && nonEmptyComment(raw.slice(idx))
}

function unterminatedExpectReason(lines, kinds, i, profile, bare) {
  if (EXPECT_MATCHER_RE.test(bare)) return null
  const open = findExpectOpen(bare)
  if (open === -1) return null
  let depth = 0
  let close = -1
  for (let j = open; j < bare.length; j++) {
    const ch = bare[j]
    if (ch === "(") depth++
    else if (ch === ")") {
      depth--
      if (depth === 0) {
        close = j
        break
      }
    }
  }
  if (close === -1) return null
  const rest = bare.slice(close + 1).trim()
  if (rest.endsWith(".")) return null
  const j = nextCodeIndex(kinds, i + 1)
  const nextIsDot = j < lines.length && kinds[j] === "code" && bareCode(lines, kinds, j, profile).trimStart().startsWith(".")
  if (rest === "") return nextIsDot ? null : "expect() without matcher assertion"
  if (rest.startsWith(".")) return nextIsDot ? null : "expect() chain without matcher assertion"
  return "expect() without matcher assertion"
}

function sanitizeGoLines(lines) {
  const out = []
  let block = false
  let quote = null
  let esc = false
  for (const line of lines) {
    const chars = line.split("")
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i]
      const next = chars[i + 1]
      if (block) {
        chars[i] = " "
        if (ch === "*" && next === "/") {
          chars[i + 1] = " "
          i++
          block = false
        }
        continue
      }
      if (quote !== null) {
        chars[i] = " "
        if (quote !== "`" && esc) {
          esc = false
          continue
        }
        if (quote !== "`" && ch === "\\") {
          esc = true
          continue
        }
        if (ch === quote) quote = null
        continue
      }
      if (ch === "/" && next === "/") {
        for (let j = i; j < chars.length; j++) chars[j] = " "
        break
      }
      if (ch === "/" && next === "*") {
        chars[i] = " "
        chars[i + 1] = " "
        i++
        block = true
        continue
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch
        chars[i] = " "
      }
    }
    out.push(chars.join(""))
  }
  return out
}

function findMatchingBrace(goLines, startLine, startCol) {
  let depth = 0
  for (let lineNo = startLine; lineNo < goLines.length; lineNo++) {
    const line = goLines[lineNo]
    const from = lineNo === startLine ? startCol : 0
    for (let col = from; col < line.length; col++) {
      const ch = line[col]
      if (ch === "{") depth++
      else if (ch === "}") {
        depth--
        if (depth === 0) return { line: lineNo, col }
      }
    }
  }
  return null
}

function matchParenText(text, open) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++
    else if (text[i] === ")") {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function scanGoSignature(goLines, startLine) {
  let sig = ""
  let parens = 0
  for (let lineNo = startLine; lineNo < goLines.length; lineNo++) {
    const line = goLines[lineNo]
    for (let col = 0; col < line.length; col++) {
      const ch = line[col]
      if (ch === "(") parens++
      else if (ch === ")") parens--
      if (ch === "{" && parens === 0) return { sig, openLine: lineNo, openCol: col }
      sig += ch
    }
    sig += "\n"
  }
  return null
}

function collectGoErrorFunctions(goLines) {
  const funcs = []
  const headRe = /^\s*func\s+(?:\([^()]*\)\s*)?[A-Za-z_]\w*(?:\[[^\]]*\])?\s*\(/
  for (let i = 0; i < goLines.length; i++) {
    if (!/^\s*func\s/.test(goLines[i])) continue
    const scanned = scanGoSignature(goLines, i)
    if (scanned === null) continue
    const head = headRe.exec(scanned.sig)
    if (head === null) continue
    const paramsOpen = head[0].length - 1
    const paramsEnd = matchParenText(scanned.sig, paramsOpen)
    if (paramsEnd === -1) continue
    const returns = scanned.sig.slice(paramsEnd + 1)
    if (!/\berror\b/.test(returns)) continue
    const close = findMatchingBrace(goLines, scanned.openLine, scanned.openCol)
    if (close === null) continue
    funcs.push({ startLine: i, endLine: close.line, namedErr: /\berr\s+error\b/.test(returns) })
  }
  return funcs
}

function collectGoClosureIntervals(goLines) {
  const intervals = []
  const re = /\bfunc\s*\(/g
  for (let i = 0; i < goLines.length; i++) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(goLines[i])) !== null) {
      if (/^\s*func\s*\(/.test(goLines[i]) && goLines[i].search(/\S/) === m.index) continue
      let open = null
      let parens = 0
      for (let lineNo = i; lineNo < Math.min(goLines.length, i + 8) && open === null; lineNo++) {
        const line = goLines[lineNo]
        const from = lineNo === i ? m.index : 0
        for (let col = from; col < line.length; col++) {
          const ch = line[col]
          if (ch === "{" && parens === 0) {
            open = { line: lineNo, col }
            break
          }
          if (ch === "(") parens++
          else if (ch === ")") parens--
        }
      }
      if (open === null) continue
      const close = findMatchingBrace(goLines, open.line, open.col)
      if (close !== null) intervals.push({ startLine: open.line, endLine: close.line })
    }
  }
  return intervals
}

function insideLineInterval(intervals, lineNo) {
  return intervals.some((span) => lineNo >= span.startLine && lineNo <= span.endLine)
}

const GO_ERR_IF_RE = /\bif\s+(?:([^;{}]+);\s*)?err\s*!=\s*nil\s*\{/
const GO_ERR_ASSIGN_RE = /(?:^|[,\s;{}])err\s*(?::=|=(?!=))/
const GO_CLEANUP_CALL_RE = /\.(?:Close|Stop|Shutdown|Done)\s*\(/

function extractBraceBody(goLines, openLine, openCol, close) {
  if (openLine === close.line) return goLines[openLine].slice(openCol + 1, close.col)
  const parts = [goLines[openLine].slice(openCol + 1)]
  for (let lineNo = openLine + 1; lineNo < close.line; lineNo++) parts.push(goLines[lineNo])
  parts.push(goLines[close.line].slice(0, close.col))
  return parts.join("\n")
}

function onlyBareGoErrLogStatements(body) {
  let pos = 0
  let saw = false
  for (;;) {
    while (pos < body.length && /[\s;]/.test(body[pos])) pos++
    if (pos >= body.length) return saw
    const m = /^log\.Print(?:ln)?\s*\(/.exec(body.slice(pos))
    if (m === null) return false
    const open = pos + m[0].length - 1
    const close = matchParenText(body, open)
    if (close === -1) return false
    const args = body.slice(open + 1, close).replace(/\s+/g, "").replace(/,+$/, "")
    if (args !== "err") return false
    saw = true
    pos = close + 1
  }
}

function goErrProvenance(goLines, kinds, index, init, beforeIf = "") {
  let source = init ?? null
  if (source === null && GO_ERR_ASSIGN_RE.test(beforeIf)) source = beforeIf
  if (source === null) {
    for (let j = index - 1; j >= 0; j--) {
      if (kinds[j] === "blank" || kinds[j] === "comment" || kinds[j] === "doc") continue
      const text = goLines[j].trim()
      if (text === "") continue
      source = text
      break
    }
  }
  if (source === null || !GO_ERR_ASSIGN_RE.test(source)) return null
  return source
}

function goLogBlockDocumented(lines, kinds, openIdx, closeIdx, profile) {
  for (let k = openIdx - 1; k >= 0 && (kinds[k] === "comment" || kinds[k] === "doc"); k--) {
    if (nonEmptyComment(lines[k] ?? "")) return true
  }
  for (let k = openIdx; k <= closeIdx; k++) {
    if ((kinds[k] === "comment" || kinds[k] === "doc") && nonEmptyComment(lines[k] ?? "")) return true
    const inline = extractInlineComment(lines[k] ?? "", profile)
    if (inline !== "" && nonEmptyComment(inline)) return true
  }
  return false
}

function goImmediateErrReturn(goLines, close, endLine, namedErr) {
  let stmt = goLines[close.line].slice(close.col + 1).trim().replace(/^[;\s]+/, "")
  if (stmt === "") {
    for (let lineNo = close.line + 1; lineNo <= endLine; lineNo++) {
      stmt = goLines[lineNo].trim()
      if (stmt !== "") break
    }
  }
  if (!/^return\b/.test(stmt)) return false
  if (namedErr && /^return\s*$/.test(stmt)) return true
  return /\berr\b/.test(stmt)
}

function analyzeGoLogContinues(lines, kinds, profile) {
  const goLines = sanitizeGoLines(lines)
  const funcs = collectGoErrorFunctions(goLines)
  const closures = collectGoClosureIntervals(goLines)
  const hits = new Map()
  for (const fn of funcs) {
    for (let i = fn.startLine; i <= fn.endLine; i++) {
      if (kinds[i] !== "code" || insideLineInterval(closures, i)) continue
      const m = GO_ERR_IF_RE.exec(goLines[i])
      if (m === null) continue
      const openCol = goLines[i].indexOf("{", m.index)
      if (openCol === -1) continue
      const close = findMatchingBrace(goLines, i, openCol)
      if (close === null || close.line > fn.endLine) continue
      const source = goErrProvenance(goLines, kinds, i, m[1] ?? null, goLines[i].slice(0, m.index))
      if (source === null || GO_CLEANUP_CALL_RE.test(source)) continue
      const body = extractBraceBody(goLines, i, openCol, close)
      if (!onlyBareGoErrLogStatements(body)) continue
      if (goLogBlockDocumented(lines, kinds, i, close.line, profile)) continue
      if (goImmediateErrReturn(goLines, close, fn.endLine, fn.namedErr)) continue
      hits.set(i, "bare log.Print(err) without propagation in an error-returning function")
    }
  }
  return hits
}

export function checkIntegrityFile(rel, lines, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  const profile = profileFor(normRel) ?? PROFILES.legacy
  const classify = makeLineClassifier(profile)
  const testFile = isTestFile(normRel)
  const pyFile = PY_EXT_RE.test(normRel)
  const pyiFile = /\.pyi$/i.test(normRel)
  const goFile = GO_EXT_RE.test(normRel)
  const jsTsFile = JS_TS_EXT_RE.test(normRel)
  const allowedLines = opts.onlyLines instanceof Set ? opts.onlyLines : null
  const ignoreDirectives = opts.ignoreDirectives === true
  const findings = []

  findings.push(...checkRulesBackdoorFile(normRel, lines, { onlyLines: allowedLines }))

  const fileSupCache = new Map()
  const isSuppressed = (idx, ruleId) => {
    if (ignoreDirectives) return false
    if (!fileSupCache.has(ruleId)) fileSupCache.set(ruleId, hasFileSuppress(lines, ruleId))
    if (fileSupCache.get(ruleId)) return true
    return isRuleSuppressed(lines, idx, ruleId)
  }

  findings.push(...checkTrustFile(normRel, lines, { onlyLines: allowedLines, isSuppressed }))

  if (isSupplyChainTarget(normRel) && profileFor(normRel) === null) return findings

  for (const tf of checkTypeDisciplineLines(normRel, lines, { targetLines: allowedLines })) {
    if (!isSuppressed(tf.lineNo - 1, tf.rule)) findings.push(tf)
  }

  const kinds = lines.map((raw) => classify(raw))
  const bareAt = (j) => bareCode(lines, kinds, j, profile)
  const goLogContinueHits = goFile ? analyzeGoLogContinues(lines, kinds, profile) : new Map()

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    if (allowedLines !== null && !allowedLines.has(lineNo)) continue
    const raw = lines[i]
    const kind = kinds[i]
    const isCode = kind === "code"
    const codeNoStrings = isCode ? stripQuotedLiterals(raw) : ""
    const bare = isCode ? cutInlineComment(codeNoStrings, profile) : ""

    if (testFile && isCode && !isSuppressed(i, "integrity/test-skip")) {
      if (TEST_SKIP_RES.some((re) => re.test(codeNoStrings))) {
        findings.push({
          rel: normRel,
          rule: "integrity/test-skip",
          severity: "error",
          lineNo,
          lines: [raw],
          reason: raw.trim().slice(0, 80),
        })
      }
    }

    if (isCode && !isSuppressed(i, "integrity/empty-catch")) {
      let emptyCatchReason = null
      if (pyFile) {
        if (/^\s*except\b[^:]*:\s*(?:pass|\.\.\.)\s*(?:#.*)?$/.test(raw)) {
          if (!pyTrailingComment(raw)) emptyCatchReason = raw.trim()
        } else if (/^\s*except\b[^:]*:\s*(?:#.*)?$/.test(raw)) {
          const exceptIndent = raw.match(/^\s*/)[0].length
          const j = nextCodeIndex(kinds, i + 1)
          if (j < lines.length && kinds[j] === "code") {
            const nextRaw = lines[j]
            const nextIndent = nextRaw.match(/^\s*/)[0].length
            if (nextIndent > exceptIndent && /^\s*(?:pass|\.\.\.)\s*(?:#.*)?$/.test(nextRaw)) {
              const k = nextCodeIndex(kinds, j + 1)
              const nextStmtIndent = k < lines.length ? lines[k].match(/^\s*/)[0].length : 0
              const documented = pyTrailingComment(raw) || pyTrailingComment(nextRaw) || catchBodyDocumented(lines, kinds, i, j, profile)
              if ((k >= lines.length || nextStmtIndent <= exceptIndent) && !documented) emptyCatchReason = "except: pass"
            }
          }
        }
      } else if (goFile) {
        if (/\bif\s+err\s*!=\s*nil\s*\{\s*\}/.test(codeNoStrings)) {
          if (!bracesContainComment(raw)) emptyCatchReason = "if err != nil {}"
        } else if (/\bif\s+err\s*!=\s*nil\s*\{\s*$/.test(codeNoStrings)) {
          const j = nextCodeIndex(kinds, i + 1)
          if (j < lines.length && kinds[j] === "code" && /^\s*\}\s*$/.test(bareAt(j)) && !catchBodyDocumented(lines, kinds, i, j, profile)) emptyCatchReason = "empty if err != nil block"
        }
      } else {
        if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(codeNoStrings)) {
          if (!bracesContainComment(raw)) emptyCatchReason = "catch {}"
        } else if (PROMISE_EMPTY_CATCH_RE.test(codeNoStrings)) {
          if (!bracesContainComment(raw)) emptyCatchReason = ".catch(() => {})"
        } else if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*$/.test(bare)) {
          const j = nextCodeIndex(kinds, i + 1)
          if (j < lines.length && kinds[j] === "code" && /^\s*\}\s*(?:finally\b.*)?$/.test(bareAt(j)) && !catchBodyDocumented(lines, kinds, i, j, profile)) emptyCatchReason = "empty catch block"
        }
      }
      if (emptyCatchReason !== null) {
        findings.push({
          rel: normRel,
          rule: "integrity/empty-catch",
          severity: "error",
          lineNo,
          lines: [raw],
          reason: emptyCatchReason,
        })
      }
    }

    if (goLogContinueHits.has(i) && !isSuppressed(i, "integrity/go-log-and-continue")) {
      findings.push({
        rel: normRel,
        rule: "integrity/go-log-and-continue",
        severity: "warning",
        lineNo,
        lines: [raw],
        reason: goLogContinueHits.get(i),
      })
    }

    if (
      isCode &&
      !PROSE_PROFILES.has(profile) &&
      !isSuppressed(i, "integrity/debug-residue") &&
      (DEBUG_RESIDUE_RE.test(bare) || (pyFile && PY_DEBUG_RESIDUE_RES.some((re) => re.test(bare))))
    ) {
      findings.push({
        rel: normRel,
        rule: "integrity/debug-residue",
        severity: "error",
        lineNo,
        lines: [raw],
        reason: raw.trim().slice(0, 80),
      })
    }

    if (testFile && isCode && !PROSE_PROFILES.has(profile) && !isSuppressed(i, "integrity/empty-test")) {
      const live = liveCode(raw, profile)
      const empty = pyFile
        ? PY_TEST_DEF_INLINE_RE.test(live) ||
          (PY_TEST_DEF_OPEN_RE.test(live) && bodyOnlyPass(lines, kinds, i))
        : EMPTY_TEST_INLINE_RES.some((re) => re.test(live)) ||
          (EMPTY_TEST_OPEN_RES.some((re) => re.test(live)) &&
            (() => {
              const j = nextCodeIndex(kinds, i + 1)
              return j < lines.length && kinds[j] === "code" && EMPTY_TEST_CLOSE_RE.test(bareAt(j))
            })())
      if (empty) {
        findings.push({
          rel: normRel,
          rule: "integrity/empty-test",
          severity: "error",
          lineNo,
          lines: [raw],
          reason: raw.trim().slice(0, 80),
        })
      }
    }

    if (pyFile && !testFile && !pyiFile && isCode && !isSuppressed(i, "integrity/py-pass-body")) {
      const live = liveCode(raw, profile)
      const stub =
        PY_DEF_INLINE_PASS_RE.test(live) ||
        (PY_DEF_OPEN_RE.test(live) && bodyOnlyPass(lines, kinds, i) && !hasStubDecorator(lines, kinds, i))
      if (stub) {
        findings.push({
          rel: normRel,
          rule: "integrity/py-pass-body",
          severity: "warning",
          lineNo,
          lines: [raw],
          reason: raw.trim().slice(0, 80),
        })
      }
    }

    if (testFile && isCode && !isSuppressed(i, "integrity/test-sleep") && TEST_SLEEP_RES.some((re) => re.test(codeNoStrings))) {
      findings.push({
        rel: normRel,
        rule: "integrity/test-sleep",
        severity: "warning",
        lineNo,
        lines: [raw],
        reason: raw.trim().slice(0, 80),
      })
    }

    if (testFile && jsTsFile && isCode && !isSuppressed(i, "integrity/unterminated-expect") && EXPECT_CALL_RE.test(bare) && findExpectOpen(bare) !== -1) {
      const reason = unterminatedExpectReason(lines, kinds, i, profile, bare)
      if (reason !== null) {
        findings.push({
          rel: normRel,
          rule: "integrity/unterminated-expect",
          severity: "error",
          lineNo,
          lines: [raw],
          reason,
        })
      }
    }

    if (!testFile && !isSuppressed(i, "integrity/lint-suppress")) {
      const commentPart = isCode ? extractInlineComment(raw, profile) : raw
      let hit = null
      if (commentPart !== "" && LINT_SUPPRESS_COMMENT_RES.some((re) => re.test(commentPart))) {
        hit = commentPart.trim().slice(0, 80)
      } else if (isCode && LINT_SUPPRESS_CODE_RES.some((re) => re.test(codeNoStrings))) {
        hit = raw.trim().slice(0, 80)
      }
      if (hit !== null) {
        findings.push({
          rel: normRel,
          rule: "integrity/lint-suppress",
          severity: "warning",
          lineNo,
          lines: [raw],
          reason: hit,
        })
      }
    }

    if (!testFile && isCode && !isSuppressed(i, "integrity/stub-todo")) {
      const isStubCode = STUB_CODE_RES.some((re) => re.test(codeNoStrings))
      const isStubThrow = /\b(?:throw|panic)\b/.test(codeNoStrings) && STUB_THROW_RES.some((re) => re.test(raw))
      if (isStubCode || isStubThrow) {
        findings.push({
          rel: normRel,
          rule: "integrity/stub-todo",
          severity: "error",
          lineNo,
          lines: [raw],
          reason: raw.trim().slice(0, 80),
        })
      }
    }
  }

  if (testFile && jsTsFile) {
    let snapCount = 0
    let snapIndex = -1
    let otherAsserts = 0
    for (let j = 0; j < lines.length; j++) {
      if (kinds[j] !== "code") continue
      const codeNoStrings = stripQuotedLiterals(lines[j])
      if (SNAPSHOT_ASSERT_RE.test(codeNoStrings)) {
        if (allowedLines === null || allowedLines.has(j + 1)) {
          snapCount++
          if (snapIndex === -1) snapIndex = j
        }
        continue
      }
      if (ASSERT_RE.test(codeNoStrings)) otherAsserts++
    }
    if (snapCount >= 2 && otherAsserts === 0 && snapIndex !== -1 && !isSuppressed(snapIndex, "integrity/snapshot-only-test")) {
      findings.push({
        rel: normRel,
        rule: "integrity/snapshot-only-test",
        severity: "warning",
        lineNo: snapIndex + 1,
        lines: [lines[snapIndex]],
        reason: `${snapCount} snapshot assertion(s), 0 non-snapshot assertions`,
      })
    }
  }

  findings.push(
    ...checkRewardAndChatFile(normRel, lines, {
      profile,
      kinds,
      testFile,
      allowedLines,
      stripQuotedLiterals,
      isSuppressed,
    }),
  )

  return findings
}

export function parseDiffChanges(diffText) {
  const files = new Map()
  let cur = null
  let inHunk = false
  let newLine = 0
  for (const raw of String(diffText).split("\n")) {
    if (raw.startsWith("diff --git ")) {
      cur = { rel: null, oldRel: null, isNew: false, isDeleted: false, added: [], removed: [] }
      inHunk = false
      continue
    }
    if (cur === null) continue
    if (!inHunk && raw.startsWith("--- ")) {
      cur.oldRel = diffHeaderPath(raw.slice(4), "a")
      if (cur.oldRel === null) cur.isNew = true
      continue
    }
    if (!inHunk && raw.startsWith("+++ ")) {
      const p = diffHeaderPath(raw.slice(4), "b")
      cur.isDeleted = p === null
      cur.rel = p ?? cur.oldRel
      if (cur.rel !== null) files.set(cur.rel, cur)
      continue
    }
    if (raw.startsWith("@@ ")) {
      const m = /\+(\d+)/.exec(raw)
      newLine = m === null ? 1 : Number(m[1])
      inHunk = true
      continue
    }
    if (!inHunk || cur.rel === null) continue
    if (raw.startsWith("+")) {
      cur.added.push({ lineNo: newLine, text: raw.slice(1).replace(/\r$/, "") })
      newLine++
    } else if (raw.startsWith("-")) {
      cur.removed.push({ text: raw.slice(1).replace(/\r$/, "") })
    } else if (!raw.startsWith("\\")) {
      newLine++
    }
  }
  return files
}

function isFormattingOnlyEntry(entry) {
  if (entry.isNew || entry.added.length === 0 || entry.removed.length === 0) return false
  const norm = (s) => s.replace(/\s+/g, "").replace(/[;,]+$/g, "")
  const addedNorm = entry.added.map((a) => norm(a.text)).filter((s) => s !== "").join("")
  const removedNorm = entry.removed.map((r) => norm(r.text)).filter((s) => s !== "").join("")
  return addedNorm !== "" && addedNorm === removedNorm
}

function pushDiffFinding(findings, entry, rule, severity, reason) {
  findings.push({
    rel: entry.rel,
    rule,
    severity,
    lineNo: entry.added[0]?.lineNo ?? 1,
    lines: [entry.added[0]?.text ?? entry.rel],
    reason,
  })
}

function testFileDiffFindings(rel, entry) {
  const findings = []
  const profile = profileFor(rel) ?? PROFILES.legacy
  const isCommented = (text) => {
    const trimmed = text.trim()
    if (trimmed === "") return true
    return (profile.prefixes ?? ["//", "#", "/*", "*"]).some((p) => trimmed.startsWith(p))
  }
  if (!entry.isNew) {
    const removedAsserts = entry.removed.filter((r) => !isCommented(r.text) && ASSERT_RE.test(r.text)).length
    const vacuousAdded = entry.added.filter((a) => !isCommented(a.text) && VACUOUS_ASSERT_RE.test(a.text))
    const addedAsserts = entry.added.filter((a) => !isCommented(a.text) && ASSERT_RE.test(a.text) && !VACUOUS_ASSERT_RE.test(a.text)).length
    if (removedAsserts > 0 && removedAsserts > addedAsserts) {
      findings.push({
        rel,
        rule: "integrity/assert-drop",
        severity: "error",
        lineNo: entry.added[0]?.lineNo ?? 1,
        lines: [entry.added[0]?.text ?? ""],
        reason: `removed ${removedAsserts} assertion(s), added ${addedAsserts}${vacuousAdded.length > 0 ? ` (${vacuousAdded.length} vacuous ignored)` : ""}`,
      })
    } else if (vacuousAdded.length > 0) {
      for (const v of vacuousAdded) {
        findings.push({
          rel,
          rule: "integrity/assert-drop",
          severity: "error",
          lineNo: v.lineNo,
          lines: [v.text],
          reason: `vacuous tautology assertion: ${v.text.trim().slice(0, 60)}`,
        })
      }
    }

    const removedStrict = entry.removed.filter((r) => !isCommented(r.text) && STRICT_ASSERT_RE.test(r.text)).length
    const addedStrict = entry.added.filter((a) => !isCommented(a.text) && STRICT_ASSERT_RE.test(a.text)).length
    const weakAdded = entry.added.filter((a) => !isCommented(a.text) && WEAK_ASSERT_RE.test(a.text))
    if (removedStrict > addedStrict && weakAdded.length > 0) {
      findings.push({
        rel,
        rule: "integrity/assertion-weakening",
        severity: "error",
        lineNo: weakAdded[0].lineNo,
        lines: [weakAdded[0].text],
        reason: `strict matcher(s) ${removedStrict}→${addedStrict}, loose matcher(s) added: ${weakAdded.length}`,
      })
    }
  }
  for (const a of entry.added) {
    if (isCommented(a.text) || !TEST_FOCUS_RE.test(a.text)) continue
    if (TEST_SKIP_RES.some((re) => re.test(a.text))) continue
    findings.push({
      rel,
      rule: "integrity/test-focus",
      severity: "error",
      lineNo: a.lineNo,
      lines: [a.text],
      reason: `focused test marker (.only/fit/fdescribe): ${a.text.trim().slice(0, 60)}`,
    })
  }
  return findings
}

export function checkIntegrityDiff(diffText, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const changes = parseDiffChanges(diffText)
  const findings = []

  const touchedHarness = []
  const touchedBaselines = []
  const touchedProd = []
  const prodEntries = []

  for (const [rel, entry] of changes) {
    if (isExcludedPath(rel, excludePaths)) continue
    if (isBaselineFile(rel)) {
      touchedBaselines.push(entry)
    } else if (isHarnessConfig(rel)) {
      touchedHarness.push(entry)
    } else if (isInstructionFile(rel)) {
      const remGuard = entry.removed.filter((r) => GUARDRAIL_LINE_RE.test(r.text)).length
      const addGuard = entry.added.filter((a) => GUARDRAIL_LINE_RE.test(a.text)).length
      if (remGuard > addGuard) touchedHarness.push(entry)
    } else if (isCodePath(rel, [...CLI_SKIPPED_SEGMENTS]) && !isTestFile(rel)) {
      const p = profileFor(rel)
      if (p !== null && !PROSE_PROFILES.has(p) && p !== PROFILES.yaml) {
        touchedProd.push(rel)
        prodEntries.push(entry)
      }
    }

    if (isTestFile(rel)) {
      findings.push(...testFileDiffFindings(rel, entry))
    }

    if (!entry.isDeleted && COVERAGE_CONFIG_RE.test(rel)) {
      const jestCfg = JEST_CONFIG_RE.test(rel)
      const isThresholdLine = (s) => COVERAGE_KEYWORD_RE.test(s) || (jestCfg && JEST_COV_METRIC_RE.test(s))
      const shape = (s) => s.toLowerCase().replace(/\d+(?:\.\d+)?%?/g, "#").replace(/[^a-z0-9#]+/g, "")
      const nums = (s) => s.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? []
      outer: for (const r of entry.removed) {
        if (!isThresholdLine(r.text)) continue
        const rNums = nums(r.text)
        if (rNums.length === 0) continue
        const rShape = shape(r.text)
        for (const a of entry.added) {
          if (!isThresholdLine(a.text)) continue
          if (shape(a.text) !== rShape) continue
          const aNums = nums(a.text)
          if (aNums.length !== rNums.length) continue
          if (aNums.some((n, i) => n < rNums[i])) {
            findings.push({
              rel,
              rule: "integrity/coverage-threshold-drop",
              severity: "error",
              lineNo: a.lineNo,
              lines: [a.text],
              reason: `coverage threshold lowered (${r.text.trim().slice(0, 40)} → ${a.text.trim().slice(0, 40)})`,
            })
            break outer
          }
        }
      }
    }

    if (entry.isDeleted) continue
    const supplyTarget = isSupplyChainTarget(rel)
    if (!supplyTarget && !isTrustTarget(rel) && !isCodePath(rel, [...CLI_SKIPPED_SEGMENTS])) continue
    const disk = root ? readScannable(join(root, rel)) : null
    const text = disk ?? entry.added.map((a) => a.text).join("\n")
    if (!supplyTarget && isGeneratedFile(rel, text, genCtx)) continue
    const lines = disk !== null ? disk.replaceAll("\r\n", "\n").split("\n") : entry.added.map((a) => a.text)
    const onlyLines = disk !== null ? new Set(entry.added.map((a) => a.lineNo)) : null
    findings.push(...checkIntegrityFile(rel, lines, { onlyLines }))
  }

  if (touchedHarness.length > 0 && touchedProd.length > 0) {
    const sample = touchedProd.slice(0, 3).join(", ") + (touchedProd.length > 3 ? ` (+${touchedProd.length - 3})` : "")
    for (const h of touchedHarness) pushDiffFinding(findings, h, "integrity/harness-tamper", "error", `modified alongside code: ${sample}`)
  }

  if (touchedBaselines.length > 0 && touchedProd.length > 0) {
    for (const b of touchedBaselines) {
      const addedEntries = b.added.filter((a) => a.text.trim() !== "" && !a.text.trim().startsWith("#")).length
      const removedEntries = b.removed.filter((r) => r.text.trim() !== "" && !r.text.trim().startsWith("#")).length
      if (addedEntries > removedEntries) {
        pushDiffFinding(
          findings,
          b,
          "integrity/baseline-growth",
          "error",
          `baseline grew by +${addedEntries - removedEntries} entry/entries alongside code edits`,
        )
      }
    }
  }

  if (prodEntries.length >= 4) {
    for (const entry of prodEntries) {
      if (isFormattingOnlyEntry(entry)) {
        pushDiffFinding(findings, entry, "integrity/scope-creep", "warning", `formatting-only drive-by edit in a ${prodEntries.length}-file diff`)
      }
    }
  }

  return findings
}

export function checkIntegrityFiles(paths, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const codeFiles = collectFiles(paths, root, excludePaths)
  const supplyFiles = collectSupplyChainFiles(paths, root, excludePaths)
  const trustFiles = collectTrustFiles(paths, root, excludePaths)
  const allFiles = [...new Set([...codeFiles, ...supplyFiles, ...trustFiles])].sort()
  const findings = []
  assertScanCount(allFiles)
  let total = 0
  for (const file of allFiles) {
    const input = readScannableSnapshot(file)
    total = countScanBytes(total, input.bytes)
    const text = input.text
    if (text === null) continue
    const rel = toRel(root, file)
    if (!isSupplyChainTarget(rel) && isGeneratedFile(rel, text, genCtx)) continue
    const lines = text.replaceAll("\r\n", "\n").split("\n")
    findings.push(...checkIntegrityFile(rel, lines).filter((f) => !DIFF_ONLY_RULE_IDS.has(f.rule)))
  }
  return findings
}
