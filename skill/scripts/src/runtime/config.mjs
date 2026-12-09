import { join } from "node:path"
import { RULE_BY_ID } from "../rules.mjs"
import { HARNESS_RULE_MAP } from "./harness-rules.mjs"
import { readOptionalUtf8File } from "../ops/file-state/text-snapshot.mjs"
import { compileGlob } from "./paths.mjs"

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

const CONFIG_SEVERITIES = new Set(["off", "warning", "error", "advisory"])

function assertConfigSeverity(value, path, lineNo) {
  if (!CONFIG_SEVERITIES.has(value)) {
    throw new Error(`slop-gate: ${path}:${lineNo}: недопустимое severity "${value}" (ожидается off, warning, error или advisory)`)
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
    const kind = isHarness ? "harness-правило" : "правило"
    throw new Error(`slop-gate: ${path}:${i + 1}: неизвестное ${kind} "${id}"`)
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
        if (!RULE_BY_ID.has(key)) {
          throw new Error(`slop-gate: ${path}:${i + 1}: неизвестное правило "${key}"`)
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
      throw new Error(`slop-gate: ${path}:${lineNo}: ${key} должен быть положительным целым`)
    }
    config[key] = n
    return true
  }
  if (key === "cloneMinLines") {
    const n = Number(value)
    if (!Number.isInteger(n) || n < 4) {
      throw new Error(`slop-gate: ${path}:${lineNo}: cloneMinLines должен быть целым >= 4`)
    }
    config.cloneMinLines = n
    return true
  }
  if (key === "scanGenerated" || key === "proseRhythm") {
    if (value !== "true" && value !== "false") {
      throw new Error(`slop-gate: ${path}:${lineNo}: ${key} должен быть true или false`)
    }
    config[key] = value === "true"
    return true
  }
  if (key === "ticketPattern") {
    if (value === "") {
      throw new Error(`slop-gate: ${path}:${lineNo}: ticketPattern должен быть непустым регулярным выражением`)
    }
    try {
      assertSafeRegexSource(value, "ticketPattern")
      config.ticketPattern = new RegExp(value).source
    } catch (error) {
      throw new Error(`slop-gate: ${path}:${lineNo}: ticketPattern небезопасен или не компилируется как RegExp: ${String(error.message ?? error)}`)
    }
    return true
  }
  return false
}

export function parseConfigText(text, path) {
  if (text.includes("\0")) throw new Error(`${path}: config contains NUL`)
  const config = {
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
  }
  const st = { section: null, entry: null, entryIndent: 0, sub: null, layerEntry: null, layerIndent: 0, layerSub: null }
  const lines = (text.startsWith("\ufeff") ? text.slice(1) : text).split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const t = raw.trim()
    if (t === "" || t.startsWith("#")) continue
    const section = st.section
    if ((section === "excludePaths" || section === "generatedPaths" || section === "importReports" || section === "metaArtifactPaths") && t.startsWith("-")) {
      const item = unquoteConfigValue(t.slice(1).trim())
      if (item !== "") config[section].push(normalizePattern(item))
      continue
    }
    if ((section === "archAllowCycles" || section === "uiAllowTokens" || section === "proseProtectTerms") && t.startsWith("-")) {
      const item = unquoteConfigValue(t.slice(1).trim())
      if (item !== "") config[section].push(item)
      continue
    }
    if ((section === "archLayers" || section === "archForbiddenCapabilities") && (t.startsWith("-") || /^\s/.test(raw))) {
      consumeArchSectionLine(config, section, raw, t, st, path, i)
      continue
    }
    if ((section === "rules" || section === "harnessRules") && /^\s/.test(raw)) {
      consumeRuleSeverityLine(config, section, t, path, i)
      continue
    }
    if (section === "overrides" && (t.startsWith("-") || /^\s/.test(raw))) {
      consumeOverrideSectionLine(config, raw, t, st, path, i)
      continue
    }
    const top = /^(\S[^:]*):\s*(.*)$/.exec(raw)
    if (top === null) {
      st.section = null
      continue
    }
    const key = top[1].trim()
    const value = unquoteConfigValue(top[2].trim())
    if (applyScalarConfigKey(config, key, value, path, i)) {
      st.section = null
    } else if (key === "excludePaths") {
      st.section = "excludePaths"
      if (value !== "") config.excludePaths.push(normalizePattern(value))
    } else if (key === "generatedPaths") {
      st.section = "generatedPaths"
      if (value !== "") config.generatedPaths.push(normalizePattern(value))
    } else if (key === "importReports") {
      st.section = "importReports"
      if (value !== "") config.importReports.push(normalizePattern(value))
    } else if (key === "archAllowCycles") {
      st.section = "archAllowCycles"
      if (value !== "") config.archAllowCycles.push(value)
    } else if (key === "uiAllowTokens") {
      st.section = "uiAllowTokens"
      if (value !== "") config.uiAllowTokens.push(value)
    } else if (key === "proseProtectTerms") {
      st.section = "proseProtectTerms"
      if (value !== "") config.proseProtectTerms.push(value)
    } else if (key === "metaArtifactPaths") {
      st.section = "metaArtifactPaths"
      if (value !== "") config.metaArtifactPaths.push(normalizePattern(value))
    } else if (key === "archLayers" || key === "archForbiddenCapabilities") {
      st.section = key
      st.layerEntry = null
      st.layerSub = null
    } else if (key === "harnessRules") {
      st.section = "harnessRules"
    } else if (key === "rules") {
      st.section = "rules"
    } else if (key === "overrides") {
      st.section = "overrides"
      st.entry = null
      st.sub = null
    } else if (RULE_BY_ID.has(key)) {
      throw new Error(`slop-gate: ${path}:${i + 1}: "${key}" — id правила; override severity пишется внутри секции rules: с отступом в два пробела`)
    } else {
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
  return Object.keys(opts).length === 0 ? null : opts
}
export function applyRuleConfig(findings, config) {
  if (config === null || (config.rules.size === 0 && config.overrides.length === 0 && (config.harnessRules?.size ?? 0) === 0)) return findings
  const out = []
  for (const f of findings) {
    let sev = config.rules.get(f.rule) ?? config.harnessRules?.get(f.rule)
    for (const o of config.overrides) {
      if (!o.paths.some((p) => pathMatches(f.rel, p))) continue
      const oSev = o.rules.get(f.rule)
      if (oSev !== undefined) sev = oSev
    }
    if (sev === undefined) out.push(f)
    else if (sev !== "off") out.push({ ...f, severity: sev })
  }
  return out
}
