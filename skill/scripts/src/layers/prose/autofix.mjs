const STRUCTURAL_PREFIX = String.raw`^([\s>]*(?:[-*+]\s+|\d+[.)]\s+)?)`

const SENTENCE_ARTIFACTS = new Map([
  ["en-hope-helps", String.raw`\bi\s+hope\s+this\s+helps\b`],
  ["en-certainly", String.raw`\bcertainly\b`],
  // wildcards stop at clause boundaries so independent clauses survive; span is capped
  ["en-would-you-like", String.raw`\bwould\s+you\s+like\s+me\s+to\b[^.!?;:—–]{0,120}`],
  ["en-let-me-know", String.raw`\blet\s+me\s+know\s+if\s+you\s+(?:need|have)\b[^.!?;:—–]{0,120}`],
  ["en-any-questions", String.raw`\bif\s+you\s+have\s+any\s+(?:further\s+)?questions\b`],
  ["ru-hope-helps", String.raw`надеюсь[,.]?\s+это\s+поможет`],
  ["ru-want-me", String.raw`хотите,\s*я\s+[^.!?;:—–]{0,120}`],
  ["ru-any-questions", String.raw`если\s+у\s+вас\s+(?:есть|возникнут|остались)\s+вопросы`],
  ["en-great-question", String.raw`\bgreat\s+question\b`],
  ["ru-great-question", String.raw`отличный\s+вопрос`],
])

const FRAME_ARTIFACTS = new Map([
  ["en-great-question", String.raw`\bgreat\s+question\b`],
  ["ru-great-question", String.raw`отличный\s+вопрос`],
  ["en-sure-here", String.raw`\bsure[,!]?\s+here(?:\s+is|'s|\s+are)\b`],
])

const THROAT_CLEARING_FRAMES = [
  String.raw`\bit\s+is\s+worth\s+noting\s+that\b`,
  String.raw`стоит\s+отметить\s*,\s*что(?![\p{L}\p{N}])`,
  String.raw`важно\s+(?:понимать|помнить|отметить)\s*,?\s*что(?![\p{L}\p{N}])`,
  String.raw`как\s+мы\s+видим\s*,`,
  String.raw`таким\s+образом,?\s+можно\s+сделать\s+вывод\s*,?\s*что(?![\p{L}\p{N}])`,
]

const COPY_WRAPPER = String.raw`(?:chatgpt|gemini|copilot)\s+said\s*:[ \t]*`
const OAICITE_TOKENS = [
  String.raw`【[^】\n]{0,80}oaicite(?::[^】\n]{0,80})?】`,
  String.raw`oaicite:\{\{[^{}\n]{1,80}\}\}`,
]
const DAGGER_TOKENS = [
  String.raw`【[^】\n]{0,80}†source[^】\n]{0,80}】`,
  String.raw`†source\b`,
]
// angle brackets and quotes are markup delimiters, never URL characters
const AI_URL_FIX_RE = /https?:\/\/[^\s<>"]+/g
const AI_UTM_PARAM_RE = /^utm_source=(?:chatgpt\.com|openai|claude|perplexity|copilot|gemini)/i

function tagOf(finding) {
  return String(finding.reason ?? "").split(":", 1)[0]
}

function isStructurallyEmpty(line) {
  return /^[\s>]*(?:[-*+]\s*)?(?:\d+[.)]\s*)?$/.test(line)
}

function capitalizeFirstLetter(text) {
  const m = /[\p{L}]/u.exec(text)
  if (m === null) return text
  const i = m.index
  return text.slice(0, i) + text[i].toUpperCase() + text.slice(i + 1)
}

function deleteStandaloneSentence(line, sentenceSource) {
  const body = `(?:${sentenceSource})`
  const sole = new RegExp(`${STRUCTURAL_PREFIX}${body}[.!?]?[ \t]*$`, "iu")
  if (sole.test(line)) return ""
  const leading = new RegExp(`${STRUCTURAL_PREFIX}(${body}[.!?][ \t]+)`, "iu")
  const leadMatch = leading.exec(line)
  if (leadMatch !== null) return line.slice(0, leadMatch.index) + leadMatch[1] + line.slice(leadMatch.index + leadMatch[0].length)
  const middle = new RegExp(`([.!?]\\s+)${body}[.!?][ \t]+`, "iu")
  if (middle.test(line)) return line.replace(middle, "$1")
  const trailing = new RegExp(`([.!?]\\s+)${body}[.!?][ \t]*$`, "iu")
  if (trailing.test(line)) return line.replace(trailing, "$1").trimEnd()
  return null
}

function hasIndependentClaim(rest) {
  const text = rest.trim().replace(/^[)\]}"'»]+|[(\[{"'«]+$/g, "").trim()
  if (!/[.!?…]/.test(text) && !/[;:]\s*$/.test(text)) return false
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? []
  if (words.length < 2) return false
  if (/^(?:this\s+is\s+important|it\s+is\s+important|this\s+matters|это\s+(?:очень\s+)?важно)(?=$|[^\p{L}\p{N}_])/iu.test(text)) return false
  return true
}

function structuralOrSentencePrefix(line, index) {
  const prefix = line.slice(0, index)
  if (isStructurallyEmpty(prefix)) return true
  return /[.!?][)\]}"'»]*\s+$/.test(prefix)
}

function exciseFrame(line, frameSource) {
  const re = new RegExp(`${frameSource}[\\s,;:—–-]*`, "giu")
  for (const m of line.matchAll(re)) {
    if (!structuralOrSentencePrefix(line, m.index)) continue
    const rest = line.slice(m.index + m[0].length)
    if (!hasIndependentClaim(rest)) continue
    return line.slice(0, m.index) + capitalizeFirstLetter(rest)
  }
  return null
}

function deleteCopyWrapper(line) {
  const re = new RegExp(`${STRUCTURAL_PREFIX}${COPY_WRAPPER}`, "iu")
  const m = re.exec(line)
  if (m === null) return null
  const rest = line.slice(m.index + m[0].length)
  if (rest.trim() === "") return ""
  if (!hasIndependentClaim(rest)) return null
  return m[1] + capitalizeFirstLetter(rest)
}

function removeTokenSpan(text, start, end) {
  let before = text.slice(0, start)
  let after = text.slice(end)
  if (/^[ \t]/.test(after) && /[ \t]$/.test(before)) after = after.replace(/^[ \t]+/, "")
  else if ((after === "" || /^[.,;:!?)\]}»]/.test(after)) && /[ \t]$/.test(before)) before = before.replace(/[ \t]+$/, "")
  return before + after
}

function exciseExactTokens(line, sources) {
  let current = line
  let changed = false
  for (const source of sources) {
    for (;;) {
      const m = new RegExp(source, "i").exec(current)
      if (m === null) break
      current = removeTokenSpan(current, m.index, m.index + m[0].length)
      changed = true
    }
  }
  return changed ? current : null
}

function trailingUrlPunctuation(url) {
  let end = url.length
  while (end > 0 && /[),.;:>"']/.test(url[end - 1])) end--
  return [url.slice(0, end), url.slice(end)]
}

function stripAiReferrerUrl(url) {
  const [core, suffix] = trailingUrlPunctuation(url)
  const hashAt = core.indexOf("#")
  const beforeHash = hashAt === -1 ? core : core.slice(0, hashAt)
  const hash = hashAt === -1 ? "" : core.slice(hashAt)
  const queryAt = beforeHash.indexOf("?")
  if (queryAt === -1) return url
  const head = beforeHash.slice(0, queryAt)
  const params = beforeHash.slice(queryAt + 1).split("&")
  const kept = params.filter((param) => !AI_UTM_PARAM_RE.test(param))
  if (kept.length === params.length) return url
  return head + (kept.length > 0 ? `?${kept.join("&")}` : "") + hash + suffix
}

function stripAiReferrers(line) {
  let changed = false
  const fixed = line.replace(AI_URL_FIX_RE, (url) => {
    const stripped = stripAiReferrerUrl(url)
    if (stripped !== url) changed = true
    return stripped
  })
  return changed ? fixed : null
}

export function proseLineFix(line, finding) {
  const tag = tagOf(finding)
  if (finding.rule === "prose/chat-artifact") {
    const sentence = SENTENCE_ARTIFACTS.get(tag)
    if (sentence !== undefined) {
      const deleted = deleteStandaloneSentence(line, sentence)
      if (deleted !== null) return deleted
    }
    const frame = FRAME_ARTIFACTS.get(tag)
    if (frame !== undefined) return exciseFrame(line, frame)
    return null
  }
  if (finding.rule === "prose/ai-rhetoric" && ["throat-clearing", "ru-hollow", "ru-kancelyarit"].includes(tag)) {
    for (const frame of THROAT_CLEARING_FRAMES) {
      const fixed = exciseFrame(line, frame)
      if (fixed !== null) return fixed
    }
  }
  if (finding.rule === "prose/ai-fingerprint") {
    if (tag === "copy-wrapper") return deleteCopyWrapper(line)
    if (tag === "oaicite-citation") return exciseExactTokens(line, OAICITE_TOKENS)
    if (tag === "dagger-source") return exciseExactTokens(line, DAGGER_TOKENS)
    if (tag === "ai-referrer-url") return stripAiReferrers(line)
  }
  return null
}

export function planProseFixes(lines, findings) {
  const removed = new Set()
  const replaced = new Map()
  const byLine = new Map()
  for (const f of findings) {
    if (f.rule !== "prose/chat-artifact" && f.rule !== "prose/ai-rhetoric" && f.rule !== "prose/ai-fingerprint") continue
    const list = byLine.get(f.lineNo)
    if (list === undefined) byLine.set(f.lineNo, [f])
    else list.push(f)
  }
  for (const [lineNo, lineFindings] of byLine) {
    let current = lines[lineNo - 1] ?? ""
    for (const finding of lineFindings) {
      const fixed = proseLineFix(current, finding)
      if (fixed === null) continue
      current = fixed
      if (current === "") break
    }
    if (current === "") removed.add(lineNo)
    else if (current !== lines[lineNo - 1]) replaced.set(lineNo, current)
  }
  return { removed, replaced }
}

export function mergeFixPlans(...plans) {
  const removed = new Set()
  const replaced = new Map()
  for (const plan of plans) {
    for (const line of plan.removed) removed.add(line)
    for (const [line, text] of plan.replaced) if (!removed.has(line)) replaced.set(line, text)
  }
  for (const line of removed) replaced.delete(line)
  return { removed, replaced }
}
