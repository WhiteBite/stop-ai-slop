#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const chrome = process.env.SLOP_TEST_CHROME
if (!chrome) { console.log("native real CDP browser: skipped (set SLOP_TEST_CHROME)"); process.exit(0) }
const binary = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const scanner = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const profile = mkdtempSync(join(tmpdir(), "slop-native-cdp-browser-"))
const work = mkdtempSync(join(tmpdir(), "slop-native-cdp-work-"))
writeFileSync(join(work, "page.html"), '<html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main>ok</main></body></html>')
const server = createServer((request, response) => {
  const bad = request.url === "/bad" || request.url === "/slow"
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
  if (request.url === "/quality") {
    response.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body { background: rgb(255,255,255) } h1 { font: 16px monospace; width: 170px; color: rgb(170,170,170) }</style></head><body><h1>alpha beta gamma delta</h1></body></html>')
    return
  }
  if (request.url === "/complex") {
    response.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body { background: rgb(255,255,255) } p { opacity: .5; color: #aaa } h1 { font: 16px monospace; width: 170px }</style></head><body><p>translucent text</p><h1>alpha beta <span>gamma</span> delta</h1></body></html>')
    return
  }
  const wide = /^\/wide(\d+)$/.exec(request.url ?? "")
  if (wide) {
    response.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{background:rgb(255,255,255)}</style></head><body><div style="width:${wide[1]}px;height:5px"></div></body></html>`)
    return
  }
  if (request.url === "/slow") {
    response.write('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}button{width:20px;height:20px}.content{width:1800px;height:1px}</style></head><body><h1>Page heading</h1>')
    setTimeout(() => response.end('<button>OK</button><div class="content"></div></body></html>'), 1200)
    return
  }
  response.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}button{box-sizing:border-box;width:${bad ? 20 : 60}px;height:${bad ? 20 : 60}px}.content{width:${bad ? 1800 : 100}px;height:1px}</style></head><body><h1>Page heading</h1><button>OK</button><div class="content"></div></body></html>`)
})
await new Promise((resolveListen, rejectListen) => { server.once("error", rejectListen); server.listen(0, "127.0.0.1", resolveListen) })
const args = ["--headless=new", "--disable-gpu", "--disable-background-networking", "--no-first-run", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "--remote-allow-origins=*", `--user-data-dir=${profile}`, "about:blank"]
if (process.env.SLOP_TEST_CHROME_NO_SANDBOX === "1") args.unshift("--no-sandbox")
const child = spawn(chrome, args, { detached: process.platform !== "win32", stdio: ["ignore", "ignore", "pipe"] })
let browserStderr = ""
child.stderr.setEncoding("utf8")
child.stderr.on("data", (data) => { browserStderr += data })
const exited = new Promise((resolveExit) => child.once("exit", resolveExit))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key]
function run(command, args) {
  return new Promise((resolveRun, rejectRun) => {
    const processHandle = spawn(command, args, { cwd: work, env, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = "", stderr = ""
    processHandle.stdout.setEncoding("utf8")
    processHandle.stderr.setEncoding("utf8")
    processHandle.stdout.on("data", (data) => { stdout += data })
    processHandle.stderr.on("data", (data) => { stderr += data })
    const timer = setTimeout(() => processHandle.kill("SIGKILL"), 30000)
    processHandle.once("error", rejectRun)
    processHandle.once("exit", (status, signal) => {
      clearTimeout(timer)
      resolveRun({ status, signal, stdout, stderr })
    })
  })
}
function native(args) { return run(binary, args) }
function node(args) { return run(process.execPath, [scanner, ...args]) }
function diagnostics(result) { return JSON.parse(result.stdout).diagnostics }
try {
  const browserWsUrl = await new Promise((resolveWs, rejectWs) => {
    const timer = setTimeout(() => rejectWs(new Error(`browser did not start: ${browserStderr.slice(-2000)}`)), 15000)
    child.once("error", (error) => { clearTimeout(timer); rejectWs(error) })
    child.once("exit", (code) => { clearTimeout(timer); rejectWs(new Error(`browser exited ${code}: ${browserStderr.slice(-2000)}`)) })
    child.stderr.on("data", () => {
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(browserStderr)
      if (match) { clearTimeout(timer); resolveWs(match[1]) }
    })
  })
  const endpoint = `http://${new URL(browserWsUrl).host}`
  const base = `http://127.0.0.1:${server.address().port}`
  const pageTargets = async () => {
    const list = await (await fetch(`${endpoint}/json/list`)).json()
    return list.filter((target) => target.type === "page").length
  }
  const targetsBefore = await pageTargets()
  const cliArgs = (page, cdp = endpoint) => ["--ui", "--render", `${base}${page}`, "--cdp", cdp, "--format", "json", "page.html"]
  const compare = async (page) => {
    const expected = await node(cliArgs(page))
    const actual = await native(cliArgs(page))
    assert.equal(actual.status, expected.status, `${page} exit: ${actual.stderr}`)
    assert.equal(actual.stdout, expected.stdout, `${page} output`)
    return actual
  }
  const bad = await compare("/bad")
  assert.equal(bad.status, 1)
  const badFindings = diagnostics(bad)
  assert.equal(badFindings.filter((finding) => finding.ruleId === "ui/render-craft" && finding.message.includes("overflow")).length, 2)
  assert.equal(badFindings.filter((finding) => finding.ruleId === "ui/a11y-basics").length, 2)
  assert.equal((await compare("/clean")).status, 0)
  const quality = await compare("/quality")
  assert.ok(diagnostics(quality).some((finding) => finding.ruleId === "ui/wcag-contrast"))
  assert.ok(diagnostics(quality).some((finding) => finding.ruleId === "ui/render-craft" && finding.message.includes("widow")))
  const complex = await compare("/complex")
  assert.ok(!diagnostics(complex).some((finding) => finding.ruleId === "ui/wcag-contrast"))
  assert.ok(!diagnostics(complex).some((finding) => finding.ruleId === "ui/render-craft" && finding.message.includes("widow")))
  const slow = await compare("/slow")
  assert.ok(diagnostics(slow).some((finding) => finding.ruleId === "ui/render-craft" && finding.message.includes("overflow")))
  assert.ok(diagnostics(slow).some((finding) => finding.ruleId === "ui/a11y-basics"))
  const browserWs = await native(cliArgs("/wide500", browserWsUrl))
  assert.equal(browserWs.status, 0, browserWs.stderr)
  assert.ok(diagnostics(browserWs).some((finding) => finding.ruleId === "ui/render-craft" && finding.message.includes("overflow")))
  const list = await (await fetch(`${endpoint}/json/list`)).json()
  const pageWs = list.find((target) => target.type === "page")?.webSocketDebuggerUrl
  assert.ok(pageWs)
  const rejected = await native(cliArgs("/wide500", pageWs))
  assert.equal(rejected.status, 2)
  assert.match(rejected.stderr, /browser-level ws URL/)
  assert.equal(await pageTargets(), targetsBefore, "audit must not accumulate or hijack page targets")
  console.log("native real CDP browser: Node parity, overflow, contrast, widow, slow load, endpoint forms and target lifecycle passed")
} finally {
  if (process.platform === "win32") {
    if (child.pid !== undefined) spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" })
    await Promise.race([exited, new Promise((resolveExit) => setTimeout(resolveExit, 3000))])
  } else {
    const signalBrowser = (signal) => {
      if (child.pid === undefined) return
      try { process.kill(-child.pid, signal) } catch (error) { if (error.code !== "ESRCH") throw error }
    }
    signalBrowser("SIGTERM")
    let timer
    await Promise.race([exited, new Promise((resolveExit) => { timer = setTimeout(resolveExit, 3000) })])
    clearTimeout(timer)
    signalBrowser("SIGKILL")
    await Promise.race([exited, new Promise((resolveExit) => setTimeout(resolveExit, 1000))])
  }
  server.closeAllConnections?.()
  await new Promise((resolveClose) => server.close(resolveClose))
  rmSync(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 })
  rmSync(work, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 })
}
