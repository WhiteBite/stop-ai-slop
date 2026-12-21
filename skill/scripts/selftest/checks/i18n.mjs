import { RULES } from "../../src/rules.mjs"
import { RULE_TEXT_EN } from "../../messages.mjs"
import { explainText } from "../../src/runtime/report.mjs"
import { HARNESS_RULES, HARNESS_RULE_EN } from "../../src/runtime/harness-rules.mjs"
import { currentLang, setLang } from "../../src/runtime/i18n.mjs"

const FIELDS = ["message", "why", "instead", "write", "ignoreWhen"]
// Structural keys are metadata, not prose: every other own non-empty string field is user-facing and needs translation.
const STRUCTURAL_KEYS = new Set(["id", "layer", "severity", "diffOnly", "experimental", "transform", "tier"])

export function harnessEnParityGaps(rules = HARNESS_RULES, enMap = HARNESS_RULE_EN) {
  const gaps = []
  for (const rule of rules) {
    const en = enMap[rule.id]
    if (en === undefined) {
      gaps.push(`${rule.id}: no EN entry`)
      continue
    }
    for (const field of Object.keys(rule)) {
      if (STRUCTURAL_KEYS.has(field) || typeof rule[field] !== "string" || rule[field] === "") continue
      if (typeof en[field] !== "string" || en[field] === "") gaps.push(`${rule.id}.${field}`)
    }
  }
  return gaps
}

export default async function ({ check, runCli, dir }) {
  const missing = []
  for (const rule of RULES) {
    const en = RULE_TEXT_EN[rule.id]
    if (en === undefined) {
      missing.push(`${rule.id}: no EN entry`)
      continue
    }
    for (const field of FIELDS) {
      if (typeof en[field] !== "string" || en[field] === "") missing.push(`${rule.id}.${field}`)
    }
  }
  check("i18n-parity: каждый id из RULES имеет EN-запись с пятью непустыми полями", missing.length === 0, missing)
  const harnessGaps = harnessEnParityGaps()
  check(
    "i18n-parity: каждое harness-правило (integrity/ui/verify/prose/context/meta/arch/test/vend/infra/core) имеет полную EN-запись",
    harnessGaps.length === 0,
    harnessGaps,
  )
  const fixtureRule = { id: "integrity/test-skip", layer: "integrity", message: "x", why: "y" }
  const fixtureGaps = harnessEnParityGaps([fixtureRule], {})
  check(
    "i18n-parity: детектор parity-пробелов срабатывает на правиле без EN-записи",
    fixtureGaps.length > 0 && fixtureGaps[0].includes("integrity/test-skip"),
    fixtureGaps,
  )
  const langBefore = currentLang()
  try {
    for (const rule of RULES) {
      setLang("en")
      const enText = explainText(rule.id)
      check(
        `i18n-parity: explain ${rule.id} на EN без RU-фолбэка`,
        enText !== null && !enText.includes(rule.why),
        String(enText).slice(0, 200),
      )
      setLang("ru")
      const ruText = explainText(rule.id)
      check(
        `i18n-parity: explain ${rule.id} печатает RU why`,
        ruText !== null && ruText.includes(rule.why),
        String(ruText).slice(0, 200),
      )
    }
  } finally {
    setLang(langBefore)
  }
  const smokeRule = RULES.find((r) => r.id === "vend/generic-todo")
  const smokeEn = runCli(["--lang", "en", "--explain", smokeRule.id], dir)
  check(
    "i18n-parity: CLI --lang en --explain end-to-end без RU-фолбэка [exit 0]",
    smokeEn.status === 0 && !smokeEn.out.includes(smokeRule.why),
    `exit ${smokeEn.status}: ${smokeEn.out.slice(0, 200)}`,
  )
  const smokeRu = runCli(["--explain", smokeRule.id], dir)
  check(
    "i18n-parity: CLI --explain end-to-end печатает RU why [exit 0]",
    smokeRu.status === 0 && smokeRu.out.includes(smokeRule.why),
    `exit ${smokeRu.status}: ${smokeRu.out.slice(0, 200)}`,
  )
}
