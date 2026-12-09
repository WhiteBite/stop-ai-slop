#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { createServer } from "node:http"
import { once } from "node:events"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { runCdpRenderAudit } from "../../skill/scripts/src/layers/ui/render.mjs"

const chrome = process.env.SLOP_TEST_CHROME
if (!chrome) { console.log("real CDP browser: skipped (set SLOP_TEST_CHROME)"); process.exit(0) }
const profile = mkdtempSync(join(tmpdir(), "slop-cdp-browser-"))
const server = createServer((request, response) => {
  const bad = request.url === "/bad" || request.url === "/slow"
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
  if (request.url === "/hang") { response.write("<!doctype html><html><body>"); return }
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
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    body { margin: 0; } button { box-sizing: border-box; width: ${bad ? 20 : 60}px; height: ${bad ? 20 : 60}px; }
    .content { width: ${bad ? 1800 : 100}%; ${bad ? "width:1800px;" : ""} height: 1px; }
    </style></head><body><h1>Page heading</h1><button>OK</button><div class="content"></div></body></html>`
  if (request.url === "/slow") { response.write("<!doctype html><html><body>"); setTimeout(() => response.end('<button style="width:20px;height:20px">OK</button><div style="width:1800px;height:1px"></div></body></html>'), 1200) }
  else response.end(html)
})
await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve) })
const args = ["--headless=new", "--disable-gpu", "--disable-background-networking", "--no-first-run", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "--remote-allow-origins=*", `--user-data-dir=${profile}`, "about:blank"]
if (process.env.SLOP_TEST_CHROME_NO_SANDBOX === "1") args.unshift("--no-sandbox")
const child = spawn(chrome, args, { detached: process.platform !== "win32", stdio: ["ignore", "ignore", "pipe"] })
let stderr = ""
child.stderr.setEncoding("utf8"); child.stderr.on("data", (data) => { stderr += data })
const exited = once(child, "exit").catch(() => [])
try {
  const browserWsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`browser did not start: ${stderr.slice(-2000)}`)), 15000)
    child.once("error", (error) => { clearTimeout(timer); reject(error) })
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`browser exited ${code}: ${stderr.slice(-2000)}`)) })
    child.stderr.on("data", () => {
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(stderr)
      if (m) { clearTimeout(timer); resolve(m[1]) }
    })
  })
  const endpoint = `http://${new URL(browserWsUrl).host}`
  const pageTargets = async () => {
    const list = await (await fetch(`${endpoint}/json/list`)).json()
    return list.filter((t) => t.type === "page").length
  }
  const targetsBefore = await pageTargets()
  const base = `http://127.0.0.1:${server.address().port}`
  const bad = await runCdpRenderAudit(`${base}/bad`, { cdp: endpoint, widths: [375, 1280] })
  assert.equal(bad.filter((f) => f.rule === "ui/render-craft" && f.reason.includes("overflow")).length, 2)
  assert.equal(bad.filter((f) => f.rule === "ui/a11y-basics").length, 2)
  const clean = await runCdpRenderAudit(`${base}/clean`, { cdp: endpoint, widths: [375, 1280] })
  assert.deepEqual(clean, [])
  writeFileSync(join(profile, "page.html"), '<html lang="en"><body><main>ok</main></body></html>')
  const cli = spawn(process.execPath, [resolve("skill/scripts/scan.mjs"), "--ui", "--render", `${base}/bad`, "--cdp", endpoint, "--format", "json", "page.html"], { cwd: profile, env: { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }, stdio: ["ignore", "pipe", "pipe"] })
  let out = "", err = ""
  cli.stdout.setEncoding("utf8").on("data", (data) => { out += data })
  cli.stderr.setEncoding("utf8").on("data", (data) => { err += data })
  const timer = setTimeout(() => cli.kill("SIGKILL"), 15000)
  const [code] = await once(cli, "exit"); clearTimeout(timer)
  assert.equal(code, 1, err)
  const diagnostics = JSON.parse(out).diagnostics
  assert.ok(diagnostics.some((f) => f.ruleId === "ui/render-craft"))
  assert.ok(diagnostics.some((f) => f.ruleId === "ui/a11y-basics"))
  const quality = await runCdpRenderAudit(`${base}/quality`, { cdp: endpoint, widths: [375] })
  assert.ok(quality.some((f) => f.rule === "ui/wcag-contrast"), "low-contrast opaque text should be sampled")
  assert.ok(quality.some((f) => f.rule === "ui/render-craft" && f.reason.includes("widow")), "simple wrapped heading should report a widow")
  const complex = await runCdpRenderAudit(`${base}/complex`, { cdp: endpoint, widths: [375] })
  assert.ok(!complex.some((f) => f.rule === "ui/wcag-contrast"), "translucent composition is not treated as an opaque contrast sample")
  assert.ok(!complex.some((f) => f.rule === "ui/render-craft" && f.reason.includes("widow")), "nested markup is not approximated as a simple heading")
  const slow = await runCdpRenderAudit(`${base}/slow`, { cdp: endpoint, widths: [375], timeoutMs: 5000 })
  assert.ok(slow.some((f) => f.rule === "ui/render-craft" && f.reason.includes("overflow")), "must wait for slow page load")
  assert.ok(slow.some((f) => f.rule === "ui/a11y-basics"), "must inspect late target")
  await assert.rejects(() => runCdpRenderAudit(`${base}/hang`, { cdp: endpoint, widths: [375], timeoutMs: 500 }), /load timeout/)
  for (const width of [500, 1000]) {
    const wide = await runCdpRenderAudit(`${base}/wide${width}`, { cdp: endpoint, widths: [375] })
    assert.ok(wide.some((f) => f.rule === "ui/render-craft" && f.reason.includes("overflow")), `${width}px content at 375 viewport must overflow`)
  }
  const viaBrowserWs = await runCdpRenderAudit(`${base}/wide500`, { cdpUrl: browserWsUrl, widths: [375] })
  assert.ok(viaBrowserWs.some((f) => f.rule === "ui/render-craft" && f.reason.includes("overflow")), "browser-level ws endpoint must be accepted")
  assert.equal(await pageTargets(), targetsBefore, "audit must not accumulate or hijack page targets")
  console.log("real CDP browser: overflow, targets, contrast, widow, slow load, timeout, endpoint forms and target lifecycle passed")
} finally {
  if (process.platform === "win32") {
    // child.kill signals only the direct child on Windows; taskkill /T removes the renderer tree.
    if (child.pid !== undefined) {
      await new Promise((resolve) => {
        const tk = spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" })
        tk.once("exit", resolve); tk.once("error", resolve)
      })
    }
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))])
  } else {
    const signalBrowser = (signal) => {
      if (child.pid === undefined) return
      try { process.kill(-child.pid, signal) } catch (error) { if (error.code !== "ESRCH") throw error }
    }
    signalBrowser("SIGTERM")
    let timer
    await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(resolve, 3000) })])
    clearTimeout(timer)
    // Chrome may leave descendants running after its main process exits.
    signalBrowser("SIGKILL")
    if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      try {
        await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("browser did not exit after SIGKILL")), 3000) })])
      } finally { clearTimeout(timer) }
    }
  }
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
  await rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 })
}
