import { execFileSync } from "node:child_process"
import { posix, resolve } from "node:path"
import { compileGlob, isExcludedPath, toRel } from "../runtime/paths.mjs"
import { PROFILES, profileFor } from "../profiles.mjs"
import { makeLineClassifier } from "../runtime/classify.mjs"
import { readScannable } from "../runtime/diskio.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { collectFiles, GIT_OPTIONS, isProcessLimitError } from "../runtime/git.mjs"
import { createPaint, drawBar, drawCircle } from "../runtime/picture.mjs"
import { coversCycleKey, findSccs, shortestCycle } from "./graph.mjs"
import { buildImportContext, detectBarrelTarget, extractRawImports, resolveLocalImport } from "./imports.mjs"
import { checkForbiddenCapabilities, checkHotspotRot } from "./advanced.mjs"

export const DEFAULT_MAX_FILE_SLOC = 1000
export const DEFAULT_MAX_DIR_ENTRIES = 15

export function countSloc(lines, profile) {
  const classify = makeLineClassifier(profile)
  let sloc = 0
  for (const raw of lines) {
    if (classify(raw) === "code" && raw.trim() !== "") sloc++
  }
  return sloc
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

  const allFiles = collectFiles(paths, root, excludePaths)
  const records = []
  const textByRel = new Map()
  for (const abs of allFiles) {
    const text = readScannable(abs)
    if (text === null) continue
    const rel = toRel(root, abs)
    if (isExcludedPath(rel, excludePaths)) continue
    if (isGeneratedFile(rel, text, genCtx)) continue
    records.push({ abs, rel, text })
    textByRel.set(rel, text)
  }

  const relFiles = records.map((r) => r.rel)
  const ctx = buildImportContext(root, relFiles)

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
    const { lang, imports } = extractRawImports(r.rel, r.text)
    if (lang === null) continue
    const srcLayer = layers.length > 0 ? matchLayer(r.rel, layers) : null

    for (const imp of imports) {
      if (imp.kind === "dynamic-import") continue
      const target = resolveLocalImport(r.rel, lang, imp.spec, ctx)
      if (!target || target === r.rel) continue

      // unwrap single-hop pure barrel files so cycles cannot hide behind index.ts re-exports
      const resolvedTargets = barrels.has(target) ? barrels.get(target).filter((t) => t !== r.rel) : [target]
      const finalTargets = resolvedTargets.length > 0 ? resolvedTargets : [target]

      for (const dst of finalTargets) {
        addEdge(r.rel, dst, imp)
        if (srcLayer !== null) {
          const dstLayer = matchLayer(dst, layers)
          if (dstLayer !== null && dstLayer.name !== srcLayer.name && !srcLayer.allow.has(dstLayer.name)) {
            if (changedFiles === null || changedFiles.has(r.rel)) {
              findings.push({
                rel: r.rel,
                rule: "arch/layer-boundary",
                severity: "error",
                lineNo: imp.lineNo,
                lines: [],
                reason: `layer "${srcLayer.name}" cannot import "${dstLayer.name}" (${dst})`,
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
      from: s.from,
      note: s.symbols.length > 0 ? s.symbols.slice(0, 2).join(", ") : `${s.weight} import`,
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
      picture: drawBar([{ label: posix.basename(item.rel), value: item.sloc }], maxFileLines, paint),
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
        picture: drawBar([{ label: dir === "." ? "./" : dir, value: total }], maxDirEntries, paint),
      })
    }
  }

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
