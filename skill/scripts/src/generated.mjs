import { isAbsolute, join } from "node:path"
import { readOptionalUtf8File } from "./ops/file-state/text-snapshot.mjs"
import { GEN_HEADER_LAX, GEN_HEADER_STRICT, GEN_NAME_SAFE } from "./markers.mjs"
import { isExcludedPath } from "./runtime/paths.mjs"
import { commentLines, profileFor } from "./profiles.mjs"

// header markers are comments; matching raw source would exempt any file that merely quotes the patterns
function headerText(relPath, text) {
  return commentLines(text.split("\n", 10), profileFor(relPath) ?? undefined).join("\n")
}

// bundler output is machine-shaped: a few very long minified lines dominate; hand-written code stays short
export function looksBundled(text) {
  const head = text.split("\n", 100)
  let longLines = 0
  for (const line of head) {
    if (line.length >= 4000) return true
    if (line.length >= 800) longLines++
  }
  return longLines >= 3
}

export function isGeneratedFile(relPath, text, extra) {
  if (extra?.scanGenerated === true) return false
  const base = relPath.split(/[\\/]/).pop() ?? ""
  if (GEN_NAME_SAFE.test(base)) return true
  if (extra?.gitattr != null && extra.gitattr(relPath)) return true
  if (isExcludedPath(relPath, extra?.cfgPaths ?? [])) return true
  const head = headerText(relPath, text)
  if (GEN_HEADER_STRICT.test(head)) return true
  if (GEN_HEADER_LAX.every((re) => re.test(head))) return true
  return looksBundled(text)
}
function gitattrGlobTokens(p) {
  const tokens = []
  for (let i = 0; i < p.length; i++) {
    if (p[i] === "*" && p[i + 1] === "*") { tokens.push("**"); i++ }
    else tokens.push(p[i])
  }
  return tokens
}

// `*`/`?` stay in a segment, `**` crosses `/` except line terminators; slash-less patterns match at any boundary.
function gitattrGlobMatchTokens(p, tokens, rel) {
  let previous = new Uint8Array(rel.length + 1)
  previous[0] = 1
  if (!p.includes("/")) for (let i = 0; i < rel.length; i++) if (rel[i] === "/") previous[i + 1] = 1
  for (const token of tokens) {
    const next = new Uint8Array(rel.length + 1)
    if (token === "*" || token === "**") next[0] = previous[0]
    for (let i = 1; i <= rel.length; i++) {
      if (token === "*" || token === "**") next[i] = previous[i] || (next[i - 1] && (token === "**" ? !/[\n\r\u2028\u2029]/.test(rel[i - 1]) : rel[i - 1] !== "/")) ? 1 : 0
      else if (previous[i - 1] && (token === "?" ? rel[i - 1] !== "/" : token === rel[i - 1])) next[i] = 1
    }
    previous = next
  }
  return previous[rel.length] === 1
}

export function gitattrGlobMatch(pattern, rel) {
  const p = pattern.replace(/^\//, "")
  return gitattrGlobMatchTokens(p, gitattrGlobTokens(p), rel)
}
function parseGitattrGeneratedEntries(text) {
  if (text.includes("\0")) throw new Error(".gitattributes contains NUL")
  const res = []
  for (const raw of text.replace(/^\ufeff/, "").split(/\r?\n/)) {
    const line = raw.trim()
    if (line === "" || line.startsWith("#")) continue
    const parts = line.split(/\s+/)
    if (parts[0].startsWith("!") || parts[0].startsWith("[attr]")) continue
    const attrs = parts.slice(1).filter((a) => /^(?:[-!]?linguist-(?:generated|vendored)|linguist-(?:generated|vendored)=.*)$/.test(a))
    if (attrs.length === 0) continue
    if (parts[0].length > 512 || res.length >= 1024) throw new Error(".gitattributes generated patterns exceed limits")
    const last = attrs.at(-1)
    const pattern = parts[0].replace(/^\//, "")
    res.push({ pattern, tokens: gitattrGlobTokens(pattern), generated: last === "linguist-generated" || last === "linguist-generated=true" || last === "linguist-vendored" || last === "linguist-vendored=true" })
  }
  return res
}
// nestedExists(dir) reports a nested .gitattributes in a parent directory; presence alone
// disables the root-pattern exemption, so the matcher never parses nested content
export function gitattrMatcherFromText(text, nestedExists) {
  const res = parseGitattrGeneratedEntries(text)
  if (res.length === 0) return null
  const nested = new Map()
  return (rel) => {
    let budget = 4 * 1024 * 1024, generated = false
    for (const { pattern, tokens, generated: value } of res) {
      budget -= (tokens.length + 1) * (rel.length + 1)
      if (budget < 0) throw new Error(".gitattributes pattern matching exceeds work limit")
      if (gitattrGlobMatchTokens(pattern, tokens, rel)) generated = value
    }
    if (!generated) return false
    const parts = rel.split("/")
    if (isAbsolute(rel) || parts.length > 129 || parts.some((part) => part === "" || part === "." || part === "..") || (process.platform === "win32" && rel.includes("\\"))) return false
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/")
      if (!nested.has(dir)) {
        if (nested.size >= 10000) throw new Error("nested .gitattributes exceeds directory limit")
        nested.set(dir, nestedExists(dir))
      }
      if (nested.get(dir)) return false
    }
    return true
  }
}
export function loadGitattributesGenerated(root) {
  const path = join(root, ".gitattributes")
  const input = readOptionalUtf8File(path, ".gitattributes")
  if (input === null) return null
  let nestedBytes = 0
  return gitattrMatcherFromText(input.text, (dir) => {
    const nestedInput = readOptionalUtf8File(join(root, dir, ".gitattributes"), `nested .gitattributes ${dir}`)
    if (nestedInput === null) return false
    nestedBytes += nestedInput.snapshot.bytes.length
    if (nestedBytes > 16 * 1024 * 1024 || nestedInput.text.includes("\0")) throw new Error("nested .gitattributes exceeds limits or contains NUL")
    return true
  })
}
export function genContext(root, config) {
  return { gitattr: loadGitattributesGenerated(root), cfgPaths: config?.generatedPaths ?? [], scanGenerated: config?.scanGenerated === true }
}
