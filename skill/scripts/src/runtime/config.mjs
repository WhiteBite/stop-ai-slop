import { join } from "node:path"
import { RULE_BY_ID } from "../rules.mjs"
import { HARNESS_RULE_MAP } from "./harness-rules.mjs"
import { readOptionalUtf8File } from "../ops/file-state/text-snapshot.mjs"
import { compileGlob } from "./paths.mjs"
import { sanitizeQuotedSnippet } from "./report.mjs"
import { ERROR_CODES, infraError, T } from "./i18n.mjs"
import { emitScanWarning } from "./diskio.mjs"
export const CONFIG_KEYS = [
  "maxCommentLength",
  "excludePaths",
  "generatedPaths",
  "scanGenerated",
  "rules",
  "overrides",
  "ticketPattern",
  "archMaxFileLines",
  "archMaxDirEntries",
  "archMaxFunctionLines",
  "archAllowCycles",
  "archLayers",
  "archForbiddenCapabilities",
  "cloneMinLines",
  "harnessRules",
  "uiAllowTokens",
  "proseProtectTerms",
  "proseRhythm",
  "contextTokenWarn",
  "contextTokenError",
  "importReports",
  "metaArtifactPaths",
  "suppressionModel",
  "experimentalRules",
  "configVersion",
]
const normalizePattern = (p) => p.replace(/^\.\//, "").replace(/\/+$/, "")
const MAX_REGEX_SOURCE = 512
// ticketPattern comes from a scanned repo's config; nested quantifiers and stacked wildcards backtrack exponentially.
export function assertSafeRegexSource(source, name = "pattern") {
  if (typeof source !== "string" || source.length === 0 || source.length > MAX_REGEX_SOURCE) {
    throw new Error(`${name} must be a nonempty string of at most ${MAX_REGEX_SOURCE} characters`)
  }
  const stack = []
  let dotWild = 0
  const n = source.length
  for (let i = 0; i < n; i++) {
    const c = source[i]
    if (c === "\\") { i++; continue }
    if (c === "[") {
      i++
      if (source[i] === "^") i++
      if (source[i] === "]") i++
      while (i < n && source[i] !== "]") { if (source[i] === "\\") i++; i++ }
      continue
    }
    if (c === "(") {
      stack.push({ quant: false, alt: false })
      i++
      if (source[i] === "?") {
        i++
        if (source[i] === "<") {
          i++
          if (source[i] !== "=" && source[i] !== "!") {
            while (i < n && source[i] !== ">") i++
          }
        }
      }
      continue
    }
    if (c === ")") {
      const frame = stack.pop()
      if (frame === undefined) throw new Error(`${name}: unbalanced parentheses`)
      const next = source[i + 1]
      if ((next === "*" || next === "+" || next === "{") && (frame.quant || frame.alt)) {
        throw new Error(`${name}: repeated group with inner quantifier or alternation can backtrack exponentially`)
      }
      if (frame.quant || frame.alt) {
        const parent = stack[stack.length - 1]
        if (parent !== undefined) parent.quant = true
      }
      continue
    }
    if (stack.length > 0) {
      if (c === "|") stack[stack.length - 1].alt = true
      else if (c === "*" || c === "+" || c === "?" || c === "{") stack[stack.length - 1].quant = true
    }
    if (c === "." && (source[i + 1] === "*" || source[i + 1] === "+" || (source[i + 1] === "{" && /\{\d+,\}/.test(source.slice(i + 1, i + 12))))) dotWild++
  }
  if (stack.length !== 0) throw new Error(`${name}: unbalanced parentheses`)
  if (dotWild > 1) throw new Error(`${name}: more than one unbounded wildcard can backtrack exponentially`)
}
const GLOB_CACHE_MAX = 1024
const globCache = new Map()
function cachedGlob(pattern) {
  let compiled = globCache.get(pattern)
  if (compiled === undefined) {
    // pathMatches treats `?` and `\` as literals, unlike arch layer globs.
    compiled = compileGlob(pattern, { questionMark: false, backslashIsSlash: false })
    if (globCache.size >= GLOB_CACHE_MAX) globCache.delete(globCache.keys().next().value)
    globCache.set(pattern, compiled)
  }
  return compiled
}
export function pathMatches(rel, pattern) {
  if (typeof rel !== "string" || rel === "" || pattern === "") return false
  const p = normalizePattern(pattern)
  const r = normalizePattern(rel)
  if (!p.includes("*")) return r === p || r.startsWith(p + "/")
  return cachedGlob(p).test(r)
}
export function loadConfig(root) {
  const path = join(root, ".stop-ai-slop.yaml")
  const input = readOptionalUtf8File(path, ".stop-ai-slop.yaml")
  return input === null ? null : parseConfigText(input.text, path)
}
function unquoteConfigValue(v) {
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) return v.slice(1, -1)
  return v
}
function parseInlineConfigList(v) {
  const trimmed = v.trim()
  if (trimmed === "" || trimmed === "[]") return []
  const body = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed
  return body
    .split(",")
    .map((s) => unquoteConfigValue(s.trim()))
    .filter((s) => s !== "")
}
function damerauLevenshtein(a, b) {
  const rows = a.length + 1
  const cols = b.length + 1
  const d = Array.from({ length: rows }, (_, i) => [i, ...Array(cols - 1).fill(0)])
  for (let j = 0; j < cols; j++) d[0][j] = j
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + cost)
    }
  }
  return d[a.length][b.length]
}
function configKeyHint(key) {
  let best = null
  let bestDistance = 3
  for (const candidate of CONFIG_KEYS) {
    const distance = damerauLevenshtein(key, candidate)
    if (distance < bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }
  return bestDistance <= 2 ? best : null
}
function malformedConfig(path, lineNo) {
  throw infraError(ERROR_CODES.configInvalid, T("configMalformedLine", path, lineNo))
}
function handleUnknownConfigKey(key, path, lineNo, legacy) {
  if (key.startsWith("x-")) return
  if (legacy) {
    emitScanWarning("config-key-unknown", T("configLegacyUnknownKey", path, lineNo, cfgSan(key)), key)
    return
  }
  throw infraError(ERROR_CODES.configKeyUnknown, T("configUnknownKey", path, lineNo, cfgSan(key), configKeyHint(key)))
}
// config text is repo-controlled and reaches the model via MCP/hook-stderr — strip+cap before interpolation
function cfgSan(value) {
  return sanitizeQuotedSnippet(String(value), 80)
}
function inlineListValues(rawValue) {
  return parseInlineConfigList(rawValue)
}
const CONFIG_SEVERITIES = new Set(["off", "warning", "error", "advisory"])
function assertConfigSeverity(value, path, lineNo) {
  if (!CONFIG_SEVERITIES.has(value)) {
    throw infraError(ERROR_CODES.configInvalid, T("configInvalidSeverity", path, lineNo, cfgSan(value)))
  }
}
function consumeArchSectionLine(config, section, raw, t, st, path, i) {
  const isCap = section === "archForbiddenCapabilities"
  const listKey = isCap ? "forbid" : "allow"
  const indent = raw.length - raw.trimStart().length
  let body = t
  if (body.startsWith("-")) {
    if (st.layerEntry === null || indent <= st.layerIndent) {
      st.layerEntry = isCap ? { name: "", match: [], forbid: [] } : { name: "", match: [], allow: [] }
      st.layerIndent = indent
      st.layerSub = null
      config[section].push(st.layerEntry)
      body = body.slice(1).trim()
    } else {
      const item = unquoteConfigValue(body.slice(1).trim())
      if (item !== "" && (st.layerSub === "match" || st.layerSub === listKey)) st.layerEntry[st.layerSub].push(item)
      return
    }
  }
  if (st.layerEntry !== null && (body !== t || indent > st.layerIndent)) {
    const m = /^([^:]+):\s*(.*)$/.exec(body)
    if (m !== null) {
      const key = m[1].trim()
      const value = unquoteConfigValue(m[2].trim())
      if (key === "name") {
        st.layerEntry.name = value
        st.layerSub = null
      } else if (key === "match" || key === listKey) {
        st.layerSub = key
        if (value !== "") st.layerEntry[key].push(...parseInlineConfigList(m[2]))
      }
    }
  }
}
function consumeRuleSeverityLine(config, section, t, path, i) {
  const m = /^([^:]+):\s*(.*)$/.exec(t)
  if (m === null) return
  const id = m[1].trim()
  const sev = unquoteConfigValue(m[2].trim())
  assertConfigSeverity(sev, path, i + 1)
  const isHarness = section === "harnessRules"
  const known = isHarness ? HARNESS_RULE_MAP.has(id) : RULE_BY_ID.has(id)
  if (!known) {
    const kind = T(isHarness ? "configHarnessRuleKind" : "configRuleKind")
    throw infraError(ERROR_CODES.configInvalid, T("configUnknownRuleId", path, i + 1, kind, cfgSan(id)))
  }
  ;(isHarness ? config.harnessRules : config.rules).set(id, sev)
}
function consumeOverrideSectionLine(config, raw, t, st, path, i) {
  const indent = raw.length - raw.trimStart().length
  let body = t
  if (body.startsWith("-")) {
    if (st.entry === null || indent <= st.entryIndent) {
      st.entry = { paths: [], rules: new Map() }
      st.entryIndent = indent
      st.sub = null
      config.overrides.push(st.entry)
      body = body.slice(1).trim()
    } else {
      if (st.sub === "paths") {
        const item = unquoteConfigValue(body.slice(1).trim())
        if (item !== "") st.entry.paths.push(normalizePattern(item))
      }
      return
    }
  }
  if (st.entry !== null && (body !== t || indent > st.entryIndent)) {
    const m = /^([^:]+):\s*(.*)$/.exec(body)
    if (m !== null) {
      const key = m[1].trim()
      const value = unquoteConfigValue(m[2].trim())
      if (key === "paths") {
        st.sub = "paths"
        if (value !== "") st.entry.paths.push(normalizePattern(value))
      } else if (key === "rules") {
        st.sub = "rules"
      } else {
        assertConfigSeverity(value, path, i + 1)
        // overrides accept harness ids too: experimental harness rules are otherwise impossible to opt into
        if (!RULE_BY_ID.has(key) && !HARNESS_RULE_MAP.has(key)) {
          throw infraError(ERROR_CODES.configInvalid, T("configUnknownRuleId", path, i + 1, T("configRuleKind"), cfgSan(key)))
        }
        st.entry.rules.set(key, value)
      }
    }
  }
}
function applyScalarConfigKey(config, key, value, path, i) {
  const lineNo = i + 1
  if (key === "maxCommentLength" || key === "archMaxFileLines" || key === "archMaxDirEntries" || key === "archMaxFunctionLines" || key === "contextTokenWarn" || key === "contextTokenError") {
    const n = Number(value)
    if (!Number.isInteger(n) || n <= 0) {
      throw infraError(ERROR_CODES.configInvalid, T("configPositiveInteger", path, lineNo, cfgSan(key)))
    }
    config[key] = n
    return true
  }
  if (key === "cloneMinLines") {
    const n = Number(value)
    if (!Number.isInteger(n) || n < 4) {
      throw infraError(ERROR_CODES.configInvalid, T("configIntegerAtLeast", path, lineNo, "cloneMinLines", 4))
    }
    config.cloneMinLines = n
    return true
  }
  if (key === "scanGenerated" || key === "proseRhythm" || key === "experimentalRules") {
    if (value !== "true" && value !== "false") {
      throw infraError(ERROR_CODES.configInvalid, T("configBoolean", path, lineNo, cfgSan(key)))
    }
    config[key] = value === "true"
    return true
  }
  if (key === "suppressionModel") {
    if (value !== "legacy" && value !== "strict") {
      throw infraError(ERROR_CODES.configInvalid, T("configSuppressionModel", path, lineNo, cfgSan(value)))
    }
    config.suppressionModel = value
    return true
  }
  if (key === "ticketPattern") {
    if (value === "") {
      throw infraError(ERROR_CODES.configInvalid, T("configTicketEmpty", path, lineNo))
    }
    try {
      assertSafeRegexSource(value, "ticketPattern")
      config.ticketPattern = new RegExp(value).source
    } catch (error) {
      throw infraError(ERROR_CODES.configInvalid, T("configTicketUnsafe", path, lineNo, cfgSan(String(error.message ?? error))))
    }
    return true
  }
  return false
}
function emptyConfig(legacy) {
  return {
    maxCommentLength: null,
    excludePaths: [],
    rules: new Map(),
    scanGenerated: null,
    generatedPaths: [],
    overrides: [],
    ticketPattern: null,
    archMaxFileLines: null,
    archMaxDirEntries: null,
    archMaxFunctionLines: null,
    archAllowCycles: [],
    archLayers: [],
    archForbiddenCapabilities: [],
    cloneMinLines: null,
    harnessRules: new Map(),
    uiAllowTokens: [],
    proseProtectTerms: [],
    proseRhythm: false,
    contextTokenWarn: null,
    contextTokenError: null,
    importReports: [],
    metaArtifactPaths: [],
    suppressionModel: "legacy",
    experimentalRules: null,
    configVersion: legacy ? 2 : null,
  }
}
export function parseConfigText(text, path) {
  if (text.includes("\0")) throw infraError(ERROR_CODES.configInvalid, `${path}: config contains NUL`)
  const legacy = /^configVersion:\s*2\s*(?:#.*)?$/m.test(text)
  const config = emptyConfig(legacy)
  const st = { section: null, entry: null, entryIndent: 0, sub: null, layerEntry: null, layerIndent: 0, layerSub: null }
  const lines = (text.startsWith("\ufeff") ? text.slice(1) : text).split(/\r?\n/)
  const simpleLists = new Set(["excludePaths", "generatedPaths", "importReports", "metaArtifactPaths"])
  const rawLists = new Set(["archAllowCycles", "uiAllowTokens", "proseProtectTerms"])
  const malformed = (lineNo) => {
    if (legacy) emitScanWarning("config-line-malformed", T("configLegacyMalformed", path, lineNo))
    else malformedConfig(path, lineNo)
  }
  const listValues = (rawValue, lineNo) => {
    const trimmed = rawValue.trim()
    if (trimmed.startsWith("[") || trimmed.endsWith("]")) {
      if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
        malformed(lineNo)
        return []
      }
      return inlineListValues(trimmed)
    }
    const value = unquoteConfigValue(trimmed)
    return value === "" ? [] : [value]
  }
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const t = raw.trim()
    if (t === "" || t.startsWith("#")) continue
    const indented = /^\s/.test(raw)
    let section = st.section
    if (simpleLists.has(section)) {
      if (t.startsWith("-")) {
        const item = unquoteConfigValue(t.slice(1).trim())
        if (item !== "") config[section].push(normalizePattern(item))
        continue
      }
      if (indented) {
        malformed(i + 1)
        continue
      }
      st.section = null
      section = null
    }
    if (rawLists.has(section)) {
      if (t.startsWith("-")) {
        const item = unquoteConfigValue(t.slice(1).trim())
        if (item !== "") config[section].push(item)
        continue
      }
      if (indented) {
        malformed(i + 1)
        continue
      }
      st.section = null
      section = null
    }
    if ((section === "archLayers" || section === "archForbiddenCapabilities") && (t.startsWith("-") || indented)) {
      consumeArchSectionLine(config, section, raw, t, st, path, i)
      continue
    }
    if ((section === "rules" || section === "harnessRules") && indented) {
      if (!/^([^:]+):\s*(.*)$/.test(t)) {
        malformed(i + 1)
        continue
      }
      consumeRuleSeverityLine(config, section, t, path, i)
      continue
    }
    if (section === "overrides" && (t.startsWith("-") || indented)) {
      consumeOverrideSectionLine(config, raw, t, st, path, i)
      continue
    }
    const top = /^(\S[^:]*):\s*(.*)$/.exec(raw)
    if (top === null) {
      malformed(i + 1)
      st.section = null
      continue
    }
    const key = top[1].trim()
    const rawValue = top[2].trim()
    const value = unquoteConfigValue(rawValue)
    if (key === "configVersion") {
      if (!/^2(?:\s*#.*)?$/.test(rawValue)) malformed(i + 1)
      st.section = null
      continue
    }
    if (applyScalarConfigKey(config, key, value, path, i)) {
      st.section = null
    } else if (simpleLists.has(key)) {
      st.section = key
      for (const item of listValues(rawValue, i + 1)) config[key].push(normalizePattern(item))
    } else if (rawLists.has(key)) {
      st.section = key
      config[key].push(...listValues(rawValue, i + 1))
    } else if (key === "archLayers" || key === "archForbiddenCapabilities") {
      if (value !== "" && value !== "[]") {
        malformed(i + 1)
        continue
      }
      st.section = key
      st.layerEntry = null
      st.layerSub = null
    } else if (key === "harnessRules") {
      if (value !== "" && value !== "{}") {
        malformed(i + 1)
        continue
      }
      st.section = "harnessRules"
    } else if (key === "rules") {
      if (value !== "" && value !== "{}") {
        malformed(i + 1)
        continue
      }
      st.section = "rules"
    } else if (key === "overrides") {
      if (value !== "" && value !== "[]") {
        malformed(i + 1)
        continue
      }
      st.section = "overrides"
      st.entry = null
      st.sub = null
    } else if (RULE_BY_ID.has(key)) {
      throw infraError(ERROR_CODES.configInvalid, T("configRuleAtTop", path, i + 1, cfgSan(key)))
    } else {
      handleUnknownConfigKey(key, path, i + 1, legacy)
      st.section = null
    }
  }
  return config
}
export function configOptions(config) {
  if (config === null) return null
  const opts = {}
  if (config.maxCommentLength !== null) opts.maxLength = config.maxCommentLength
  if (config.ticketPattern !== null) opts.ticketPattern = config.ticketPattern
  if (config.suppressionModel !== null && config.suppressionModel !== undefined) opts.suppressionModel = config.suppressionModel
  return Object.keys(opts).length === 0 ? null : opts
}
export function ruleIsExperimental(id) {
  return RULE_BY_ID.get(id)?.experimental === true || HARNESS_RULE_MAP.get(id)?.experimental === true
}
// dynamic scan, not a module-level const: tests and embedders may register experimental rules after load
function anyExperimentalRule() {
  for (const r of RULE_BY_ID.values()) if (r.experimental === true) return true
  for (const r of HARNESS_RULE_MAP.values()) if (r.experimental === true) return true
  return false
}
export function applyRuleConfig(findings, config) {
  // null config is an empty config: the experimental advisory remap must apply with or without a config file
  const hasRuleConfig = config !== null && (config.rules.size > 0 || config.overrides.length > 0 || (config.harnessRules?.size ?? 0) > 0)
  if (!hasRuleConfig && !anyExperimentalRule()) return findings
  const experimentsOff = config?.experimentalRules === false
  const out = []
  for (const f of findings) {
    let sev
    if (config !== null) {
      sev = config.rules.get(f.rule) ?? config.harnessRules?.get(f.rule)
      for (const o of config.overrides) {
        if (!o.paths.some((p) => pathMatches(f.rel, p))) continue
        const oSev = o.rules.get(f.rule)
        if (oSev !== undefined) sev = oSev
      }
    }
    if (sev !== undefined) {
      // an explicit per-rule severity is an opt-in: it wins over the experimental default and the wholesale off-switch
      if (sev !== "off") out.push({ ...f, severity: sev })
      continue
    }
    if (ruleIsExperimental(f.rule)) {
      if (experimentsOff) continue
      out.push({ ...f, severity: "advisory" })
      continue
    }
    out.push(f)
  }
  return out
}