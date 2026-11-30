import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { currentLang } from "../runtime/i18n.mjs"

const DEFAULT_TTL_MS = 10 * 60 * 1000
const DEFAULT_THRESHOLD = 3
const MAX_ENTRIES = 200

function defaultStatePath(root) {
  if (process.env.STOP_AI_SLOP_STATE) return process.env.STOP_AI_SLOP_STATE
  const hash = createHash("sha256").update(resolve(root || process.cwd())).digest("hex").slice(0, 12)
  return join(tmpdir(), `stop-ai-slop-breaker-${hash}.json`)
}

function readState(statePath, now, ttlMs) {
  try {
    const raw = JSON.parse(readFileSync(statePath, "utf8"))
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {}
    const pruned = {}
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v.ts === "number" && typeof v.count === "number" && now - v.ts <= ttlMs) {
        pruned[k] = v
      }
    }
    return pruned
  } catch {
    return {}
  }
}

function writeState(statePath, state) {
  try {
    const entries = Object.entries(state)
    if (entries.length > MAX_ENTRIES) {
      entries.sort((a, b) => b[1].ts - a[1].ts)
      state = Object.fromEntries(entries.slice(0, MAX_ENTRIES))
    }
    mkdirSync(dirname(statePath), { recursive: true })
    writeFileSync(statePath, JSON.stringify(state))
  } catch (err) {
    return err instanceof Error ? null : null
  }
}

export function formatLoopBanner(filePath, ruleIds, count) {
  const rules = ruleIds.join(", ")
  if (currentLang() === "en") {
    return [
      `LOOP DETECTED (${count} consecutive blocks on ${filePath} for [${rules}]):`,
      "  STOP making cosmetic rewrites to bypass the gate.",
      "  FIX: Delete the offending comment/construct cleanly or redesign the code so no workaround is needed.",
      "  IF BLOCKED: Pause immediately and ask the user for clarification instead of retrying.",
    ].join("\n")
  }
  return [
    `ОБНАРУЖЕН ЦИКЛ (${count} блокировок подряд для ${filePath}, правила [${rules}]):`,
    "  ОСТАНОВИТЕСЬ: прекратите косметические правки ради обхода гейта.",
    "  FIX: Удалите проблемный комментарий/конструкцию целиком или перепроектируйте код.",
    "  IF BLOCKED: Остановитесь и запросите уточнение у пользователя вместо повторных попыток.",
  ].join("\n")
}

export function recordBlock(filePath, ruleIds, opts = {}) {
  if (process.env.STOP_AI_SLOP_NO_BREAKER === "1" || opts.disabled) {
    return { count: 1, tripped: false, banner: "" }
  }
  const now = opts.now ?? Date.now()
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD
  const statePath = opts.statePath ?? defaultStatePath(opts.root)
  const normFile = resolve(filePath || "")
  const normRules = [...new Set(ruleIds)].sort()
  const key = `${normFile}::${normRules.join(",")}`
  const state = readState(statePath, now, ttlMs)
  const prev = state[key]
  const count = (prev ? prev.count : 0) + 1
  state[key] = { count, ts: now, file: normFile }
  writeState(statePath, state)
  const tripped = count >= threshold
  return { count, tripped, banner: tripped ? formatLoopBanner(filePath, normRules, count) : "" }
}

export function recordPass(filePath, opts = {}) {
  if (process.env.STOP_AI_SLOP_NO_BREAKER === "1" || opts.disabled) return
  const now = opts.now ?? Date.now()
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS
  const statePath = opts.statePath ?? defaultStatePath(opts.root)
  const normFile = resolve(filePath || "")
  const state = readState(statePath, now, ttlMs)
  let changed = false
  for (const [k, v] of Object.entries(state)) {
    if (v.file === normFile || k.startsWith(normFile + "::")) {
      delete state[k]
      changed = true
    }
  }
  if (changed) writeState(statePath, state)
}
