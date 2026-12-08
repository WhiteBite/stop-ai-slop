import { once } from "node:events"
import { decodeInput, MAX_INPUT_BYTES } from "./input.mjs"
import { parseUnambiguousJson } from "./json.mjs"
import { statSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { gitToplevel, collectFiles, scanFiles } from "../runtime/git.mjs"
import { applyRuleConfig, configOptions, loadConfig } from "../runtime/config.mjs"
import { loadBaseline, maskBaselined } from "../baseline.mjs"
import { explainText, findingsToText, toAgentFormat, toRdjson, toolVersion } from "../runtime/report.mjs"
import { genContext } from "../generated.mjs"
import { checkIntegrityFiles } from "../integrity/checks.mjs"
import { checkArch, DEFAULT_MAX_DIR_ENTRIES, DEFAULT_MAX_FILE_SLOC } from "../arch/checks.mjs"
import { checkDrift } from "../drift/checks.mjs"
import { checkClones, DEFAULT_CLONE_MIN_LINES } from "../clone/checks.mjs"
import { T } from "../runtime/i18n.mjs"

export const MCP_PROTOCOLS = ["2024-11-05", "2025-11-25", "2026-07-28"]

// resultType определён схемой 2026-07-28 (обязательное поле базового Result); ранние ревизии его не знают
export const RESULT_TYPE_PROTOCOLS = new Set(["2026-07-28"])

export const MCP_TOOLS = [
  {
    name: "slop_scan",
    description: "Полное сканирование каталога на slop-комментарии",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "Каталог или файл (по умолчанию текущий)" } }, required: [], additionalProperties: false },
  },
  {
    name: "slop_explain",
    description: "Обоснование правила (Why/Instead/Write/Ignore)",
    inputSchema: { type: "object", properties: { ruleId: { type: "string", minLength: 1 } }, required: ["ruleId"], additionalProperties: false },
  },
  {
    name: "slop_baseline",
    description: "Записи baseline текущего git-корня",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "slop_harness",
    description: "Запуск v3-слоёв верификации (integrity / arch / drift / clones / all) в компактном формате для агента",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Каталог или файл (по умолчанию текущий)" },
        layer: { type: "string", enum: ["all", "integrity", "arch", "drift", "clones"], description: "Слой проверки (по умолчанию all)" },
        format: { type: "string", enum: ["agent", "text", "json"], description: "Формат вывода (по умолчанию agent)" },
      },
      required: [],
      additionalProperties: false,
    },
  },
]
export function mcpToolResult(text, isError = false, protocolVersion) {
  return {
    ...(RESULT_TYPE_PROTOCOLS.has(protocolVersion) ? { resultType: "complete" } : {}),
    content: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
  }
}
export function mcpCallTool(name, args, protocolVersion) {
  if (args !== undefined && (args === null || typeof args !== "object" || Array.isArray(args))) {
    return mcpToolResult("tool arguments must be an object", true, protocolVersion)
  }
  const schema = MCP_TOOLS.find((tool) => tool.name === name)?.inputSchema
  if (schema && Object.keys(args ?? {}).some((key) => !Object.hasOwn(schema.properties, key))) {
    return mcpToolResult("unknown tool argument", true, protocolVersion)
  }
  if ((name === "slop_scan" || name === "slop_harness") && args?.path !== undefined && typeof args.path !== "string") {
    return mcpToolResult("path must be a string", true, protocolVersion)
  }
  if (name === "slop_explain" && (typeof args?.ruleId !== "string" || args.ruleId === "")) {
    return mcpToolResult("ruleId must be a non-empty string", true, protocolVersion)
  }
  if (name === "slop_harness") {
    if (args?.layer !== undefined && (typeof args.layer !== "string" || !["all", "integrity", "arch", "drift", "clones"].includes(args.layer))) {
      return mcpToolResult("unsupported layer", true, protocolVersion)
    }
    if (args?.format !== undefined && (typeof args.format !== "string" || !["agent", "text", "json"].includes(args.format))) {
      return mcpToolResult("unsupported format", true, protocolVersion)
    }
  }
  if (name === "slop_scan") {
    const path = typeof args?.path === "string" && args.path !== "" ? args.path : "."
    const abs = resolve(path)
    const entry = statSync(abs, { throwIfNoEntry: false })
    if (entry === undefined) return mcpToolResult(`path does not exist: ${abs}`, true, protocolVersion)
    if (!entry.isFile() && !entry.isDirectory()) return mcpToolResult("path is not a file or directory", true, protocolVersion)
    // root must come from the scanned path, not cwd: the MCP host cwd is often another repo
    const root = gitToplevel(entry.isFile() ? dirname(abs) : abs)
    let config
    try {
      config = loadConfig(root)
    } catch (error) {
      return mcpToolResult(`ошибка конфига: ${error.message}`, true, protocolVersion)
    }
    const files = collectFiles([abs], root, config?.excludePaths ?? [])
    const findings = applyRuleConfig(scanFiles(files, root, configOptions(config), genContext(root, config)), config)
    let baseline
    try { baseline = loadBaseline(root) } catch (error) {
      return mcpToolResult(`baseline read failed: ${error instanceof Error ? error.message : String(error)}`, true, protocolVersion)
    }
    return mcpToolResult(findingsToText(maskBaselined(baseline, findings)), false, protocolVersion)
  }
  if (name === "slop_explain") {
    const text = explainText(String(args?.ruleId ?? ""))
    return text === null ? mcpToolResult("правило не найдено", true, protocolVersion) : mcpToolResult(text, false, protocolVersion)
  }
  if (name === "slop_baseline") {
    let baseline
    try { baseline = loadBaseline(gitToplevel(process.cwd())) } catch (error) {
      return mcpToolResult(`baseline read failed: ${error instanceof Error ? error.message : String(error)}`, true, protocolVersion)
    }
    const entries = [...baseline.legacy, ...[...baseline.fp].map((p) => `fp:${p}`)]
    return mcpToolResult(entries.length === 0 ? "baseline пуст" : entries.join("\n"), false, protocolVersion)
  }
  if (name === "slop_harness") {
    const path = typeof args?.path === "string" && args.path !== "" ? args.path : "."
    const layer = typeof args?.layer === "string" ? args.layer : "all"
    const format = typeof args?.format === "string" ? args.format : "agent"
    const abs = resolve(path)
    const entry = statSync(abs, { throwIfNoEntry: false })
    if (entry === undefined) return mcpToolResult(`path does not exist: ${abs}`, true, protocolVersion)
    if (!entry.isFile() && !entry.isDirectory()) return mcpToolResult("path is not a file or directory", true, protocolVersion)
    const root = gitToplevel(entry.isFile() ? dirname(abs) : abs)
    let config
    try {
      config = loadConfig(root)
    } catch (error) {
      return mcpToolResult(`ошибка конфига: ${error.message}`, true, protocolVersion)
    }
    const opts = {
      excludePaths: config?.excludePaths ?? [],
      genCtx: genContext(root, config),
      maxFileLines: config?.archMaxFileLines ?? DEFAULT_MAX_FILE_SLOC,
      maxDirEntries: config?.archMaxDirEntries ?? DEFAULT_MAX_DIR_ENTRIES,
      allowCycles: config?.archAllowCycles ?? [],
      layers: config?.archLayers ?? [],
      minLines: config?.cloneMinLines ?? DEFAULT_CLONE_MIN_LINES,
    }
    const findings = []
    if (layer === "all" || layer === "integrity") findings.push(...checkIntegrityFiles([abs], root, opts))
    if (layer === "all" || layer === "arch") findings.push(...checkArch([abs], root, opts))
    if (layer === "all" || layer === "drift") findings.push(...checkDrift([abs], root, opts))
    if (layer === "all" || layer === "clones") findings.push(...checkClones([abs], root, opts))
    const configured = applyRuleConfig(findings, config)
    const text = format === "json" ? toRdjson(configured) : format === "text" ? findingsToText(configured, false, false) : toAgentFormat(configured)
    return mcpToolResult(text, false, protocolVersion)
  }
  return mcpToolResult(T("mcpUnknownTool", name), true, protocolVersion)
}
export function createMcpHandler({ version = toolVersion(), callTool = mcpCallTool } = {}) {
  let negotiated = null
  let ready = false
  return (msg, options = {}) => {
    const invalid = () => ({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } })
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return invalid()
    const { id, method, params } = msg
    const hasId = Object.hasOwn(msg, "id")
    if (msg.jsonrpc !== "2.0" || typeof method !== "string" || method === "" ||
        (hasId && !(typeof id === "string" || Number.isSafeInteger(id)))) return invalid()
    if (!hasId) {
      if (options.allowInitialized !== false && method === "notifications/initialized" && negotiated !== null && !ready &&
          (params === undefined || (params !== null && typeof params === "object" && !Array.isArray(params)))) ready = true
      return null
    }
    if (method.startsWith("notifications/")) return invalid()
    const badParams = () => ({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid params" } })
    if (params !== undefined && (params === null || typeof params !== "object" || Array.isArray(params))) return badParams()
    if (method === "initialize" && (typeof params?.protocolVersion !== "string" || params.protocolVersion === "")) return badParams()
    if (method === "tools/call" && (typeof params?.name !== "string" || params.name === "")) return badParams()
    const stateError = (message) => ({ jsonrpc: "2.0", id, error: { code: -32002, message } })
    if (method === "initialize") {
      if (negotiated !== null) return stateError("MCP session is already initialized")
      const requested = params?.protocolVersion
      negotiated = MCP_PROTOCOLS.includes(requested) ? requested : MCP_PROTOCOLS[MCP_PROTOCOLS.length - 1]
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: negotiated,
          capabilities: { tools: {} },
          serverInfo: { name: "stop-ai-slop", version },
        },
      }
    }
    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} }
    }
    if (!ready) return stateError("MCP session is not ready")
    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } }
    }
    if (method === "tools/call") {
      let result
      try {
        result = callTool(params?.name, params?.arguments, negotiated)
      } catch (error) {
        result = mcpToolResult(String(error?.message ?? error), true, negotiated)
      }
      return { jsonrpc: "2.0", id, result }
    }
    if (id !== undefined) return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }
    return null
  }
}
export const MAX_MCP_RESPONSE_BYTES = 8 * 1024 * 1024
export function serializeMcpResponse(msg) {
  const text = JSON.stringify(msg)
  if (Buffer.byteLength(text) + 1 <= MAX_MCP_RESPONSE_BYTES) return text + "\n"
  return JSON.stringify({ jsonrpc: "2.0", id: Array.isArray(msg) ? null : (msg?.id ?? null), error: { code: -32603, message: "MCP response exceeds 8 MiB" } }) + "\n"
}
export async function cmdMcp() {
  const handleMessage = createMcpHandler()
  const write = async (msg) => {
    if (!process.stdout.write(serializeMcpResponse(msg))) await once(process.stdout, "drain")
  }
  async function processLine(bytes) {
    let msg
    try {
      const text = decodeInput(bytes, "MCP message").trim()
      if (text === "") return
      msg = parseUnambiguousJson(text)
    } catch {
      await write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })
      return
    }
    if (Array.isArray(msg)) {
      if (msg.length === 0 || msg.length > 4096 || msg.filter((item) => item?.method === "tools/call").length > 32) {
        await write({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } })
        return
      }
      const responses = []
      // Initialization cannot complete before this batch's response is sent.
      const allowInitialized = !msg.some((item) => item?.method === "initialize")
      let bytes = 2
      for (const item of msg) {
        const response = handleMessage(item, { allowInitialized })
        if (response === null) continue
        bytes += Buffer.byteLength(JSON.stringify(response)) + 1
        if (bytes > MAX_MCP_RESPONSE_BYTES) {
          await write({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "MCP response exceeds 8 MiB" } })
          return
        }
        responses.push(response)
      }
      if (responses.length > 0) await write(responses)
      return
    }
    const response = handleMessage(msg)
    if (response !== null) await write(response)
  }
  let parts = [], size = 0, rejected = false
  try {
    for await (const incoming of process.stdin) {
      const chunk = Buffer.isBuffer(incoming) ? incoming : Buffer.from(incoming)
      let start = 0
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start), end = newline < 0 ? chunk.length : newline
        if (!rejected) {
          const part = chunk.subarray(start, end)
          size += part.length
          if (size > MAX_INPUT_BYTES) {
            rejected = true; parts = []; size = 0
            await write({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "MCP message exceeds 4 MiB" } })
          } else if (part.length > 0) parts.push(part)
        }
        if (newline < 0) break
        if (!rejected) await processLine(Buffer.concat(parts, size))
        parts = []; size = 0; rejected = false; start = newline + 1
      }
    }
    if (!rejected && size > 0) await processLine(Buffer.concat(parts, size))
    process.stdout.write("")
    return 0
  } catch (error) {
    console.error(`slop-gate: MCP input/output failed: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
}
