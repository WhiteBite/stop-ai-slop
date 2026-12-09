import { MESSAGES, RULE_TEXT_EN } from "../../messages.mjs"
import { RULE_BY_ID } from "../rules.mjs"

export let LANG = "en"
export function resolveLang(argv, env = process.env) {
  const flagIdx = argv.indexOf("--lang")
  if (flagIdx !== -1) {
    const value = argv[flagIdx + 1]
    if (value !== "ru" && value !== "en") return { lang: null, error: true }
    return { lang: value, error: false }
  }
  const explicit = env.STOP_AI_SLOP_LANG
  if (explicit === "ru" || explicit === "en") return { lang: explicit, error: false }
  if (explicit !== undefined && explicit !== "") return { lang: "en", error: false }
  const locale = typeof env.LC_ALL === "string" && env.LC_ALL !== "" ? env.LC_ALL : env.LANG
  if (typeof locale === "string" && locale !== "") {
    const norm = locale.toLowerCase()
    if (norm === "c" || norm === "posix" || norm.startsWith("c.")) return { lang: "en", error: false }
    return { lang: norm.startsWith("ru") ? "ru" : "en", error: false }
  }
  return { lang: "en", error: false }
}
export function setLang(lang) {
  LANG = lang
}
export function currentLang() {
  return LANG
}
export const T = (key, ...args) => {
  const entry = MESSAGES[LANG]?.[key] ?? MESSAGES.ru[key]
  return typeof entry === "function" ? entry(...args) : entry
}
export const rt = (ruleId, field) => (LANG === "en" ? RULE_TEXT_EN[ruleId]?.[field] : undefined) ?? RULE_BY_ID.get(ruleId)?.[field]

// Machine-readable infrastructure failure classes; docs/ERROR_CODES.md is the human-facing index.
export const ERROR_CODES = {
  gitMissing: "SLOP-E-GIT-MISSING",
  gitTimeout: "SLOP-E-GIT-TIMEOUT",
  configInvalid: "SLOP-E-CONFIG-INVALID",
  configKeyUnknown: "SLOP-E-CONFIG-KEY-UNKNOWN",
  scanScopeExceeded: "SLOP-E-SCAN-SCOPE-EXCEEDED",
  baselineInvalid: "SLOP-E-BASELINE-INVALID",
  baselineUnreadable: "SLOP-E-BASELINE-UNREADABLE",
  receiptInvalid: "SLOP-E-RECEIPT-INVALID",
  hookPayloadMalformed: "SLOP-E-HOOK-PAYLOAD-MALFORMED",
  inputFileUnreadable: "SLOP-E-INPUT-FILE-UNREADABLE",
  outputUnwritable: "SLOP-E-OUTPUT-UNWRITABLE",
}

const REMEDIATION_KEYS = {
  [ERROR_CODES.gitMissing]: "remGitMissing",
  [ERROR_CODES.gitTimeout]: "remGitTimeout",
  [ERROR_CODES.configInvalid]: "remConfigInvalid",
  [ERROR_CODES.configKeyUnknown]: "remConfigKeyUnknown",
  [ERROR_CODES.scanScopeExceeded]: "remScanScopeExceeded",
  [ERROR_CODES.baselineInvalid]: "remBaselineInvalid",
  [ERROR_CODES.baselineUnreadable]: "remBaselineUnreadable",
  [ERROR_CODES.receiptInvalid]: "remReceiptInvalid",
  [ERROR_CODES.hookPayloadMalformed]: "remHookPayloadMalformed",
  [ERROR_CODES.inputFileUnreadable]: "remInputFileUnreadable",
  [ERROR_CODES.outputUnwritable]: "remOutputUnwritable",
}

const KNOWN_CODES = new Set(Object.values(ERROR_CODES))

export function isKnownErrorCode(code) {
  return KNOWN_CODES.has(code)
}

export function remediationFor(code) {
  const key = REMEDIATION_KEYS[code]
  return key === undefined ? null : T(key)
}

export function infraError(code, message) {
  const error = new Error(message)
  error.slopCode = code
  return error
}

export function errorCodeOf(error) {
  return typeof error?.slopCode === "string" && KNOWN_CODES.has(error.slopCode) ? error.slopCode : null
}

export function isMachineFormat(format) {
  return format === "json" || format === "sarif" || format === "agent"
}

// Infra errors abort before findings output, so stdout carries either findings or exactly one error object.
export function emitInfraError(error, format = "text", humanMessage = null) {
  const detail = error instanceof Error ? error.message : String(error)
  const code = errorCodeOf(error)
  if (code === null) {
    console.error(humanMessage ?? detail)
    return
  }
  const remediation = remediationFor(code)
  console.error(`${humanMessage ?? detail} [${code}]`)
  if (remediation !== null) console.error(`slop-gate: ${T("remediationPrefix")} ${remediation}`)
  if (isMachineFormat(format)) {
    console.log(JSON.stringify({ error: { code, message: detail, remediation } }))
  }
}

// ENOENT means git absent; timeout or signal means the spawn budget was hit; other errors stay untagged.
export function classifyGitSpawnError(error) {
  if (error?.code === "ENOENT") return ERROR_CODES.gitMissing
  if (error?.code === "ETIMEDOUT" || error?.code === "ENOBUFS" || error?.signal != null) return ERROR_CODES.gitTimeout
  return null
}
