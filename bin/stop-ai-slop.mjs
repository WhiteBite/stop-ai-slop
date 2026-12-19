#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { resolve } from "node:path"
import { isStagedHookInvocation, stagedTestCoverageNeedsNode } from "../skill/scripts/src/gate/hook-delegation.mjs"

const TARGETS = new Set(["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"])
const truthy = (value) => value !== undefined && value !== "" && value !== "0" && value !== "false"
const scanner = fileURLToPath(new URL("../skill/scripts/scan.mjs", import.meta.url))

const args = process.argv.slice(2)
const noNative = truthy(process.env.STOP_AI_SLOP_NO_NATIVE)
const debug = truthy(process.env.STOP_AI_SLOP_SHIM_DEBUG)
const say = (message) => process.stderr.write(`stop-ai-slop: ${message}\n`)
const warn = (message) => {
  if (noNative) return
  say(`${message}; using the Node implementation. Set STOP_AI_SLOP_NO_NATIVE=1 to use Node permanently and silence this warning`)
}
const trace = (message) => {
  if (debug) say(`shim: ${message}`)
}

function exec(command, commandArgs) {
  return new Promise((resolveExec) => {
    let child
    try {
      child = spawn(command, commandArgs, { stdio: "inherit" })
    } catch (error) {
      resolveExec({ error })
      return
    }
    child.on("error", (error) => resolveExec({ error }))
    child.on("exit", (code) => resolveExec({ code }))
  })
}

function finish(result) {
  process.exit(result.code === null || result.code === undefined ? 1 : result.code)
}

async function nodeFallback(reason) {
  if (reason) warn(reason)
  trace(`using Node scanner ${scanner}`)
  finish(await exec(process.execPath, [scanner, ...args]))
}

function resolvePlatformBinary(key) {
  const file = key.startsWith("win32-") ? "stop-ai-slop.exe" : "stop-ai-slop"
  try {
    return createRequire(import.meta.url).resolve(`@stop-ai-slop/${key}/bin/${file}`)
  } catch {
    return null
  }
}

async function stagedHookNeedsNode() {
  const pathExists = (path) => typeof path === "string" && existsSync(resolve(process.cwd(), path))
  if (!isStagedHookInvocation(args, pathExists)) return false
  try {
    const [configModule, gitModule, testRulesModule, testExtractModule] = await Promise.all([
      import("../skill/scripts/src/runtime/config.mjs"),
      import("../skill/scripts/src/runtime/git.mjs"),
      import("../skill/scripts/src/layers/test/rules.mjs"),
      import("../skill/scripts/src/layers/test/extract.mjs"),
    ])
    const root = gitModule.gitToplevel(process.cwd())
    const config = configModule.loadConfig(root)
    const output = execFileSync("git", ["diff", "--cached", "--name-only", "-z"], {
      cwd: root,
      encoding: "buffer",
      maxBuffer: 4 * 1024 * 1024,
      timeout: 5000,
    })
    const text = new TextDecoder("utf-8", { fatal: true }).decode(output)
    const stagedFiles = text.split("\0").filter((file) => file !== "")
    return stagedTestCoverageNeedsNode({
      args,
      config,
      stagedFiles,
      testRules: testRulesModule.TEST_RULES,
      isTestFilePath: testExtractModule.isTestFilePath,
      pathExists,
    })
  } catch {
    return true
  }
}

async function main() {
  if (noNative) {
    trace("STOP_AI_SLOP_NO_NATIVE is set, skipping native resolution")
    return nodeFallback(null)
  }
  if (await stagedHookNeedsNode()) {
    trace("active experimental test rules in a staged test file require the Node implementation")
    return nodeFallback(null)
  }
  const override = process.env.STOP_AI_SLOP_NATIVE_BIN
  if (override) {
    if (!existsSync(override)) return nodeFallback(`STOP_AI_SLOP_NATIVE_BIN ${override} does not exist`)
    trace(`using STOP_AI_SLOP_NATIVE_BIN ${override}`)
    const result = await exec(override, args)
    if (result.error) return nodeFallback(`native binary at STOP_AI_SLOP_NATIVE_BIN failed to start (${result.error.message})`)
    return finish(result)
  }
  const key = process.env.STOP_AI_SLOP_PLATFORM_KEY ?? `${process.platform}-${process.arch}`
  if (!TARGETS.has(key)) return nodeFallback(`no native build exists for ${key}`)
  const binary = resolvePlatformBinary(key)
  if (!binary) return nodeFallback(`native platform package @stop-ai-slop/${key} is not installed`)
  if (!existsSync(binary)) return nodeFallback(`native binary ${binary} is missing`)
  trace(`using native binary ${binary}`)
  const result = await exec(binary, args)
  if (result.error) return nodeFallback(`native binary ${binary} failed to start (${result.error.message})`)
  finish(result)
}

main()
