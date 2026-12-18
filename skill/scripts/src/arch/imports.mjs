import { readAuxText } from "../ops/file-state/aux-text.mjs"
import { dirname, extname, join, posix, resolve } from "node:path"
import { toRel } from "../runtime/paths.mjs"

const JS_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]
const JS_EXT_SET = new Set(JS_EXTS)

function stripJsonComments(text) {
  let out = ""
  let inStr = false
  let esc = false
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    const nxt = text[i + 1]
    if (inStr) {
      out += ch
      if (esc) esc = false
      else if (ch === "\\") esc = true
      else if (ch === '"') inStr = false
      i++
      continue
    }
    if (ch === '"') {
      inStr = true
      out += ch
      i++
    } else if (ch === "/" && nxt === "/") {
      while (i < text.length && text[i] !== "\n") i++
    } else if (ch === "/" && nxt === "*") {
      i += 2
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++
      i += 2
    } else {
      out += ch
      i++
    }
  }
  return out.replace(/,\s*([}\]])/g, "$1")
}

export function parseTsConfigText(text) {
  try {
    const parsed = JSON.parse(stripJsonComments(text))
    const opts = parsed?.compilerOptions ?? {}
    const baseUrl = typeof opts.baseUrl === "string" ? opts.baseUrl : "."
    const paths = typeof opts.paths === "object" && opts.paths !== null ? opts.paths : {}
    const entries = []
    for (const [pattern, targets] of Object.entries(paths)) {
      if (!Array.isArray(targets) || targets.length === 0) continue
      const star = pattern.indexOf("*")
      entries.push({
        prefix: star === -1 ? pattern : pattern.slice(0, star),
        suffix: star === -1 ? "" : pattern.slice(star + 1),
        hasWildcard: star !== -1,
        targets: targets.filter((t) => typeof t === "string"),
      })
    }
    return { baseUrl, entries }
  } catch {
    return { baseUrl: ".", entries: [] }
  }
}

export function loadTsConfigPaths(root) {
  for (const name of ["tsconfig.json", "jsconfig.json"]) {
    const p = join(root, name)
    const input = readAuxText(p, `architecture metadata ${name}`)
    if (input === null) continue
    return parseTsConfigText(input.text)
  }
  return { baseUrl: ".", entries: [] }
}

function probeTsConfigDir(root, dir) {
  for (const name of ["tsconfig.json", "jsconfig.json"]) {
    const p = dir === "." ? join(root, name) : join(root, dir, name)
    const input = readAuxText(p, `architecture metadata ${dir}/${name}`)
    if (input === null) continue
    return parseTsConfigText(input.text)
  }
  return null
}

// nearest tsconfig wins per file: probe each ancestor chain once, monorepo packages shadow the root config
export function discoverTsScopes(root, relFiles) {
  const scopes = new Map()
  const probed = new Set()
  for (const rel of relFiles) {
    let dir = posix.dirname(rel)
    while (!probed.has(dir)) {
      probed.add(dir)
      const config = probeTsConfigDir(root, dir)
      if (config !== null) scopes.set(dir, config)
      if (dir === ".") break
      dir = posix.dirname(dir)
    }
  }
  return scopes
}

export function loadGoModule(root) {
  const p = join(root, "go.mod")
  const input = readAuxText(p, "architecture metadata go.mod")
  if (input === null) return null
  const m = /^module\s+(\S+)/m.exec(input.text)
  return m ? m[1] : null
}

function stripCCommentsPreserveLines(text) {
  let out = ""
  let quote = null
  let esc = false
  let i = 0
  let prevNonSpace = ""
  while (i < text.length) {
    const ch = text[i]
    const nxt = text[i + 1]
    if (quote !== null) {
      out += ch
      if (esc) {
        esc = false
      } else if (ch === "\\") {
        esc = true
      } else if (ch === quote || (quote !== "`" && ch === "\n")) {
        quote = null
      }
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch
      out += ch
      prevNonSpace = ch
      i++
    } else if (ch === "/" && nxt === "/") {
      while (i < text.length && text[i] !== "\n") i++
    } else if (ch === "/" && nxt === "*") {
      i += 2
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") out += "\n"
        i++
      }
      i += 2
    } else if (ch === "/" && "(=,:[!&|?;{}\n".includes(prevNonSpace)) {
      out += ch
      i++
      let inClass = false
      while (i < text.length && text[i] !== "\n") {
        const rc = text[i]
        out += rc
        if (rc === "\\") {
          i++
          if (i < text.length) out += text[i]
        } else if (rc === "[") {
          inClass = true
        } else if (rc === "]") {
          inClass = false
        } else if (rc === "/" && !inClass) {
          i++
          break
        }
        i++
      }
      prevNonSpace = "/"
    } else {
      out += ch
      if (!/\s/.test(ch)) prevNonSpace = ch
      else if (ch === "\n") prevNonSpace = "\n"
      i++
    }
  }
  return out
}

function countSymbols(clause) {
  if (!clause) return 1
  const brace = /\{([^}]*)\}/.exec(clause)
  if (brace) {
    const items = brace[1]
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "" && !s.startsWith("type "))
    return Math.max(1, items.length)
  }
  return 1
}

function parseSymbolNames(clause) {
  if (!clause) return []
  const brace = /\{([^}]*)\}/.exec(clause)
  if (brace) {
    return brace[1]
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "" && !s.startsWith("type "))
      .map((s) => s.split(/\s+as\s+/i)[0].trim())
  }
  const def = /^\s*([A-Za-z_$][\w$]*)/.exec(clause)
  return def ? [def[1]] : []
}

function extractJsImports(text) {
  const clean = stripCCommentsPreserveLines(text)
  const out = []
  const tokens = []
  let lineNo = 1
  let i = 0
  while (i < clean.length) {
    const ch = clean[i]
    if (ch === "\n") {
      lineNo++
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const startLine = lineNo
      const quote = ch
      let val = ""
      i++
      let esc = false
      while (i < clean.length) {
        const c = clean[i]
        if (c === "\n") {
          lineNo++
          if (quote !== "`" && !esc) {
            i++
            break
          }
        }
        if (esc) {
          val += c
          esc = false
          i++
          continue
        }
        if (c === "\\") {
          esc = true
          i++
          continue
        }
        if (c === quote) {
          i++
          break
        }
        val += c
        i++
      }
      tokens.push({ type: quote === "`" ? "tpl" : "str", value: val, lineNo: startLine })
      continue
    }
    if (ch === "/") {
      const prevTok = tokens[tokens.length - 1]
      const canRegex = !prevTok || (prevTok.type === "punc" && "(=,:[!&|?;{".includes(prevTok.value)) || (prevTok.type === "id" && prevTok.value === "return")
      if (canRegex) {
        i++
        let inClass = false
        while (i < clean.length && clean[i] !== "\n") {
          if (clean[i] === "\\") i += 2
          else if (clean[i] === "[") { inClass = true; i++ }
          else if (clean[i] === "]") { inClass = false; i++ }
          else if (clean[i] === "/" && !inClass) { i++; break }
          else i++
        }
        while (i < clean.length && /[a-z]/i.test(clean[i])) i++
        tokens.push({ type: "re", value: "/re/", lineNo })
        continue
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1
      while (end < clean.length && /[\w$]/.test(clean[end])) end++
      tokens.push({ type: "id", value: clean.slice(i, end), lineNo })
      i = end
      continue
    }
    if (!/\s/.test(ch)) {
      tokens.push({ type: "punc", value: ch, lineNo })
    }
    i++
  }

  // Relative specifiers may legally contain spaces (`./b file.ts`); bare whitespace specs cannot resolve to a package in practice, newlines never legitimate.
  const validSpec = (s) => {
    if (typeof s !== "string" || s.length === 0 || /[\r\n]/.test(s)) return false
    if (/[\s]/.test(s)) return s.startsWith("./") || s.startsWith("../")
    return true
  }

  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t]
    const prev = t > 0 ? tokens[t - 1] : null
    if (tok.type === "id" && (tok.value === "import" || tok.value === "export")) {
      if (prev && (prev.value === "." || prev.value === ":")) continue
      const next = tokens[t + 1]
      if (!next) continue
      if (tok.value === "import" && next.type === "str") {
        if (validSpec(next.value)) out.push({ spec: next.value, lineNo: tok.lineNo, kind: "import", weight: 1, symbols: [] })
        continue
      }
      if (tok.value === "import" && next.value === "(") {
        const arg = tokens[t + 2]
        if (arg && arg.type === "str" && validSpec(arg.value)) {
          out.push({ spec: arg.value, lineNo: tok.lineNo, kind: "dynamic-import", weight: 1, symbols: [] })
        }
        continue
      }
      let isType = false
      let cursor = t + 1
      // `import type from`/`import type ,` are value imports of a default binding named `type` per TS grammar lookahead
      if (tokens[cursor]?.type === "id" && tokens[cursor].value === "type" && tokens[cursor + 1]?.value !== "from" && tokens[cursor + 1]?.value !== ",") {
        isType = true
        cursor++
      }
      // JS/TS re-exports (`export ... from "..."`) only begin with `export *` or `export {`
      if (tok.value === "export") {
        const firstAfter = tokens[cursor]?.value
        if (firstAfter !== "*" && firstAfter !== "{") continue
      }
      const clauseParts = []
      let foundFrom = -1
      for (let k = cursor; k < Math.min(tokens.length, cursor + 500); k++) {
        const cur = tokens[k]
        if (cur.value === ";" || cur.value === "=") break
        if (cur.type === "id" && cur.value === "from" && tokens[k + 1]?.type === "str") {
          foundFrom = k
          break
        }
        clauseParts.push(cur.value)
      }
      if (foundFrom !== -1 && !isType && validSpec(tokens[foundFrom + 1].value)) {
        const clause = clauseParts.join(" ")
        const trimmed = clause.trim()
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
          const items = trimmed
            .slice(1, -1)
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s !== "")
          if (items.length > 0 && items.every((s) => /^type\s+/.test(s))) continue
        }
        out.push({
          spec: tokens[foundFrom + 1].value,
          lineNo: tok.lineNo,
          kind: tok.value,
          weight: countSymbols(clause),
          symbols: parseSymbolNames(clause),
        })
      }
    } else if (tok.type === "id" && tok.value === "require" && (!prev || prev.value !== ".")) {
      if (tokens[t + 1]?.value === "(" && tokens[t + 2]?.type === "str" && tokens[t + 3]?.value === ")" && validSpec(tokens[t + 2].value)) {
        out.push({ spec: tokens[t + 2].value, lineNo: tok.lineNo, kind: "require", weight: 1, symbols: [] })
      }
    }
  }

  return out
}

function extractPyImports(text) {
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const out = []
  let typeCheckIndent = null
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const trimmed = raw.trim()
    if (trimmed === "" || trimmed.startsWith("#")) continue
    const indent = raw.match(/^\s*/)[0].length
    if (typeCheckIndent !== null) {
      if (indent > typeCheckIndent) continue
      typeCheckIndent = null
    }
    if (/^if\s+(?:typing\.)?TYPE_CHECKING\s*:/.test(trimmed)) {
      typeCheckIndent = indent
      continue
    }
    const fromM = /^from\s+(\.+[A-Za-z0-9_.]*|[A-Za-z_][A-Za-z0-9_.]*)\s+import\s+(.+)/.exec(trimmed)
    if (fromM) {
      const symbols = fromM[2]
        .replace(/[()]/g, "")
        .split(",")
        .map((s) => s.trim().split(/\s+as\s+/)[0])
        .filter((s) => s !== "" && !s.startsWith("#"))
      out.push({ spec: fromM[1], lineNo: i + 1, kind: "from", weight: Math.max(1, symbols.length), symbols })
      continue
    }
    const impM = /^import\s+([A-Za-z_][A-Za-z0-9_.,\s]*)/.exec(trimmed)
    if (impM) {
      for (const part of impM[1].split(",")) {
        const mod = part.trim().split(/\s+as\s+/)[0].trim()
        if (mod !== "" && !mod.startsWith("#")) {
          out.push({ spec: mod, lineNo: i + 1, kind: "import", weight: 1, symbols: [mod] })
        }
      }
    }
  }
  return out
}

function extractGoImports(text) {
  const clean = stripCCommentsPreserveLines(text)
  const lines = clean.split("\n")
  const out = []
  let inBlock = false
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (!inBlock) {
      const single = /^import\s+(?:[A-Za-z_.\w]*\s+)?"([^"]+)"/.exec(trimmed)
      if (single) {
        out.push({ spec: single[1], lineNo: i + 1, kind: "import", weight: 1, symbols: [] })
        continue
      }
      if (/^import\s*\($/.test(trimmed)) {
        inBlock = true
      }
    } else {
      if (trimmed.startsWith(")")) {
        inBlock = false
        continue
      }
      const m = /^(?:[A-Za-z_.\w]*\s+)?"([^"]+)"/.exec(trimmed)
      if (m) out.push({ spec: m[1], lineNo: i + 1, kind: "import", weight: 1, symbols: [] })
    }
  }
  return out
}

function extractRustImports(text) {
  const clean = stripCCommentsPreserveLines(text)
  const lines = clean.split("\n")
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    const modM = /^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*;/.exec(trimmed)
    if (modM) {
      out.push({ spec: `mod::${modM[1]}`, lineNo: i + 1, kind: "mod", weight: 1, symbols: [modM[1]] })
      continue
    }
    const useM = /^(?:pub(?:\([^)]*\))?\s+)?use\s+((?:crate|super|self)(?:::[A-Za-z_]\w*)+)/.exec(trimmed)
    if (useM) {
      out.push({ spec: useM[1], lineNo: i + 1, kind: "use", weight: 1, symbols: [useM[1].split("::").pop()] })
      continue
    }
    const extUseM = /^(?:pub(?:\([^)]*\))?\s+)?use\s+(?:::)?([A-Za-z_]\w*)::/.exec(trimmed)
    if (extUseM && !["crate", "super", "self"].includes(extUseM[1])) {
      out.push({ spec: `ext::${extUseM[1]}`, lineNo: i + 1, kind: "ext-use", weight: 1, symbols: [extUseM[1]] })
      continue
    }
    const extCrateM = /^extern\s+crate\s+([A-Za-z_]\w*)\s*;/.exec(trimmed)
    if (extCrateM) {
      out.push({ spec: `ext::${extCrateM[1]}`, lineNo: i + 1, kind: "ext-use", weight: 1, symbols: [extCrateM[1]] })
    }
  }
  return out
}

export function extractRawImports(rel, text) {
  const ext = extname(rel).toLowerCase()
  if (JS_EXT_SET.has(ext)) return { lang: "js", imports: extractJsImports(text) }
  if (ext === ".py" || ext === ".pyi") return { lang: "py", imports: extractPyImports(text) }
  if (ext === ".go") return { lang: "go", imports: extractGoImports(text) }
  if (ext === ".rs") return { lang: "rs", imports: extractRustImports(text) }
  return { lang: null, imports: [] }
}

function tryResolveJsPath(absBase, fileSet, root) {
  const check = (candidate) => {
    const rel = toRel(root, candidate)
    return fileSet.has(rel) ? rel : null
  }
  const direct = check(absBase)
  if (direct) return direct
  const ext = extname(absBase).toLowerCase()
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs" || ext === ".jsx") {
    const stem = absBase.slice(0, -ext.length)
    const tsMap = ext === ".mjs" ? [".mts", ".mjs"] : ext === ".cjs" ? [".cts", ".cjs"] : ext === ".jsx" ? [".tsx", ".jsx"] : [".ts", ".tsx", ".js", ".jsx"]
    for (const alt of tsMap) {
      const hit = check(stem + alt)
      if (hit) return hit
    }
  }
  for (const e of JS_EXTS) {
    const hit = check(absBase + e)
    if (hit) return hit
  }
  for (const e of JS_EXTS) {
    const hit = check(join(absBase, "index" + e))
    if (hit) return hit
  }
  return null
}

function tsScopeForFile(fromRel, ctx) {
  const scopes = ctx.tsScopes
  if (scopes instanceof Map && scopes.size > 0) {
    let dir = posix.dirname(fromRel)
    while (true) {
      const scope = scopes.get(dir)
      if (scope !== undefined) return { dir, ...scope }
      if (dir === ".") break
      dir = posix.dirname(dir)
    }
  }
  if (ctx.tsPaths) return { dir: ".", ...ctx.tsPaths }
  return null
}

function resolveJsImport(fromRel, spec, ctx) {
  const { root, fileSet } = ctx
  if (spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..") {
    const absTarget = resolve(root, dirname(fromRel), spec)
    return tryResolveJsPath(absTarget, fileSet, root)
  }
  const scope = tsScopeForFile(fromRel, ctx)
  if (scope && scope.entries.length > 0) {
    const base = scope.dir === "." ? scope.baseUrl : posix.join(scope.dir, scope.baseUrl)
    for (const entry of scope.entries) {
      if (entry.hasWildcard) {
        if (spec.startsWith(entry.prefix) && spec.endsWith(entry.suffix)) {
          const mid = spec.slice(entry.prefix.length, spec.length - entry.suffix.length)
          for (const target of entry.targets) {
            const replaced = target.replace("*", mid)
            const absTarget = resolve(root, base, replaced)
            const hit = tryResolveJsPath(absTarget, fileSet, root)
            if (hit) return hit
          }
        }
      } else if (spec === entry.prefix) {
        for (const target of entry.targets) {
          const absTarget = resolve(root, base, target)
          const hit = tryResolveJsPath(absTarget, fileSet, root)
          if (hit) return hit
        }
      }
    }
  }
  return null
}

function resolvePyImport(fromRel, spec, ctx) {
  const { fileSet } = ctx
  const checkPy = (modPath) => {
    const norm = modPath.replace(/^\/+/, "")
    if (fileSet.has(norm + ".py")) return norm + ".py"
    if (fileSet.has(norm + "/__init__.py")) return norm + "/__init__.py"
    return null
  }
  if (spec.startsWith(".")) {
    let dots = 0
    while (dots < spec.length && spec[dots] === ".") dots++
    const rest = spec.slice(dots).replaceAll(".", "/")
    let dir = posix.dirname(fromRel)
    for (let k = 1; k < dots; k++) dir = posix.dirname(dir)
    const base = dir === "." ? rest : rest ? posix.join(dir, rest) : dir
    return checkPy(base)
  }
  const slash = spec.replaceAll(".", "/")
  const hit = checkPy(slash)
  if (hit) return hit
  return checkPy("src/" + slash)
}

function resolveGoImport(spec, ctx) {
  const { goModule, goPkgEntry } = ctx
  if (!goModule || !spec.startsWith(goModule)) return null
  const sub = spec === goModule ? "." : spec.slice(goModule.length + 1)
  return goPkgEntry.get(sub) ?? null
}

function resolveRustImport(fromRel, spec, ctx) {
  const { fileSet } = ctx
  const dir = posix.dirname(fromRel)
  const checkMod = (base) => {
    if (fileSet.has(base + ".rs")) return base + ".rs"
    if (fileSet.has(base + "/mod.rs")) return base + "/mod.rs"
    return null
  }
  if (spec.startsWith("mod::")) {
    const name = spec.slice(5)
    const stem = posix.basename(fromRel, ".rs")
    const parentDir = stem === "mod" || stem === "lib" || stem === "main" ? dir : posix.join(dir, stem)
    const base = parentDir === "." ? name : posix.join(parentDir, name)
    return checkMod(base)
  }
  const parts = spec.split("::")
  if (parts[0] === "crate" && parts.length >= 2) {
    const srcRoot = fromRel.includes("/src/") ? fromRel.slice(0, fromRel.indexOf("/src/") + 4) : fromRel.startsWith("src/") ? "src" : "."
    for (let len = parts.length; len >= 2; len--) {
      const sub = parts.slice(1, len).join("/")
      const base = srcRoot === "." ? sub : `${srcRoot}/${sub}`
      const hit = checkMod(base)
      if (hit && hit !== fromRel) return hit
    }
  } else if (parts[0] === "super" && parts.length >= 2) {
    const parent = posix.dirname(dir)
    const sub = parts[1]
    const base = parent === "." ? sub : posix.join(parent, sub)
    const hit = checkMod(base)
    if (hit && hit !== fromRel) return hit
  }
  return null
}

export function buildImportContext(root, relFiles) {
  const fileSet = new Set(relFiles)
  const tsPaths = loadTsConfigPaths(root)
  const tsScopes = discoverTsScopes(root, relFiles)
  const goModule = loadGoModule(root)
  const goPkgEntry = new Map()
  for (const rel of relFiles) {
    if (rel.endsWith(".go") && !rel.endsWith("_test.go")) {
      const dir = posix.dirname(rel)
      if (!goPkgEntry.has(dir)) goPkgEntry.set(dir, rel)
    }
  }
  return { root, fileSet, tsPaths, tsScopes, goModule, goPkgEntry }
}

export function resolveLocalImport(fromRel, lang, spec, ctx) {
  if (lang === "js") return resolveJsImport(fromRel, spec, ctx)
  if (lang === "py") return resolvePyImport(fromRel, spec, ctx)
  if (lang === "go") return resolveGoImport(spec, ctx)
  if (lang === "rs") return resolveRustImport(fromRel, spec, ctx)
  return null
}

export function detectBarrelTarget(rel, text, ctx) {
  const ext = extname(rel).toLowerCase()
  if (!JS_EXT_SET.has(ext)) return null
  const clean = stripCCommentsPreserveLines(text).trim()
  if (clean === "") return null
  const lines = clean.split("\n").map((l) => l.trim()).filter((l) => l !== "")
  if (lines.length === 0) return null
  const exportRe = /^export\s+(?:\*|\{[^}]+\})\s+from\s+["']([^"']+)["'];?$/
  const targets = []
  for (const line of lines) {
    const m = exportRe.exec(line)
    if (!m) return null
    const resolved = resolveJsImport(rel, m[1], ctx)
    if (resolved) targets.push(resolved)
  }
  return targets.length > 0 ? targets : null
}
