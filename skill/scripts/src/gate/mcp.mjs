import { once } from "node:events"
import { decodeInput, MAX_INPUT_BYTES } from "./input.mjs"
import { parseUnambiguousJson } from "./json.mjs"
import { readFileSync, statSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { gitToplevel, collectFiles, scanFiles } from "../runtime/git.mjs"
import { applyRuleConfig, configOptions, loadConfig } from "../runtime/config.mjs"
import { loadBaseline, maskBaselined } from "../baseline.mjs"
import { explainText, findingsToText, toAgentFormat, toRdjson, toolVersion } from "../runtime/report.mjs"
import { genContext } from "../generated.mjs"
import { checkIntegrityFiles } from "../integrity/checks.mjs"
import { checkArch, DEFAULT_MAX_DIR_ENTRIES, DEFAULT_MAX_FILE_SLOC, DEFAULT_MAX_FUNCTION_SLOC } from "../arch/checks.mjs"
import { checkDrift } from "../drift/checks.mjs"
import { checkClones, DEFAULT_CLONE_MIN_LINES } from "../clone/checks.mjs"
import { T } from "../runtime/i18n.mjs"
import { lintMcpTools } from "./mcp-lint.mjs"
import { createScanContext } from "../runtime/scan-context.mjs"

export const MCP_PROTOCOLS = ["2024-11-05", "2025-11-25", "2026-07-28"]

// Dual-era MCP: legacy initialize for pre-2026 clients; 2026 uses _meta/discover and requires resultType.
export const RESULT_TYPE_PROTOCOLS = new Set(["2026-07-28"])
const MCP_MODERN_PROTOCOL = "2026-07-28"
const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion"
const META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities"
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo"
const MCP_CACHE_HINTS = { ttlMs: 3600000, cacheScope: "public" }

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
  {
    name: "slop_mcp_lint",
    description: "Линт определений MCP-инструментов (tools/list JSON): длинные/маркетинговые description, restated-name, скрытые символы, смешанные стили имён, параметры без description, oversized definitions",
    inputSchema: {
      type: "object",
      properties: {
        tools: { type: "array", description: "Массив определений инструментов (значение tools из tools/list)" },
        path: { type: "string", description: "JSON-файл с tools/list-ответом, {tools:[...]} или массивом определений" },
        json: { type: "string", description: "Inline JSON: tools/list-ответ или массив определений" },
        format: { type: "string", enum: ["agent", "text", "json"], description: "Формат вывода (по умолчанию agent)" },
        maxBytes: { type: "number", description: "Порог mcp/oversized-definition в байтах (по умолчанию 8192)" },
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
function extractMcpTools(value, depth = 0) {
  if (Array.isArray(value)) return value
  if (value === null || typeof value !== "object") return null
  if (Array.isArray(value.tools)) return value.tools
  const result = value.result
  if (result !== null && typeof result === "object" && !Array.isArray(result)) {
    if (Array.isArray(result.tools)) return result.tools
    if (depth === 0 && Array.isArray(result.content)) {
      const text = result.content.find((item) => item !== null && typeof item === "object" && item.type === "text")?.text
      if (typeof text === "string") {
        try {
          return extractMcpTools(parseUnambiguousJson(text), depth + 1)
        } catch {
          return null
        }
      }
    }
  }
  return null
}
// root must come from the scanned path, not cwd: the MCP host cwd is often another repo
function scanPathRoot(args, protocolVersion) {
  const path = typeof args?.path === "string" && args.path !== "" ? args.path : "."
  const abs = resolve(path)
  const entry = statSync(abs, { throwIfNoEntry: false })
  if (entry === undefined) return { error: mcpToolResult(T("mcpPathDoesNotExist", abs), true, protocolVersion) }
  if (!entry.isFile() && !entry.isDirectory()) return { error: mcpToolResult(T("mcpPathNotFileOrDirectory"), true, protocolVersion) }
  return { abs, root: gitToplevel(entry.isFile() ? dirname(abs) : abs) }
}
export function mcpCallTool(name, args, protocolVersion) {
  if (args !== undefined && (args === null || typeof args !== "object" || Array.isArray(args))) {
    return mcpToolResult(T("mcpToolArgumentsObject"), true, protocolVersion)
  }
  const schema = MCP_TOOLS.find((tool) => tool.name === name)?.inputSchema
  if (schema && Object.keys(args ?? {}).some((key) => !Object.hasOwn(schema.properties, key))) {
    return mcpToolResult(T("mcpUnknownToolArgument"), true, protocolVersion)
  }
  if ((name === "slop_scan" || name === "slop_harness") && args?.path !== undefined && typeof args.path !== "string") {
    return mcpToolResult(T("mcpPathMustBeString"), true, protocolVersion)
  }
  if (name === "slop_explain" && (typeof args?.ruleId !== "string" || args.ruleId === "")) {
    return mcpToolResult(T("mcpRuleIdNonEmpty"), true, protocolVersion)
  }
  if (name === "slop_harness") {
    if (args?.layer !== undefined && (typeof args.layer !== "string" || !["all", "integrity", "arch", "drift", "clones"].includes(args.layer))) {
      return mcpToolResult(T("mcpUnsupportedLayer"), true, protocolVersion)
    }
    if (args?.format !== undefined && (typeof args.format !== "string" || !["agent", "text", "json"].includes(args.format))) {
      return mcpToolResult(T("mcpUnsupportedFormat"), true, protocolVersion)
    }
  }
  if (name === "slop_mcp_lint") {
    if (args?.format !== undefined && (typeof args.format !== "string" || !["agent", "text", "json"].includes(args.format))) {
      return mcpToolResult(T("mcpUnsupportedFormat"), true, protocolVersion)
    }
    if (args?.maxBytes !== undefined && (typeof args.maxBytes !== "number" || !Number.isFinite(args.maxBytes) || args.maxBytes < 1)) {
      return mcpToolResult(T("mcpMaxBytesPositive"), true, protocolVersion)
    }
    if (args?.tools !== undefined && !Array.isArray(args.tools)) {
      return mcpToolResult(T("mcpToolsArray"), true, protocolVersion)
    }
    if (args?.path !== undefined && typeof args.path !== "string") {
      return mcpToolResult(T("mcpPathMustBeString"), true, protocolVersion)
    }
    if (args?.json !== undefined && typeof args.json !== "string") {
      return mcpToolResult(T("mcpJsonString"), true, protocolVersion)
    }
    const sources = ["tools", "path", "json"].filter((key) => args?.[key] !== undefined)
    if (sources.length === 0) return mcpToolResult(T("mcpProvideInput"), true, protocolVersion)
    if (sources.length > 1) return mcpToolResult(T("mcpInputsExclusive"), true, protocolVersion)
  }
  if (name === "slop_scan") {
    const { abs, root, error } = scanPathRoot(args, protocolVersion)
    if (error) return error
    let config
    try {
      config = loadConfig(root)
    } catch (error) {
      return mcpToolResult(T("mcpConfigErrorRu", error.message), true, protocolVersion)
    }
    const files = collectFiles([abs], root, config?.excludePaths ?? [])
    const findings = applyRuleConfig(scanFiles(files, root, configOptions(config), genContext(root, config)), config)
    let baseline
    try { baseline = loadBaseline(root) } catch (error) {
      return mcpToolResult(T("mcpBaselineReadFailed", error instanceof Error ? error.message : String(error)), true, protocolVersion)
    }
    return mcpToolResult(findingsToText(maskBaselined(baseline, findings)), false, protocolVersion)
  }
  if (name === "slop_explain") {
    const text = explainText(String(args?.ruleId ?? ""))
    return text === null ? mcpToolResult(T("mcpRuleNotFoundRu"), true, protocolVersion) : mcpToolResult(text, false, protocolVersion)
  }
  if (name === "slop_baseline") {
    let baseline
    try { baseline = loadBaseline(gitToplevel(process.cwd())) } catch (error) {
      return mcpToolResult(T("mcpBaselineReadFailed", error instanceof Error ? error.message : String(error)), true, protocolVersion)
    }
    const entries = [...baseline.legacy, ...[...baseline.fp].map((p) => `fp:${p}`)]
    return mcpToolResult(entries.length === 0 ? T("mcpBaselineEmptyRu") : entries.join("\n"), false, protocolVersion)
  }
  if (name === "slop_harness") {
    const layer = typeof args?.layer === "string" ? args.layer : "all"
    const format = typeof args?.format === "string" ? args.format : "agent"
    const { abs, root, error } = scanPathRoot(args, protocolVersion)
    if (error) return error
    let config
    try {
      config = loadConfig(root)
    } catch (error) {
      return mcpToolResult(T("mcpConfigErrorRu", error.message), true, protocolVersion)
    }
    const genCtx = genContext(root, config)
    const scanContext = createScanContext({ paths: [abs], root, excludePaths: config?.excludePaths ?? [], genCtx, options: configOptions(config) })
    const opts = {
      excludePaths: config?.excludePaths ?? [],
      genCtx,
      scanContext,
      maxFileLines: config?.archMaxFileLines ?? DEFAULT_MAX_FILE_SLOC,
      maxDirEntries: config?.archMaxDirEntries ?? DEFAULT_MAX_DIR_ENTRIES,
      maxFunctionLines: config?.archMaxFunctionLines ?? DEFAULT_MAX_FUNCTION_SLOC,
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
  if (name === "slop_mcp_lint") {
    let tools = args.tools
    if (tools === undefined) {
      let text = args.json
      if (text === undefined) {
        const abs = resolve(args.path)
        const entry = statSync(abs, { throwIfNoEntry: false })
        if (entry === undefined) return mcpToolResult(T("mcpPathDoesNotExist", abs), true, protocolVersion)
        if (!entry.isFile()) return mcpToolResult(T("mcpPathNotFile"), true, protocolVersion)
        if (entry.size > MAX_INPUT_BYTES) return mcpToolResult(T("mcpToolsListTooLarge"), true, protocolVersion)
        try {
          text = readFileSync(abs, "utf8")
        } catch (error) {
          return mcpToolResult(T("mcpReadFailed", error instanceof Error ? error.message : String(error)), true, protocolVersion)
        }
      }
      let parsed
      try {
        parsed = parseUnambiguousJson(text)
      } catch {
        return mcpToolResult(T("mcpInvalidJson"), true, protocolVersion)
      }
      tools = extractMcpTools(parsed)
      if (tools === null) return mcpToolResult(T("mcpNoToolsArray"), true, protocolVersion)
    }
    const findings = lintMcpTools(tools, { maxBytes: args.maxBytes })
    const format = typeof args.format === "string" ? args.format : "agent"
    const text = format === "json" ? toRdjson(findings) : format === "text" ? findingsToText(findings, false, false) : toAgentFormat(findings)
    return mcpToolResult(text, false, protocolVersion)
  }
  return mcpToolResult(T("mcpUnknownTool", name), true, protocolVersion)
}
export function createMcpHandler({ version = toolVersion(), callTool = mcpCallTool } = {}) {
  let negotiated = null
  let ready = false
  const serverInfo = { name: "stop-ai-slop", version }
  const capabilities = { tools: {} }
  const knownMethods = new Set(["initialize", "ping", "server/discover", "tools/list", "tools/call"])
  const completeResult = (result, protocolVersion) => RESULT_TYPE_PROTOCOLS.has(protocolVersion) ? { resultType: "complete", ...result } : result
  const metaProtocol = (params) => {
    const meta = params?._meta
    if (meta === undefined) return {}
    if (meta === null || typeof meta !== "object" || Array.isArray(meta)) return { invalid: true }
    if (!Object.hasOwn(meta, META_PROTOCOL_VERSION)) return {}
    const requested = meta[META_PROTOCOL_VERSION]
    if (typeof requested !== "string" || requested === "") return { invalid: true }
    if (!MCP_PROTOCOLS.includes(requested)) return { unsupported: requested }
    const caps = meta[META_CLIENT_CAPABILITIES]
    if (caps === null || typeof caps !== "object" || Array.isArray(caps)) return { invalid: true }
    return { version: requested }
  }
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
    if (!knownMethods.has(method)) return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }
    const meta = metaProtocol(params)
    if (meta.invalid) return badParams()
    if (meta.unsupported) {
      return { jsonrpc: "2.0", id, error: { code: -32022, message: "Unsupported protocol version", data: { requested: meta.unsupported, supported: MCP_PROTOCOLS } } }
    }
    const effectiveVersion = meta.version ?? negotiated
    const stateError = (message) => ({ jsonrpc: "2.0", id, error: { code: -32002, message } })
    if (method === "initialize") {
      if (negotiated !== null) return stateError("MCP session is already initialized")
      // Legacy initialize validates only protocolVersion: old clients omit capabilities/clientInfo.
      const requested = params?.protocolVersion
      negotiated = MCP_PROTOCOLS.includes(requested) ? requested : MCP_PROTOCOLS[MCP_PROTOCOLS.length - 1]
      return {
        jsonrpc: "2.0",
        id,
        result: completeResult({
          protocolVersion: negotiated,
          capabilities,
          serverInfo,
        }, negotiated),
      }
    }
    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: completeResult({}, effectiveVersion) }
    }
    if (method === "server/discover") {
      if (meta.version === undefined) return badParams()
      return {
        jsonrpc: "2.0",
        id,
        result: {
          resultType: "complete",
          supportedVersions: MCP_PROTOCOLS,
          capabilities,
          _meta: { [META_SERVER_INFO]: serverInfo },
          ...MCP_CACHE_HINTS,
        },
      }
    }
    if (meta.version !== MCP_MODERN_PROTOCOL && !ready) return stateError("MCP session is not ready")
    if (method === "tools/list") {
      const result = completeResult({ tools: MCP_TOOLS }, effectiveVersion)
      if (RESULT_TYPE_PROTOCOLS.has(effectiveVersion)) Object.assign(result, MCP_CACHE_HINTS)
      return { jsonrpc: "2.0", id, result }
    }
    if (method === "tools/call") {
      if (!MCP_TOOLS.some((tool) => tool.name === params?.name)) return badParams()
      const args = params?.arguments
      if (args !== undefined && (args === null || typeof args !== "object" || Array.isArray(args))) return badParams()
      let result
      try {
        result = callTool(params?.name, args, effectiveVersion)
      } catch (error) {
        result = mcpToolResult(String(error?.message ?? error), true, effectiveVersion)
      }
      return { jsonrpc: "2.0", id, result }
    }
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
      // Batch is removed from modern MCP; kept as an unadvertised compatibility extension.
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
    console.error(T("mcpIoFailed", error instanceof Error ? error.message : String(error)))
    return 2
  }
}
