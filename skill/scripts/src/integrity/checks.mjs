import { join } from "node:path"
import { isExcludedPath, toRel } from "../runtime/paths.mjs"
import { CLI_SKIPPED_SEGMENTS, PROFILES, PROSE_PROFILES, profileFor } from "../profiles.mjs"
import { makeLineClassifier } from "../runtime/classify.mjs"
import { isCodePath } from "../detect.mjs"
import { readScannable, readScannableSnapshot } from "../runtime/diskio.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { assertScanCount, collectFiles, countScanBytes, diffHeaderPath } from "../runtime/git.mjs"
import { checkRulesBackdoorFile, collectSupplyChainFiles, isInstructionFile, isSupplyChainTarget } from "./security.mjs"
import { checkRewardAndChatFile } from "./reward.mjs"
import { checkTypeDisciplineLines } from "./type-discipline.mjs"

export const TEST_FILE_RE =
  /(?:^|\/)(?:tests?|__tests__|spec|specs|selftest)\/|(?:\.test|\.spec|_test|_spec|Test|Spec)\.[^./]+$|(?:^|\/)test_[^/]+\.py$/i

export const HARNESS_CONFIG_RE =
  /(?:^|\/)(?:\.stop-ai-slop\.ya?ml|\.github\/workflows\/[^/]+\.ya?ml|\.pre-commit-config\.ya?ml|lefthook\.ya?ml|\.husky\/[^/]+|\.claude\/hooks\/[^/]+|\.claude\/settings(?:\.local)?\.json|\.opencode\/plugin\/[^/]+|\.cursor\/hooks\/[^/]+|eslint\.config\.[^/]+|\.eslintrc[^/]*|biome\.jsonc?|\.?oxlintrc\.json|oxlint\.json|ruff\.toml|\.flake8|mypy\.ini|\.pylintrc|clippy\.toml|\.golangci\.ya?ml|detekt\.ya?ml|tsconfig(?:\.[^/]+)?\.json|jest\.config\.[^/]+|vitest\.config\.[^/]+|pytest\.ini)$/i

export const BASELINE_FILE_RE =
  /(?:^|\/)(?:stop-ai-slop\.baseline\.txt|\.eslint-baseline[^/]*|phpstan-baseline\.neon|mypy-baseline[^/]*|detekt-baseline\.xml|rubocop_todo\.yml|psalm-baseline\.xml)$/i

export const GUARDRAIL_LINE_RE = /\b(?:stop-ai-slop|never|do\s+not|must\s+not|forbidden|required|prohibited|always\s+run|не\s+удаля|запрещ)\b/i

export const IGNORE_DIRECTIVE_RE = /stop-ai-slop-ignore-(?:line|next-line|file)(?:\s+([a-z0-9_/, -]+))?/i

export const TEST_SKIP_RES = [
  /\b(?:it|test|describe|suite|context|specify)\.(?:skip|only|todo|fixme)\s*\(/,
  /^\s*(?:xdescribe|xit|xtest|fdescribe|fit)\s*\(/,
  /^\s*@pytest\.mark\.(?:skip|skipif|xfail)\b/,
  /\bpytest\.(?:skip|xfail)\s*\(/,
  /^\s*@unittest\.skip(?:If|Unless)?\b/,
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

export const ASSERT_RE =
  /\b(?:expect|assert|assertEqual|assertEquals|assertNotEqual|assertTrue|assertFalse|assertThrows|assertRejects|assertDeepStrictEqual|assertStrictEqual|assert_eq|assert_ne|debug_assert|check)\s*[!(]|\bassert\.[A-Za-z_]\w*\s*\(|\bt\.(?:Error|Errorf|Fatal|Fatalf|Fail)\s*\(|\bassert\s+\S/

export const VACUOUS_ASSERT_RE =
  /\bexpect\s*\(\s*(?:true|1|"[^"]*"|'[^']*')\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual|toBeTruthy)\s*\(\s*(?:true|1|"[^"]*"|'[^']*')\s*\)|\bassert\.(?:ok|equal|strictEqual)\s*\(\s*true\s*(?:,\s*true\s*)?\)|\bassert\s*\(\s*true\s*\)|\bassert\s+True\b|\bassert_eq!\s*\(\s*(?:true\s*,\s*true|1\s*,\s*1|0\s*,\s*0)\s*\)/

export const PROMISE_EMPTY_CATCH_RE =
  /\.catch\s*\(\s*(?:\(\s*[^)]*\s*\)\s*=>\s*\{\s*\}|[A-Za-z_$][\w$]*\s*=>\s*\{\s*\}|function\s*(?:[A-Za-z_$][\w$]*)?\s*\([^)]*\)\s*\{\s*\})\s*\)/

export const TS_EXT_RE = /\.(?:ts|tsx|mts|cts)$/i
export const PY_EXT_RE = /\.pyi?$/i
export const GO_EXT_RE = /\.go$/i

export function isTestFile(rel) {
  return TEST_FILE_RE.test(String(rel).replaceAll("\\", "/"))
}

export function isHarnessConfig(rel) {
  return HARNESS_CONFIG_RE.test(String(rel).replaceAll("\\", "/"))
}

export function isBaselineFile(rel) {
  return BASELINE_FILE_RE.test(String(rel).replaceAll("\\", "/"))
}

function isRuleSuppressed(lines, idx, ruleId) {
  const check = (raw) => {
    if (!raw) return false
    const m = IGNORE_DIRECTIVE_RE.exec(raw)
    if (m === null) return false
    const list = (m[1] ?? "").trim()
    if (list === "") return true
    return list.split(/[\s,]+/).includes(ruleId)
  }
  if (check(lines[idx])) return true
  if (idx > 0 && /stop-ai-slop-ignore-next-line/i.test(lines[idx - 1] ?? "") && check(lines[idx - 1])) return true
  return false
}

function hasFileSuppress(lines, ruleId) {
  const limit = Math.min(lines.length, 25)
  for (let i = 0; i < limit; i++) {
    const raw = lines[i] ?? ""
    if (!/stop-ai-slop-ignore-file/i.test(raw)) continue
    const m = IGNORE_DIRECTIVE_RE.exec(raw)
    if (m === null) continue
    const list = (m[1] ?? "").trim()
    if (list === "" || list.split(/[\s,]+/).includes(ruleId)) return true
  }
  return false
}

function stripQuotedLiterals(line) {
  let out = ""
  let quote = null
  let esc = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote !== null) {
      if (esc) {
        esc = false
      } else if (ch === "\\") {
        esc = true
      } else if (ch === quote) {
        quote = null
        out += " "
      }
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch
      out += " "
    } else {
      out += ch
    }
  }
  return out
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

export function checkIntegrityFile(rel, lines, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  const profile = profileFor(normRel) ?? PROFILES.legacy
  const classify = makeLineClassifier(profile)
  const testFile = isTestFile(normRel)
  const pyFile = PY_EXT_RE.test(normRel)
  const goFile = GO_EXT_RE.test(normRel)
  const tsFile = TS_EXT_RE.test(normRel)
  const allowedLines = opts.onlyLines instanceof Set ? opts.onlyLines : null
  const ignoreDirectives = opts.ignoreDirectives === true
  const findings = []

  findings.push(...checkRulesBackdoorFile(normRel, lines, { onlyLines: allowedLines }))
  if (isSupplyChainTarget(normRel) && profileFor(normRel) === null) return findings

  const fileSupCache = new Map()
  const isSuppressed = (idx, ruleId) => {
    if (ignoreDirectives) return false
    if (!fileSupCache.has(ruleId)) fileSupCache.set(ruleId, hasFileSuppress(lines, ruleId))
    if (fileSupCache.get(ruleId)) return true
    return isRuleSuppressed(lines, idx, ruleId)
  }

  for (const tf of checkTypeDisciplineLines(normRel, lines, { targetLines: allowedLines })) {
    if (!isSuppressed(tf.lineNo - 1, tf.rule)) findings.push(tf)
  }

  const kinds = lines.map((raw) => classify(raw))

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    if (allowedLines !== null && !allowedLines.has(lineNo)) continue
    const raw = lines[i]
    const kind = kinds[i]
    const isCode = kind === "code"
    const codeNoStrings = isCode ? stripQuotedLiterals(raw) : ""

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
          emptyCatchReason = raw.trim()
        } else if (/^\s*except\b[^:]*:\s*(?:#.*)?$/.test(raw)) {
          const exceptIndent = raw.match(/^\s*/)[0].length
          let j = i + 1
          while (j < lines.length && lines[j].trim() === "") j++
          if (j < lines.length) {
            const nextRaw = lines[j]
            const nextIndent = nextRaw.match(/^\s*/)[0].length
            if (nextIndent > exceptIndent && /^\s*(?:pass|\.\.\.)\s*(?:#.*)?$/.test(nextRaw)) {
              let k = j + 1
              while (k < lines.length && lines[k].trim() === "") k++
              const nextStmtIndent = k < lines.length ? lines[k].match(/^\s*/)[0].length : 0
              if (k >= lines.length || nextStmtIndent <= exceptIndent) emptyCatchReason = "except: pass"
            }
          }
        }
      } else if (goFile) {
        if (/\bif\s+err\s*!=\s*nil\s*\{\s*\}/.test(codeNoStrings)) {
          emptyCatchReason = "if err != nil {}"
        } else if (/\bif\s+err\s*!=\s*nil\s*\{\s*$/.test(codeNoStrings)) {
          let j = i + 1
          while (j < lines.length && lines[j].trim() === "") j++
          if (j < lines.length && /^\s*\}\s*$/.test(lines[j])) emptyCatchReason = "empty if err != nil block"
        }
      } else {
        if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(codeNoStrings)) {
          emptyCatchReason = "catch {}"
        } else if (PROMISE_EMPTY_CATCH_RE.test(codeNoStrings)) {
          emptyCatchReason = ".catch(() => {})"
        } else if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*$/.test(codeNoStrings)) {
          let j = i + 1
          while (j < lines.length && lines[j].trim() === "") j++
          if (j < lines.length && /^\s*\}\s*(?:finally\b.*)?$/.test(lines[j])) emptyCatchReason = "empty catch block"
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

    if (!testFile && !isSuppressed(i, "integrity/lint-suppress")) {
      const commentPart = isCode ? extractInlineComment(raw, profile) : raw
      let hit = null
      if (commentPart !== "" && LINT_SUPPRESS_COMMENT_RES.some((re) => re.test(commentPart))) {
        hit = commentPart.trim().slice(0, 80)
      } else if (isCode && LINT_SUPPRESS_CODE_RES.some((re) => re.test(codeNoStrings))) {
        hit = raw.trim().slice(0, 80)
      } else if (isCode && tsFile && /\bas\s+any\b/.test(codeNoStrings)) {
        hit = "as any"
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

    if (isTestFile(rel) && !entry.isNew) {
      const profile = profileFor(rel) ?? PROFILES.legacy
      const isCommented = (text) => {
        const trimmed = text.trim()
        if (trimmed === "") return true
        return (profile.prefixes ?? ["//", "#", "/*", "*"]).some((p) => trimmed.startsWith(p))
      }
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
    }

    if (entry.isDeleted) continue
    const supplyTarget = isSupplyChainTarget(rel)
    if (!supplyTarget && !isCodePath(rel, [...CLI_SKIPPED_SEGMENTS])) continue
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
  const allFiles = [...new Set([...codeFiles, ...supplyFiles])].sort()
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
    findings.push(...checkIntegrityFile(rel, lines))
  }
  return findings
}
