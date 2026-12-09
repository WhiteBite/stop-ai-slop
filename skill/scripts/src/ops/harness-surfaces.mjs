import { renderPath } from "../../vendor/harness-kit/src/index.mjs"

// Event names stay explicit because the registry omits Claude optional events; these adapters do not prove client compatibility.
const hookAdapters = [
  { id: "codex", optional: false, kind: "nested-merge", shape: "nested-hooks", write: "merge", events: [{ name: "PreToolUse", mode: "--pre-tool", matcher: true, registryEvent: true }] },
  { id: "devin", optional: false, kind: "root-merge", shape: "root-events", write: "merge", events: [{ name: "PreToolUse", mode: "--pre-tool", registryEvent: true }] },
  // PascalCase is Copilot documented alias with snake_case payloads; the vendored registry lists only camelCase.
  { id: "copilot", optional: false, kind: "versioned-exact", shape: "versioned-typed", write: "overwrite", events: [{ name: "PreToolUse", mode: "--pre-tool", registryEvent: false }] },
  { id: "cursor", optional: false, kind: "versioned-flat", shape: "versioned-flat", write: "merge", events: [{ name: "preToolUse", mode: "--pre-tool", matcher: true, registryEvent: true }] },
  // onFailure:block (Claude 2.1.295+) fails closed on hook errors; other harnesses document no per-entry equivalent.
  { id: "claude", optional: true, kind: "nested-merge", shape: "nested-hooks", write: "merge", entryFields: { onFailure: "block" }, events: [{ name: "PreToolUse", mode: "--pre-tool", matcher: true, registryEvent: true }, { name: "Stop", mode: "--stop-check", registryEvent: false }, { name: "UserPromptSubmit", mode: "--prompt-guard", registryEvent: false }] },
]
export const AGENT_HOOK_ADAPTERS = Object.freeze(hookAdapters.map((entry) => Object.freeze({ ...entry, events: Object.freeze(entry.events.map(Object.freeze)), modes: Object.freeze(entry.events.map((event) => event.mode)) })))
export const RULE_ADAPTER_SPECS = Object.freeze([
  { id: "cursor", format: "mdc", kind: "cursor" },
  { id: "windsurf", format: "plain", kind: "hash" },
  { id: "aider", format: "plain", kind: "generated" },
  { id: "cline", format: "plain", kind: "hash" },
  { id: "devin", format: "plain", kind: "generated" },
  { id: "copilot", format: "marker-block", kind: "block" },
].map(Object.freeze))
export const RULE_ADAPTERS = Object.freeze(RULE_ADAPTER_SPECS.map(({ id }) => id))
export const PRINTED_HOOK_SPECS = Object.freeze([
  { id: "gemini", event: "BeforeTool", timeout: 60000 },
  { id: "qwen", event: "PreToolUse" },
].map(Object.freeze))
export const PRINTED_HOOK_ADAPTERS = Object.freeze(PRINTED_HOOK_SPECS.map(({ id }) => id))

function safeRegistryPath(path) {
  return typeof path === "string" && path !== "" && !/[\\:\0]/.test(path) &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
}

function checkTargetPaths(items, label, errors) {
  const paths = []
  for (const [id, path] of items) {
    if (!safeRegistryPath(path)) continue // The metadata checks report this separately.
    try {
      const rendered = renderPath(path, { tool: "stop-ai-slop", ...(label === "rule" ? { id: "stop-ai-slop" } : {}) })
      paths.push(process.platform === "win32" ? rendered.toLowerCase() : rendered)
    } catch (error) { errors.push(`${id}: ${error.message}`) }
  }
  for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++) {
    if (paths[i] === paths[j]) errors.push(`duplicate ${label} target paths`)
    else if (paths[i].startsWith(paths[j] + "/") || paths[j].startsWith(paths[i] + "/")) errors.push(`overlapping ${label} target paths`)
  }
}

// Prevent writes on registry drift; structural consistency does not prove client compatibility.
export function validateHarnessSurfaces(registry, { hooks = true, rules = true, printed = true } = {}) {
  const errors = []
  const harnesses = registry?.harnesses ?? {}
  for (const adapter of hooks ? AGENT_HOOK_ADAPTERS : []) {
    if (!["nested-merge", "root-merge", "versioned-exact", "versioned-flat"].includes(adapter.kind) || adapter.events.length === 0 || adapter.events.some((event) => !["--pre-tool", "--stop-check", "--prompt-guard"].includes(event.mode)) || new Set(adapter.events.map((event) => event.name)).size !== adapter.events.length) {
      errors.push(`${adapter.id}: invalid adapter declaration`); continue
    }
    const hooks = harnesses[adapter.id]?.hooks
    if (!hooks || !safeRegistryPath(hooks.config?.project) || hooks.shape !== adapter.shape || hooks.write !== adapter.write || hooks.entryFields?.type !== "command") {
      errors.push(`${adapter.id}: incompatible hook registry metadata`); continue
    }
    for (const event of adapter.events) {
      if (event.registryEvent && (!Array.isArray(hooks.events) || !hooks.events.includes(event.name))) errors.push(`${adapter.id}: missing event ${event.name}`)
    }
    if (adapter.kind === "versioned-exact" && (hooks.envelope?.version !== 1 || hooks.entryFields.timeoutUnit !== "timeoutSec")) errors.push(`${adapter.id}: incompatible envelope or timeout field`)
    if (adapter.kind === "versioned-flat" && (hooks.envelope?.version !== 1 || hooks.entryFields.timeoutUnit !== "seconds")) errors.push(`${adapter.id}: incompatible envelope or timeout field`)
  }
  for (const spec of rules ? RULE_ADAPTER_SPECS : []) {
    const rule = harnesses[spec.id]?.rules?.[0]
    if (!rule || !safeRegistryPath(rule.path) || rule.format !== spec.format) { errors.push(`${spec.id}: incompatible rule registry metadata`); continue }
    if (spec.kind === "cursor" && JSON.stringify(rule.frontmatter) !== JSON.stringify(["description", "globs", "alwaysApply"])) errors.push(`${spec.id}: incompatible frontmatter metadata`)
    if (spec.kind === "block" && (rule.markers?.open !== "<!-- >>> {id} >>> -->" || rule.markers?.close !== "<!-- <<< {id} <<< -->")) errors.push(`${spec.id}: incompatible marker metadata`)
  }
  for (const spec of printed ? PRINTED_HOOK_SPECS : []) {
    const hooks = harnesses[spec.id]?.hooks
    if (!hooks || !safeRegistryPath(hooks.config?.project) || !Array.isArray(hooks.events) || !hooks.events.includes(spec.event)) errors.push(`${spec.id}: incompatible printed hook registry metadata`)
  }
  if (hooks) checkTargetPaths(AGENT_HOOK_ADAPTERS.map(({ id }) => [id, harnesses[id]?.hooks?.config?.project]), "hook", errors)
  if (rules) checkTargetPaths(RULE_ADAPTER_SPECS.map(({ id }) => [id, harnesses[id]?.rules?.[0]?.path]), "rule", errors)
  if (printed) for (const spec of PRINTED_HOOK_SPECS) {
    const path = harnesses[spec.id]?.hooks?.config?.project
    if (safeRegistryPath(path)) try { renderPath(path, { tool: "stop-ai-slop" }) } catch (error) { errors.push(`${spec.id}: ${error.message}`) }
  }
  return errors
}

const hookIds = new Set(AGENT_HOOK_ADAPTERS.filter((adapter) => !adapter.optional).map((adapter) => adapter.id))
const ruleIds = new Set(RULE_ADAPTERS)
const descriptions = {
  claude: "Bundled plugin; optional PreToolUse/Stop/UserPromptSubmit hooks via `--install-hooks --epistemic`",
  opencode: "Separate write-time plugin; setup is manual",
  git: "Pre-commit marker block via `--install`",
}
for (const id of new Set([...hookIds, ...ruleIds])) {
  descriptions[id] = hookIds.has(id) && ruleIds.has(id)
    ? "Project hook and rules via `--install-hooks` / `--install-rules`"
    : hookIds.has(id) ? "Project hook via `--install-hooks`" : "Project rules via `--install-rules`"
}
descriptions.aider += "; invoke Aider with `--read CONVENTIONS.md`"
for (const id of PRINTED_HOOK_ADAPTERS) descriptions[id] = "Hook snippet printed by `--install-hooks`; manual configuration"
export const ADAPTER_DESCRIPTIONS = Object.freeze(descriptions)
