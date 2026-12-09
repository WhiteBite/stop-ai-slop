import { existsSync } from "node:fs"
import { checkDrift, readMarkerBlock } from "../../vendor/harness-kit/src/index.mjs"
import { ambiguousMarkers, parseInstallerJson } from "./install.mjs"
import { readOptionalUtf8File } from "./file-state/text-snapshot.mjs"

export function readDoctorText(path, label) {
  return readOptionalUtf8File(path, label)?.text ?? null
}

function objectFromJson(text) {
  const source = text.replace(/^\uFEFF/, "")
  let config
  try { config = parseInstallerJson(source) } catch { throw new Error("invalid or ambiguous JSON object") }
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("invalid or ambiguous JSON object")
  return config
}

export function doctorHookConfig(path, surface) {
  const text = readDoctorText(path, surface.id)
  if (text === null) return { status: "absent", detail: null }
  let config
  try { config = objectFromJson(text) } catch { return { status: "broken", detail: null } }
  return checkDrift({ config }, { shape: surface.shape, identify: surface.identify, extract: surface.extract, pathExists: existsSync })
}

export function doctorGitHook(path, label, markerId, extract, resolveScanner = (scanner) => scanner) {
  const text = readDoctorText(path, label)
  if (text === null) return { status: "missing", detail: null }
  if (text.includes("\0") || ambiguousMarkers(text, `# >>> ${markerId} >>>`, `# <<< ${markerId} <<<`)) return { status: "broken", detail: null }
  const block = readMarkerBlock(text, { variant: "shell-block", id: markerId })
  if (!block.present) return { status: "missing", detail: null }
  const scanner = extract(block.text)
  if (typeof scanner !== "string" || scanner === "") return { status: "stale", detail: null }
  if (scanner === "<portable>") return { status: "ok", detail: scanner }
  return { status: existsSync(resolveScanner(scanner)) ? "ok" : "stale", detail: scanner }
}

export function doctorPrecommit(path, markerId, extract) {
  return doctorGitHook(path, "pre-commit", markerId, extract)
}

export function doctorPackage(path) {
  const text = readDoctorText(path, "package.json")
  if (text === null) return null
  const pkg = objectFromJson(text)
  const scripts = pkg.scripts
  return !!scripts && typeof scripts === "object" && !Array.isArray(scripts) && typeof scripts["stop-ai-slop"] === "string" && typeof scripts["stop-ai-slop:all"] === "string"
}
