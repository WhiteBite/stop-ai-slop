import { execFileSync } from "node:child_process"
import { PROFILES, profileFor } from "../profiles.mjs"
import { fileSuppressions } from "../detect.mjs"
import { GIT_OPTIONS, isProcessLimitError } from "../runtime/git.mjs"
import { makeLineClassifier } from "../runtime/classify.mjs"
import { compileGlob } from "../runtime/paths.mjs"

const CAPABILITY_RULE_ID = "arch/forbidden-capability"

const CAPABILITY_MATCHERS = {
  "process.env": /\b(?:process\.env|Deno\.env|os\.environ|os\.getenv)\b/,
  fs: /(?:["'](?:node:)?fs(?:\/promises)?["']|\b(?:readFileSync|writeFileSync|rmSync|mkdirSync|fs\.)\b|\bopen\s*\([^)]*["'][wa])/,
  fetch: /(?:\bfetch\s*\(|["'](?:axios|got|node-fetch|undici|requests|httpx)["'])/,
  sql: /(?:["'](?:pg|mysql2?|sqlite3|better-sqlite3|@prisma\/client|drizzle-orm|psycopg2?|sqlalchemy)["']|\b(?:SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b)/i,
  child_process: /(?:["'](?:node:)?child_process["']|\b(?:execSync|spawnSync|execFileSync|subprocess\.(?:run|Popen|call))\s*\()/,
  eval: /(?:\beval\s*\(|\bnew\s+Function\s*\()/,
}

function matcherForCapability(cap) {
  const key = String(cap).trim()
  if (Object.prototype.hasOwnProperty.call(CAPABILITY_MATCHERS, key)) return CAPABILITY_MATCHERS[key]
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`\\b${esc}\\b`)
}

export function checkForbiddenCapabilities(records, rawRules, changedFiles = null) {
  if (!Array.isArray(rawRules) || rawRules.length === 0) return []
  const rules = rawRules
    .filter((r) => r && (typeof r.match === "string" || Array.isArray(r.match)) && Array.isArray(r.forbid) && r.forbid.length > 0)
    .map((r) => ({
      name: r.name ?? (Array.isArray(r.match) ? r.match[0] : r.match),
      res: (Array.isArray(r.match) ? r.match : [r.match]).map(compileGlob),
      forbid: r.forbid.map((cap) => ({ cap: String(cap), re: matcherForCapability(cap) })),
    }))
  if (rules.length === 0) return []

  const findings = []
  for (const rec of records) {
    if (changedFiles !== null && !changedFiles.has(rec.rel)) continue
    const matchingRules = rules.filter((r) => r.res.some((re) => re.test(rec.rel)))
    if (matchingRules.length === 0) continue
    const profile = profileFor(rec.rel)
    const classify = profile ? makeLineClassifier(profile) : () => "code"
    const lines = rec.text.replaceAll("\r\n", "\n").split("\n")
    const suppress = fileSuppressions(lines, profile ?? PROFILES.legacy)
    const suppressed = (lineNo) => {
      if (suppress.fileScoped !== null && suppress.fileScoped.has(CAPABILITY_RULE_ID)) return true
      const ids = suppress.perLine.get(lineNo)
      return ids !== undefined && ids !== null && ids.has(CAPABILITY_RULE_ID)
    }
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i] ?? ""
      if (classify(raw) !== "code") continue
      if (suppressed(i + 1)) continue
      for (const rule of matchingRules) {
        for (const item of rule.forbid) {
          if (item.re.test(raw)) {
            findings.push({
              rel: rec.rel,
              rule: "arch/forbidden-capability",
              severity: "error",
              lineNo: i + 1,
              lines: [raw.trim()],
              reason: `forbidden capability "${item.cap}" in restricted zone "${rule.name}"`,
            })
            break
          }
        }
      }
    }
  }
  return findings
}

export function collectGitChurn(root, maxCommits = 200) {
  const counts = new Map()
  try {
    const out = execFileSync("git", ["log", `-n`, String(maxCommits), "--name-only", "--format="], {
      ...GIT_OPTIONS,
      cwd: root,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    })
    for (const line of out.split(/\r?\n/)) {
      const rel = line.trim().replaceAll("\\", "/")
      if (rel === "") continue
      counts.set(rel, (counts.get(rel) ?? 0) + 1)
    }
  } catch (error) {
    if (isProcessLimitError(error)) throw new Error(`git churn failed: ${error.message}`)
    return counts
  }
  return counts
}

export function measureNestingDepth(text, profile) {
  const classify = profile ? makeLineClassifier(profile) : () => "code"
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  let braceDepth = 0
  let maxDepth = 0
  for (const raw of lines) {
    if (classify(raw) !== "code") continue
    const trimmed = raw.trim()
    if (trimmed === "") continue
    const indentLevel = Math.floor((raw.length - raw.trimStart().length) / 2)
    for (const ch of trimmed) {
      if (ch === "{") braceDepth++
      else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1)
      if (braceDepth > maxDepth) maxDepth = braceDepth
    }
    const effective = Math.max(braceDepth, Math.floor(indentLevel / 2))
    if (effective > maxDepth) maxDepth = effective
  }
  return maxDepth
}

export function checkHotspotRot(records, root, opts = {}) {
  const minChurn = opts.minChurn ?? 8
  const minSloc = opts.minSloc ?? 300
  const minDepth = opts.minDepth ?? 6
  const churnMap = opts.churnMap instanceof Map ? opts.churnMap : collectGitChurn(root)
  const cloneDensityPct = typeof opts.cloneDensityPct === "number" ? opts.cloneDensityPct : null
  const countSlocFn = opts.countSloc
  const findings = []

  for (const rec of records) {
    const churn = churnMap.get(rec.rel) ?? 0
    if (churn < minChurn) continue
    const profile = profileFor(rec.rel)
    if (profile === null) continue
    const sloc = countSlocFn ? countSlocFn(rec.text.split(/\r?\n/), profile) : rec.text.split(/\r?\n/).length
    const maxDepth = measureNestingDepth(rec.text, profile)
    if (sloc >= minSloc || maxDepth >= minDepth) {
      const densityNote = cloneDensityPct !== null ? `, repo clone-density=${cloneDensityPct.toFixed(1)}%` : ""
      findings.push({
        rel: rec.rel,
        rule: "arch/hotspot-rot",
        severity: "warning",
        lineNo: 1,
        lines: [`${rec.rel} (churn=${churn}, sloc=${sloc}, depth=${maxDepth})`],
        reason: `high-churn hotspot: ${churn} commits, ${sloc} SLOC, max nesting ${maxDepth}${densityNote}`,
      })
    }
  }
  return findings
}
