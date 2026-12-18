// Test-file detection is centralized here: rules and coverage accounting must agree on one table.
const TEST_NAME_RE = /\.(?:test|spec)\.[^./]+$/i
const TEST_PY_RE = /(?:^|\/)test_[^/]+\.py$|(?:^|\/)[^/]+_test\.py$/i
const TEST_DIR_RE = /(?:^|\/)(?:tests?|__tests__|spec)\//i
const CONFTEST_RE = /(?:^|\/)conftest\.py$/i

export function isTestFilePath(rel) {
  const norm = String(rel).replaceAll("\\", "/")
  return TEST_NAME_RE.test(norm) || TEST_PY_RE.test(norm) || CONFTEST_RE.test(norm) || TEST_DIR_RE.test(norm)
}

// conftest and package-init files are fixtures glue, not test-bearing units: they never count as extraction gaps
export function isExtractionCoverageRelevant(rel) {
  const norm = String(rel).replaceAll("\\", "/")
  if (CONFTEST_RE.test(norm) || /(?:^|\/)__init__\.py$/i.test(norm)) return false
  return isTestFilePath(norm)
}

export const JS_TS_TEST_RE = /\.(?:[cm]?[jt]sx?)$/i
export const PY_TEST_RE = /\.py$/i

// Comments and string contents are blanked with length- and newline-preserving spaces so structural
// scanning never matches inside them while offsets stay valid against the original text.
export function blankJsCommentsStrings(text) {
  const out = text.split("")
  const n = text.length
  let i = 0
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " "
  }
  while (i < n) {
    const c = text[i]
    if (c === "/" && text[i + 1] === "/") {
      let j = i
      while (j < n && text[j] !== "\n") j++
      blank(i, j)
      i = j
    } else if (c === "/" && text[i + 1] === "*") {
      let j = i + 2
      while (j < n && !(text[j] === "*" && text[j + 1] === "/")) j++
      j = Math.min(n, j + 2)
      blank(i, j)
      i = j
    } else if (c === '"' || c === "'" || c === "`") {
      const quote = c
      let j = i + 1
      while (j < n) {
        if (text[j] === "\\") j += 2
        else if (text[j] === quote) { j++; break }
        else if (quote !== "`" && text[j] === "\n") break
        else j++
      }
      blank(i + 1, Math.max(i + 1, j - 1))
      i = j
    } else i++
  }
  return out.join("")
}

export function blankPyCommentsStrings(text) {
  const out = text.split("")
  const n = text.length
  let i = 0
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " "
  }
  while (i < n) {
    const c = text[i]
    if (c === "#") {
      let j = i
      while (j < n && text[j] !== "\n") j++
      blank(i, j)
      i = j
    } else if (c === '"' || c === "'") {
      let j = i
      let triple = false
      if (text.slice(i, i + 3) === c.repeat(3)) { triple = true; j = i + 3 }
      else j = i + 1
      while (j < n) {
        if (text[j] === "\\") j += 2
        else if (triple && text.slice(j, j + 3) === c.repeat(3)) { j += 3; break }
        else if (!triple && text[j] === c) { j++; break }
        else if (!triple && text[j] === "\n") break
        else j++
      }
      blank(i + (triple ? 3 : 1), Math.max(i + 1, j - (triple ? 3 : 1)))
      i = j
    } else i++
  }
  return out.join("")
}

const CALLEE_RE = /\b(describe|context|suite|it|specify|test|fit|ftest|fdescribe|xit|xdescribe|xtest)((?:\s*\.\s*(?:only|skip|todo|fixme|each|concurrent|sequential|if|skipIf|runIf))*)\s*\(/g
const FOCUSED_CALLEES = new Set(["fit", "ftest", "fdescribe"])

function lineNoAt(text, offset) {
  let line = 1
  for (let k = 0; k < offset; k++) if (text[k] === "\n") line++
  return line
}

function matchBalanced(scan, open, openCh, closeCh) {
  let depth = 0
  for (let i = open; i < scan.length; i++) {
    const c = scan[i]
    if (c === openCh) depth++
    else if (c === closeCh) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function firstStringArg(orig, start) {
  const s = orig.slice(start, start + 4096)
  const m = /^\s*(['"`])([^'"`]{0,200})/.exec(s)
  return m === null ? "" : m[2]
}

// Brace/paren-balanced per-block extraction over comment/string-blanked text; fail-soft per block.
export function extractJsBlocks(text) {
  const scan = blankJsCommentsStrings(text)
  const blocks = []
  let failed = 0
  CALLEE_RE.lastIndex = 0
  let m
  while ((m = CALLEE_RE.exec(scan)) !== null) {
    try {
      // member calls like regex.test(...) or runner.test(...) are never test-block callees: the real
      // callee set is always a bare identifier or a .only/.skip chain rooted at a bare identifier
      if (scan[m.index - 1] === ".") continue
      const callee = m[1]
      const modifiers = (m[2] ?? "").split(".").map((s) => s.trim()).filter((s) => s !== "")
      let openParen = m.index + m[0].length - 1
      let closeParen = matchBalanced(scan, openParen, "(", ")")
      if (closeParen === -1) { failed++; continue }
      // .each(table)(name, fn) puts the test args in a second paren group
      if (modifiers.includes("each")) {
        const rest = scan.slice(closeParen + 1, closeParen + 8)
        const lead = /^\s*\(/.exec(rest)
        if (lead !== null) {
          openParen = closeParen + 1 + lead[0].length - 1
          closeParen = matchBalanced(scan, openParen, "(", ")")
          if (closeParen === -1) { failed++; continue }
        }
      }
      const argsScan = scan.slice(openParen + 1, closeParen)
      const name = firstStringArg(text, openParen + 1)
      let bodyOpen = -1
      let bodyClose = -1
      const arrowAt = argsScan.indexOf("=>")
      const fnAt = argsScan.search(/\bfunction\b/)
      const fnPos = arrowAt !== -1 && (fnAt === -1 || arrowAt < fnAt) ? arrowAt : fnAt
      if (fnPos !== -1) {
        const braceRel = argsScan.indexOf("{", fnPos)
        if (braceRel !== -1) {
          bodyOpen = openParen + 1 + braceRel
          bodyClose = matchBalanced(scan, bodyOpen, "{", "}")
          if (bodyClose === -1) { failed++; continue }
        } else if (arrowAt !== -1) {
          // expression-body arrow: the body runs to the close of the callee call
          bodyOpen = openParen + 1 + arrowAt + 2
          bodyClose = closeParen
        }
      }
      const kind = callee === "describe" || callee === "context" || callee === "suite" || callee === "fdescribe" || callee === "xdescribe" ? "suite" : "test"
      const startLine = lineNoAt(text, m.index)
      const endLine = bodyClose === -1 ? lineNoAt(text, closeParen) : lineNoAt(text, bodyClose)
      const focused = FOCUSED_CALLEES.has(callee) || modifiers.includes("only")
      const bodyLines = []
      if (bodyOpen !== -1 && bodyClose !== -1 && bodyClose > bodyOpen) {
        const bodyText = text.slice(bodyOpen, bodyClose + 1)
        const bodyScan = scan.slice(bodyOpen, bodyClose + 1)
        const baseLine = lineNoAt(text, bodyOpen) - 1
        const origLines = bodyText.split("\n")
        const scanLines = bodyScan.split("\n")
        for (let li = 0; li < origLines.length; li++) {
          bodyLines.push({ lineNo: baseLine + li + 1, text: origLines[li], scan: scanLines[li] ?? "" })
        }
      }
      blocks.push({ kind, callee, modifiers, focused, name, startLine, endLine, bodyLines, bodyOpen, bodyClose })
    } catch {
      failed++
    }
  }
  return { blocks, failed, lang: "js" }
}

const PY_DEF_RE = /^(\s*)(?:async\s+)?def\s+(test_\w+)\s*\(/
const PY_CLASS_RE = /^(\s*)class\s+(Test\w*)/
const PY_DECORATOR_RE = /^\s*@([\w.]+)/

export function extractPyBlocks(text) {
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const scan = blankPyCommentsStrings(text).split("\n")
  const blocks = []
  let failed = 0
  let classStack = []
  for (let i = 0; i < lines.length; i++) {
    try {
      const cm = PY_CLASS_RE.exec(scan[i])
      if (cm !== null) {
        const indent = cm[1].length
        classStack = classStack.filter((c) => c.indent < indent)
        classStack.push({ indent, line: i + 1 })
        continue
      }
      const dm = PY_DEF_RE.exec(scan[i])
      if (dm === null) continue
      const indent = dm[1].length
      classStack = classStack.filter((c) => c.indent < indent)
      const inTestClass = classStack.length > 0
      if (indent > 0 && !inTestClass) continue
      const decorators = []
      for (let j = i - 1; j >= 0; j--) {
        const dec = PY_DECORATOR_RE.exec(lines[j])
        if (dec !== null) { decorators.unshift(dec[1]); continue }
        if (lines[j].trim() === "") continue
        break
      }
      let end = i + 1
      while (end < lines.length) {
        const l = lines[end]
        if (l.trim() === "") { end++; continue }
        const ind = l.length - l.trimStart().length
        if (ind <= indent) break
        end++
      }
      const bodyLines = []
      for (let k = i + 1; k < end; k++) {
        bodyLines.push({ lineNo: k + 1, text: lines[k], scan: scan[k] ?? "" })
      }
      blocks.push({
        kind: "test",
        callee: "def",
        modifiers: decorators,
        focused: false,
        name: dm[2],
        startLine: i + 1,
        endLine: end,
        bodyLines,
        decorators,
        hypothesis: decorators.some((d) => d === "given" || d.startsWith("hypothesis")),
      })
    } catch {
      failed++
    }
  }
  return { blocks, failed, lang: "py" }
}

export function extractTestBlocks(text, rel) {
  const norm = String(rel).replaceAll("\\", "/")
  try {
    if (PY_TEST_RE.test(norm)) return extractPyBlocks(text)
    return extractJsBlocks(text)
  } catch {
    return { blocks: [], failed: 1, lang: PY_TEST_RE.test(norm) ? "py" : "js" }
  }
}

// Framework hints come from the import head; consumers treat them as advisory metadata only.
export function frameworkHints(text, lang) {
  const hints = new Set()
  const head = text.slice(0, 4096)
  if (lang === "py") {
    if (/\bimport\s+pytest\b|\bfrom\s+pytest\b/.test(head)) hints.add("pytest")
    if (/\bimport\s+unittest\b/.test(head)) hints.add("unittest")
    if (/\bfrom\s+hypothesis\b/.test(head)) hints.add("hypothesis")
  } else {
    if (/vitest/.test(head)) hints.add("vitest")
    if (/\bjest\b|@jest\//.test(head)) hints.add("jest")
    if (/node:test/.test(head)) hints.add("node:test")
    if (/\bmocha\b/.test(head)) hints.add("mocha")
    if (/\bava\b/.test(head)) hints.add("ava")
  }
  return hints
}

const EXPECT_OPEN_RE = /\bexpect\s*\(/
const JS_MATCHER_RE = /^([A-Za-z_$][\w$]*)\s*\(/

function findParenClose(scanText, openIdx) {
  return matchBalanced(scanText, openIdx, "(", ")")
}

// Assert atoms are sliced from the original text: blanked strings would equate different literals.
export function findJsAsserts(block, scanFull, origFull = scanFull) {
  const asserts = []
  if (block.bodyOpen === -1 || block.bodyClose === -1) return asserts
  const bodyScan = scanFull.slice(block.bodyOpen, block.bodyClose + 1)
  const baseOffset = block.bodyOpen
  EXPECT_OPEN_RE.lastIndex = 0
  let m
  const re = new RegExp(EXPECT_OPEN_RE.source, "g")
  while ((m = re.exec(bodyScan)) !== null) {
    const openParen = baseOffset + m.index + m[0].length - 1
    const localOpen = m.index + m[0].length - 1
    const closeLocal = findParenClose(bodyScan, localOpen)
    if (closeLocal === -1) continue
    const expectArgScan = origFull.slice(baseOffset + localOpen + 1, baseOffset + closeLocal)
    // chain scanning consumes .name segments; a matcher counts only when invoked with (
    let pos = closeLocal + 1
    let invoked = false
    let terminal = null
    let terminalArgScan = null
    let chainEnd = pos
    let negated = false
    let segs = 0
    for (;;) {
      const seg = /^\s*\.\s*([A-Za-z_$][\w$]*)/.exec(bodyScan.slice(pos, pos + 200))
      if (seg === null) break
      segs++
      if (seg[1] === "not") negated = true
      const nameStart = pos + seg[0].length - seg[1].length
      const afterName = nameStart + seg[1].length
      const callM = /^\s*\(/.exec(bodyScan.slice(afterName, afterName + 32))
      if (callM !== null) {
        const callOpen = afterName + callM[0].length - 1
        const callClose = findParenClose(bodyScan, callOpen)
        if (callClose === -1) break
        terminal = seg[1]
        terminalArgScan = origFull.slice(baseOffset + callOpen + 1, baseOffset + callClose)
        invoked = true
        chainEnd = callClose + 1
        pos = chainEnd
        // a matcher invocation ends the assertion chain for our purposes
        if (!/^(?:not|resolves|rejects)$/.test(seg[1])) break
        continue
      }
      // property access without invocation: chain continues for not/resolves/rejects, otherwise bare
      chainEnd = afterName
      pos = afterName
      if (!/^(?:not|resolves|rejects)$/.test(seg[1])) { terminal = seg[1]; invoked = false; break }
    }
    const absStart = baseOffset + m.index
    // bare means the chain never invoked a matcher; a chain ending in a pure modifier
    // (await expect(p).rejects) is not bare — the modifier itself carries assertion semantics for the caller
    asserts.push({
      kind: "expect",
      lineNo: lineNoAt(scanFull, absStart),
      invoked,
      bare: invoked !== true && (terminal !== null || segs === 0),
      negated,
      matcherName: terminal,
      expectArgScan: expectArgScan.trim(),
      matcherArgScan: (terminalArgScan ?? "").trim(),
      offset: absStart,
    })
  }
  // node:assert style calls
  const assertCallRe = /\bassert(?:\.(?:equal|strictEqual|deepEqual|deepStrictEqual|ok|match|throws|rejects|fail))?\s*\(/g
  while ((m = assertCallRe.exec(bodyScan)) !== null) {
    asserts.push({ kind: "assert-call", lineNo: lineNoAt(scanFull, baseOffset + m.index), invoked: true, offset: baseOffset + m.index, argsScan: sliceCallArgs(bodyScan, m.index + m[0].length - 1) })
  }
  // ava-style t.is / t.deepEqual / t.truthy
  const avaRe = /\bt\.(?:is|deepEqual|truthy|falsy|true|false|throws|not|regex)\s*\(/g
  while ((m = avaRe.exec(bodyScan)) !== null) {
    asserts.push({ kind: "ava", lineNo: lineNoAt(scanFull, baseOffset + m.index), invoked: true, offset: baseOffset + m.index })
  }
  asserts.sort((a, b) => a.offset - b.offset)
  return asserts
}

function sliceCallArgs(scanText, openIdx) {
  const close = findParenClose(scanText, openIdx)
  return close === -1 ? "" : scanText.slice(openIdx + 1, close)
}

export function findPyAsserts(block) {
  const asserts = []
  for (const line of block.bodyLines) {
    const scan = line.scan
    if (/^\s*assert\s+\S/.test(scan)) {
      asserts.push({ kind: "py-assert", lineNo: line.lineNo, scan: scan.trim(), text: line.text.trim() })
    }
    if (/\bself\.assert[A-Z]\w*\s*\(/.test(scan)) {
      asserts.push({ kind: "unittest", lineNo: line.lineNo, scan: scan.trim(), text: line.text.trim() })
    }
    if (/\bpytest\.raises\s*\(/.test(scan)) {
      asserts.push({ kind: "pytest-raises", lineNo: line.lineNo, scan: scan.trim(), text: line.text.trim() })
    }
  }
  return asserts
}

// Same-literal/same-identifier comparison for tautology: exact source text after outer trim,
// never whitespace-normalized — normalization inside string literals would equate different values.
export function sameAtom(a, b) {
  const na = a.trim()
  const nb = b.trim()
  if (na === "" || nb === "" || na !== nb) return false
  if (/^(?:true|false|null|undefined|\d+(?:\.\d+)?|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|[A-Za-z_$][\w$]*)$/.test(na)) return true
  return false
}

export function firstArg(argsScan) {
  let depth = 0
  for (let i = 0; i < argsScan.length; i++) {
    const c = argsScan[i]
    if (c === "(" || c === "[" || c === "{") depth++
    else if (c === ")" || c === "]" || c === "}") depth--
    else if (c === "," && depth === 0) return argsScan.slice(0, i).trim()
  }
  return argsScan.trim()
}

export const SNAPSHOT_MATCHERS = new Set(["toMatchSnapshot", "toMatchInlineSnapshot", "toThrowErrorMatchingSnapshot", "toMatchFileSnapshot"])

// Subject derivation is heuristic by naming convention: foo.test.ts/test_foo.py/foo_test.py → foo.
// Returns null when the file name carries no subject — mocked-subject then cannot fire, fail-soft.
export function subjectOfTestFile(rel) {
  const base = String(rel).replaceAll("\\", "/").split("/").pop() ?? ""
  let m = /^([^.]+)\.(?:test|spec)\.[^.]+$/i.exec(base)
  if (m !== null) return m[1]
  m = /^test_([^.]+)\.py$/i.exec(base)
  if (m !== null) return m[1]
  m = /^([^.]+?)_test\.py$/i.exec(base)
  if (m !== null) return m[1]
  return null
}

// Module-mock targets must be read from the original text: the scan blanks string literals.
export function findJsModuleMocks(text) {
  const mocks = []
  const re = /\b(?:vi|jest)\s*\.\s*mock\s*\(\s*(['"`])([^'"`]+)\1/g
  let m
  while ((m = re.exec(text)) !== null) {
    const target = m[2]
    // bare specifiers are package boundaries, never the local subject: without resolution a same-named
    // package would false-fire, so only relative targets participate in the subject heuristic
    if (!target.startsWith(".")) continue
    const base = target.split("/").filter((s) => s !== "" && s !== "." && s !== "..").pop() ?? ""
    mocks.push({ target, basename: base.replace(/\.(?:[cm]?[jt]sx?)$/i, ""), lineNo: lineNoAt(text, m.index), offset: m.index })
  }
  return mocks
}

export function findPyModulePatches(text) {
  const patches = []
  const re = /\b(?:mock\s*\.\s*)?patch(?:\s*\.\s*object)?\s*\(\s*(['"])([^'"]+)\1/g
  let m
  while ((m = re.exec(text)) !== null) {
    const target = m[2]
    patches.push({ target, head: target.split(".")[0] ?? "", lineNo: lineNoAt(text, m.index), offset: m.index })
  }
  return patches
}
