import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { T } from "../runtime/i18n.mjs"
import { gitToplevel } from "../runtime/git.mjs"
import { parseBaselineText } from "../baseline.mjs"
import { CONTEXT_TOKEN_ERROR_DEFAULT, CONTEXT_TOKEN_WARN_DEFAULT } from "../context/checks.mjs"
import { collectCommands, loadRegistry, parseJsonc, renderPath } from "../../vendor/harness-kit/src/index.mjs"
import {
  agentHookPath,
  agentHookSurfaces,
  hookTarget,
  parseHookConfigDoc,
  ruleTarget,
  scannerPath,
} from "./install.mjs"
import { AGENT_HOOK_ADAPTERS, RULE_ADAPTERS } from "./harness-surfaces.mjs"
import { readDoctorText } from "./doctor-files.mjs"

const SLOP_COMMAND_RE = /stop-ai-slop|slop-gate|scan\.mjs|pre-tool/i
const BIN_TOKEN_RE = /[^\s"']+\.(?:mjs|cjs|js|ts|sh)\b/g
const CONTEXT_NAMES = new Set(["AGENTS.md", "CLAUDE.md", "SKILL.md"])
const WALK_SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "out", "target", ".next", "vendor", ".slop"])
const WALK_MAX_DEPTH = 4
const WALK_MAX_DIRS = 4000

function looksLikeSlopCommand(command) {
  return typeof command === "string" && SLOP_COMMAND_RE.test(command)
}

function expandHome(path) {
  if (path === "~") return homedir()
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2))
  return path
}

const USER_CONFIG_MAX_BYTES = 1024 * 1024

// User-level dotfiles are commonly symlinked (chezmoi/dotfiles repos); the audit never writes, so the write-safe doctor reader does not apply here.
function readUserConfigText(abs) {
  let text
  try {
    text = readFileSync(abs, "utf8")
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null
    throw error
  }
  if (Buffer.byteLength(text, "utf8") > USER_CONFIG_MAX_BYTES) throw new Error("config exceeds 1 MiB")
  return text
}

// Returns the per-file audit outcome so the user-level pass can classify harness status.
function auditHookFile({ abs, label, surface, area, findings, selfScanner, adapters, envelopeVersion, reader = readDoctorText }) {
  const outcome = { exists: false, ours: 0, foreign: 0, broken: false }
  let text = null
  try {
    text = reader(abs, surface.id)
  } catch (error) {
    findings.push({ severity: "error", area, message: T("ecoHookBroken", surface.id, label, String(error?.message ?? error)) })
    outcome.exists = true
    outcome.broken = true
    return outcome
  }
  if (text === null) return outcome
  outcome.exists = true
  const parsed = parseHookConfigDoc(text)
  if (parsed.error) {
    findings.push({ severity: "error", area, message: T("ecoHookBroken", surface.id, label, parsed.error) })
    outcome.broken = true
    return outcome
  }
  const config = parsed.doc
  const adapter = adapters.get(surface.id)
  const wantVersion = envelopeVersion(surface.id)
  if ((adapter?.kind === "versioned-exact" || adapter?.kind === "versioned-flat") && config.version !== undefined && wantVersion !== undefined && config.version !== wantVersion) {
    findings.push({ severity: "warning", area, message: T("ecoHookVersion", surface.id, label, String(config.version), String(wantVersion)) })
    outcome.broken = true
  }
  const commands = collectCommands(config, { shape: surface.shape })
  let firstForeign = null
  for (const command of commands) {
    const scanner = agentHookPath(command, surface.modes)
    if (scanner !== null) {
      outcome.ours++
      const normalized = scanner.replaceAll("\\", "/")
      if (!existsSync(scanner)) {
        findings.push({ severity: "error", area, message: T("ecoHookMissingScanner", surface.id, label, scanner) })
        outcome.broken = true
        continue
      }
      if (normalized !== selfScanner) {
        findings.push({ severity: "info", area, message: T("ecoHookOtherInstall", surface.id, label, normalized) })
      }
      if (normalized.endsWith("/pre-tool-native.sh")) {
        const sibling = normalized.replace(/pre-tool-native\.sh$/, "scan.mjs")
        if (!existsSync(sibling)) {
          findings.push({ severity: "error", area, message: T("ecoHookMissingScanner", surface.id, label, sibling) })
          outcome.broken = true
        }
      }
    } else if (looksLikeSlopCommand(command)) {
      findings.push({ severity: "warning", area, message: T("ecoHookUnrecognized", surface.id, label, command.slice(0, 160)) })
      outcome.broken = true
    } else {
      outcome.foreign++
      if (firstForeign === null) firstForeign = command
    }
  }
  if (outcome.foreign > 0) {
    findings.push({ severity: "info", area, message: T("ecoHookForeign", surface.id, label, outcome.foreign, String(firstForeign ?? "").slice(0, 120)) })
  }
  return outcome
}

function hookFindings(root, findings) {
  const adapters = new Map(AGENT_HOOK_ADAPTERS.map((adapter) => [adapter.id, adapter]))
  const registry = loadRegistry()
  const envelopeVersion = (id) => registry.harnesses?.[id]?.hooks?.envelope?.version
  let surfaces = []
  try {
    surfaces = agentHookSurfaces()
  } catch (error) {
    findings.push({ severity: "error", area: "hooks", message: T("ecoHooksRegistry", String(error?.message ?? error)) })
    return
  }
  const selfScanner = scannerPath().replaceAll("\\", "/")
  for (const surface of surfaces) {
    auditHookFile({ abs: join(root, surface.path), label: surface.path, surface, area: "hooks", findings, selfScanner, adapters, envelopeVersion })
  }
}

function userHomePath(userPath) {
  const expanded = expandHome(userPath)
  return isAbsolute(expanded) ? expanded : join(homedir(), expanded)
}

// User-level pass is read-only like the project pass; registry hooks-null harnesses have no file surface to audit.
function userHookFindings(findings) {
  const adapters = new Map(AGENT_HOOK_ADAPTERS.map((adapter) => [adapter.id, adapter]))
  const registry = loadRegistry()
  const envelopeVersion = (id) => registry.harnesses?.[id]?.hooks?.envelope?.version
  const selfScanner = scannerPath().replaceAll("\\", "/")
  const statuses = {}
  const seen = new Set()
  const auditUserFile = (surface, abs, label, merge) => {
    const key = abs.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    const outcome = auditHookFile({ abs, label, surface, area: "user-hooks", findings, selfScanner, adapters, envelopeVersion, reader: readUserConfigText })
    if (!outcome.exists) return
    merge(outcome)
  }
  for (const adapter of AGENT_HOOK_ADAPTERS) {
    const hooks = registry.harnesses?.[adapter.id]?.hooks
    const userPath = hooks?.config?.user
    if (typeof userPath !== "string" || hooks?.shape == null) {
      statuses[adapter.id] = "not-installed"
      continue
    }
    const acc = { exists: false, ours: 0, broken: false }
    const merge = (outcome) => {
      acc.exists = true
      acc.ours += outcome.ours
      if (outcome.broken) acc.broken = true
    }
    const surface = { id: adapter.id, path: userPath, shape: hooks.shape, modes: adapter.modes }
    const rendered = renderPath(userPath, { tool: "stop-ai-slop" })
    const abs = userHomePath(rendered)
    auditUserFile(surface, abs, `~/${rendered}`, merge)
    // Claude reads settings.local.json after settings.json; both carry hooks.
    if (adapter.id === "claude") {
      auditUserFile(surface, join(dirname(abs), "settings.local.json"), "~/.claude/settings.local.json", merge)
    }
    // {tool}-in-filename layouts share one hooks directory; sibling files are foreign hooks on the same events.
    if (rendered.includes("stop-ai-slop")) {
      const dir = dirname(abs)
      let entries = []
      try {
        entries = readdirSync(dir)
      } catch {
        entries = []
      }
      for (const entry of entries) {
        if (!entry.endsWith(".json") || entry === "stop-ai-slop.json") continue
        auditUserFile(surface, join(dir, entry), `~/${rendered.split("/").slice(0, -1).join("/")}/${entry}`, merge)
      }
    }
    statuses[adapter.id] = !acc.exists ? "not-installed" : acc.broken ? "misconfigured" : acc.ours > 0 ? "installed" : "foreign-only"
  }
  // Windsurf declares no hook file surface at all (registry hooks: null); nothing exists to audit.
  statuses.windsurf = "unsupported"
  // Kiro has no user-level row in the vendored registry, but ~/.kiro/hooks is the documented user hooks directory.
  const kiroDir = join(homedir(), ".kiro", "hooks")
  statuses.kiro = "not-installed"
  if (existsSync(kiroDir)) {
    const kiroHooks = registry.harnesses?.kiro?.hooks
    if (kiroHooks?.shape != null) {
      const acc = { exists: false, ours: 0, broken: false }
      const surface = { id: "kiro", path: ".kiro/hooks", shape: kiroHooks.shape, modes: ["--pre-tool", "--stop-check", "--prompt-guard"] }
      let entries = []
      try {
        entries = readdirSync(kiroDir)
      } catch {
        entries = []
      }
      for (const entry of entries) {
        if (!entry.endsWith(".json")) continue
        auditUserFile(surface, join(kiroDir, entry), `~/.kiro/hooks/${entry}`, (outcome) => {
          acc.exists = true
          acc.ours += outcome.ours
          if (outcome.broken) acc.broken = true
        })
      }
      statuses.kiro = !acc.exists ? "not-installed" : acc.broken ? "misconfigured" : acc.ours > 0 ? "installed" : "foreign-only"
    }
  }
  // OpenCode hooks live in a plugin stub, not a JSON config; presence of the stub means installed.
  const opencodeBase = join(homedir(), ".config", "opencode")
  if (existsSync(opencodeBase)) {
    let installed = false
    for (const name of ["plugins", "plugin"]) {
      const dir = join(opencodeBase, name)
      if (!existsSync(dir)) continue
      let entries = []
      try {
        entries = readdirSync(dir)
      } catch {
        entries = []
      }
      for (const entry of entries) {
        if (!/comment-gate\.(?:ts|js)$/.test(entry)) continue
        installed = true
        const pluginAbs = join(dir, entry)
        if (!/stop-ai-slop|scan\.mjs/.test(readPluginHead(pluginAbs))) {
          findings.push({ severity: "warning", area: "user-hooks", message: T("ecoHookUnrecognized", "opencode", `~/.config/opencode/${name}/${entry}`, entry) })
        }
      }
    }
    statuses.opencode = installed ? "installed" : "not-installed"
  }
  return statuses
}

function formatUserSummary(statuses) {
  return Object.entries(statuses)
    .map(([id, status]) => `${id}=${status}`)
    .join(", ")
}

function readPluginHead(abs) {
  try {
    return String(readDoctorText(abs, "opencode-plugin") ?? "").slice(0, 4096)
  } catch {
    return ""
  }
}

function containerValue(doc, container) {
  let node = doc
  for (const part of container.split(".")) {
    if (node === null || typeof node !== "object" || !(part in node)) return undefined
    node = node[part]
  }
  return node
}

function serverSignature(server) {
  return JSON.stringify({ c: server?.command ?? null, a: server?.args ?? null, u: server?.url ?? null })
}

function serverLooksOurs(name, server) {
  if (/slop/i.test(name)) return true
  const haystack = `${server?.command ?? ""} ${(server?.args ?? []).join(" ")} ${server?.url ?? ""}`
  return /stop-ai-slop|scan\.mjs|slop-gate/i.test(haystack)
}

function noteMcpServer({ abs, label, name, server, findings, oursLocations, nameSignatures }) {
  if (server.command === undefined && server.url === undefined) {
    findings.push({ severity: "warning", area: "mcp", message: T("ecoMcpMalformed", label, name) })
    return
  }
  const signature = serverSignature(server)
  const prior = nameSignatures.get(name)
  if (prior === undefined) nameSignatures.set(name, { signature, files: [label] })
  else if (prior.signature !== signature && !prior.files.includes(label)) prior.files.push(label)
  if (serverLooksOurs(name, server)) {
    oursLocations.push({ file: label, abs, name, server })
    checkMcpBinPaths(abs, label, name, server, findings)
  }
}

function auditJsonMcpFile(file, format, container, findings, oursLocations, nameSignatures) {
  const label = file.rel
  let text
  try {
    text = readDoctorText(file.abs, label)
  } catch (error) {
    findings.push({ severity: "error", area: "mcp", message: T("ecoMcpBroken", label, String(error?.message ?? error)) })
    return
  }
  if (text === null) return
  let doc
  try {
    doc = format === "json" ? JSON.parse(text.replace(/^\uFEFF/, "")) : parseJsonc(text)
  } catch (error) {
    findings.push({ severity: "error", area: "mcp", message: T("ecoMcpBroken", label, String(error?.message ?? error)) })
    return
  }
  const servers = containerValue(doc, container)
  if (servers === null || servers === undefined || typeof servers !== "object" || Array.isArray(servers)) return
  for (const [name, server] of Object.entries(servers)) {
    if (server === null || typeof server !== "object" || Array.isArray(server)) continue
    noteMcpServer({ abs: file.abs, label, name, server, findings, oursLocations, nameSignatures })
  }
}

function auditTomlMcpFile(file, container, findings, oursLocations, nameSignatures) {
  const label = file.rel
  let text
  try {
    text = readDoctorText(file.abs, label)
  } catch (error) {
    findings.push({ severity: "error", area: "mcp", message: T("ecoMcpBroken", label, String(error?.message ?? error)) })
    return
  }
  if (text === null) return
  const tableRe = new RegExp(`^\\[\\s*${container.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.([A-Za-z0-9_-]+)\\s*\\]`, "gm")
  let match
  while ((match = tableRe.exec(text)) !== null) {
    const name = match[1]
    const rest = text.slice(match.index + match[0].length)
    const nextHeader = rest.search(/^\s*\[/m)
    const section = nextHeader === -1 ? rest : rest.slice(0, nextHeader)
    const grab = (key) => {
      const m = new RegExp(`^\\s*${key}\\s*=\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|'([^']*)')`, "m").exec(section)
      if (m === null) return undefined
      return (m[1] ?? m[2]).replace(/\\"/g, '"').replace(/\\\\/g, "\\")
    }
    const argsMatch = /^\s*args\s*=\s*\[([^\]]*)\]/m.exec(section)
    const args = argsMatch === null ? [] : [...argsMatch[1].matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2])
    noteMcpServer({ abs: file.abs, label, name, server: { command: grab("command"), args, url: grab("url") }, findings, oursLocations, nameSignatures })
  }
}

function checkMcpBinPaths(fileAbs, label, name, server, findings) {
  const fields = [server.command, ...(Array.isArray(server.args) ? server.args : [])].filter((v) => typeof v === "string")
  for (const field of fields) {
    if (field.includes("://")) continue
    for (const token of field.match(BIN_TOKEN_RE) ?? []) {
      const clean = token.replace(/^["']|["']$/g, "")
      if (!/[\\/]/.test(clean) && !clean.startsWith(".")) continue
      const candidate = isAbsolute(clean) ? clean : resolve(dirname(fileAbs), clean)
      if (!existsSync(candidate)) {
        findings.push({ severity: "error", area: "mcp", message: T("ecoMcpMissingBin", label, name, clean) })
      }
    }
  }
}

function mcpFindings(root, findings) {
  const registry = loadRegistry()
  const oursLocations = []
  const nameSignatures = new Map()
  const seenFiles = new Set()
  for (const entry of Object.values(registry.harnesses ?? {})) {
    const mcp = entry?.mcp
    if (mcp === null || mcp === undefined || typeof mcp !== "object") continue
    const targets = []
    if (typeof mcp.config?.project === "string") {
      targets.push({ scope: "project", rel: renderPath(mcp.config.project, { tool: "stop-ai-slop", id: "stop-ai-slop" }), abs: join(root, renderPath(mcp.config.project, { tool: "stop-ai-slop", id: "stop-ai-slop" })) })
    }
    if (typeof mcp.config?.user === "string") {
      const expanded = expandHome(mcp.config.user)
      targets.push({ scope: "user", rel: mcp.config.user, abs: isAbsolute(expanded) ? expanded : join(homedir(), expanded) })
    }
    for (const target of targets) {
      const key = `${target.scope}:${target.abs.toLowerCase()}`
      if (seenFiles.has(key) || !existsSync(target.abs)) continue
      seenFiles.add(key)
      const file = { rel: target.rel, abs: target.abs }
      if (mcp.format === "toml") auditTomlMcpFile(file, mcp.container, findings, oursLocations, nameSignatures)
      else if (mcp.format === "json" || mcp.format === "jsonc") auditJsonMcpFile(file, mcp.format, mcp.container, findings, oursLocations, nameSignatures)
    }
  }
  const ourFiles = [...new Set(oursLocations.map((loc) => loc.file))]
  if (ourFiles.length > 1) {
    findings.push({ severity: "warning", area: "mcp", message: T("ecoMcpDuplicate", ourFiles.join(", ")) })
  }
  for (const [name, info] of nameSignatures) {
    if (info.files.length > 1) {
      findings.push({ severity: "warning", area: "mcp", message: T("ecoMcpConflict", name, info.files.join(", ")) })
    }
  }
}

function contextFindings(root, findings) {
  const files = []
  let visited = 0
  const walk = (dir, depth) => {
    if (depth > WALK_MAX_DEPTH || visited >= WALK_MAX_DIRS) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (visited >= WALK_MAX_DIRS) return
      visited++
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!WALK_SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) walk(full, depth + 1)
      } else if (entry.isFile() && CONTEXT_NAMES.has(entry.name)) {
        files.push(full)
      }
    }
  }
  walk(root, 0)
  if (files.length === 0) {
    findings.push({ severity: "info", area: "context", message: T("ecoContextNone") })
    return
  }
  for (const file of files.sort()) {
    let text
    try {
      text = readDoctorText(file, file)
    } catch {
      continue
    }
    if (text === null) continue
    const tokens = Math.ceil(text.length / 4)
    const rel = file.startsWith(root) ? file.slice(root.length).replace(/^[\\/]+/, "") : file
    // SKILL.md is on-demand: it loads only when invoked, so the error band does not apply.
    const onDemand = rel.endsWith("SKILL.md")
    if (tokens > CONTEXT_TOKEN_ERROR_DEFAULT && !onDemand) {
      findings.push({ severity: "warning", area: "context", message: T("ecoContextBudget", rel, tokens, CONTEXT_TOKEN_WARN_DEFAULT, CONTEXT_TOKEN_ERROR_DEFAULT) })
    } else if (tokens > CONTEXT_TOKEN_WARN_DEFAULT) {
      findings.push({ severity: "info", area: "context", message: T("ecoContextBudget", rel, tokens, CONTEXT_TOKEN_WARN_DEFAULT, CONTEXT_TOKEN_ERROR_DEFAULT) })
    }
  }
}

function deadWeightFindings(root, findings) {
  const baselinePath = join(root, "stop-ai-slop.baseline.txt")
  if (existsSync(baselinePath)) {
    try {
      const text = readDoctorText(baselinePath, "baseline")
      if (text !== null) {
        const baseline = parseBaselineText(text)
        const rels = new Set()
        for (const key of baseline.legacy) rels.add(key.slice(0, key.lastIndexOf(":")))
        for (const set of baseline.fpRel.values()) for (const rel of set) rels.add(rel)
        let missing = 0
        for (const rel of rels) {
          if (!existsSync(join(root, rel))) missing++
        }
        if (missing > 0) findings.push({ severity: "warning", area: "files", message: T("ecoBaselineMissing", missing) })
      }
    } catch {
      // doctor already reports baseline parse failures; ecosystem stays read-only and quiet here.
    }
  }
  const hookIds = new Set(AGENT_HOOK_ADAPTERS.filter((adapter) => !adapter.optional).map((adapter) => adapter.id))
  for (const id of RULE_ADAPTERS) {
    if (!hookIds.has(id)) continue
    const ruleRel = ruleTarget(id)
    if (!existsSync(join(root, ruleRel))) continue
    if (!existsSync(join(root, hookTarget(id)))) {
      findings.push({ severity: "info", area: "files", message: T("ecoRulesNoHooks", id, ruleRel) })
    }
  }
}

export function cmdEcosystem({ format = "text" } = {}) {
  let root
  try {
    root = gitToplevel(process.cwd())
  } catch (error) {
    console.error(T("ecosystemFailed", String(error?.message ?? error).slice(0, 200)))
    return 2
  }
  const findings = []
  hookFindings(root, findings)
  let userHooks = {}
  try {
    userHooks = userHookFindings(findings) ?? {}
  } catch (error) {
    findings.push({ severity: "error", area: "user-hooks", message: T("ecoHooksRegistry", String(error?.message ?? error)) })
  }
  mcpFindings(root, findings)
  contextFindings(root, findings)
  deadWeightFindings(root, findings)
  const counts = { error: 0, warning: 0, info: 0 }
  for (const finding of findings) counts[finding.severity]++
  if (format === "json") {
    console.log(JSON.stringify({ root, findings, counts, userHooks, ok: counts.error === 0 }, null, 2))
    return counts.error === 0 ? 0 : 1
  }
  const prefix = { error: "✗", warning: "!", info: "·" }
  console.log(T("ecoHeader", root))
  for (const finding of findings) {
    console.log(`${prefix[finding.severity]} [${finding.area}] ${finding.message}`)
  }
  console.log(`· [user-hooks] ${T("ecoUserSummary", formatUserSummary(userHooks))}`)
  console.log(T("ecoSummary", counts.error, counts.warning, counts.info))
  if (counts.error === 0 && counts.warning === 0 && counts.info === 0) console.log(T("ecoClean"))
  return counts.error === 0 ? 0 : 1
}
