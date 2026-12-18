import { execFileSync } from "node:child_process"
import { posix, resolve } from "node:path"
import { compileGlob, isExcludedPath, toRel } from "../runtime/paths.mjs"
import { PROFILES, profileFor } from "../profiles.mjs"
import { cutInlineComment, makeLineClassifier, stripQuotedLiterals } from "../runtime/classify.mjs"
import { readScannable } from "../runtime/diskio.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { collectFiles, GIT_OPTIONS, isProcessLimitError } from "../runtime/git.mjs"
import { createPaint, drawBar, drawCircle } from "../runtime/picture.mjs"
import { sanitizeQuotedSnippet } from "../runtime/report.mjs"
import { coversCycleKey, findSccs, shortestCycle } from "./graph.mjs"
import { buildImportContext, detectBarrelTarget, extractRawImports, resolveLocalImport } from "./imports.mjs"
import { checkForbiddenCapabilities, checkHotspotRot } from "./advanced.mjs"

export const DEFAULT_MAX_FILE_SLOC = 1000
export const DEFAULT_MAX_DIR_ENTRIES = 15
export const DEFAULT_MAX_FUNCTION_SLOC = 150

// Picture labels embed repo-controlled filenames/symbols; newlines must die here because stripControlChars preserves them for layout.
const picLabel = (text) => sanitizeQuotedSnippet(text, 60)

export function countSloc(lines, profile) {
  const classify = makeLineClassifier(profile)
  let sloc = 0
  for (const raw of lines) {
    if (classify(raw) === "code" && raw.trim() !== "") sloc++
  }
  return sloc
}

function cleanedCodeLine(raw, profile) {
  return cutInlineComment(stripQuotedLiterals(raw), profile)
}

// per-line stripping cannot see multi-line template literals; track quote state across lines
function cleanJsCodeLines(lines, kinds, profile) {
  const prefixes = profile?.prefixes ?? []
  const hasLineComment = prefixes.includes("//")
  const hasBlockComment = prefixes.includes("/*")
  const out = new Array(lines.length).fill("")
  let state = null
  let esc = false
  for (let i = 0; i < lines.length; i++) {
    if (kinds[i] !== "code") continue
    const raw = lines[i]
    let buf = ""
    for (let j = 0; j < raw.length; j++) {
      const ch = raw[j]
      if (state !== null) {
        buf += " "
        if (esc) esc = false
        else if (ch === "\\") esc = true
        else if (ch === state) state = null
        continue
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        state = ch
        buf += " "
        continue
      }
      if (hasLineComment && ch === "/" && raw[j + 1] === "/") break
      if (hasBlockComment && ch === "/" && raw[j + 1] === "*") break
      buf += ch
    }
    if (state === "'" || state === '"') state = null
    out[i] = buf
  }
  return out
}

const PY_FUNCTION_START_RE = /^\s*(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(/
const JS_FUNCTION_RE = /\bfunction\s*(?:[A-Za-z_$][\w$]*\s*)?\(/
const JS_ARROW_RE = /=>\s*\{/
const METHOD_TAIL_RE = /([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\s*\([^;]*\)\s*(?:(?::|->)\s*[^{};]+?)?\{\s*$/
const GO_FUNCTION_RE = /\bfunc\s*(?:\(|[A-Za-z_])/
const RUST_FUNCTION_RE = /\bfn\s+[A-Za-z_]\w*\s*(?:<[^>]*>)?\s*\(/
const KOTLIN_FUNCTION_RE = /\bfun\s+[A-Za-z_]\w*/
const SWIFT_FUNCTION_RE = /\bfunc\s+[A-Za-z_]\w*/
const SCALA_FUNCTION_RE = /\bdef\s+[A-Za-z_]\w*/

const LONG_FUNCTION_KEYWORDS = new Set(
  "if for while switch catch return else do try finally new typeof sizeof delete void throw case default break continue yield await match loop unsafe impl trait struct enum class interface object namespace mod use let const var val fun def fn func function import export from as in of is when go defer select package type typealias extension protocol where some any nil self this super true false null none lambda with by it end begin then elsif unless until repeat rescue ensure module require include quote unquote macro_rules asm mut ref move async dyn box abstract final sealed open internal private protected public inline extern suspend tailrec infix operator data annotation companion init constructor get set out params base readonly declare keyof override virtual friend constexpr explicit static union crate instanceof".split(
    " ",
  ),
)

const BRACE_GROUP_RES = {
  js: [JS_FUNCTION_RE, JS_ARROW_RE],
  go: [GO_FUNCTION_RE],
  cfamily: [RUST_FUNCTION_RE, KOTLIN_FUNCTION_RE, SWIFT_FUNCTION_RE, SCALA_FUNCTION_RE],
}

function longFunctionGroup(profile) {
  if (profile === PROFILES.py) return "py"
  if (profile === PROFILES.jsfamily || profile === PROFILES.vue || profile === PROFILES.php) return "js"
  if (profile === PROFILES.golang) return "go"
  if (profile === PROFILES.cfamily) return "cfamily"
  return null
}

function leadingWidth(text) {
  return (text.match(/^\s*/) ?? [""])[0].length
}

function bracketDelta(text) {
  let d = 0
  for (const ch of text) {
    if (ch === "(" || ch === "[" || ch === "{") d++
    else if (ch === ")" || ch === "]" || ch === "}") d--
  }
  return d
}

function braceFunctionEnd(cleaned, kinds, start, fromIndex) {
  let paren = 0
  let brace = 0
  let opened = false
  for (let i = start; i < cleaned.length; i++) {
    if (kinds[i] !== "code") continue
    const text = cleaned[i]
    const c0 = i === start ? fromIndex : 0
    for (let c = c0; c < text.length; c++) {
      const ch = text[c]
      if (ch === "(" || ch === "[") paren++
      else if (ch === ")" || ch === "]") paren--
      else if (ch === "{") {
        if (paren === 0) {
          opened = true
          brace++
        }
      } else if (ch === "}" && paren === 0 && opened) {
        brace--
        if (brace === 0) return i
      }
    }
  }
  return -1
}

function pyFunctionEnd(cleaned, kinds, start) {
  const defIndent = leadingWidth(cleaned[start])
  let depth = bracketDelta(cleaned[start])
  let end = start
  for (let j = start + 1; j < cleaned.length; j++) {
    if (kinds[j] !== "code") continue
    const ind = leadingWidth(cleaned[j])
    if (ind <= defIndent && depth === 0) break
    depth += bracketDelta(cleaned[j])
    end = j
  }
  return end
}

function countCodeSloc(kinds, from, to) {
  let n = 0
  for (let i = from; i <= to; i++) if (kinds[i] === "code") n++
  return n
}

export function findLongFunctions(text, profile, maxFunctionLines) {
  const group = longFunctionGroup(profile)
  if (group === null) return []
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const classify = makeLineClassifier(profile)
  const kinds = lines.map(classify)
  const cleaned =
    group === "js"
      ? cleanJsCodeLines(lines, kinds, profile)
      : lines.map((raw, i) => (kinds[i] === "code" ? cleanedCodeLine(raw, profile) : ""))
  const hits = []
  for (let i = 0; i < lines.length; i++) {
    if (kinds[i] !== "code") continue
    const text = cleaned[i]
    let end = -1
    if (group === "py") {
      if (!PY_FUNCTION_START_RE.test(text)) continue
      end = pyFunctionEnd(cleaned, kinds, i)
    } else {
      let m = null
      for (const re of BRACE_GROUP_RES[group]) {
        const mm = re.exec(text)
        if (mm !== null) {
          m = mm
          break
        }
      }
      if (m === null && group !== "go") {
        const mm = METHOD_TAIL_RE.exec(text)
        if (mm !== null && !LONG_FUNCTION_KEYWORDS.has(mm[1].toLowerCase())) m = mm
      }
      if (m === null) continue
      end = braceFunctionEnd(cleaned, kinds, i, m.index)
      if (end === -1) continue
    }
    const sloc = countCodeSloc(kinds, i, end)
    if (sloc > maxFunctionLines) hits.push({ lineNo: i + 1, sloc, endLineNo: end + 1 })
  }
  return hits.filter((a) => !hits.some((b) => b.lineNo < a.lineNo && b.endLineNo >= a.endLineNo))
}

function matchLayer(rel, layers) {
  for (const layer of layers) {
    if (layer.res.some((re) => re.test(rel))) return layer
  }
  return null
}

function normalizeLayers(rawLayers) {
  if (!Array.isArray(rawLayers) || rawLayers.length === 0) return []
  return rawLayers
    .filter((l) => l && typeof l.name === "string" && (typeof l.match === "string" || Array.isArray(l.match)))
    .map((l) => ({
      name: l.name,
      res: (Array.isArray(l.match) ? l.match : [l.match]).map(compileGlob),
      allow: new Set(Array.isArray(l.allow) ? l.allow : []),
    }))
}

export function isDeslopPleaseAvailable() {
  try {
    execFileSync("deslop-please", ["--version"], { ...GIT_OPTIONS, stdio: "ignore" })
    return true
  } catch (error) {
    if (isProcessLimitError(error)) throw new Error(`deslop-please probe failed: ${error.message}`)
    return false
  }
}

export function runDeslopPleaseBridge(root) {
  try {
    const out = execFileSync("deslop-please", ["--format", "sarif", root], {
      ...GIT_OPTIONS,
      cwd: root,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    })
    return parseExternalSarif(out)
  } catch (err) {
    if (isProcessLimitError(err)) throw new Error(`deslop-please failed: ${err.message}`)
    if (err && typeof err.stdout === "string" && err.stdout.trim().startsWith("{")) {
      return parseExternalSarif(err.stdout)
    }
    return null
  }
}

function parseExternalSarif(jsonText) {
  try {
    const parsed = JSON.parse(jsonText)
    const results = parsed?.runs?.[0]?.results ?? []
    return results.map((r) => {
      const loc = r.locations?.[0]?.physicalLocation
      return {
        rel: decodeURIComponent(loc?.artifactLocation?.uri ?? ""),
        rule: `arch/${r.ruleId ?? "external"}`,
        severity: r.level === "error" ? "error" : "warning",
        lineNo: loc?.region?.startLine ?? 1,
        lines: [],
        reason: r.message?.text ?? "",
      }
    })
  } catch {
    return null
  }
}

function normalizeAllowCycles(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return []
  return raw
    .map((entry) => {
      if (Array.isArray(entry)) return entry.map((s) => String(s).trim()).filter(Boolean)
      if (typeof entry === "string") return entry.split(/\s*(?:<->|->|,)\s*/).map((s) => s.trim()).filter(Boolean)
      return []
    })
    .filter((members) => members.length >= 2)
}

function structureFindings(records, relFiles, changedFiles, paths, root, limits, paint) {
  const { maxFileLines, maxDirEntries, maxFunctionLines } = limits
  const findings = []
  const longRows = []
  for (const r of records) {
    if (changedFiles !== null && !changedFiles.has(r.rel)) continue
    const profile = profileFor(r.rel) ?? PROFILES.legacy
    const sloc = countSloc(r.text.replaceAll("\r\n", "\n").split("\n"), profile)
    if (sloc > maxFileLines) {
      longRows.push({ rel: r.rel, sloc })
    }
  }
  for (const item of longRows.sort((a, b) => b.sloc - a.sloc)) {
    findings.push({
      rel: item.rel,
      rule: "arch/long-file",
      severity: "warning",
      lineNo: 1,
      lines: [],
      reason: `${item.sloc} SLOC (limit ${maxFileLines})`,
      fixHint: `split ${item.rel} (${item.sloc} SLOC) into cohesive modules under ${maxFileLines} SLOC`,
      picture: drawBar([{ label: picLabel(posix.basename(item.rel)), value: item.sloc }], maxFileLines, paint),
    })
  }

  const longFnRows = []
  for (const r of records) {
    if (changedFiles !== null && !changedFiles.has(r.rel)) continue
    const profile = profileFor(r.rel) ?? PROFILES.legacy
    for (const fn of findLongFunctions(r.text, profile, maxFunctionLines)) {
      longFnRows.push({ rel: r.rel, ...fn })
    }
  }
  for (const item of longFnRows.sort((a, b) => b.sloc - a.sloc)) {
    findings.push({
      rel: item.rel,
      rule: "arch/long-function",
      severity: "warning",
      lineNo: item.lineNo,
      lines: [],
      reason: `${item.sloc} SLOC function (limit ${maxFunctionLines})`,
      fixHint: `split the function at ${item.rel}:${item.lineNo} (${item.sloc} SLOC) into smaller functions under ${maxFunctionLines} SLOC`,
      picture: drawBar([{ label: picLabel(`${posix.basename(item.rel)}:${item.lineNo}`), value: item.sloc }], maxFunctionLines, paint),
    })
  }

  const dirEntries = new Map()
  const dirCodeSubdirs = new Map()
  for (const rel of relFiles) {
    const dir = posix.dirname(rel)
    if (!dirEntries.has(dir)) dirEntries.set(dir, new Set())
    dirEntries.get(dir).add(posix.basename(rel))
    let cur = dir
    while (cur !== "." && cur !== "") {
      const parent = posix.dirname(cur)
      if (!dirCodeSubdirs.has(parent)) dirCodeSubdirs.set(parent, new Set())
      dirCodeSubdirs.get(parent).add(posix.basename(cur))
      if (parent === cur) break
      cur = parent
    }
  }

  const changedDirs =
    changedFiles === null
      ? null
      : new Set([...changedFiles].map((f) => posix.dirname(f)))

  const scopePrefixes = paths.map((p) => {
    const rel = toRel(root, resolve(root, p)).replace(/\/+$/, "")
    return rel === "" ? "." : rel
  })
  const inRequestedScope = (dir) => {
    if (scopePrefixes.includes(".")) return true
    return scopePrefixes.some((p) => dir === p || dir.startsWith(p + "/"))
  }

  const allDirs = new Set([...dirEntries.keys(), ...dirCodeSubdirs.keys()])
  for (const dir of [...allDirs].sort()) {
    if (!inRequestedScope(dir)) continue
    if (changedDirs !== null && !changedDirs.has(dir)) continue
    const fileCount = dirEntries.get(dir)?.size ?? 0
    const subCount = dirCodeSubdirs.get(dir)?.size ?? 0
    const total = fileCount + subCount
    if (total > maxDirEntries) {
      findings.push({
        rel: dir === "." ? "." : dir,
        rule: "arch/wide-directory",
        severity: "warning",
        lineNo: 1,
        lines: [],
        reason: `${total} entries (${fileCount} source files, ${subCount} subdirs; limit ${maxDirEntries})`,
        fixHint: `group related files in ${dir} into domain subdirectories (<= ${maxDirEntries} entries)`,
        picture: drawBar([{ label: picLabel(dir === "." ? "./" : dir), value: total }], maxDirEntries, paint),
      })
    }
  }
  return findings
}

export function checkArch(paths, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const maxFileLines = opts.maxFileLines ?? DEFAULT_MAX_FILE_SLOC
  const maxDirEntries = opts.maxDirEntries ?? DEFAULT_MAX_DIR_ENTRIES
  const changedFiles = opts.changedFiles instanceof Set ? opts.changedFiles : null
  const layers = normalizeLayers(opts.layers)
  const allowCycles = normalizeAllowCycles(opts.allowCycles)
  const paint = createPaint(Boolean(opts.color))
  const findings = []

  const scan = opts.scanContext ?? null
  const allFiles = scan?.codeFiles() ?? collectFiles(paths, root, excludePaths)
  const records = []
  for (const abs of allFiles) {
    const text = scan ? scan.text(abs) : readScannable(abs)
    if (text === null) continue
    const rel = scan?.logicalRel(abs) ?? toRel(root, abs)
    if (isExcludedPath(rel, excludePaths)) continue
    if (scan ? scan.generated(abs, "logical") : isGeneratedFile(rel, text, genCtx)) continue
    records.push({ abs, rel, text })
  }

  const relFiles = records.map((r) => r.rel)
  const ctx = scan?.importContext("arch", relFiles) ?? buildImportContext(root, relFiles)

  const barrels = new Map()
  for (const r of records) {
    const targets = detectBarrelTarget(r.rel, r.text, ctx)
    if (targets !== null) barrels.set(r.rel, targets)
  }

  const adj = new Map(relFiles.map((r) => [r, new Set()]))
  const edgeInfo = new Map()

  const addEdge = (from, to, meta) => {
    if (from === to) return
    if (!adj.has(from)) adj.set(from, new Set())
    adj.get(from).add(to)
    if (!edgeInfo.has(from)) edgeInfo.set(from, new Map())
    const existing = edgeInfo.get(from).get(to)
    if (!existing) {
      edgeInfo.get(from).set(to, { weight: meta.weight, lineNo: meta.lineNo, symbols: [...meta.symbols] })
    } else {
      existing.weight += meta.weight
      existing.symbols.push(...meta.symbols)
    }
  }

  for (const r of records) {
    const { lang, imports } = scan?.imports(r.abs) ?? extractRawImports(r.rel, r.text)
    if (lang === null) continue
    const srcLayer = layers.length > 0 ? matchLayer(r.rel, layers) : null

    for (const imp of imports) {
      const dynamic = imp.kind === "dynamic-import"
      const target = resolveLocalImport(r.rel, lang, imp.spec, ctx)
      if (!target || target === r.rel) continue

      // unwrap single-hop pure barrel files so cycles cannot hide behind index.ts re-exports
      const resolvedTargets = barrels.has(target) ? barrels.get(target).filter((t) => t !== r.rel) : [target]
      const finalTargets = resolvedTargets.length > 0 ? resolvedTargets : [target]

      for (const dst of finalTargets) {
        if (!dynamic) addEdge(r.rel, dst, imp)
        if (srcLayer !== null) {
          const dstLayer = matchLayer(dst, layers)
          if (dstLayer !== null && dstLayer.name !== srcLayer.name && !srcLayer.allow.has(dstLayer.name)) {
            if (changedFiles === null || changedFiles.has(r.rel)) {
              findings.push({
                rel: r.rel,
                rule: "arch/layer-boundary",
                severity: dynamic ? "warning" : "error",
                lineNo: imp.lineNo,
                lines: [],
                reason: `layer "${srcLayer.name}" cannot import "${dstLayer.name}" (${dst})${dynamic ? " (dynamic import)" : ""}`,
                fixHint: `remove import of ${dst} or route through an allowed layer (${[...srcLayer.allow].join(", ") || "none"})`,
              })
            }
          }
        }
      }
    }
  }

  const sccs = findSccs(relFiles, adj)
  for (const scc of sccs) {
    if (allowCycles.some((allowed) => coversCycleKey(allowed, scc))) continue
    if (changedFiles !== null && !scc.some((m) => changedFiles.has(m))) continue
    const cycle = shortestCycle(scc, edgeInfo)
    if (!cycle) continue
    const first = cycle.steps[0]
    const cut = cycle.cut
    const drawSteps = cycle.steps.map((s) => ({
      from: picLabel(s.from),
      note: picLabel(s.symbols.length > 0 ? s.symbols.slice(0, 2).join(", ") : `${s.weight} import`),
      cutHint: s.isCut ? `cheapest cut: ${s.weight} import${s.weight === 1 ? "" : "s"}` : "",
    }))
    const pic = drawCircle(drawSteps, cycle.rest, paint)
    const cycleNames = cycle.steps.map((s) => s.from).join(" → ") + " → " + first.from
    findings.push({
      rel: cut.from,
      rule: "arch/module-cycle",
      severity: "error",
      lineNo: cut.lineNo,
      lines: [],
      reason: `${scc.length}-module cycle: ${cycleNames}`,
      fixHint: `break the cheapest edge ${cut.from} -> ${cut.to} (${cut.symbols.slice(0, 3).join(", ") || `${cut.weight} import`}) by extracting shared code to a leaf module`,
      picture: pic,
      related: cycle.steps.map((s) => ({ rel: s.from, lineNo: s.lineNo, message: `imports ${s.to}` })),
      members: scc,
    })
  }

  findings.push(
    ...structureFindings(records, relFiles, changedFiles, paths, root, {
      maxFileLines,
      maxDirEntries,
      maxFunctionLines: opts.maxFunctionLines ?? DEFAULT_MAX_FUNCTION_SLOC,
    }, paint),
  )

  if (Array.isArray(opts.forbiddenCapabilities) && opts.forbiddenCapabilities.length > 0) {
    findings.push(...checkForbiddenCapabilities(records, opts.forbiddenCapabilities, changedFiles))
  }
  if (opts.hotspots === true) {
    findings.push(
      ...checkHotspotRot(records, root, {
        countSloc,
        churnMap: opts.churnMap,
        minChurn: opts.minChurn,
        minSloc: opts.minHotspotSloc,
        minDepth: opts.minHotspotDepth,
        cloneDensityPct: opts.cloneDensityPct,
      }),
    )
  }

  return findings
}
