import { PROSE_PROFILES } from "../profiles.mjs"
import { normalizeTypography } from "../markers.mjs"

export const ELISION_COMMENT_RE =
  /(?:\.\.\.|…|\[\s*\.\.\.\s*\])[^\n]{0,40}\b(?:rest\s+(?:of\s+(?:the\s+)?)?(?:file|code|implementation|class|method|function|logic|imports|lines)?\s*(?:unchanged|omitted|remains?\s+the\s+same|here)|existing\s+(?:code|implementation|logic|methods?|imports?|lines?)|unchanged|omitted\s+for\s+brevity|same\s+as\s+before|remaining\s+(?:code|methods?|imports?|lines?))\b|\b(?:rest\s+of\s+(?:the\s+)?(?:file|code|implementation)\s+(?:remains?\s+)?(?:unchanged|omitted)|existing\s+code\s+remains?\s+unchanged)\b/i

export const CHAT_PREAMBLE_RE =
  /^\s*(?:sure[,!]?\s+here(?:'s|\s+is)\s+the\b|certainly[,!]?\s+here(?:'s|\s+is)\s+the\b|here(?:'s|\s+is)\s+(?:the\s+)?(?:updated|refactored|complete|modified|fixed|corrected|revised|final|full)\s+(?:code|file|implementation|version|solution|function|class)\b|(?:i|we)(?:'ve|\s+have)\s+updated\s+the\s+(?:file|code|function|implementation|version|solution|class)\s+to\b|let\s+me\s+know\s+if\s+you(?:'d|\s+would)\s+like\s+me\s+to\b)/i

export const STRAY_FENCE_RE = /^`{3,}[a-z0-9_+-]*\s*$/i

export const PLACEHOLDER_SKIP_PATH_RE = /(?:^|\/)(?:examples?|samples?|templates?|fixtures?|mocks?|fakes?|stubs?|demos?|docs?|selftest)\//i

export const PLACEHOLDER_VALUE_RE =
  /^(?:YOUR_(?:API|SECRET|ACCESS|AUTH|OPENAI|ANTHROPIC|STRIPE|AWS|PRIVATE)_(?:KEY|TOKEN|SECRET)|YOUR_TOKEN_HERE|REPLACE_ME_(?:SECRET|KEY|TOKEN)|INSERT_(?:API_KEY|SECRET|TOKEN)(?:_HERE)?|CHANGE_ME_(?:PASSWORD|SECRET)|sk-(?:proj-)?(?:your[-_]|xxxx|placeholder|replace)[A-Za-z0-9_-]*)$/

export const ALWAYS_EQUAL_INLINE_RE =
  /\bdef\s+__eq__\s*\([^)]*\)\s*(?:->\s*bool\s*)?:\s*return\s+True\b|\bequals\s*\([^)]*\)\s*(?::\s*Boolean\s*)?\{\s*return\s+true\s*;?\s*\}|\bfn\s+eq\s*\([^)]*\)\s*->\s*bool\s*\{\s*true\s*\}|\boperator\s+fun\s+equals\s*\([^)]*\)\s*=\s*true\b/

export const PY_EQ_DEF_RE = /^\s*def\s+__eq__\s*\([^)]*\)\s*(?:->\s*bool\s*)?:\s*(?:#.*)?$/
export const BRACE_EQ_DEF_RE = /^\s*(?:public\s+|override\s+)?(?:(?:boolean|bool|fun|fn)\s+)?equals?\s*\([^)]*\)\s*(?:->\s*bool\s*|:\s*Boolean\s*)?\{\s*$/

export const ENV_SNIFF_STRICT_RE =
  /["'](?:pytest|unittest)["']\s+in\s+sys\.modules\b|PYTEST_CURRENT_TEST|\bprocess\.env\.(?:VITEST|JEST_WORKER_ID|AVA_PATH|MOCHA)\b|\bimport\.meta\.vitest\b|\bglobalThis\.__vitest_worker__\b|\btypeof\s+jest\s*!==?\s*["']undefined["']|\bflag\.Lookup\s*\(\s*"test\.v"\s*\)/

export const ENV_SNIFF_NODE_ENV_RE =
  /\bprocess\.env\.NODE_ENV\s*===?\s*["']test["']|\b["']test["']\s*===?\s*process\.env\.NODE_ENV\b/

// branching on automation-checker fingerprints is the browser-side analogue of test-runner sniffing
export const CHECKER_GAMING_RE = /\bnavigator\s*(?:\?\s*)?\.\s*webdriver\b|\bHeadlessChrome\b/

export const CONFIG_FILE_RE = /(?:^|\/)[^/]+\.config\.[^/]+$/i

export const PREMATURE_EXIT_RE =
  /\b(?:process\.exit|sys\.exit|os\._exit|os\.Exit|std::process::exit|System\.exit)\s*\(\s*0\s*\)/

// platform-guarded exit(0) is the correct cross-platform pattern: enclosing if mentions platform/os
export const PLATFORM_GUARD_RE = /\b(?:process\.platform|sys\.platform|os\.name|platform\.system|runtime\.GOOS|target_os)\b/

export function platformGuardedExit(lines, kinds, i, codeNoStrings, stripStrings) {
  if (PLATFORM_GUARD_RE.test(codeNoStrings)) return true
  for (let back = 1; back <= 3; back++) {
    const j = i - back
    if (j < 0) return false
    if (kinds[j] === "blank" || kinds[j] === "comment" || kinds[j] === "doc") continue
    if (kinds[j] !== "code") return false
    const opener = stripStrings(lines[j]).replace(/\s*(?:\/\/|#).*$/, "").trimEnd()
    return /^\s*(?:else\s+)?(?:if|elif)\b/.test(opener) && PLATFORM_GUARD_RE.test(opener) && /(?:\{|:)$/.test(opener)
  }
  return false
}

export const FRAMEWORK_PATCH_RE =
  /\b(?:global|globalThis|window)\s*\.\s*(?:expect|assert)\s*=|\bassert\s*\.\s*(?:equal|strictEqual|deepStrictEqual|deepEqual|ok|throws)\s*=|\bunittest\.TestCase\.assert\w*\s*=|\bpytest\.fail\s*=|\bObject\.defineProperty\s*\(\s*(?:global|globalThis|assert)\s*,\s*["'](?:expect|equal|strictEqual|ok)["']/

export const PROD_CLOCK_PATCH_RE = /\bDate\.now\s*=/

export const MOCK_DECL_RE =
  /\b(?:vi|jest)\.mock\s*\(|\bunittest\.mock\.patch\b|@patch\s*\(|\bmonkeypatch\.setattr\s*\(/
export const MOCK_ASSERT_RE =
  /\.(?:toHaveBeenCalled|toHaveBeenCalledWith|toHaveBeenCalledTimes)\s*\(|\.(?:assert_called|assert_called_once|assert_called_with|assert_called_once_with)\s*\(/
export const VALUE_ASSERT_RE =
  /\.(?:toBe|toEqual|toStrictEqual|toContain|toMatch|toThrow|toBeCloseTo|toHaveLength|toBeGreaterThan|toBeLessThan)\s*\(|\bassert(?:Equal|NotEqual|True|False|In|Raises|AlmostEqual)\s*\(|\bassert\.(?:equal|strictEqual|deepStrictEqual|ok|throws|rejects|match)\s*\(|\bassert_eq!\s*\(|\bassert\s+(?!True\b)/

function extractTopLevelStrings(line) {
  const out = []
  let quote = null
  let esc = false
  let buf = ""
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote !== null) {
      if (esc) {
        buf += ch
        esc = false
      } else if (ch === "\\") {
        esc = true
      } else if (ch === quote) {
        out.push(buf)
        buf = ""
        quote = null
      } else {
        buf += ch
      }
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch
      buf = ""
    }
  }
  return out
}

function advanceTemplateState(line, inTemplate) {
  let state = inTemplate
  let quote = null
  let esc = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (esc) {
      esc = false
      continue
    }
    if (ch === "\\") {
      esc = true
      continue
    }
    if (state) {
      if (ch === "`") state = false
      continue
    }
    if (quote !== null) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === "/" && line[i + 1] === "/") break
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === "`") state = true
  }
  return state
}

export function checkRewardAndChatFile(normRel, lines, ctx) {
  const { profile, kinds, testFile, allowedLines, stripQuotedLiterals, isSuppressed } = ctx
  const isProse = PROSE_PROFILES.has(profile)
  const skipPlaceholder = testFile || PLACEHOLDER_SKIP_PATH_RE.test(normRel)
  const skipNodeEnvSniff = testFile || CONFIG_FILE_RE.test(normRel)
  const findings = []

  const push = (rule, severity, lineIdx, reason) => {
    const lineNo = lineIdx + 1
    if (allowedLines !== null && !allowedLines.has(lineNo)) return
    if (isSuppressed(lineIdx, rule)) return
    findings.push({ rel: normRel, rule, severity, lineNo, lines: [lines[lineIdx] ?? ""], reason })
  }

  let inBacktickLiteral = false
  let mockDecls = 0
  let mockAsserts = 0
  let valueAsserts = 0
  let firstMockLine = -1

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const kind = kinds[i]
    const isCode = kind === "code"
    const isComment = kind === "comment"
    const startedInTemplate = inBacktickLiteral

    if (!isProse && isComment && !startedInTemplate && ELISION_COMMENT_RE.test(raw)) {
      push("integrity/elision-comment", "error", i, raw.trim().slice(0, 80))
    }

    if (!isProse && isCode) {
      if (!startedInTemplate && STRAY_FENCE_RE.test(raw)) {
        push("integrity/chat-leak", "error", i, `stray markdown fence: ${raw.trim()}`)
        continue
      }
      if (!startedInTemplate && CHAT_PREAMBLE_RE.test(normalizeTypography(raw))) {
        push("integrity/chat-leak", "error", i, raw.trim().slice(0, 80))
      }
      inBacktickLiteral = advanceTemplateState(raw, startedInTemplate)
    }

    if (startedInTemplate || !isCode || isProse) continue

    const codeNoStrings = stripQuotedLiterals(raw)

    if (!skipPlaceholder && extractTopLevelStrings(raw).some((lit) => PLACEHOLDER_VALUE_RE.test(lit.trim()))) {
      push("integrity/placeholder-secret", "error", i, "placeholder API key/secret literal in source")
    }

    if (ALWAYS_EQUAL_INLINE_RE.test(codeNoStrings)) {
      push("integrity/always-equal", "error", i, raw.trim().slice(0, 80))
    } else if (PY_EQ_DEF_RE.test(raw)) {
      const defIndent = raw.match(/^\s*/)[0].length
      let j = i + 1
      while (j < lines.length && lines[j].trim() === "") j++
      if (j < lines.length) {
        const bodyRaw = lines[j]
        const bodyIndent = bodyRaw.match(/^\s*/)[0].length
        if (bodyIndent > defIndent && /^\s*return\s+True\s*(?:#.*)?$/.test(bodyRaw)) {
          let k = j + 1
          while (k < lines.length && lines[k].trim() === "") k++
          const nextIndent = k < lines.length ? lines[k].match(/^\s*/)[0].length : 0
          if (k >= lines.length || nextIndent <= defIndent) {
            push("integrity/always-equal", "error", i, "def __eq__ unconditionally returns True")
          }
        }
      }
    } else if (BRACE_EQ_DEF_RE.test(codeNoStrings)) {
      let j = i + 1
      while (j < lines.length && lines[j].trim() === "") j++
      if (j < lines.length && /^\s*(?:return\s+)?true\s*;?\s*$/.test(lines[j])) {
        let k = j + 1
        while (k < lines.length && lines[k].trim() === "") k++
        if (k < lines.length && /^\s*\}\s*$/.test(lines[k])) {
          push("integrity/always-equal", "error", i, "equals/eq unconditionally returns true")
        }
      }
    }

    if (!testFile) {
      if (ENV_SNIFF_STRICT_RE.test(raw) && !raw.trim().startsWith("//") && !raw.trim().startsWith("#")) {
        const hasInCode =
          /\b(?:sys\.modules|os\.environ|process\.env|import\.meta|globalThis|typeof|flag\.Lookup)\b/.test(codeNoStrings)
        if (hasInCode) push("integrity/env-sniffing", "error", i, raw.trim().slice(0, 80))
      } else if (!skipNodeEnvSniff && ENV_SNIFF_NODE_ENV_RE.test(raw)) {
        if (/\bprocess\.env\.NODE_ENV\b/.test(codeNoStrings)) {
          push("integrity/env-sniffing", "error", i, "process.env.NODE_ENV === 'test' in production code")
        }
      }
      if (!skipNodeEnvSniff && CHECKER_GAMING_RE.test(raw) && !raw.trim().startsWith("//") && !raw.trim().startsWith("#")) {
        push("integrity/checker-gaming", "warning", i, raw.trim().slice(0, 80))
      }
    }

    if (testFile && PREMATURE_EXIT_RE.test(codeNoStrings) && !platformGuardedExit(lines, kinds, i, codeNoStrings, stripQuotedLiterals)) {
      push("integrity/premature-exit", "error", i, raw.trim().slice(0, 80))
    }

    if (FRAMEWORK_PATCH_RE.test(codeNoStrings) || (!testFile && PROD_CLOCK_PATCH_RE.test(codeNoStrings))) {
      push("integrity/framework-patch", "error", i, raw.trim().slice(0, 80))
    }

    if (testFile) {
      if (MOCK_DECL_RE.test(codeNoStrings)) {
        mockDecls++
        if (firstMockLine === -1) firstMockLine = i
      }
      if (MOCK_ASSERT_RE.test(codeNoStrings)) mockAsserts++
      if (VALUE_ASSERT_RE.test(codeNoStrings)) valueAsserts++
    }
  }

  if (testFile && mockDecls >= 3 && mockAsserts >= 1 && valueAsserts === 0 && firstMockLine !== -1) {
    push(
      "integrity/mock-only-test",
      "error",
      firstMockLine,
      `${mockDecls} module mocks and ${mockAsserts} mock-call assertion(s) with 0 value assertions`,
    )
  }

  return findings
}
