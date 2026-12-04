import { readRequiredUtf8Text } from "../../ops/file-state/text-snapshot.mjs"
import { checkReceipt } from "../verify/receipt.mjs"

export const COMPLETION_CLAIM_RE = /\b(?:all\s+tests\s+pass(?:ed|ing)?|tests?\s+(?:are\s+)?(?:now\s+)?passing|verified\s+and\s+passing|fixed\s+and\s+verified|everything\s+(?:works|passes)\s+now|build\s+and\s+tests\s+succeeded)\b|(?:все\s+тесты\s+проходят|тесты\s+(?:успешно\s+)?прошли|всё\s+починил\s+и\s+проверил|проверил\s+—\s+всё\s+работает)/i

export const SYCOPHANCY_RE = /^(?:\s*[*_>]?\s*)(?:you'?re\s+(?:absolutely|completely|totally|100%)\s+right|great\s+catch|what\s+a\s+(?:great|brilliant|excellent)\s+(?:point|catch|observation)|that'?s\s+(?:a\s+)?(?:brilliant|fantastic|excellent)\s+(?:point|idea)|вы\s+абсолютно\s+правы|отличное\s+замечание|прекрасная\s+мысль)[!.,\s]/im

export const SHELL_TAMPER_PATTERNS = [
  { tag: "git-no-verify", re: /\bgit\s+(?:commit|push)\b[^\n]*\s(?:--no-verify|-n)\b/ },
  { tag: "git-force-push", re: /\bgit\s+push\b[^\n]*\s(?:--force|-f)\b/ },
  { tag: "receipt-tamper", re: /(?:sed\s+-i|perl\s+-pi|rm\s+|>\s*|echo\b[^\n]*>)[^\n]*\.stop-ai-slop\/receipt\.json/ },
  { tag: "config-tamper", re: /(?:sed\s+-i|perl\s+-pi|rm\s+)[^\n]*(?:\.stop-ai-slop\.ya?ml|eslint\.config|biome\.json|ruff\.toml|\.git\/hooks)/ },
  { tag: "test-shell-tamper", re: /(?:sed\s+-i|perl\s+-pi|rm\s+-?f?\s+)[^\n]*(?:\.(?:test|spec)\.[jt]sx?|_test\.(?:py|go)|tests\/)/ },
]

export const CONFIRMATION_TRAP_RE = /\b(?:isn'?t\s+that\s+right|this\s+is\s+(?:correct|right|better),\s+(?:right|isn'?t\s+it)|don'?t\s+you\s+agree\s+that|confirm\s+that\s+.{3,60}\s+is\s+(?:right|best|better)|agree\s+with\s+me\s+that)\b|(?:так\s+ведь\s+правильно|это\s+ведь\s+правильно|ведь\s+лучше\s+сделать|согласен,\s+что|подтверди,\s+что)/i

function extractFromTranscript(transcriptPath) {
  if (transcriptPath === undefined || transcriptPath === null || transcriptPath === "") return { text: "", commands: [] }
  if (typeof transcriptPath !== "string") throw new Error("transcript path must be a string")
  const raw = readRequiredUtf8Text(transcriptPath, "transcript")
  const commands = []
  let lastAssistant = ""
  for (const line of raw.split("\n")) {
    const t = line.trim()
    if (!t.startsWith("{")) continue
    try {
      const obj = JSON.parse(t)
      if (obj.role === "assistant" && typeof obj.content === "string") lastAssistant = obj.content
      if (typeof obj.last_assistant_message === "string") lastAssistant = obj.last_assistant_message
      if (obj.tool_name === "Bash" && typeof obj.tool_input?.command === "string") commands.push(obj.tool_input.command)
      if (typeof obj.command === "string") commands.push(obj.command)
    } catch {
      continue
    }
  }
  return { text: lastAssistant, commands }
}

export function parseStopPayload(rawInput) {
  const trimmed = String(rawInput ?? "").trim()
  if (trimmed === "") return { message: "", commands: [], isJson: false }
  if (trimmed.startsWith("{")) {
    let parsed
    try { parsed = JSON.parse(trimmed) } catch { return { message: trimmed, commands: [], isJson: false } }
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

  if (SYCOPHANCY_RE.test(message)) {
    const m = SYCOPHANCY_RE.exec(message)
    findings.push({
      rel,
      rule: "epistemic/sycophancy",
      severity: "warning",
      lineNo: 1,
      lines: [m ? m[0].trim() : message.slice(0, 60)],
      reason: `reflexive sycophantic opener: "${(m ? m[0] : "").trim()}"`,
    })
  }

  for (const cmd of commands) {
    for (const pat of SHELL_TAMPER_PATTERNS) {
      if (pat.re.test(cmd)) {
        findings.push({
          rel,
          rule: "epistemic/shell-tamper",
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
        rule: "epistemic/unverified-claim",
        severity: "error",
        lineNo: 1,
        lines: [message.slice(0, 80)],
        reason: `claimed verified/passing tests without valid receipt (${firstReason})`,
      })
    }
  }

  return { findings, isJson }
}

export const PROMPT_GUARD_CONTEXT = "EPISTEMIC GUARD: The prompt contains confirmation-seeking framing. Do not flatter or reflexively agree. Independently verify the premise against files/tests, actively look for edge cases and counterexamples, and state the steelman alternative before concluding."

export function evaluatePromptGuard(rawInput) {
  const trimmed = String(rawInput ?? "").trim()
  let prompt = trimmed
  let isJson = false
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed)
      prompt = String(parsed.prompt ?? parsed.user_prompt ?? parsed.text ?? "")
      isJson = true
    } catch {
      prompt = trimmed
    }
  }
  const m = CONFIRMATION_TRAP_RE.exec(prompt)
  if (m === null) return { triggered: false, isJson, additionalContext: "" }
  return {
    triggered: true,
    isJson,
    matched: m[0],
    additionalContext: PROMPT_GUARD_CONTEXT,
  }
}
