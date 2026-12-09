import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { AGENT_HOOK_ADAPTERS } from "./harness-surfaces.mjs"
import {
  PRECOMMIT_CLOSE,
  PRECOMMIT_OPEN,
  agentHookPath,
  ambiguousMarkers,
  hookConfigSkipMessage,
  hookTargetInput,
  hooksDirFor,
  parseHookConfigDoc,
  parsePackageJsonDoc,
  ruleBlockState,
  runHookPlans,
  runRuleSurface,
  serializeInstallerJson,
  gitHookBlockAlternatives,
  installRoot,
  legacyNpmScriptValue,
  npmScriptCommands,
} from "./install.mjs"
import { planInstallDelete, planInstallWrite } from "./file-state/install-files.mjs"
import { readPackageFile, replacePackageFile } from "./file-state/package-file.mjs"
import { decodeUtf8Strict } from "./file-state/text-snapshot.mjs"
import { modeOf, readOptionalStableFile, readStableFile, sweepStaleTemps, writeStableFile } from "./file-state/stable-file.mjs"
import { T } from "../runtime/i18n.mjs"


// Only values shaped like our own install commands count as ours; anything else under the same key is foreign.
function isOurNpmScript(value) {
  const portable = npmScriptCommands()
  if (value === portable.staged || value === `${portable.staged} --strict` || value === portable.all) return true
  return legacyNpmScriptValue(value)
}

function uninstallGitHook(path, label, alternatives) {
  let snapshot
  try { snapshot = readOptionalStableFile(path, label) } catch (error) {
    console.error(T("hookReadFailedRu", label, error instanceof Error ? error.message : String(error)))
    return 2
  }
  if (snapshot === null) {
    console.log(T("hookNotFoundRu", label))
    return 0
  }
  let text
  try { text = decodeUtf8Strict(snapshot.bytes) } catch {
    console.error(T("fileInvalidUtf8", label))
    return 2
  }
  if (text.includes("\0")) {
    console.error(T("fileContainsNul", label))
    return 2
  }
  const hasMarkers = text.includes(PRECOMMIT_OPEN) || text.includes(PRECOMMIT_CLOSE)
  if (ambiguousMarkers(text, PRECOMMIT_OPEN, PRECOMMIT_CLOSE)) {
    console.error(T("hookAmbiguousMarkersRu", label))
    return 2
  }
  if (!hasMarkers) {
    console.log(T("hookNoBlockRu", label))
    return 0
  }
  const start = text.indexOf(PRECOMMIT_OPEN)
  const end = text.indexOf(PRECOMMIT_CLOSE, start) + PRECOMMIT_CLOSE.length
  if (!alternatives.includes(text.slice(start, end))) {
    console.log(T("hookModifiedBlockKeptRu", label))
    return 0
  }
  const newlineLength = text.slice(end).startsWith("\r\n") ? 2 : text.slice(end).startsWith("\n") ? 1 : 0
  const next = text.slice(0, start) + text.slice(end + newlineLength)
  try {
    if (next.trim() === "" || next.trim() === "#!/bin/sh") {
      let current
      try { current = readStableFile(path, label) } catch (error) {
        if (error?.code === "ENOENT") { console.log(T("hookAlreadyMissingRu", label)); return 0 }
        throw error
      }
      if (!current.bytes.equals(snapshot.bytes)) {
        console.log(T("hookChangedAfterReadKeptRu", label))
        return 0
      }
      rmSync(path)
      console.log(T("hookDeletedOnlyBlockRu", label))
    } else {
      writeStableFile(path, snapshot, next, label, modeOf(snapshot))
      console.log(T("hookBlockRemovedRu", label))
    }
  } catch (error) {
    console.error(T("hookUpdateFailedRu", label, error instanceof Error ? error.message : String(error)))
    return 2
  }
  return 0
}

function uninstallPrecommit(path, root) {
  return uninstallGitHook(path, "pre-commit", gitHookBlockAlternatives(root, "pre-commit"))
}

function uninstallCommitMsg(path, root) {
  return uninstallGitHook(path, "commit-msg", gitHookBlockAlternatives(root, "commit-msg"))
}

export function cmdUninstall() {
  const root = installRoot()
  const pkgPath = join(root, "package.json")
  let hooksDir = null
  try { hooksDir = hooksDirFor(root) } catch (error) {
    console.error(T("gitHooksPathLookupFailed", error instanceof Error ? error.message : String(error)))
    return 2
  }
  sweepStaleTemps(root)
  if (hooksDir !== null) sweepStaleTemps(hooksDir)
  if (!existsSync(pkgPath)) {
    console.log(T("packageMissingSkipRu"))
  } else {
    let snapshot, raw
    try { snapshot = readPackageFile(pkgPath) } catch (error) {
      console.error(T("packageReadFailedRu", error.message))
      return 2
    }
    try { raw = decodeUtf8Strict(snapshot.bytes) } catch {
      console.error(T("packageInvalidUtf8"))
      return 2
    }
    const parsed = parsePackageJsonDoc(raw, pkgPath)
    if (parsed === null) return 2
    const pkg = parsed.value
    if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg)) {
      console.error(T("packageNotJsonObject"))
      return 2
    }
    if (pkg.scripts !== undefined && (typeof pkg.scripts !== "object" || pkg.scripts === null || Array.isArray(pkg.scripts))) {
      console.error(T("packageScriptsMustBeObject"))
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
        ? T("packageForeignCommandsRu", conflicts.join(", "))
        : T("packageNoOurScriptsRu"))
    } else {
      pkg.scripts = scripts
      try {
        replacePackageFile(pkgPath, snapshot, serializeInstallerJson(raw, pkg))
      } catch (error) {
        console.error(T("packageWriteFailedRu", error.message))
        return 2
      }
      console.log(T("packageScriptsRemovedRu", removed.join(", scripts.")))
      if (conflicts.length > 0) console.log(T("packageForeignCommandsRu", conflicts.join(", ")))
    }
  }
  if (hooksDir === null) {
    console.log(T("gitMissingSkipRu"))
    return 0
  }
  const precommit = uninstallPrecommit(join(hooksDir, "pre-commit"), root)
  const commitMsg = uninstallCommitMsg(join(hooksDir, "commit-msg"), root)
  return precommit !== 0 ? precommit : commitMsg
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
  "versioned-flat": new Set(["version", "hooks"]),
}

// A file is deletable only when every remaining top-level key is one we wrote and carries no foreign content.
function hookDocIsOnlyOurs(doc, kind) {
  const own = HOOK_OWN_KEYS[kind]
  return Object.keys(doc).every((key) => own.has(key) && (key === "version" || isHuskValue(doc[key])))
}

export function cmdUninstallHooks(epistemic = false) {
  const root = installRoot()
  const adapters = AGENT_HOOK_ADAPTERS.filter(({ optional }) => !optional || epistemic)
  return runHookPlans(root, adapters, { action: T("actionUninstallHooksRu") }, (adapter, plans) => {
    const { rel, snapshot, raw } = hookTargetInput(root, adapter)
    if (snapshot === null) { plans.push({ rel, message: T("planFileMissingRu") }); return }
    if (raw === null) { plans.push({ rel, message: T("planNotUtf8SkippedRu") }); return }
    const parsed = parseHookConfigDoc(raw)
    if (parsed.error) { plans.push({ rel, message: hookConfigSkipMessage(parsed.error) }); return }
    const removed = removeOurHookEntries(parsed.doc, adapter.kind)
    if (removed === 0) { plans.push({ rel, message: T("planNoOurHooksRu") }); return }
    if (hookDocIsOnlyOurs(parsed.doc, adapter.kind)) {
      plans.push(planInstallDelete(rel, snapshot, snapshot.bytes, T("planDeleteOnlyOurHooksRu")))
    } else {
      plans.push(planInstallWrite(rel, snapshot, JSON.stringify(parsed.doc, null, 2) + "\n", T("planRemovedOurHooksRu", removed)))
    }
  })
}

export function cmdUninstallRules() {
  const root = installRoot()
  return runRuleSurface(root, T("actionUninstallRulesRu"), (spec, { rel, content, snapshot, raw }, plans) => {
    if (snapshot === null) { plans.push({ rel, message: T("planFileMissingRu") }); return }
    if (raw === null) { plans.push({ rel, message: T("planNotUtf8SkippedRu") }); return }
    if (content.shape === "file") {
      if (raw === content.content) {
        plans.push(planInstallDelete(rel, snapshot, snapshot.bytes, T("planDeleteGeneratedMatchRu")))
      } else if (raw.includes(content.needle)) {
        plans.push({ rel, message: T("planChangedSinceInstallRu") })
      } else {
        plans.push({ rel, message: T("planForeignContentSkippedRu") })
      }
      return
    }
    const state = ruleBlockState(raw, content)
    if (state.kind === "nul") { plans.push({ rel, message: T("planNulSkippedRu") }); return }
    if (state.kind === "ambiguous") { plans.push({ rel, message: T("planAmbiguousMarkersSkippedRu") }); return }
    if (state.kind === "absent") { plans.push({ rel, message: T("planNoSlopBlockRu") }); return }
    if (state.kind === "foreign") {
      plans.push({ rel, message: T("planModifiedSlopBlockKeptRu") })
      return
    }
    let blockEnd = state.end
    if (raw.startsWith("\r\n", blockEnd)) blockEnd += 2
    else if (raw.startsWith("\n", blockEnd)) blockEnd += 1
    // The blank separator line install added stays: it cannot be told apart from foreign trailing newlines.
    const next = raw.slice(0, state.start) + raw.slice(blockEnd)
    if (next.trim() === "") {
      plans.push(planInstallDelete(rel, snapshot, snapshot.bytes, T("planDeleteOnlySlopBlockRu")))
    } else {
      plans.push(planInstallWrite(rel, snapshot, next, T("planSlopBlockRemovedRu")))
    }
  })
}
