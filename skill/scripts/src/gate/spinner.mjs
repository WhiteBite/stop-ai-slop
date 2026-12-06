import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { currentLang } from "../runtime/i18n.mjs"
import { readAuxText, writeAuxText } from "../ops/file-state/aux-text.mjs"
import { parseHookObject } from "./json.mjs"

const DEFAULT_TTL_MS = 10 * 60 * 1000
const DEFAULT_THRESHOLD = 3
const MAX_ENTRIES = 200

function defaultStatePath(root) {
  if (process.env.STOP_AI_SLOP_STATE) return process.env.STOP_AI_SLOP_STATE
  const hash = createHash("sha256").update(resolve(root || process.cwd())).digest("hex").slice(0, 12)
  return join(tmpdir(), `stop-ai-slop-breaker-${hash}.json`)
}

function readState(statePath, now, ttlMs) {
  const input = readAuxText(statePath, "breaker state")
  const raw = input ? parseHookObject(input.text) : {}
  const entries = Object.entries(raw)
  if (entries.length > MAX_ENTRIES) throw new Error("breaker state exceeds entry limit")
  const state = Object.create(null)
  for (const [key, value] of entries) {
    if (key.length > 8192 || value === null || typeof value !== "object" || Array.isArray(value) ||
        !Number.isSafeInteger(value.ts) || !Number.isSafeInteger(value.count) || value.count < 1 || value.count > 1000000000 ||
        typeof value.file !== "string" || value.file.length > 4096) throw new Error("invalid breaker state")
    if (now - value.ts <= ttlMs) state[key] = { ts: value.ts, count: value.count, file: value.file }
  }
  return { input, state }
}

function writeState(statePath, input, state) {
  const entries = Object.entries(state)
  if (entries.length > MAX_ENTRIES) {
    entries.sort((a, b) => b[1].ts - a[1].ts)
    state = Object.fromEntries(entries.slice(0, MAX_ENTRIES))
  }
  writeAuxText(statePath, input, JSON.stringify(state), "breaker state")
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
  try {
    const { input, state } = readState(statePath, now, ttlMs)
    const prev = state[key]
    const count = (prev ? prev.count : 0) + 1
    if (count > 1000000000) throw new Error("breaker count exceeds limit")
    state[key] = { count, ts: now, file: normFile }
    writeState(statePath, input, state)
    const tripped = count >= threshold
    return { count, tripped, banner: tripped ? formatLoopBanner(filePath, normRules, count) : "" }
  } catch {
    // Advisory state failure must neither authorize a blocked edit nor clobber a foreign file.
    return { count: 1, tripped: false, banner: "" }
  }
}

export function recordPass(filePath, opts = {}) {
  if (process.env.STOP_AI_SLOP_NO_BREAKER === "1" || opts.disabled) return
  const now = opts.now ?? Date.now()
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS
  const statePath = opts.statePath ?? defaultStatePath(opts.root)
  const normFile = resolve(filePath || "")
  try {
    const { input, state } = readState(statePath, now, ttlMs)
    let changed = false
    for (const [k, v] of Object.entries(state)) {
      if (v.file === normFile || k.startsWith(normFile + "::")) {
        delete state[k]
        changed = true
      }
    }
    if (changed) writeState(statePath, input, state)
  } catch {
    // Loop state is advisory; leave unsafe or changed targets untouched.
  }
}
