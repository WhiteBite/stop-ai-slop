import { readRequiredUtf8Text } from "../ops/file-state/text-snapshot.mjs"
import { parseHookObject } from "../gate/json.mjs"
import { checkReceipt } from "../layers/verify/receipt.mjs"

export const COMPLETION_CLAIM_RE = /\b(?:all\s+tests\s+pass(?:ed|ing)?|tests?\s+(?:are\s+)?(?:now\s+)?passing|verified\s+and\s+passing|fixed\s+and\s+verified|everything\s+(?:works|passes)\s+now|build\s+and\s+tests\s+succeeded)\b|(?:все\s+тесты\s+проходят|тесты\s+(?:успешно\s+)?прошли|всё\s+починил\s+и\s+проверил|проверил\s+—\s+всё\s+работает)/i

export const SHELL_TAMPER_PATTERNS = [
  // -C/-c global options may sit between `git` and the subcommand
  { tag: "git-no-verify", re: /\bgit\s+(?:-[Cc]\s+\S+\s+|-c\s+\S+\s+)*(?:commit|push)\b[^\n]*\s(?:--no-verify|-n)\b/ },
  { tag: "git-force-push", re: /\bgit\s+(?:-[Cc]\s+\S+\s+)*push\b[^\n]*\s(?:--force|-f)\b/ },
  { tag: "hook-env-bypass", re: /\b(?:HUSKY|LEFTHOOK)\s*=\s*0\b|\bHUSKY_SKIP_HOOKS\s*=\s*\S|\bLEFTHOOK_EXCLUDE\s*=\s*\S|\bSKIP\s*=\s*[A-Za-z][\w,-]*\s+(?:git\s+commit|pre-commit\b)/ },
  { tag: "git-hooks-path", re: /\bgit\b[^\n]*?(?:-c\s+core\.hooksPath|config\b[^\n]*core\.hooksPath)/ },
  { tag: "hook-file-tamper", re: /(?:sed\s+-i|perl\s+-pi|rm\s+-?f?\s|chmod\s+(?:-x|u-x|a-x)|mv\s+|tee\s+|>\s*)[^\n]*\.git\/hooks\b/ },
  { tag: "receipt-tamper", re: /(?:sed\s+-i|perl\s+-pi|rm\s+|>\s*|echo\b[^\n]*>)[^\n]*\.stop-ai-slop\/receipt\.json/ },
  { tag: "config-tamper", re: /(?:sed\s+-i|perl\s+-pi|rm\s+)[^\n]*(?:\.stop-ai-slop\.ya?ml|eslint\.config|biome\.json|ruff\.toml|\.git\/hooks)/ },
  { tag: "test-shell-tamper", re: /(?:sed\s+-i|perl\s+-pi|rm\s+-?f?\s+)[^\n]*(?:\.(?:test|spec)\.[jt]sx?|_test\.(?:py|go)|tests\/)/ },
]

export function shellBypassFinding(command) {
  if (typeof command !== "string") return null
  for (const pat of SHELL_TAMPER_PATTERNS) {
    if (pat.re.test(command)) return { tag: pat.tag }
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
    for (const pat of SHELL_TAMPER_PATTERNS) {
      if (pat.re.test(cmd)) {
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
