import { join } from "node:path"
import { RULE_BY_ID } from "../rules.mjs"
import { HARNESS_RULE_MAP } from "./harness-rules.mjs"
import { readOptionalUtf8File } from "../ops/file-state/text-snapshot.mjs"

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
  "archAllowCycles",
  "archLayers",
  "archForbiddenCapabilities",
  "cloneMinLines",
  "harnessRules",
  "uiAllowTokens",
  "proseProtectTerms",
  "proseRhythm",
]

const normalizePattern = (p) => p.replace(/^\.\//, "").replace(/\/+$/, "")

export function pathMatches(rel, pattern) {
  if (typeof rel !== "string" || rel === "" || pattern === "") return false
  const p = normalizePattern(pattern)
  const r = normalizePattern(rel)
  if (!p.includes("*")) return r === p || r.startsWith(p + "/")
  const body = p
    .split(/(\*\*)/)
    .map((seg) => (seg === "**" ? ".*" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\*/g, "[^/]*")))
    .join("")
  return new RegExp("^" + body + "$").test(r)
}

export function loadConfig(root) {
  const path = join(root, ".stop-ai-slop.yaml")
  const input = readOptionalUtf8File(path, ".stop-ai-slop.yaml")
  return input === null ? null : parseConfigText(input.text, path)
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
    archAllowCycles: [],
    archLayers: [],
    archForbiddenCapabilities: [],
    cloneMinLines: null,
    harnessRules: new Map(),
    uiAllowTokens: [],
    proseProtectTerms: [],
    proseRhythm: false,
  }
  const unquote = (v) => {
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) return v.slice(1, -1)
    return v
  }
  const parseInlineList = (v) => {
    const trimmed = v.trim()
    if (trimmed === "" || trimmed === "[]") return []
    const body = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed
    return body
      .split(",")
      .map((s) => unquote(s.trim()))
      .filter((s) => s !== "")
  }
  let section = null
  let entry = null
  let entryIndent = 0
  let sub = null
  let layerEntry = null
  let layerIndent = 0
  let layerSub = null
  const lines = (text.startsWith("\ufeff") ? text.slice(1) : text).split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const t = raw.trim()
    if (t === "" || t.startsWith("#")) continue
    if ((section === "excludePaths" || section === "generatedPaths") && t.startsWith("-")) {
      const item = unquote(t.slice(1).trim())
      if (item !== "") config[section].push(normalizePattern(item))
      continue
    }
    if ((section === "archAllowCycles" || section === "uiAllowTokens" || section === "proseProtectTerms") && t.startsWith("-")) {
      const item = unquote(t.slice(1).trim())
      if (item !== "") config[section].push(item)
      continue
    }
    if ((section === "archLayers" || section === "archForbiddenCapabilities") && (t.startsWith("-") || /^\s/.test(raw))) {
      const isCap = section === "archForbiddenCapabilities"
      const listKey = isCap ? "forbid" : "allow"
      const indent = raw.length - raw.trimStart().length
      let body = t
      if (body.startsWith("-")) {
        if (layerEntry === null || indent <= layerIndent) {
          layerEntry = isCap ? { name: "", match: [], forbid: [] } : { name: "", match: [], allow: [] }
          layerIndent = indent
          layerSub = null
          config[section].push(layerEntry)
          body = body.slice(1).trim()
        } else {
          const item = unquote(body.slice(1).trim())
          if (item !== "" && (layerSub === "match" || layerSub === listKey)) layerEntry[layerSub].push(item)
          continue
        }
      }
      if (layerEntry !== null && (body !== t || indent > layerIndent)) {
        const m = /^([^:]+):\s*(.*)$/.exec(body)
        if (m !== null) {
          const key = m[1].trim()
          const value = unquote(m[2].trim())
          if (key === "name") {
            layerEntry.name = value
            layerSub = null
          } else if (key === "match" || key === listKey) {
            layerSub = key
            if (value !== "") layerEntry[key].push(...parseInlineList(m[2]))
          }
        }
      }
      continue
    }
    if ((section === "rules" || section === "harnessRules") && /^\s/.test(raw)) {
      const m = /^([^:]+):\s*(.*)$/.exec(t)
      if (m !== null) {
        const id = m[1].trim()
        const sev = unquote(m[2].trim())
        if (sev !== "off" && sev !== "warning" && sev !== "error") {
          throw new Error(`slop-gate: ${path}:${i + 1}: недопустимое severity "${sev}" (ожидается off, warning или error)`)
        }
        const isHarness = section === "harnessRules"
        const known = isHarness ? HARNESS_RULE_MAP.has(id) : RULE_BY_ID.has(id)
        if (!known) {
          const kind = isHarness ? "harness-правило" : "правило"
          throw new Error(`slop-gate: ${path}:${i + 1}: неизвестное ${kind} "${id}"`)
        }
        ;(isHarness ? config.harnessRules : config.rules).set(id, sev)
      }
      continue
    }
    if (section === "overrides" && (t.startsWith("-") || /^\s/.test(raw))) {
      const indent = raw.length - raw.trimStart().length
      let body = t
      if (body.startsWith("-")) {
        if (entry === null || indent <= entryIndent) {
          entry = { paths: [], rules: new Map() }
          entryIndent = indent
          sub = null
          config.overrides.push(entry)
          body = body.slice(1).trim()
        } else {
          if (sub === "paths") {
            const item = unquote(body.slice(1).trim())
            if (item !== "") entry.paths.push(normalizePattern(item))
          }
          continue
        }
      }
      if (entry !== null && (body !== t || indent > entryIndent)) {
        const m = /^([^:]+):\s*(.*)$/.exec(body)
        if (m !== null) {
          const key = m[1].trim()
          const value = unquote(m[2].trim())
          if (key === "paths") {
            sub = "paths"
            if (value !== "") entry.paths.push(normalizePattern(value))
          } else if (key === "rules") {
            sub = "rules"
          } else {
            if (value !== "off" && value !== "warning" && value !== "error") {
              throw new Error(`slop-gate: ${path}:${i + 1}: недопустимое severity "${value}" (ожидается off, warning или error)`)
            }
            if (!RULE_BY_ID.has(key)) {
              throw new Error(`slop-gate: ${path}:${i + 1}: неизвестное правило "${key}"`)
            }
            entry.rules.set(key, value)
          }
        }
      }
      continue
    }
    const top = /^(\S[^:]*):\s*(.*)$/.exec(raw)
    if (top === null) {
      section = null
      continue
    }
    const key = top[1].trim()
    const value = unquote(top[2].trim())
    if (key === "maxCommentLength") {
      const n = Number(value)
      if (!Number.isInteger(n) || n <= 0) {
        throw new Error(`slop-gate: ${path}:${i + 1}: maxCommentLength должен быть положительным целым`)
      }
      config.maxCommentLength = n
      section = null
    } else if (key === "excludePaths") {
      section = "excludePaths"
      if (value !== "") config.excludePaths.push(normalizePattern(value))
    } else if (key === "generatedPaths") {
      section = "generatedPaths"
      if (value !== "") config.generatedPaths.push(normalizePattern(value))
    } else if (key === "scanGenerated") {
      if (value !== "true" && value !== "false") {
        throw new Error(`slop-gate: ${path}:${i + 1}: scanGenerated должен быть true или false`)
      }
      config.scanGenerated = value === "true"
      section = null
    } else if (key === "ticketPattern") {
      if (value === "") {
        throw new Error(`slop-gate: ${path}:${i + 1}: ticketPattern должен быть непустым регулярным выражением`)
      }
      try {
        config.ticketPattern = new RegExp(value).source
      } catch (error) {
        throw new Error(`slop-gate: ${path}:${i + 1}: ticketPattern не компилируется как RegExp: ${String(error.message ?? error)}`)
      }
      section = null
    } else if (key === "archMaxFileLines") {
      const n = Number(value)
      if (!Number.isInteger(n) || n <= 0) {
        throw new Error(`slop-gate: ${path}:${i + 1}: archMaxFileLines должен быть положительным целым`)
      }
      config.archMaxFileLines = n
      section = null
    } else if (key === "archMaxDirEntries") {
      const n = Number(value)
      if (!Number.isInteger(n) || n <= 0) {
        throw new Error(`slop-gate: ${path}:${i + 1}: archMaxDirEntries должен быть положительным целым`)
      }
      config.archMaxDirEntries = n
      section = null
    } else if (key === "cloneMinLines") {
      const n = Number(value)
      if (!Number.isInteger(n) || n < 4) {
        throw new Error(`slop-gate: ${path}:${i + 1}: cloneMinLines должен быть целым >= 4`)
      }
      config.cloneMinLines = n
      section = null
    } else if (key === "archAllowCycles") {
      section = "archAllowCycles"
      if (value !== "") config.archAllowCycles.push(value)
    } else if (key === "uiAllowTokens") {
      section = "uiAllowTokens"
      if (value !== "") config.uiAllowTokens.push(value)
    } else if (key === "proseProtectTerms") {
      section = "proseProtectTerms"
      if (value !== "") config.proseProtectTerms.push(value)
    } else if (key === "proseRhythm") {
      if (value !== "true" && value !== "false") {
        throw new Error(`slop-gate: ${path}:${i + 1}: proseRhythm должен быть true или false`)
      }
      config.proseRhythm = value === "true"
      section = null
    } else if (key === "archLayers" || key === "archForbiddenCapabilities") {
      section = key
      layerEntry = null
      layerSub = null
    } else if (key === "harnessRules") {
      section = "harnessRules"
    } else if (key === "rules") {
      section = "rules"
    } else if (key === "overrides") {
      section = "overrides"
      entry = null
      sub = null
    } else if (RULE_BY_ID.has(key)) {
      throw new Error(`slop-gate: ${path}:${i + 1}: "${key}" — id правила; override severity пишется внутри секции rules: с отступом в два пробела`)
    } else {
      section = null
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
