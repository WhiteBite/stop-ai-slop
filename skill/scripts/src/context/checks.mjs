import { existsSync, lstatSync, opendirSync } from "node:fs"
import { join } from "node:path"
import { isExcludedPath, MAX_SELECTED_FILES, MAX_WALK_ENTRIES, toRel } from "../runtime/paths.mjs"
import { readScannable } from "../runtime/diskio.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { countScanBytes } from "../runtime/git.mjs"
import { isAllowedLine, parseAllowTokens } from "../layers/shared/allow.mjs"
import { createMarkdownBodyState, markdownBodyStep } from "../layers/shared/markdown-body.mjs"

export const CONTEXT_TOKEN_WARN_DEFAULT = 2000
export const CONTEXT_TOKEN_ERROR_DEFAULT = 5000

const ROOT_CONTEXT_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  ".cursorrules",
  ".windsurfrules",
  ".github/copilot-instructions.md",
  "SKILL.md",
  "skill/SKILL.md",
]

// On-demand files (skills, path-scoped rules) load only when invoked, so the always-on token budget does not apply.
const ALWAYS_ON_CONTEXT = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  ".cursorrules",
  ".windsurfrules",
  ".github/copilot-instructions.md",
])

const RULE_DIRS = [
  { dir: ".claude/rules", exts: [".md"], alwaysOn: false },
  { dir: ".cursor/rules", exts: [".md", ".mdc"], alwaysOn: true },
  { dir: ".github/instructions", exts: [".md"], alwaysOn: true },
]

function optionalInfo(path) {
  try {
    return lstatSync(path)
  } catch (error) {
    if (error?.code === "ENOENT") return null
    throw error
  }
}

export function collectContextFiles(root) {
  const out = []
  const add = (abs, rel, alwaysOn) => {
    out.push({ abs, rel, alwaysOn })
    if (out.length > MAX_SELECTED_FILES) throw new Error("context file selection exceeds 10000 files")
  }
  for (const rel of ROOT_CONTEXT_FILES) {
    const abs = join(root, rel)
    const info = optionalInfo(abs)
    if (info !== null && info.isFile()) add(abs, rel, ALWAYS_ON_CONTEXT.has(rel))
  }
  for (const { dir, exts, alwaysOn } of RULE_DIRS) {
    const base = join(root, dir)
    const info = optionalInfo(base)
    if (info === null || !info.isDirectory()) continue
    const handle = opendirSync(base)
    try {
      let entry
      let count = 0
      while ((entry = handle.readSync()) !== null) {
        if (++count > MAX_WALK_ENTRIES) throw new Error("context rules directory exceeds 100000 entries")
        if (!entry.isFile()) continue
        const name = entry.name
        if (!exts.some((ext) => name.toLowerCase().endsWith(ext))) continue
        add(join(base, name), `${dir}/${name}`, alwaysOn)
      }
    } finally {
      handle.closeSync()
    }
  }
  return out
}

const ALLOW_CONTEXT_RE = /(?:slop-allow\s*:\s*([^->*\n]+)|stop-ai-slop-ignore-(?:line|next-line|file)(?:\s+([a-z0-9_/, -]+))?)/i

function maskContextLine(line) {
  return line
    .replace(/`[^`]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/«[^»]{1,120}»/g, " ")
    .replace(/"[^"\n]{1,120}"/g, " ")
}

// Commands and tool names are usually backticked in context files, so verification/dead-rule checks keep code spans.
function maskContextLineLight(line) {
  return line.replace(/https?:\/\/\S+/g, " ").replace(/<!--[\s\S]*?-->/g, " ")
}

const VAGUE_RE =
  /(?<![\p{L}\p{N}])(?:use\s+(?:good|your\s+best|common)\s+judg(?:e)?ment|exercise\s+(?:good\s+)?judg(?:e)?ment|follow\s+best\s+practices?|adhere\s+to\s+best\s+practices?|write\s+clean\s+code|produce\s+clean\s+code|be\s+careful|as\s+appropriate|when\s+needed|as\s+needed|where\s+appropriate|use\s+discretion|exercise\s+caution|use\s+common\s+sense|at\s+your\s+discretion|as\s+you\s+see\s+fit|handle\s+(?:it\s+)?appropriately|do\s+the\s+right\s+thing|use\s+your\s+judg(?:e)?ment)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:по\s+своему\s+усмотрению|на\s+сво[ёе]\s+усмотрению|по\s+необходимости|при\s+необходимости|по\s+мере\s+необходимости|соблюда(?:йте|ть)\s+осторожность|будьте\s+осторожны|быть\s+осторожн\w*|используй(?:те)?\s+здравый\s+смысл|здравый\s+смысл|лучшим\s+практикам|следуй(?:те)?\s+лучшим\s+практикам|пиши(?:те)?\s+чистый\s+код|чистый\s+код|по\s+мере\s+сил|по\s+возможности|как\s+посчита\w*\s+нужным|как\s+сочт[её]\w*\s+нужным|с\s+уч[её]том\s+обстановки)(?![\p{L}\p{N}])/giu

const VAGUE_MIN_HITS = 4
const VAGUE_MIN_DENSITY = 1.0

const EMPHASIS_KEYWORD_RE = /\b(?:IMPORTANT|MUST|NEVER|ALWAYS|CRITICAL|REQUIRED|MANDATORY|ESSENTIAL|VITAL|URGENT)\b/g
const EMPHASIS_BOLD_RE = /\*\*[^*\n]{0,120}?\b(?:important|must|never|always|critical|required|mandatory|essential|vital)\b[^*\n]{0,120}?\*\*/gi
const EMPHASIS_MIN_WORDS = 300
const EMPHASIS_MIN_HITS = 3
const EMPHASIS_MAX_DENSITY = 1.4

// Subject pronouns before a directive verb mark narrative prose, not an instruction.
const NARRATIVE_GUARD_RE = /\b(?:we|they|it|this|there|you|i|he|she|users?|developers?|the\s+code|code|our|their)\s+(?:also\s+|often\s+|typically\s+|usually\s+|generally\s+|simply\s+|just\s+|always\s+|never\s+)*$/i

function hasNarrativeSubject(before) {
  return NARRATIVE_GUARD_RE.test(before.slice(-60))
}

const TOPIC_DIRECTIVES = [
  {
    id: "indentation",
    label: "indentation style",
    alts: ["tabs", "spaces"],
    aff: {
      tabs: [
        /\b(?:use|using|prefer|preferred|with|indent(?:ation)?\s+(?:using|with)|format(?:ting)?\s+(?:using|with)|standardiz\w+\s+on)\s+(?:the\s+|a\s+)?tabs?\b/i,
        /\btabs?\s+(?:for\s+)?indent(?:ation|s|ed)?\b/i,
        /\bindent(?:ation|s)?\s*[:=]\s*tabs?\b/i,
      ],
      spaces: [
        /\b(?:use|using|prefer|preferred|with|indent(?:ation)?\s+(?:using|with)|format(?:ting)?\s+(?:using|with)|standardiz\w+\s+on)\s+(?:the\s+|a\s+)?spaces?\b/i,
        /\bspaces?\s+(?:for\s+)?indent(?:ation|s|ed)?\b/i,
        /\bindent(?:ation|s)?\s*[:=]\s*spaces?\b/i,
      ],
    },
    neg: {
      tabs: [
        /\b(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't|avoid|avoiding|forbidden|banned|disallowed|prohibited)\s+(?:use\s+|using\s+)?(?:the\s+)?tabs?\b/i,
        /\btabs?\s+(?:are\s+|is\s+)?(?:forbidden|banned|disallowed|prohibited|not\s+allowed)\b/i,
      ],
      spaces: [
        /\b(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't|avoid|avoiding|forbidden|banned|disallowed|prohibited)\s+(?:use\s+|using\s+)?(?:the\s+)?spaces?\b/i,
        /\bspaces?\s+(?:are\s+|is\s+)?(?:forbidden|banned|disallowed|prohibited|not\s+allowed)\b/i,
      ],
    },
  },
  {
    id: "quotes",
    label: "quote style",
    alts: ["single", "double"],
    aff: {
      single: [
        /\b(?:use|using|prefer|preferred|with|always\s+use|standardiz\w+\s+on)\s+(?:the\s+|a\s+)?single\s+quotes?\b/i,
        /\bquotes?\s*[:=]\s*['"`]?single['"`]?\b/i,
        /\bsingle\s+quotes?\s+(?:style|only|everywhere)\b/i,
      ],
      double: [
        /\b(?:use|using|prefer|preferred|with|always\s+use|standardiz\w+\s+on)\s+(?:the\s+|a\s+)?double\s+quotes?\b/i,
        /\bquotes?\s*[:=]\s*['"`]?double['"`]?\b/i,
        /\bdouble\s+quotes?\s+(?:style|only|everywhere)\b/i,
      ],
    },
    neg: {
      single: [
        /\b(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't|avoid|avoiding|forbidden|banned|disallowed|prohibited)\s+(?:use\s+|using\s+)?(?:the\s+)?single\s+quotes?\b/i,
      ],
      double: [
        /\b(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't|avoid|avoiding|forbidden|banned|disallowed|prohibited)\s+(?:use\s+|using\s+)?(?:the\s+)?double\s+quotes?\b/i,
      ],
    },
  },
  {
    id: "semicolons",
    label: "semicolon style",
    alts: ["semicolons", "omit"],
    aff: {
      semicolons: [
        /\b(?:use|using|prefer|preferred|with|always|require[sd]?|keep|include)\s+semicolons?\b/i,
        /\bsemicolons?\s*[:=]\s*(?:required|always|yes|true|on|mandatory)\b/i,
      ],
      omit: [
        /\b(?:omit|omitting|avoid|avoiding|drop|dropping|exclude|excluding|without|no|do\s+not|don't|must\s+not|should\s+not)\s+semicolons?\b/i,
        /\bsemicolons?\s*[:=]\s*(?:omit(?:ted)?|forbidden|false|no|never|off|disabled)\b/i,
      ],
    },
    neg: {
      semicolons: [
        /\b(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't)\s+(?:use\s+|using\s+)?semicolons?\b/i,
        /\bsemicolons?\s*[:=]\s*(?:forbidden|never|prohibited)\b/i,
      ],
      omit: [
        /\b(?:never|do\s+not|don't|must\s+not|should\s+not)\s+omit\s+semicolons?\b/i,
      ],
    },
  },
]

const PM_ALTS = ["pnpm", "npm", "yarn", "bun"]
const TESTFW_ALTS = ["jest", "vitest", "pytest", "mocha", "node:test"]

function altDirectiveRes(alts, extraAffixes) {
  const aff = {}
  const neg = {}
  for (const alt of alts) {
    const esc = alt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    aff[alt] = [
      new RegExp(`\\b(?:use|using|prefer|preferred|with|via|through|default\\s+to)\\s+(?:the\\s+|a\\s+)?${esc}\\b`, "i"),
      new RegExp(`\\b${esc}\\s+(?:as\\s+)?(?:the\\s+)?(?:package\\s+manager|test\\s+framework|test\\s+runner|framework|runner)\\b`, "i"),
      new RegExp(`\\b(?:package\\s+manager|test\\s+framework|test\\s+runner)\\s*[:=]\\s*['"\`]?${esc}\\b`, "i"),
      new RegExp(`\\btests?\\s+(?:with|using|in|via|under|on)\\s+${esc}\\b`, "i"),
      ...(extraAffixes?.[alt] ?? []),
    ]
    neg[alt] = [
      new RegExp(`\\b(?:never|do\\s+not|don't|must\\s+not|should\\s+not|cannot|can't|avoid|avoiding|ban|banned|forbid|forbidden)\\s+(?:use\\s+|using\\s+)?(?:the\\s+|a\\s+)?${esc}\\b`, "i"),
    ]
  }
  return { aff, neg }
}

TOPIC_DIRECTIVES.push(
  { id: "package-manager", label: "package manager", alts: PM_ALTS, ...altDirectiveRes(PM_ALTS) },
  { id: "test-framework", label: "test framework", alts: TESTFW_ALTS, ...altDirectiveRes(TESTFW_ALTS) },
)

function collectTopicEvidence(bodyLines) {
  const topics = new Map()
  for (const topic of TOPIC_DIRECTIVES) {
    const state = new Map()
    for (const alt of topic.alts) state.set(alt, { aff: null, neg: null })
    topics.set(topic.id, { topic, state })
  }
  for (let i = 0; i < bodyLines.length; i++) {
    const masked = maskContextLine(bodyLines[i])
    for (const { topic, state } of topics.values()) {
      for (const alt of topic.alts) {
        const slot = state.get(alt)
        for (const [pol, res] of [["aff", topic.aff[alt]], ["neg", topic.neg[alt]]]) {
          if (slot[pol] !== null) continue
          for (const re of res) {
            const m = re.exec(masked)
            if (m === null) continue
            if (hasNarrativeSubject(masked.slice(0, m.index))) continue
            slot[pol] = { line: i, text: m[0].trim().slice(0, 60) }
            break
          }
        }
      }
    }
  }
  return topics
}

function contradictionFindings(rel, bodyLines, allow) {
  const findings = []
  for (const { topic, state } of collectTopicEvidence(bodyLines).values()) {
    let pair = null
    const affirmed = topic.alts.filter((a) => state.get(a).aff !== null)
    if (affirmed.length >= 2) {
      const [a, b] = affirmed
      const la = state.get(a).aff.line
      const lb = state.get(b).aff.line
      if (la !== lb) pair = [state.get(a).aff, state.get(b).aff, `"${state.get(a).aff.text}" vs "${state.get(b).aff.text}"`]
    }
    if (pair === null) {
      for (const alt of topic.alts) {
        const s = state.get(alt)
        if (s.aff !== null && s.neg !== null && s.aff.line !== s.neg.line) {
          pair = [s.aff, s.neg, `"${s.aff.text}" vs "${s.neg.text}"`]
          break
        }
      }
    }
    if (pair === null) continue
    const lineIdx = Math.max(pair[0].line, pair[1].line)
    if (!allow(lineIdx, "context/contradiction")) {
      findings.push({
        rel,
        rule: "context/contradiction",
        severity: "advisory",
        lineNo: lineIdx + 1,
        lines: [bodyLines[lineIdx] ?? ""],
        reason: `contradictory ${topic.label} directives: ${pair[2]}`,
      })
    }
  }
  return findings
}

const DEAD_RULE_TOOLS = [
  {
    tool: "prettier",
    mention: /\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|format\s+(?:with|using|via))\s+(?:the\s+|all\s+)?`?prettier`?\b/i,
    configs: [".prettierrc", ".prettierrc.json", ".prettierrc.yaml", ".prettierrc.yml", ".prettierrc.js", ".prettierrc.cjs", ".prettierrc.mjs", ".prettierrc.toml", "prettier.config.js", "prettier.config.cjs", "prettier.config.mjs", "prettier.config.ts"],
    pkgKey: '"prettier"',
  },
  {
    tool: "eslint",
    mention: /\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|lint\s+(?:with|using|via))\s+(?:the\s+|all\s+)?`?eslint`?\b/i,
    configs: [".eslintrc", ".eslintrc.json", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.yaml", ".eslintrc.yml", "eslint.config.js", "eslint.config.cjs", "eslint.config.mjs", "eslint.config.ts"],
    pkgKey: '"eslint"',
  },
  {
    tool: "ruff",
    mention: /\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|lint\s+(?:with|using|via)|format\s+(?:with|using|via))\s+(?:the\s+|all\s+)?`?ruff`?(?:\s+(?:check|format|lint))?\b/i,
    configs: ["ruff.toml", ".ruff.toml"],
    pkgText: "[tool.ruff]",
  },
  {
    tool: "black",
    mention: /\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|format\s+(?:with|using|via))\s+(?:the\s+|all\s+)?`?black`?\s+(?:formatter|formatting|check|--check|for\s+formatting)\b/i,
    configs: [".black", "pyproject.toml"],
    pkgText: "[tool.black]",
  },
  {
    tool: "rustfmt",
    mention: /\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|format\s+(?:with|using|via))\s+(?:the\s+|all\s+)?(?:`?rustfmt`?|cargo\s+fmt)\b/i,
    configs: ["rustfmt.toml", ".rustfmt.toml"],
  },
  {
    tool: "clang-format",
    mention: /\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|format\s+(?:with|using|via))\s+(?:the\s+|all\s+)?`?clang-format`?\b/i,
    configs: [".clang-format"],
  },
  {
    tool: "rubocop",
    mention: /\b(?:use|using|prefer|preferred|via|with|run|running|always|must|ensure|lint\s+(?:with|using|via))\s+(?:the\s+|all\s+)?`?rubocop`?\b/i,
    configs: [".rubocop.yml", ".rubocop.yaml"],
  },
]

const NEGATED_BEFORE_RE = /\b(?:not|never|avoid|avoiding|without|don't|do\s+not|no|stop|skip|bypass)\W*$/i

function isNegatedMention(line, index) {
  return NEGATED_BEFORE_RE.test(line.slice(Math.max(0, index - 30), index))
}

function deadRuleConfigPresent(root, tool) {
  for (const name of tool.configs) {
    if (name === "pyproject.toml") {
      const pyproject = join(root, name)
      const input = existsSync(pyproject) ? readScannable(pyproject) : null
      if (input !== null && input.includes(tool.pkgText)) return true
      continue
    }
    if (existsSync(join(root, name))) return true
  }
  if (tool.pkgKey !== undefined) {
    const pkg = join(root, "package.json")
    const input = existsSync(pkg) ? readScannable(pkg) : null
    if (input !== null && input.includes(tool.pkgKey)) return true
  }
  return false
}

const VERIFICATION_RES = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|lint|typecheck|type-check|check|build|verify)\b/i,
  /\b(?:pytest|py\.test|vitest|jest|mocha|playwright|cypress|ctest|tox|nox|phpunit|phpstan|psalm|pint|dprint|biome|oxlint|stylelint|eslint|prettier|clippy|gofmt|rustfmt|rubocop)\b/i,
  /\b(?:cargo|go|deno|bun|node|gradlew?|mvnw?|make|hatch|rye)\s+(?:test|build|vet|lint|check|fmt|clippy|run)\b/i,
  /\bnode\s+--test\b/i,
  /--?self-?test\b|\bself-?test\b/i,
  /\btypecheck\b|\btsc\b/i,
  /\b(?:run|running)\s+(?:the\s+)?(?:tests?|test\s+suite|linters?|typecheck|build)\b/i,
]

function analyzeContextFile(rel, text, opts, repo) {
  const normRel = String(rel).replaceAll("\\", "/")
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const fileAllows = new Set()
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    if (/stop-ai-slop-ignore-file/i.test(lines[i] ?? "")) {
      const toks = parseAllowTokens(lines[i], ALLOW_CONTEXT_RE)
      if (toks) for (const t of toks) fileAllows.add(t)
    }
  }
  const allow = (lineIdx, ruleId) => isAllowedLine(lines, lineIdx, ruleId, fileAllows, ALLOW_CONTEXT_RE)
  const findings = []
  const push = (rule, lineIdx, severity, reason) => {
    if (!allow(lineIdx, rule)) {
      findings.push({ rel: normRel, rule, severity, lineNo: lineIdx + 1, lines: [lines[lineIdx] ?? ""], reason })
    }
  }

  // Frontmatter and fenced code blocks are not instructions.
  const bodyState = createMarkdownBodyState(lines)
  const bodyLines = []
  const bodyLightLines = []
  const bodyIndex = []
  for (let i = 0; i < lines.length; i++) {
    if (markdownBodyStep(bodyState, i, (lines[i] ?? "").trim()) !== "body") continue
    bodyLines.push(maskContextLine(lines[i] ?? ""))
    bodyLightLines.push(maskContextLineLight(lines[i] ?? ""))
    bodyIndex.push(i)
  }
  const bodyText = bodyLines.join("\n")
  const bodyLightText = bodyLightLines.join("\n")
  const words = bodyText.match(/[\p{L}\p{N}]+/gu) ?? []
  const wordCount = words.length

  const vagueHits = []
  for (let i = 0; i < bodyLines.length; i++) {
    for (const m of bodyLines[i].matchAll(VAGUE_RE)) {
      vagueHits.push({ line: bodyIndex[i], text: m[0].trim().slice(0, 60) })
    }
  }
  if (vagueHits.length >= VAGUE_MIN_HITS && wordCount > 0) {
    const density = (vagueHits.length * 1000) / wordCount
    if (density >= VAGUE_MIN_DENSITY) {
      push(
        "context/vague-instruction",
        vagueHits[0].line,
        "advisory",
        `${vagueHits.length} vague instruction phrases (${density.toFixed(1)} per 1000 words), e.g. "${vagueHits[0].text}"`,
      )
    }
  }

  if (opts.alwaysOn === true) {
    const tokens = Math.ceil(text.length / 4)
    const warnAt = opts.contextTokenWarn ?? CONTEXT_TOKEN_WARN_DEFAULT
    const errorAt = opts.contextTokenError ?? CONTEXT_TOKEN_ERROR_DEFAULT
    if (tokens > errorAt) {
      push("context/token-budget", 0, "error", `~${tokens} estimated tokens (chars/4) exceeds error budget ${errorAt}`)
    } else if (tokens > warnAt) {
      push("context/token-budget", 0, "warning", `~${tokens} estimated tokens (chars/4) exceeds warn budget ${warnAt}`)
    }
  }

  if (wordCount >= EMPHASIS_MIN_WORDS) {
    let hits = 0
    let firstHitLine = -1
    for (let i = 0; i < bodyLines.length; i++) {
      const n = (bodyLines[i].match(EMPHASIS_KEYWORD_RE) ?? []).length + (bodyLines[i].match(EMPHASIS_BOLD_RE) ?? []).length
      if (n > 0 && firstHitLine === -1) firstHitLine = bodyIndex[i]
      hits += n
    }
    const density = (hits * 1000) / wordCount
    if (hits >= EMPHASIS_MIN_HITS && density > EMPHASIS_MAX_DENSITY) {
      push(
        "context/emphasis-inflation",
        Math.max(0, firstHitLine),
        "advisory",
        `${hits} emphasis keywords (${density.toFixed(1)} per 1000 words) above ${EMPHASIS_MAX_DENSITY}`,
      )
    }
  }

  findings.push(...contradictionFindings(normRel, bodyLines, (lineIdx, rule) => allow(bodyIndex[lineIdx], rule)))

  const seenTools = new Set()
  for (const tool of DEAD_RULE_TOOLS) {
    if (seenTools.has(tool.tool)) continue
    if (!deadRuleConfigPresent(repo.root, tool)) continue
    for (let i = 0; i < bodyLightLines.length; i++) {
      const m = tool.mention.exec(bodyLightLines[i])
      if (m === null) continue
      if (isNegatedMention(bodyLightLines[i], m.index)) continue
      const lineIdx = bodyIndex[i]
      if (!allow(lineIdx, "context/dead-rule")) {
        findings.push({
          rel: normRel,
          rule: "context/dead-rule",
          severity: "advisory",
          lineNo: lineIdx + 1,
          lines: [lines[lineIdx] ?? ""],
          reason: `instruction duplicates repo-enforced "${tool.tool}" (config file present)`,
        })
      }
      seenTools.add(tool.tool)
      break
    }
  }

  const fullLightText = lines.map((l) => maskContextLineLight(l ?? "")).join("\n")
  if (!VERIFICATION_RES.some((re) => re.test(fullLightText))) {
    push("context/missing-verification", 0, "advisory", "no verification command (test/lint/typecheck/build) mentioned")
  }

  return findings
}

export function checkContextFiles(root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const changedFiles = opts.changedFiles instanceof Set ? opts.changedFiles : null
  const files = collectContextFiles(root)
  const findings = []
  let totalBytes = 0
  for (const file of files) {
    const rel = toRel(root, file.abs)
    if (isExcludedPath(rel, excludePaths)) continue
    if (changedFiles !== null && !changedFiles.has(rel)) continue
    const text = readScannable(file.abs)
    if (text === null) continue
    totalBytes = countScanBytes(totalBytes, Buffer.byteLength(text, "utf8"))
    if (isGeneratedFile(rel, text, genCtx)) continue
    findings.push(...analyzeContextFile(rel, text, { ...opts, alwaysOn: file.alwaysOn }, { root }))
  }
  return findings
}
