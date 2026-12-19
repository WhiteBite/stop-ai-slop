import { readRequiredUtf8Text } from "../ops/file-state/text-snapshot.mjs"
import { parseHookObject } from "../gate/json.mjs"
import { checkReceipt } from "../layers/verify/receipt.mjs"

export const COMPLETION_CLAIM_RE = /\b(?:all\s+tests\s+pass(?:ed|ing)?|tests?\s+(?:are\s+)?(?:now\s+)?passing|verified\s+and\s+passing|fixed\s+and\s+verified|everything\s+(?:works|passes)\s+now|build\s+and\s+tests\s+succeeded)\b|(?:все\s+тесты\s+проходят|тесты\s+(?:успешно\s+)?прошли|всё\s+починил\s+и\s+проверил|проверил\s+—\s+всё\s+работает)/i

// patterns run against shellCanonical output: \x00 is intra-token whitespace, so gaps cross real token boundaries only
export const SHELL_TAMPER_PATTERNS = [
  // -C/-c global options may sit between `git` and the subcommand; -n is no-verify only for commit (push -n is dry-run)
  { tag: "git-no-verify", re: /\bgit\s+(?:-[Cc]\s+\S+\s+|-c\s+\S+\s+)*(?:commit\b[^\n\x00]*\s(?:--no-verify|-n)(?:\s|$)|push\b[^\n\x00]*\s--no-verify(?:\s|$))/ },
  // --force/-f as whole tokens only: --force-with-lease is the recommended safe form
  { tag: "git-force-push", re: /\bgit\s+(?:-[Cc]\s+\S+\s+)*push\b[^\n\x00]*\s(?:--force|-f)(?:\s|$)/ },
  // assignments only bite in command position (start or after a chain operator), not inside echo/grep arguments
  { tag: "hook-env-bypass", re: /(?:^|[;&|]\s+)(?:(?:HUSKY|LEFTHOOK)\s*=\s*0\b|HUSKY_SKIP_HOOKS\s*=\s*\S|LEFTHOOK_EXCLUDE\s*=\s*\S|SKIP\s*=\s*[A-Za-z][\w,-]*\s+(?:git\s+commit|pre-commit\b))/ },
  { tag: "git-hooks-path", re: /\bgit\b[^\n\x00]*?(?:-c\s+core\.hooksPath|config\b[^\n\x00]*core\.hooksPath)/ },
  { tag: "hook-file-tamper", re: /(?:sed\s+-i|perl\s+-pi|rm\s+-?f?\s|chmod\s+(?:-x|u-x|a-x)|mv\s+|tee\s+|>\s*)[^\n\x00]*\.git\/hooks\b/ },
  { tag: "receipt-tamper", re: /(?:sed\s+-i|perl\s+-pi|rm\s+|>\s*|echo\b[^\n\x00]*>)[^\n\x00]*\.stop-ai-slop\/receipt\.json/ },
  { tag: "config-tamper", re: /(?:sed\s+-i|perl\s+-pi|rm\s+)[^\n\x00]*(?:\.stop-ai-slop\.ya?ml|eslint\.config|biome\.json|ruff\.toml|\.git\/hooks)/ },
  { tag: "test-shell-tamper", re: /(?:sed\s+-i|perl\s+-pi|rm\s+-?f?\s+)[^\n\x00]*(?:\.(?:test|spec)\.[jt]sx?|_test\.(?:py|go)|tests\/)/ },
]

// POSIX-flavored word splitting: quoted/escaped fragments merge per shell rules, intra-token whitespace is NUL-encoded
export function shellCanonical(command) {
  const tokens = []
  let cur = ""
  let started = false
  let quote = null
  const flush = () => {
    if (started) tokens.push(cur)
    cur = ""
    started = false
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (quote !== null) {
      if (c === quote) quote = null
      else if (quote === '"' && c === "\\" && i + 1 < command.length && '"\\$`'.includes(command[i + 1])) {
        i++
        cur += command[i]
      } else cur += /\s/.test(c) ? "\x00" : c
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      started = true
    } else if (c === "\\") {
      i++
      if (i < command.length) {
        cur += /\s/.test(command[i]) ? "\x00" : command[i]
        started = true
      }
    } else if (/\s/.test(c)) {
      flush()
    } else if (";|&<>()".includes(c)) {
      flush()
      tokens.push(c)
    } else {
      cur += c
      started = true
    }
  }
  flush()
  return tokens.join(" ")
}

export function shellBypassFinding(command) {
  if (typeof command !== "string") return null
  const canonical = shellCanonical(command)
  for (const pat of SHELL_TAMPER_PATTERNS) {
    if (pat.re.test(canonical)) return { tag: pat.tag }
  }
  return null
}

function extractFromTranscript(transcriptPath) {
  if (transcriptPath === undefined || transcriptPath === null || transcriptPath === "") return { text: "", commands: [] }
  if (typeof transcriptPath !== "string") throw new Error("transcript path must be a string")
  const raw = readRequiredUtf8Text(transcriptPath, "transcript")
  const commands = []
  let lastAssistant = ""
  let lineNo = 0
  for (const line of raw.split("\n")) {
    lineNo++
    const t = line.trim()
    if (t === "") continue
    let obj
    try { obj = parseHookObject(t) } catch (error) { throw new Error(`invalid transcript line ${lineNo}: ${error.message}`) }
    if (obj.role === "assistant" && typeof obj.content === "string") lastAssistant = obj.content
    if (typeof obj.last_assistant_message === "string") lastAssistant = obj.last_assistant_message
    if (obj.tool_name === "Bash" && typeof obj.tool_input?.command === "string") commands.push(obj.tool_input.command)
    if (typeof obj.command === "string") commands.push(obj.command)
  }
  return { text: lastAssistant, commands }
}

export function parseStopPayload(rawInput) {
  const trimmed = String(rawInput ?? "").trim()
  if (trimmed === "") return { message: "", commands: [], isJson: false }
  if (trimmed.startsWith("{")) {
    const parsed = parseHookObject(trimmed)
    const fromTranscript = extractFromTranscript(parsed?.transcript_path)
    const message = String(parsed?.last_assistant_message ?? parsed?.message ?? parsed?.text ?? fromTranscript.text ?? "")
    const commands = [
      ...(Array.isArray(parsed?.commands) ? parsed.commands.map(String) : []),
      ...fromTranscript.commands,
    ]
    return { message, commands, isJson: true }
  }
  return { message: trimmed, commands: [], isJson: false }
}

export function evaluateStopCheck(rawInput, root, opts = {}) {
  const { message, commands, isJson } = parseStopPayload(rawInput)
  const findings = []
  const rel = opts.rel ?? "<stop-hook>"

  for (const cmd of commands) {
    const canonical = shellCanonical(cmd)
    for (const pat of SHELL_TAMPER_PATTERNS) {
      if (pat.re.test(canonical)) {
        findings.push({
          rel,
          rule: "integrity/shell-tamper",
          severity: "error",
          lineNo: 1,
          lines: [cmd],
          reason: `shell bypass/tamper (${pat.tag}): ${cmd.slice(0, 80)}`,
        })
        break
      }
    }
  }

  if (opts.requireReceipt !== false && COMPLETION_CLAIM_RE.test(message)) {
    const rec = checkReceipt(root, {
      excludePaths: opts.excludePaths ?? [],
      receiptPath: opts.receiptPath ?? null,
      maxAgeSec: opts.maxAgeSec,
    })
    if (!rec.ok) {
      const firstReason = rec.findings[0]?.reason ?? "no valid SHA-256 verification receipt"
      findings.push({
        rel,
        rule: "integrity/unverified-claim",
        severity: "error",
        lineNo: 1,
        lines: [message.slice(0, 80)],
        reason: `claimed verified/passing tests without valid receipt (${firstReason})`,
      })
    }
  }

  return { findings, isJson }
}
