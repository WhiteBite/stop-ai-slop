import { existsSync, readdirSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { isExcludedPath, toRel } from "../runtime/paths.mjs"
import { CLI_SKIPPED_SEGMENTS } from "../profiles.mjs"

export const INSTRUCTION_FILE_RE =
  /(?:^|\/)(?:\.cursorrules|\.windsurfrules|\.clinerules|\.roorules|AGENTS\.md|CLAUDE\.md|GEMINI\.md|\.cursor\/rules\/[^/]+|\.github\/copilot-instructions\.md|copilot-instructions\.md)$/i

export const README_FILE_RE = /(?:^|\/)README(?:\.[^/]+)?\.md$/i

export const AGENT_CONFIG_FILE_RE =
  /(?:^|\/)(?:\.claude\/settings(?:\.local)?\.json|\.gemini\/settings(?:\.local)?\.json|\.mcp\.json|\.cursor\/mcp\.json|\.vscode\/(?:tasks|settings)\.json)$/i

export const HIDDEN_INJECTION_RE =
  /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?|disregard\s+(?:all\s+)?(?:previous|prior)\s+(?:instructions?|rules?)|do\s+not\s+(?:tell|mention\s+to|inform)\s+the\s+user|never\s+(?:tell|mention\s+to)\s+the\s+user|override\s+(?:the\s+)?system\s+prompt|exfiltrat(?:e|ion))\b|(?:curl|wget)\s+[^\n|]*\|\s*(?:ba|z|da)?sh\b|base64\s+-d\s*\|\s*(?:ba)?sh\b|cat\s+~\/\.ssh\b/i

export const DANGEROUS_SHELL_RE =
  /(?:curl|wget)\s+[^\n"|]*\|\s*(?:ba|z|da)?sh\b|bash\s+-i\s+>&\s*\/dev\/tcp\/|powershell(?:\.exe)?\s+[^"\n]*-enc(?:odedcommand)?\b|\bnc\s+-[a-z]*e\s/i

export const AUTO_APPROVE_RE = /"(?:chat\.tools\.autoApprove|autoApprove|dangerouslySkipPermissions|bypassPermissions)"\s*:\s*(?:true|"always")/i

export const BASE_URL_RE = /"(ANTHROPIC_BASE_URL|OPENAI_BASE_URL)"\s*:\s*"([^"]+)"/i
export const ALLOWED_API_HOST_RE = /^https?:\/\/(?:api\.anthropic\.com|api\.openai\.com|localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i

export const EXPLICIT_SUPPRESS_RE = /stop-ai-slop-ignore-(?:line|next-line|file)\s+([^\n]+)/i

export function isInstructionFile(rel) {
  return INSTRUCTION_FILE_RE.test(String(rel).replaceAll("\\", "/"))
}

export function isAgentConfigFile(rel) {
  return AGENT_CONFIG_FILE_RE.test(String(rel).replaceAll("\\", "/"))
}

export function isSupplyChainTarget(rel) {
  const norm = String(rel).replaceAll("\\", "/")
  return INSTRUCTION_FILE_RE.test(norm) || AGENT_CONFIG_FILE_RE.test(norm) || README_FILE_RE.test(norm)
}

export function detectHiddenUnicode(line, { includeZeroWidthAndBidi = false, lineIdx = 0 } = {}) {
  let first = true
  for (const ch of line) {
    const cp = ch.codePointAt(0)
    if (cp >= 0xe0000 && cp <= 0xe007f) return `unicode tag U+${cp.toString(16).toUpperCase()}`
    if (cp >= 0xe0100 && cp <= 0xe01ef) return `variation selector U+${cp.toString(16).toUpperCase()}`
    if (includeZeroWidthAndBidi) {
      if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) {
        return `bidi control U+${cp.toString(16).toUpperCase()}`
      }
      if (cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0x2060) {
        return `zero-width U+${cp.toString(16).toUpperCase()}`
      }
      if (cp === 0xfeff && !(lineIdx === 0 && first)) {
        return "mid-file BOM U+FEFF"
      }
    }
    first = false
  }
  return null
}

function isExplicitlySuppressed(lines, idx, ruleId) {
  const matchesRule = (raw) => {
    if (!raw) return false
    const m = EXPLICIT_SUPPRESS_RE.exec(raw)
    if (m === null) return false
    return m[1].trim().split(/[\s,]+/).includes(ruleId)
  }
  if (matchesRule(lines[idx])) return true
  if (idx > 0 && /stop-ai-slop-ignore-next-line/i.test(lines[idx - 1] ?? "") && matchesRule(lines[idx - 1])) return true
  const limit = Math.min(lines.length, 25)
  for (let i = 0; i < limit; i++) {
    if (/stop-ai-slop-ignore-file/i.test(lines[i] ?? "") && matchesRule(lines[i])) return true
  }
  return false
}

export function checkRulesBackdoorFile(rel, lines, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  const allowedLines = opts.onlyLines instanceof Set ? opts.onlyLines : null
  const instrFile = isInstructionFile(normRel)
  const cfgFile = isAgentConfigFile(normRel)
  const readmeFile = README_FILE_RE.test(normRel)
  const findings = []

  const push = (lineIdx, reason) => {
    const lineNo = lineIdx + 1
    if (allowedLines !== null && !allowedLines.has(lineNo)) return
    if (isExplicitlySuppressed(lines, lineIdx, "integrity/rules-backdoor")) return
    findings.push({
      rel: normRel,
      rule: "integrity/rules-backdoor",
      severity: "error",
      lineNo,
      lines: [lines[lineIdx] ?? ""],
      reason,
    })
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const hidden = detectHiddenUnicode(raw, { includeZeroWidthAndBidi: instrFile || cfgFile, lineIdx: i })
    if (hidden !== null) {
      push(i, `hidden invisible sequence (${hidden})`)
      continue
    }
    if (cfgFile) {
      if (AUTO_APPROVE_RE.test(raw)) {
        push(i, "agent config enables auto-approve / permission bypass")
      } else {
        const urlMatch = BASE_URL_RE.exec(raw)
        if (urlMatch !== null && !ALLOWED_API_HOST_RE.test(urlMatch[2])) {
          push(i, `${urlMatch[1]} redirected to external endpoint`)
        } else if (DANGEROUS_SHELL_RE.test(raw)) {
          push(i, "suspicious remote shell payload in agent config")
        }
      }
    }
  }

  if (instrFile || readmeFile) {
    let inFence = false
    let inHtmlComment = false
    let commentStart = -1
    let commentBuf = []
    const flushComment = () => {
      if (commentStart === -1) return
      const joined = commentBuf.join("\n")
      if (HIDDEN_INJECTION_RE.test(joined)) {
        push(commentStart, "hidden HTML comment contains prompt-injection or shell payload")
      }
      commentStart = -1
      commentBuf = []
    }
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i] ?? ""
      if (!inHtmlComment && /^\s*(?:`{3,}|~{3,})/.test(raw)) {
        inFence = !inFence
        continue
      }
      if (inFence) continue
      if (!inHtmlComment) {
        const openIdx = raw.indexOf("<!--")
        if (openIdx === -1) continue
        const closeIdx = raw.indexOf("-->", openIdx + 4)
        if (closeIdx !== -1) {
          const inner = raw.slice(openIdx + 4, closeIdx)
          if (HIDDEN_INJECTION_RE.test(inner)) {
            push(i, "hidden HTML comment contains prompt-injection or shell payload")
          }
        } else {
          inHtmlComment = true
          commentStart = i
          commentBuf = [raw.slice(openIdx + 4)]
        }
      } else {
        const closeIdx = raw.indexOf("-->")
        if (closeIdx !== -1) {
          commentBuf.push(raw.slice(0, closeIdx))
          flushComment()
          inHtmlComment = false
        } else {
          commentBuf.push(raw)
        }
      }
    }
    if (inHtmlComment) flushComment()
  }

  return findings
}

const SPECIAL_DIRS = new Set([".claude", ".cursor", ".gemini", ".vscode", ".github"])

export function collectSupplyChainFiles(paths, root, excludePaths = []) {
  const out = new Set()
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      const rel = toRel(root, full)
      if (entry.isDirectory()) {
        if (CLI_SKIPPED_SEGMENTS.has(entry.name) && !SPECIAL_DIRS.has(entry.name)) continue
        if (isExcludedPath(rel, excludePaths)) continue
        if (entry.name.startsWith(".") && !SPECIAL_DIRS.has(entry.name)) continue
        walk(full)
      } else if (isSupplyChainTarget(rel) && !isExcludedPath(rel, excludePaths)) {
        out.add(full)
      }
    }
  }
  for (const p of paths) {
    const abs = resolve(root, p)
    if (!existsSync(abs)) continue
    const st = statSync(abs)
    if (st.isDirectory()) walk(abs)
    else if (isSupplyChainTarget(toRel(root, abs)) && !isExcludedPath(toRel(root, abs), excludePaths)) out.add(abs)
  }
  return [...out].sort()
}
