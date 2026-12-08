#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { runCdpRenderAudit } from "../../skill/scripts/src/layers/ui/render.mjs"

const originalWs = globalThis.WebSocket, originalFetch = globalThis.fetch
let mode = "ok", closed = 0, calls = []
const sample = { innerWidth: 375, scrollWidth: 410, headings: [], smallTargets: [{ tag: "button", width: 20, height: 20 }], contrastSamples: [], brokenMedia: [{ tag: "img", src: "https://x.test/a.png" }], iconOnly: [{ tag: "button", selector: "button.icon" }], headingLevels: [1, 3] }
class MockSocket {
  constructor() { this.listeners = new Map(); queueMicrotask(() => this.emit(mode === "connect-close" ? "close" : "open", {})) }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn) }
  emit(type, event) { for (const fn of this.listeners.get(type) ?? []) fn(event) }
  send(raw) {
    const { id, method } = JSON.parse(raw); calls.push(method)
    if (mode === "send") throw Error("injected")
    if (mode === "timeout") return
    queueMicrotask(() => {
      if (mode === "closed") return this.emit("close", {})
      if (mode === "oversized") return this.emit("message", { data: "x".repeat(2 * 1024 * 1024 + 1) })
      if (mode === "malformed") return this.emit("message", { data: "{" })
      let result = {}
      if (method === "Page.navigate") result = mode === "navigation" ? { frameId: "f", errorText: "ERR_FAILED" } : { frameId: "f", loaderId: "loader" }
      if (method === "Page.navigate" && mode !== "load-timeout") {
        this.emit("message", { data: JSON.stringify({ method: "Page.lifecycleEvent", params: { name: "load", frameId: mode === "wrong-frame" ? "other" : "f", loaderId: mode === "wrong-loader" ? "other" : "loader" } }) })
      }
      if (method === "Runtime.evaluate") result = mode === "exception" ? { exceptionDetails: {} } : mode === "missing" ? { result: {} } : mode === "invalid" ? { result: { value: { ...sample, innerWidth: null } } } : mode === "invalid-selector" ? { result: { value: { ...sample, smallTargets: [{ tag: "button", width: 20, height: 20, selector: {} }] } } } : { result: { value: sample } }
      this.emit("message", { data: JSON.stringify({ id, result }) })
    })
  }
  close() { closed++ }
}
try {
  globalThis.WebSocket = MockSocket
  const run = () => runCdpRenderAudit("https://example.invalid/", { cdpUrl: "ws://example.invalid/debug", widths: [375], timeoutMs: 50 })
  const findings = await run(); assert.ok(findings.some((f) => f.rule === "ui/render-craft")); assert.ok(findings.some((f) => f.rule === "ui/a11y-basics")); assert.ok(findings.some((f) => f.rule === "ui/broken-media")); assert.ok(findings.some((f) => f.rule === "ui/icon-only-no-name")); assert.ok(findings.some((f) => f.rule === "ui/heading-order")); assert.equal(closed, 1)
  for (const item of ["navigation", "load-timeout", "wrong-frame", "wrong-loader", "exception", "missing", "invalid", "invalid-selector", "closed", "connect-close", "oversized", "malformed", "send", "timeout"]) {
    mode = item; const before = closed
    await assert.rejects(run, /CDP|snapshot/); assert.equal(closed, before + 1, `${item}: socket must close`)
  }
  assert.ok(calls.includes("Page.navigate") && calls.includes("Runtime.evaluate"))
  mode = "ok"
  await assert.rejects(() => runCdpRenderAudit("https://example.invalid", { cdpUrl: "http://user:pass@example.invalid" }), /invalid CDP endpoint/)
  await assert.rejects(() => runCdpRenderAudit("https://example.invalid", { widths: [] }), /limits/)
  globalThis.fetch = async () => ({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); c.close() } }) })
  await assert.rejects(() => runCdpRenderAudit("https://example.invalid", { cdp: "http://example.invalid" }), /target list exceeds/)
  globalThis.fetch = async () => ({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('[{"type":"page","webSocketDebuggerUrl":"ws://example.invalid/socket"}]')); c.close() } }) })
  assert.ok((await runCdpRenderAudit("https://example.invalid", { cdp: "http://example.invalid", widths: [375], timeoutMs: 50 })).length)
  const dir = mkdtempSync(join(tmpdir(), "slop-cdp-cli-"))
  try {
    writeFileSync(join(dir, "page.html"), "<html lang=\"en\"><main>ok</main></html>\n")
    const preload = join(dir, "preload.cjs")
    writeFileSync(preload, `global.WebSocket = class { constructor(){this.listeners={};queueMicrotask(()=>this.emit('open',{}))} addEventListener(t,f){(this.listeners[t]??=[]).push(f)} emit(t,e){for(const f of this.listeners[t]??[])f(e)} send(s){const {id,method}=JSON.parse(s);queueMicrotask(()=>this.emit('message',{data:JSON.stringify({id,result:method==='Page.navigate'?{frameId:'x',errorText:'ERR_FAILED'}:{}})}))} close(){} };`)
    const result = spawnSync(process.execPath, ["-r", preload, resolve("skill/scripts/scan.mjs"), "--ui", "--render", "https://example.invalid/", "--cdp", "ws://example.invalid", "page.html"], { cwd: dir, encoding: "utf8", timeout: 10000 })
    assert.equal(result.error, undefined, result.error?.message); assert.equal(result.status, 2, result.stderr); assert.match(result.stderr, /navigation failed/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
  console.log("CDP protocol: mock navigation/load, snapshot validation, limits, failures and CLI exit passed; no browser tested")
} finally { globalThis.WebSocket = originalWs; globalThis.fetch = originalFetch }
