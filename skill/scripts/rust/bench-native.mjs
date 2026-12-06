#!/usr/bin/env node
// Each sample starts a new process; the OS page cache is not flushed.
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { cpus, platform, arch, release, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const scanner = fileURLToPath(new URL("../scan.mjs", import.meta.url))
const launcher = fileURLToPath(new URL("../pre-tool-native.sh", import.meta.url))
function integer(value, name, min, max) {
  if (!/^\d+$/.test(value ?? "")) throw new Error(`${name} must be an integer`)
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`${name} must be ${min}..${max}`)
  return n
}
const opts = { binary: "target/release/stop-ai-slop", files: 2000, rounds: 5, warmup: 1 }
try {
  for (let i = 2; i < process.argv.length; i += 2) {
    const flag = process.argv[i], value = process.argv[i + 1]
    if (value === undefined) throw new Error(`${flag} requires a value`)
    if (flag === "--binary") opts.binary = value
    else if (flag === "--files") opts.files = integer(value, flag, 1, 10000)
    else if (flag === "--rounds") opts.rounds = integer(value, flag, 1, 100)
    else if (flag === "--warmup") opts.warmup = integer(value, flag, 0, 20)
    else throw new Error(`unknown option: ${flag}`)
  }
  const binary = resolve(opts.binary)
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "slop-perf-")))
  try {
    const workspace = join(temp, "project"); mkdirSync(workspace)
    for (let i = 0; i < opts.files; i++) writeFileSync(join(workspace, `file-${String(i).padStart(5, "0")}.js`), `export const item${i} = ${i};\n`)
    const env = { ...process.env, STOP_AI_SLOP_LANG: "en", STOP_AI_SLOP_NO_BREAKER: "1", STOP_AI_SLOP_NATIVE_BIN: binary, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
    for (const key of Object.keys(env)) {
      if (key.startsWith("STOP_AI_SLOP_") && !["STOP_AI_SLOP_LANG", "STOP_AI_SLOP_NO_BREAKER", "STOP_AI_SLOP_NATIVE_BIN"].includes(key)) delete env[key]
    }
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES", "NODE_OPTIONS", "NODE_PATH"]) delete env[key]
    const nodeLog = join(temp, "node-fallback.log")
    if (process.platform !== "win32") {
      const observer = join(temp, "observer.cjs")
      writeFileSync(observer, `if (process.argv[1]?.endsWith('/scan.mjs')) require('node:fs').appendFileSync(process.env.SLOP_BENCH_NODE_LOG, 'fallback\\n')`)
      env.SLOP_BENCH_NODE_LOG = nodeLog
      env.SLOP_BENCH_OBSERVER = observer
      env.TMPDIR = temp
    }
    const input = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "new.js", content: "export const answer = 42;\n" } })
    const cases = [
      { name: "node-version", command: process.execPath, args: [scanner, "--version"] },
      { name: "native-version", command: binary, args: ["--version"] },
      { name: "node-pre-tool", command: process.execPath, args: [scanner, "--pre-tool"], input },
      ...(process.platform === "win32" ? [] : [
        { name: "native-pre-tool", command: binary, args: ["--pre-tool-native"], input },
        { name: "native-launcher-pre-tool", command: "sh", args: [launcher], input },
      ]),
      { name: "node-scan", command: process.execPath, args: [scanner, "scan"] },
      { name: "native-scan", command: binary, args: ["scan"] },
    ]
    const results = [], outputs = new Map()
    for (const item of cases) {
      const times = []
      for (let i = 0; i < opts.rounds + opts.warmup; i++) {
        const start = process.hrtime.bigint()
        const run = spawnSync(item.command, item.args, { cwd: workspace, env: item.name === "native-launcher-pre-tool" ? { ...env, NODE_OPTIONS: `--require=${JSON.stringify(env.SLOP_BENCH_OBSERVER)}` } : env, input: item.input, encoding: "utf8", timeout: 120000, maxBuffer: 8 * 1024 * 1024 })
        const ms = Number(process.hrtime.bigint() - start) / 1e6
        if (run.error || run.signal || run.status !== 0) throw new Error(`${item.name} failed: ${run.error?.message ?? run.signal ?? `exit ${run.status}`}: ${run.stderr}`)
        if (outputs.has(item.name) && outputs.get(item.name) !== run.stdout) throw new Error(`${item.name} output changed between samples`)
        outputs.set(item.name, run.stdout)
        if (i >= opts.warmup) times.push(ms)
      }
      const sorted = [...times].sort((a, b) => a - b)
      const percentile = (p) => Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(3))
      results.push({ name: item.name, samples_ms: times.map((n) => Number(n.toFixed(3))), p50_ms: percentile(0.5), p95_ms: percentile(0.95) })
    }
    if (existsSync(nodeLog)) throw new Error("native launcher invoked Node fallback during measurement")
    for (const [left, right] of [["node-version", "native-version"], ["node-scan", "native-scan"], ...(process.platform === "win32" ? [] : [["node-pre-tool", "native-pre-tool"], ["native-pre-tool", "native-launcher-pre-tool"]])]) {
      if (outputs.get(left) !== outputs.get(right)) throw new Error(`${left} and ${right} produced different output on this workload`)
    }
    console.log(JSON.stringify({ schema: 1, note: "fresh process per sample; filesystem cache not flushed; synthetic workload", environment: { platform: platform(), arch: arch(), os_release: release(), cpu: cpus()[0]?.model ?? "unknown", node: process.version }, workload: { files: opts.files, rounds: opts.rounds, warmup: opts.warmup }, results }, null, 2))
  } finally { rmSync(temp, { recursive: true, force: true }) }
} catch (error) {
  console.error(`native benchmark: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 2
}
