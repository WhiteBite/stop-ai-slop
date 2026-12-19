import { resolve } from "node:path"
import { buildImportContext, extractRawImports } from "../arch/imports.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { readScannableSnapshot } from "./diskio.mjs"
import { collectFiles, scanProfile } from "./git.mjs"
import { toRel, windowsPhysicalPath } from "./paths.mjs"

export function createScanContext({ paths = ["."], root, excludePaths = [], genCtx = null, options = null, gitEnv = undefined, coverage = null } = {}) {
  if (typeof root !== "string" || root === "") throw new Error("scan context requires a root")
  let files = null
  let physicalRoot = null
  const records = new Map()
  const logicalRels = new Map()
  const scanRels = new Map()
  const profiles = new Map()
  const imports = new Map()
  const importContexts = new Map()
  const detectOptions = typeof options?.ticketPattern === "string" && options.ticketPattern !== "" ? { ...options, ticketRe: new RegExp(options.ticketPattern) } : options
  const keyFor = (path) => resolve(root, path)
  const rootPhysical = () => {
    if (process.platform !== "win32") return root
    if (physicalRoot === null) physicalRoot = windowsPhysicalPath(root)
    return physicalRoot
  }
  const logicalRel = (path) => {
    const key = keyFor(path)
    if (!logicalRels.has(key)) logicalRels.set(key, toRel(root, key))
    return logicalRels.get(key)
  }
  const scanRel = (path) => {
    const key = keyFor(path)
    if (!scanRels.has(key)) {
      scanRels.set(key, process.platform === "win32" ? toRel(rootPhysical(), windowsPhysicalPath(key)) : toRel(root, key))
    }
    return scanRels.get(key)
  }
  const record = (path) => {
    const key = keyFor(path)
    if (!records.has(key)) {
      const input = readScannableSnapshot(key)
      records.set(key, { text: input.text, rawText: input.rawText, bytes: input.bytes, skipped: input.skipped ?? null, lines: undefined, generatedScan: undefined, generatedLogical: undefined })
    }
    return records.get(key)
  }
  const api = {
    root,
    detectOptions,
    codeFiles() {
      if (files === null) files = collectFiles(paths, root, excludePaths, { gitEnv, coverage })
      return files
    },
    record,
    text(path) {
      return record(path).text
    },
    bytes(path) {
      return record(path).bytes
    },
    lines(path) {
      const rec = record(path)
      if (rec.lines === undefined) rec.lines = rec.text === null ? null : rec.text.replaceAll("\r\n", "\n").split("\n")
      return rec.lines
    },
    logicalRel,
    scanRel,
    profile(path) {
      const key = keyFor(path)
      if (!profiles.has(key)) profiles.set(key, scanProfile(key))
      return profiles.get(key)
    },
    generated(path, relKind = "scan") {
      const rec = record(path)
      if (rec.text === null) return false
      const field = relKind === "logical" ? "generatedLogical" : "generatedScan"
      if (rec[field] === undefined) {
        const rel = relKind === "logical" ? logicalRel(path) : scanRel(path)
        rec[field] = isGeneratedFile(rel, rec.text, genCtx)
      }
      return rec[field]
    },
    imports(path) {
      const key = keyFor(path)
      if (!imports.has(key)) {
        const text = api.text(key)
        imports.set(key, text === null ? null : extractRawImports(logicalRel(key), text))
      }
      return imports.get(key)
    },
    importContext(kind, relFiles) {
      if (!importContexts.has(kind)) importContexts.set(kind, buildImportContext(root, relFiles))
      return importContexts.get(kind)
    },
  }
  return api
}
