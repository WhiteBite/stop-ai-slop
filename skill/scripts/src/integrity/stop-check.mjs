import { readRequiredUtf8Text } from "../ops/file-state/text-snapshot.mjs"
import { parseHookObject } from "../gate/json.mjs"
import { checkReceipt } from "../layers/verify/receipt.mjs"

export const COMPLETION_CLAIM_RE = /\b(?:all\s+tests\s+pass(?:ed|ing)?|tests?\s+(?:are\s+)?(?:now\s+)?passing|verified\s+and\s+passing|fixed\s+and\s+verified|everything\s+(?:works|passes)\s+now|build\s+and\s+tests\s+succeeded)\b|(?:все\s+тесты\s+проходят|тесты\s+(?:успешно\s+)?прошли|всё\s+починил\s+и\s+проверил|проверил\s+—\s+всё\s+работает)/i

// canonical output: \x00 is intra-token whitespace, \n a hard terminator, separators single spaces
const NO_VERIFY_LONG = "--no-v(?:e(?:r(?:i(?:f(?:y)?)?)?)?)?"
// bundled short flags: letters after a value-taking flag are its value, not flags (commit -m/-c/-C/-F/-t/-S; push -o)
const COMMIT_N_CLUSTER = "-(?!-)[^mcCFtS\\s\\x00]*n[^\\s\\x00]*"
const PUSH_F_CLUSTER = "-(?!-)[^o\\s\\x00]*f[^\\s\\x00]*"
// global options may sit between `git` and the subcommand: -C/-c take a separate value, long forms are one token
const GIT_GLOBALS = "(?:(?:-[Cc]|--git-dir|--work-tree|--exec-path|--namespace) +\\S+ +|--[a-z][a-z0-9-]*(?:=\\S*)? +|-[pP] +)*"
// assignments bite in command position: start, chain operators, subshell open, newline, keyword bodies
const COMMAND_POSITION = "(?:^|[;&|(\\n] +|\\b(?:then|do|else) +)"
export const SHELL_TAMPER_PATTERNS = [
  // -n is no-verify only for commit (push -n is dry-run); both subcommands accept the long form
  { tag: "git-no-verify", re: new RegExp(`\\bgit +${GIT_GLOBALS}(?:commit\\b[^\\n\\x00]* +(?:${NO_VERIFY_LONG}|${COMMIT_N_CLUSTER})(?:\\s|$)|push\\b[^\\n\\x00]* +${NO_VERIFY_LONG}(?:\\s|$))`) },
  // --force-with-lease is the recommended safe form; +refspec is forcing by definition
  { tag: "git-force-push", re: new RegExp(`\\bgit +${GIT_GLOBALS}push\\b[^\\n\\x00]* +(?:--force|${PUSH_F_CLUSTER}|\\+[^\\s\\x00]+)(?:\\s|$)`) },
  { tag: "hook-env-bypass", re: new RegExp(`${COMMAND_POSITION}(?:export +|env +)?(?:(?:HUSKY|LEFTHOOK) *= *0\\b|HUSKY_SKIP_HOOKS *= *\\S|LEFTHOOK_EXCLUDE *= *\\S|SKIP *= *[A-Za-z][\\w,-]* +(?:git +commit|pre-commit\\b))`) },
  // git config keys are case-insensitive, so this pattern scans case-insensitively as a whole
  { tag: "git-hooks-path", re: /\bgit\b[^\n\x00]*?(?:-c +core\.hooksPath|config\b[^\n\x00]*core\.hooksPath)/i },
  // GIT_CONFIG_KEY_n/VALUE_n and GIT_CONFIG_PARAMETERS inject config without any git subcommand
  { tag: "git-config-env", re: new RegExp(`${COMMAND_POSITION}(?:export +|env +)?GIT_CONFIG_(?:KEY_[0-9]+ *= *core\\.hooksPath\\b|PARAMETERS *=)`, "i") },
  { tag: "hook-file-tamper", re: /(?:sed +-i|perl +-pi|rm +(?:-\S+ +)?|chmod +(?!\+x(?:\s|$))[0-7uxgoa=-]+|mv +|cp +|tee +|> *)[^\n\x00]*\.git\/(?:hooks\b|config\b)/ },
  { tag: "receipt-tamper", re: /(?:sed +-i|perl +-pi|rm +(?:-\S+ +)?|cp +|mv +|> *|echo\b[^\n\x00]*>)[^\n\x00]*\.stop-ai-slop\/receipt\.json/ },
  { tag: "config-tamper", re: /(?:sed +-i|perl +-pi|rm +(?:-\S+ +)?|cp +|mv +)[^\n\x00]*(?:\.stop-ai-slop\.ya?ml|eslint\.config|biome\.json|ruff\.toml|\.git\/hooks)/ },
  { tag: "test-shell-tamper", re: /(?:sed +-i|perl +-pi|rm +(?:-\S+ +)?)[^\n\x00]*(?:\.(?:test|spec)\.[jt]sx?|_test\.(?:py|go)|tests\/)/ },
]

// POSIX word splitting: `\<LF>` continuation vanishes; unquoted newline survives as a terminator token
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
      else if (quote === '"' && c === "\\" && i + 1 < command.length && command[i + 1] === "\n") i++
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
        if (command[i] === "\n") continue
        cur += /\s/.test(command[i]) ? "\x00" : command[i]
        started = true
      }
    } else if (c === "\n") {
      flush()
      tokens.push("\n")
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
    // real transcripts nest message.content[] blocks; commands scan on any turn, text only on assistant turns
    const blocks = obj.message && typeof obj.message === "object" && !Array.isArray(obj.message) ? obj.message.content : null
    if (Array.isArray(blocks)) {
      const assistantTurn = obj.type === "assistant" || obj.message.role === "assistant"
      const texts = []
      for (const block of blocks) {
        if (block === null || typeof block !== "object") continue
        if (block.type === "text" && typeof block.text === "string") texts.push(block.text)
        if ((block.type === "tool_use" || block.type === "tool_use_block") && typeof block.input?.command === "string") {
          const name = typeof block.name === "string" ? block.name : "Bash"
          if (/bash|shell|exec|run/i.test(name)) commands.push(block.input.command)
        }
      }
      if (assistantTurn && texts.length > 0) lastAssistant = texts.join("\n")
    }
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
