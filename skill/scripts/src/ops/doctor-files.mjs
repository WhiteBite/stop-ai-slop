import { existsSync } from "node:fs"
import { TextDecoder } from "node:util"
import { checkDrift, readMarkerBlock } from "../../vendor/harness-kit/src/index.mjs"
import { ambiguousMarkers, hasDuplicateJsonKeys } from "./install.mjs"
import { readOptionalStableFile } from "./file-state/stable-file.mjs"

export function readDoctorText(path, label) {
  const snapshot = readOptionalStableFile(path, label)
  if (snapshot === null) return null
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes) }
  catch { throw new Error(`${label} is not valid UTF-8`) }
}

function objectFromJson(text) {
  const source = text.replace(/^\uFEFF/, "")
  const config = JSON.parse(source)
  if (!config || typeof config !== "object" || Array.isArray(config) || hasDuplicateJsonKeys(source)) throw new Error("invalid or ambiguous JSON object")
  return config
}

export function doctorHookConfig(path, surface) {
  const text = readDoctorText(path, surface.id)
  if (text === null) return { status: "absent", detail: null }
  let config
  try { config = objectFromJson(text) } catch { return { status: "broken", detail: null } }
  return checkDrift({ config }, { shape: surface.shape, identify: surface.identify, extract: surface.extract, pathExists: existsSync })
}

export function doctorPrecommit(path, markerId, extract) {
  const text = readDoctorText(path, "pre-commit")
  if (text === null) return { status: "missing", detail: null }
  if (text.includes("\0") || ambiguousMarkers(text, `# >>> ${markerId} >>>`, `# <<< ${markerId} <<<`)) return { status: "broken", detail: null }
  const block = readMarkerBlock(text, { variant: "shell-block", id: markerId })
  if (!block.present) return { status: "missing", detail: null }
  const scanner = extract(block.text)
  if (typeof scanner !== "string" || scanner === "") return { status: "stale", detail: null }
  return { status: existsSync(scanner) ? "ok" : "stale", detail: scanner }
}

export function doctorPackage(path) {
  const text = readDoctorText(path, "package.json")
  if (text === null) return null
  const pkg = objectFromJson(text)
  const scripts = pkg.scripts
  return !!scripts && typeof scripts === "object" && !Array.isArray(scripts) && typeof scripts["stop-ai-slop"] === "string" && typeof scripts["stop-ai-slop:all"] === "string"
}
