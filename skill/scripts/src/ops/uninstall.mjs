import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { TextDecoder } from "node:util"
import { AGENT_HOOK_ADAPTERS } from "./harness-surfaces.mjs"
import {
  PRECOMMIT_CLOSE,
  PRECOMMIT_OPEN,
  agentHookPath,
  hookConfigSkipMessage,
  hookTargetInput,
  hooksDirFor,
  parseHookConfigDoc,
  parseInstallerJson,
  precommitBlockFor,
  ruleBlockState,
  runHookPlans,
  runRuleSurface,
  scannerPath,
  serializeInstallerJson,
} from "./install.mjs"
import { planInstallDelete, planInstallWrite } from "./file-state/install-files.mjs"
import { readPackageFile, replacePackageFile } from "./file-state/package-file.mjs"
import { readOptionalStableFile, readStableFile, sweepStaleTemps, writeStableFile } from "./file-state/stable-file.mjs"

const utf8 = (bytes) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)

const NPM_SCRIPT_RE = /^node\s+"([^"\r\n]+)"\s+(--staged(?:\s+--strict)?|scan)\s*$/

// Only values shaped like our own install commands count as ours; anything else under the same key is foreign.
function isOurNpmScript(value) {
  const match = NPM_SCRIPT_RE.exec(value)
  if (!match) return false
  const path = match[1].replaceAll("\\", "/")
  return path === scannerPath() || /(?:^|\/)stop-ai-slop\/(?:skill\/)?scripts\/scan\.mjs$/.test(path)
}

function readInstallerJson(raw) {
  const noBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  if (noBom.trim() === "") return {}
  try {
    return parseInstallerJson(noBom)
  } catch (error) {
    if (error instanceof SyntaxError) console.error("slop-gate: package.json is not valid JSON; file left untouched")
    else if (error.message === "duplicate JSON key") console.error("slop-gate: package.json contains duplicate keys; file left untouched")
    else console.error(`slop-gate: package.json has invalid or unsupported JSON; file left untouched (${error.message})`)
    return null
  }
}

function uninstallPrecommit(path) {
  let snapshot
  try { snapshot = readOptionalStableFile(path, "pre-commit") } catch (error) {
    console.error(`slop-gate: не удалось прочитать pre-commit hook: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  if (snapshot === null) {
    console.log("slop-gate: pre-commit hook не найден — блок пропущен")
    return 0
  }
  let text
  try { text = utf8(snapshot.bytes) } catch {
    console.error("slop-gate: pre-commit is not valid UTF-8; file left untouched")
    return 2
  }
  if (text.includes("\0")) {
    console.error("slop-gate: pre-commit contains NUL; file left untouched")
    return 2
  }
  const lines = text.split(/\r?\n/)
  const openings = lines.filter((line) => line.includes(PRECOMMIT_OPEN))
  const closings = lines.filter((line) => line.includes(PRECOMMIT_CLOSE))
  const hasMarkers = openings.length > 0 || closings.length > 0
  if (hasMarkers && (openings.length !== 1 || closings.length !== 1 || openings[0] !== PRECOMMIT_OPEN || closings[0] !== PRECOMMIT_CLOSE || lines.indexOf(PRECOMMIT_OPEN) >= lines.indexOf(PRECOMMIT_CLOSE))) {
    console.error("slop-gate: pre-commit содержит неоднозначные маркеры stop-ai-slop; файл сохранён, проверьте вручную")
    return 2
  }
  if (!hasMarkers) {
    console.log("slop-gate: pre-commit hook — блока stop-ai-slop нет")
    return 0
  }
  const start = text.indexOf(PRECOMMIT_OPEN)
  const end = text.indexOf(PRECOMMIT_CLOSE, start) + PRECOMMIT_CLOSE.length
  const alternatives = [precommitBlockFor(false).trimEnd(), precommitBlockFor(true).trimEnd()]
  if (!alternatives.includes(text.slice(start, end))) {
    console.log("slop-gate: pre-commit hook — изменённый или устаревший блок stop-ai-slop сохранён (требуется ручная миграция)")
    return 0
  }
  const newlineLength = text.slice(end).startsWith("\r\n") ? 2 : text.slice(end).startsWith("\n") ? 1 : 0
  const next = text.slice(0, start) + text.slice(end + newlineLength)
  try {
    if (next.trim() === "" || next.trim() === "#!/bin/sh") {
      let current
      try { current = readStableFile(path, "pre-commit") } catch (error) {
        if (error?.code === "ENOENT") { console.log("slop-gate: pre-commit hook уже отсутствует"); return 0 }
        throw error
      }
      if (!current.bytes.equals(snapshot.bytes)) {
        console.log("slop-gate: pre-commit hook изменился после чтения — сохранён")
        return 0
      }
      rmSync(path)
      console.log("slop-gate: pre-commit hook удалён (содержал только блок stop-ai-slop)")
    } else {
      writeStableFile(path, snapshot, next, "pre-commit", Number(snapshot.info.mode & 0o7777n))
      console.log("slop-gate: pre-commit hook — блок stop-ai-slop удалён")
    }
  } catch (error) {
    console.error(`slop-gate: не удалось обновить pre-commit hook: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  return 0
}

export function cmdUninstall() {
  const root = process.cwd()
  const pkgPath = join(root, "package.json")
  let hooksDir = null
  try { hooksDir = hooksDirFor(root) } catch (error) {
    console.error(`slop-gate: git hooks path lookup failed: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  sweepStaleTemps(root)
  if (hooksDir !== null) sweepStaleTemps(hooksDir)
  if (!existsSync(pkgPath)) {
    console.log("slop-gate: package.json не найден — npm scripts пропущены")
  } else {
    let snapshot, raw
    try { snapshot = readPackageFile(pkgPath) } catch (error) {
      console.error(`slop-gate: не удалось прочитать package.json: ${error.message}`)
      return 2
    }
    try { raw = utf8(snapshot.bytes) } catch {
      console.error("slop-gate: package.json is not valid UTF-8; file left untouched")
      return 2
    }
    const pkg = readInstallerJson(raw)
    if (pkg === null) return 2
    if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg)) {
      console.error("slop-gate: package.json is not a JSON object; file left untouched")
      return 2
    }
    if (pkg.scripts !== undefined && (typeof pkg.scripts !== "object" || pkg.scripts === null || Array.isArray(pkg.scripts))) {
      console.error("slop-gate: package.json scripts must be an object; file left untouched")
      return 2
    }
    const removed = []
    const conflicts = []
    const scripts = {}
    for (const [key, value] of Object.entries(pkg.scripts ?? {})) {
      const ours = (key === "stop-ai-slop" || key === "stop-ai-slop:all") && typeof value === "string" && isOurNpmScript(value)
      if (ours) removed.push(key)
      else {
        if (key === "stop-ai-slop" || key === "stop-ai-slop:all") conflicts.push(key)
        scripts[key] = value
      }
    }
    if (removed.length === 0) {
      console.log(conflicts.length > 0
        ? `slop-gate: package.json — чужие commands сохранены: ${conflicts.join(", ")}`
        : "slop-gate: package.json — наших scripts нет")
    } else {
      pkg.scripts = scripts
      try {
        replacePackageFile(pkgPath, snapshot, serializeInstallerJson(raw, pkg))
      } catch (error) {
        console.error(`slop-gate: не удалось записать package.json: ${error.message}`)
        return 2
      }
      console.log(`slop-gate: package.json — удалены scripts.${removed.join(", scripts.")}`)
      if (conflicts.length > 0) console.log(`slop-gate: package.json — чужие commands сохранены: ${conflicts.join(", ")}`)
    }
  }
  if (hooksDir === null) {
    console.log("slop-gate: .git не найден — pre-commit hook пропущен")
    return 0
  }
  return uninstallPrecommit(join(hooksDir, "pre-commit"))
}

function isOurHookAction(node) {
  return node !== null && typeof node === "object" && !Array.isArray(node) &&
    node.type === "command" && typeof node.command === "string" && agentHookPath(node.command) !== null
}

function cleanHookArray(arr) {
  const items = []
  let removed = 0
  for (const el of arr) {
    if (isOurHookAction(el)) { removed++; continue }
    if (el !== null && typeof el === "object" && !Array.isArray(el) && Array.isArray(el.hooks)) {
      const inner = cleanHookArray(el.hooks)
      removed += inner.removed
      if (inner.removed > 0) {
        if (inner.items.length === 0 && Object.keys(el).every((key) => key === "matcher" || key === "hooks")) continue
        items.push({ ...el, hooks: inner.items })
        continue
      }
    }
    items.push(el)
  }
  return { items, removed }
}

function removeOurHookEntries(doc, kind) {
  let removed = 0
  const cleanInto = (holder, key) => {
    const value = holder[key]
    if (!Array.isArray(value)) return
    const { items, removed: count } = cleanHookArray(value)
    removed += count
    if (count === 0) return
    if (items.length === 0) delete holder[key]
    else holder[key] = items
  }
  if (kind === "root-merge") {
    for (const key of Object.keys(doc)) cleanInto(doc, key)
  } else {
    const hooks = doc.hooks
    if (hooks !== null && typeof hooks === "object" && !Array.isArray(hooks)) {
      for (const event of Object.keys(hooks)) cleanInto(hooks, event)
      if (removed > 0 && Object.keys(hooks).length === 0) delete doc.hooks
    }
  }
  return removed
}

function isHuskValue(value) {
  if (value === null || typeof value !== "object") return false
  if (Array.isArray(value)) return value.every(isHuskValue)
  return Object.values(value).every(isHuskValue)
}

const HOOK_OWN_KEYS = {
  "nested-merge": new Set(["hooks"]),
  "root-merge": new Set(),
  "versioned-exact": new Set(["version", "hooks"]),
}

// A file is deletable only when every remaining top-level key is one we wrote and carries no foreign content.
function hookDocIsOnlyOurs(doc, kind) {
  const own = HOOK_OWN_KEYS[kind]
  return Object.keys(doc).every((key) => own.has(key) && (key === "version" || isHuskValue(doc[key])))
}

export function cmdUninstallHooks(epistemic = false) {
  const root = process.cwd()
  const adapters = AGENT_HOOK_ADAPTERS.filter(({ optional }) => !optional || epistemic)
  return runHookPlans(root, adapters, { action: "удалить хуки" }, (adapter, plans) => {
    const { rel, snapshot, raw } = hookTargetInput(root, adapter)
    if (snapshot === null) { plans.push({ rel, message: "файл отсутствует" }); return }
    if (raw === null) { plans.push({ rel, message: "не UTF-8, пропущен" }); return }
    const parsed = parseHookConfigDoc(raw)
    if (parsed.error) { plans.push({ rel, message: hookConfigSkipMessage(parsed.error) }); return }
    const removed = removeOurHookEntries(parsed.doc, adapter.kind)
    if (removed === 0) { plans.push({ rel, message: "наших хуков нет" }); return }
    if (hookDocIsOnlyOurs(parsed.doc, adapter.kind)) {
      plans.push(planInstallDelete(rel, snapshot, snapshot.bytes, "удалён (содержал только наши хуки)"))
    } else {
      plans.push(planInstallWrite(rel, snapshot, JSON.stringify(parsed.doc, null, 2) + "\n", `удалено наших хуков: ${removed}`))
    }
  })
}

export function cmdUninstallRules() {
  const root = process.cwd()
  return runRuleSurface(root, "удалить правила", (spec, { rel, content, snapshot, raw }, plans) => {
    if (snapshot === null) { plans.push({ rel, message: "файл отсутствует" }); return }
    if (raw === null) { plans.push({ rel, message: "не UTF-8, пропущен" }); return }
    if (content.shape === "file") {
      if (raw === content.content) {
        plans.push(planInstallDelete(rel, snapshot, snapshot.bytes, "удалён (совпадал сгенерированным содержимым)"))
      } else if (raw.includes(content.needle)) {
        plans.push({ rel, message: "изменён после установки, сохранён" })
      } else {
        plans.push({ rel, message: "чужой контент, пропущен" })
      }
      return
    }
    const state = ruleBlockState(raw, content)
    if (state.kind === "nul") { plans.push({ rel, message: "NUL, пропущен" }); return }
    if (state.kind === "ambiguous") { plans.push({ rel, message: "неоднозначные маркеры, пропущен" }); return }
    if (state.kind === "absent") { plans.push({ rel, message: "блока stop-ai-slop нет" }); return }
    if (state.kind === "foreign") {
      plans.push({ rel, message: "изменённый блок stop-ai-slop, сохранён" })
      return
    }
    let blockEnd = state.end
    if (raw.startsWith("\r\n", blockEnd)) blockEnd += 2
    else if (raw.startsWith("\n", blockEnd)) blockEnd += 1
    // The blank separator line install added stays: it cannot be told apart from foreign trailing newlines.
    const next = raw.slice(0, state.start) + raw.slice(blockEnd)
    if (next.trim() === "") {
      plans.push(planInstallDelete(rel, snapshot, snapshot.bytes, "удалён (содержал только блок stop-ai-slop)"))
    } else {
      plans.push(planInstallWrite(rel, snapshot, next, "блок stop-ai-slop удалён"))
    }
  })
}
