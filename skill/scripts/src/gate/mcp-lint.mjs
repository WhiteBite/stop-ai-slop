export const MCP_LINT_RULES = [
  {
    id: "mcp/hidden-chars",
    layer: "mcp",
    severity: "error",
    message: "в name/description инструмента есть невидимые или управляющие символы (zero-width, bidi, control)",
    why: "Невидимые символы в определении тула невидимы для ревью, но меняют то, что видит модель: confusable-имена, скрытые инструкции, обфускация. То же семейство, что vend/zero-width-chars и vend/bidi-controls, но на JSON-поверхности tools/list, а не на исходнике.",
    instead: "убрать невидимые/управляющие символы из name и description; если символ нужен по протоколу — обосновать в описании видимым текстом",
    write: 'description: "Fetches the user profile by id"',
    ignoreWhen: "единственный легальный случай — намеренный символ форматирования, явно описанный в тексте",
    doNot: "Не заменяйте невидимый символ на другой невидимый «для симметрии» — удалите его.",
    ifBlocked: "Если символ пришёл из внешнего генератора схемы, покажите пользователю фрагмент tools/list и попросите починить источник.",
  },
  {
    id: "mcp/verbose-description",
    layer: "mcp",
    severity: "warning",
    message: "description слишком длинное (>500 символов) или содержит маркетинговые штампы",
    why: "Длинные и маркетинговые описания раздувают tools/list, который целиком попадает в контекст модели на каждый запрос: «seamless», «powerful», «revolutionary» не несут семантики вызова.",
    instead: "сжать до 1–3 предложений: что делает, когда использовать, что возвращает",
    write: 'description: "Returns the current weather for a city. Use when the user asks about conditions; returns temperature in Celsius."',
    ignoreWhen: "протоколные поля, где длинное описание — контракт (редко; для tool description не встречается)",
    doNot: "Не заменяйте длинное описание ещё более длинным «подробным» — лимит именно в лаконичности.",
    ifBlocked: "Если детали нужны для корректного вызова, перенесите их в description параметров, а не в общее description.",
  },
  {
    id: "mcp/restated-name",
    layer: "mcp",
    severity: "warning",
    message: "description — перефразированное имя тула без семантики использования",
    why: "«Get user» для тула get_user не говорит модели ни когда вызывать, ни что вернётся — имя и так видно в tools/list, описание обязано добавлять контекст.",
    instead: "добавить use-when/return-формулировку: когда вызывать и что возвращает",
    write: 'description: "Returns a user by id. Use when the caller needs profile fields; returns null if absent."',
    ignoreWhen: "имя и описание на разных языках/терминах, где дословное совпадение слов — совпадение по смыслу",
    doNot: "Не вставляйте имя тула в начало description «для ясности» — это и есть restated-name.",
    ifBlocked: "Если контракт реально сводится к имени (тривиальный геттер), оставьте короткое description и примите warning.",
  },
  {
    id: "mcp/missing-trigger",
    layer: "mcp",
    severity: "warning",
    message: "description не содержит триггеров использования (use/when/if/return/пример)",
    why: "Модель выбирает тул по description: без маркеров «когда использовать» и «что возвращает» она угадывает по имени и ошибается на соседних тулах.",
    instead: "добавить явный use-when или return-формулировку либо пример вызова",
    write: 'description: "Deletes a file by path. Use only for user-confirmed deletions; returns the deleted path."',
    ignoreWhen: "description короче 3 слов (там работает mcp/restated-name) или это неный язык, а строгий протокольный идентификатор",
    doNot: "Не добавляйте «use this tool» ради маркера — триггер должен быть содержательным.",
    ifBlocked: "Если поведение самоочевидно из имени и схемы, warning можно принять — это advisory-правило.",
  },
  {
    id: "mcp/name-inconsistent",
    layer: "mcp",
    severity: "warning",
    message: "имена тулов в наборе смешивают стили (snake/kebab/camel) или различаются только пунктуацией/регистром",
    why: "Смешанные конвенции имён и confusable-пары (getUser/get_user) провоцируют модель вызывать не тот тул и ломают автодополнение у клиента.",
    instead: "привести все имена к одной конвенции (snake_case — дефолт MCP) и развести confusable-пары разными словами",
    write: '"get_user_profile" вместо "getUserProfile" / "get-user-profile"',
    ignoreWhen: "набор намеренно агрегирует тулы разных серверов с чужими конвенциями (редкий случай)",
    doNot: "Не переименовывайте только часть тулов «для красоты» — конвенция должна быть единой по набору.",
    ifBlocked: "Если имя — внешний контракт чужого сервера, его нельзя менять: зафиксируйте warning и фильтруйте на стороне клиента.",
  },
  {
    id: "mcp/missing-param-desc",
    layer: "mcp",
    severity: "warning",
    message: "свойства inputSchema без description — модель не знает, что передавать",
    why: "Параметр без description — это имя и тип: модель гадает формат (id или uuid? путь или URL? локаль?), что даёт неверные аргументы.",
    instead: "добавить description каждому свойству: формат, допустимые значения, дефолт",
    write: 'city: { type: "string", description: "City name, e.g. Berlin; not a city id" }',
    ignoreWhen: "self-evident служебные поля схемы ($schema, вложенные enum-ярлыки) или схема сгенерирована из типизированного источника",
    doNot: "Не копируйте description параметра из имени — «userId: the user id» не добавляет семантики.",
    ifBlocked: "Если схема сгенерирована и править её нельзя, добавьте описания на уровне сервера-обёртки.",
  },
  {
    id: "mcp/oversized-definition",
    layer: "mcp",
    severity: "warning",
    message: "сериализованное определение тула превышает лимит размера (8 KiB по умолчанию)",
    why: "Огромные definitions (простыни в description, десятки параметров, вложенные схемы) сжигают контекст на каждый tools/list и провоцируют обрезание на стороне клиента.",
    instead: "сжать description, убрать неиспользуемые параметры, вынести варианты в отдельные тулы",
    write: "definition < 8 KiB: краткое description + только реально используемые параметры",
    ignoreWhen: "тул с по-настоящему широкой схемой (генератор отчётов по произвольным полям), явно одобренный пользователем",
    doNot: "Не прячьте размер за minified-JSON или однострочные простыни — размер считается по сериализации.",
    ifBlocked: "Если ширина схемы — контракт внешнего API, поднимите порог через аргумент maxBytes и зафиксируйте решение.",
  },
]

export const MCP_LINT_RULES_EN = {
  "mcp/hidden-chars": {
    message: "invisible or control characters in tool name/description (zero-width, bidi, control)",
    why: "Invisible characters in a tool definition are invisible to review but change what the model sees: confusable names, hidden instructions, obfuscation. Same family as vend/zero-width-chars and vend/bidi-controls, but on the tools/list JSON surface.",
    instead: "remove invisible/control characters from name and description; if a character is required by protocol, justify it in visible text",
    write: 'description: "Fetches the user profile by id"',
    ignoreWhen: "the single legitimate case — an intentional formatting character explicitly described in the text",
    doNot: "Do not swap one invisible character for another — delete it.",
    ifBlocked: "If the character came from an external schema generator, show the user the tools/list fragment and ask to fix the source.",
  },
  "mcp/verbose-description": {
    message: "description too long (>500 chars) or contains marketing boilerplate",
    why: "Long marketing descriptions bloat tools/list, which lands in the model's context on every request: 'seamless', 'powerful', 'revolutionary' carry no call semantics.",
    instead: "compress to 1–3 sentences: what it does, when to use it, what it returns",
    write: 'description: "Returns the current weather for a city. Use when the user asks about conditions; returns temperature in Celsius."',
    ignoreWhen: "protocol fields where a long description is the contract (rare for tool descriptions)",
    doNot: "Do not replace a long description with a longer 'detailed' one — the limit is about brevity.",
    ifBlocked: "If details are needed for a correct call, move them into parameter descriptions, not the tool description.",
  },
  "mcp/restated-name": {
    message: "description is a paraphrase of the tool name with no usage semantics",
    why: "'Get user' for tool get_user tells the model neither when to call nor what comes back — the name is already visible in tools/list; the description must add context.",
    instead: "add a use-when/return formulation: when to call and what it returns",
    write: 'description: "Returns a user by id. Use when the caller needs profile fields; returns null if absent."',
    ignoreWhen: "name and description use different languages/terms where the word overlap is coincidental",
    doNot: "Do not prepend the tool name 'for clarity' — that is exactly restated-name.",
    ifBlocked: "If the contract really is just the name (trivial getter), keep the short description and accept the warning.",
  },
  "mcp/missing-trigger": {
    message: "description has no usage triggers (use/when/if/return/example)",
    why: "The model picks a tool by its description: without 'when to use' and 'what it returns' markers it guesses from the name and picks the wrong sibling tool.",
    instead: "add an explicit use-when or return formulation, or a call example",
    write: 'description: "Deletes a file by path. Use only for user-confirmed deletions; returns the deleted path."',
    ignoreWhen: "descriptions under 3 words (mcp/restated-name covers those) or non-natural-language protocol identifiers",
    doNot: "Do not add 'use this tool' just to trip the marker — the trigger must be meaningful.",
    ifBlocked: "If behavior is obvious from the name and schema, accept the warning — this is an advisory rule.",
  },
  "mcp/name-inconsistent": {
    message: "tool names mix conventions (snake/kebab/camel) or differ only by punctuation/case",
    why: "Mixed naming conventions and confusable pairs (getUser/get_user) make the model call the wrong tool and break client-side completion.",
    instead: "unify all names under one convention (snake_case is the MCP default) and separate confusable pairs with distinct words",
    write: '"get_user_profile" instead of "getUserProfile" / "get-user-profile"',
    ignoreWhen: "a set intentionally aggregating tools from servers with foreign conventions (rare)",
    doNot: "Do not rename only some tools 'for beauty' — the convention must be uniform across the set.",
    ifBlocked: "If a name is an external contract you cannot change, record the warning and filter on the client side.",
  },
  "mcp/missing-param-desc": {
    message: "inputSchema properties lack descriptions — the model cannot tell what to pass",
    why: "A parameter without a description is just a name and a type: the model guesses the format (id or uuid? path or URL? locale?) and produces wrong arguments.",
    instead: "add a description to every property: format, allowed values, default",
    write: 'city: { type: "string", description: "City name, e.g. Berlin; not a city id" }',
    ignoreWhen: "self-evident schema service fields ($schema, nested enum labels) or a schema generated from a typed source",
    doNot: "Do not copy the parameter name into the description — 'userId: the user id' adds no semantics.",
    ifBlocked: "If the schema is generated and cannot be edited, add descriptions in a server-side wrapper.",
  },
  "mcp/oversized-definition": {
    message: "serialized tool definition exceeds the size limit (8 KiB by default)",
    why: "Huge definitions (description walls, dozens of parameters, nested schemas) burn context on every tools/list and invite client-side truncation.",
    instead: "compress the description, drop unused parameters, split variants into separate tools",
    write: "definition < 8 KiB: short description + only the parameters actually used",
    ignoreWhen: "a tool with a genuinely wide schema (arbitrary-field report generator) explicitly approved by the user",
    doNot: "Do not hide the size behind minified JSON or single-line walls — size is measured on serialization.",
    ifBlocked: "If schema width is an external API contract, raise the threshold via the maxBytes argument and record the decision.",
  },
}
export const MCP_LINT_DEFAULT_MAX_BYTES = 8 * 1024
const DESCRIPTION_MAX_CHARS = 500
const TRIGGER_MIN_WORDS = 3

const MARKETING_PHRASES = [
  "seamless", "seamlessly", "powerful", "powerfully", "revolutionary", "revolutionize", "revolutionized",
  "cutting-edge", "cutting edge", "state-of-the-art", "state of the art", "leverage", "leveraging", "leveraged",
  "supercharge", "supercharged", "game-changer", "game changer", "world-class", "best-in-class", "the best",
  "unlock", "unlocking", "unlocked", "unleash", "unleashing", "effortless", "effortlessly", "magical",
  "blazing-fast", "blazing fast", "next-generation", "next generation",
]
const MARKETING_RES = MARKETING_PHRASES.map((p) => [p, new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")}\\b`, "i")])

const TRIGGER_RE = new RegExp(
  "\\b(use|using|used|when|whenever|if|unless|until|while|before|after|during|instead|rather|" +
    "returns?|yield(?:s|ing)?|responds?|outputs?|produces?|e\\.g\\.|i\\.e\\.|such as|for example|" +
    "versus|vs\\.?|through|via|per|without|within|into|onto|upon|by|from|with|for|at|on|in|to|" +
    "and|or|not|no|never|only|all|any|each|every|both|whether|once|first|then|next|last|also|" +
    "as|is|are|was|were|be|been|it|its|this|that|these|those|you|your|we|our|they|their|" +
    "who|which|what|how|why|where|there|here|than|so|such|too|can|could|will|would|shall|should|may|might|must|" +
    "do|does|did|have|has|had)\\b|[:;]|->|→|⇒",
  "i",
)

const HIDDEN_RANGES = [
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2060],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
  [0xe0000, 0xe007f],
  [0xe0100, 0xe01ef],
]

function isHiddenCp(cp) {
  if (cp < 0x20) return cp !== 0x09 && cp !== 0x0a && cp !== 0x0d
  if (cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) return true
  return HIDDEN_RANGES.some(([a, b]) => cp >= a && cp <= b)
}

function hiddenChars(s) {
  const hits = []
  for (const ch of s) {
    const cp = ch.codePointAt(0)
    if (isHiddenCp(cp)) hits.push(`U+${cp.toString(16).toUpperCase().padStart(4, "0")}`)
    if (hits.length >= 3) break
  }
  return hits
}

const wordsOf = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z0-9]+/g) ?? []

const NAME_STOP = new Set(["tool", "use", "this", "the", "a", "an", "to", "for", "and", "of", "in", "on", "with", "by", "is", "are", "that", "it", "its", "as", "at", "or", "from"])

function nameStyle(name) {
  if (name.includes("_")) return "snake_case"
  if (name.includes("-")) return "kebab-case"
  if (/[A-Z]/.test(name)) return /^[A-Z]/.test(name) ? "PascalCase" : "camelCase"
  return "lowercase"
}

const confusableKey = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, "")

function push(findings, tool, index, rule, severity, reason) {
  const name = typeof tool.name === "string" && tool.name !== "" ? tool.name : `tools[${index}]`
  findings.push({ rel: name, rule, severity, lineNo: index + 1, lines: [], reason })
}

export function lintMcpTools(tools, { maxBytes = MCP_LINT_DEFAULT_MAX_BYTES } = {}) {
  const findings = []
  const named = tools.map((tool, index) => ({ tool, index })).filter(({ tool }) => tool !== null && typeof tool === "object" && !Array.isArray(tool))

  const styles = new Map()
  for (const { tool } of named) {
    if (typeof tool.name !== "string" || tool.name === "") continue
    const style = nameStyle(tool.name)
    if (!styles.has(style)) styles.set(style, [])
    styles.get(style).push(tool.name)
  }
  const counts = new Map()
  for (const [style, names] of styles) counts.set(style, names.length)
  let modalStyle = null
  let modalCount = 0
  for (const [style, count] of counts) {
    if (count > modalCount) {
      modalStyle = style
      modalCount = count
    }
  }
  if (modalCount < 2) modalStyle = null

  const confusable = new Map()
  for (const { tool } of named) {
    if (typeof tool.name !== "string") continue
    const key = confusableKey(tool.name)
    if (key === "") continue
    if (!confusable.has(key)) confusable.set(key, [])
    confusable.get(key).push(tool.name)
  }

  for (const { tool, index } of named) {
    const name = typeof tool.name === "string" ? tool.name : ""
    const description = typeof tool.description === "string" ? tool.description : ""

    const hidden = []
    if (name !== "") hidden.push(...hiddenChars(name).map((h) => `name ${h}`))
    if (description !== "") hidden.push(...hiddenChars(description).map((h) => `description ${h}`))
    if (hidden.length > 0) push(findings, tool, index, "mcp/hidden-chars", "error", hidden.join(", "))

    if (description !== "") {
      const reasons = []
      const charCount = [...description].length
      if (charCount > DESCRIPTION_MAX_CHARS) reasons.push(`${charCount} chars`)
      const marketing = MARKETING_RES.filter(([, re]) => re.test(description)).map(([p]) => `"${p}"`)
      if (marketing.length > 0) reasons.push(`marketing: ${marketing.slice(0, 3).join(", ")}`)
      if (reasons.length > 0) push(findings, tool, index, "mcp/verbose-description", "warning", reasons.join("; "))

      if (name !== "") {
        const nameWords = new Set(wordsOf(name))
        const descWords = wordsOf(description)
        const content = descWords.filter((w) => !nameWords.has(w) && !NAME_STOP.has(w))
        if (descWords.length > 0 && descWords.length <= 12 && content.length === 0) {
          push(findings, tool, index, "mcp/restated-name", "warning", `"${description.slice(0, 60)}"`)
        }
      }

      const wordCount = description.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
      if (wordCount >= TRIGGER_MIN_WORDS && !TRIGGER_RE.test(description)) {
        push(findings, tool, index, "mcp/missing-trigger", "warning", `${wordCount} words, no use/when/return cue`)
      }
    }

    if (name !== "" && styles.size > 1) {
      const style = nameStyle(name)
      if (modalStyle !== null && style !== modalStyle) {
        push(findings, tool, index, "mcp/name-inconsistent", "warning", `style "${style}" vs majority "${modalStyle}"`)
      }
      const key = confusableKey(name)
      const group = confusable.get(key)
      if (group !== undefined && group.length > 1) {
        const others = group.filter((n) => n !== name)
        if (others.length > 0) push(findings, tool, index, "mcp/name-inconsistent", "warning", `confusable with ${others.map((n) => `"${n}"`).join(", ")}`)
      }
    }

    const properties = tool.inputSchema !== null && typeof tool.inputSchema === "object" ? tool.inputSchema.properties : undefined
    if (properties !== null && typeof properties === "object" && !Array.isArray(properties)) {
      const missing = Object.keys(properties).filter((key) => {
        const prop = properties[key]
        return !(prop !== null && typeof prop === "object" && typeof prop.description === "string" && prop.description.trim() !== "")
      })
      if (missing.length > 0) {
        const shown = missing.slice(0, 5).join(", ") + (missing.length > 5 ? `, +${missing.length - 5}` : "")
        push(findings, tool, index, "mcp/missing-param-desc", "warning", `no description: ${shown}`)
      }
    }

    const bytes = Buffer.byteLength(JSON.stringify(tool), "utf8")
    if (bytes > maxBytes) push(findings, tool, index, "mcp/oversized-definition", "warning", `${bytes} bytes > ${maxBytes}`)
  }

  return findings
}
