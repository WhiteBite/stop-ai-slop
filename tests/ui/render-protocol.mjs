#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { PROBE_EXPR, SCROLL_EXPR, runCdpRenderAudit } from "../../skill/scripts/src/layers/ui/render.mjs"

const rustRender = readFileSync(fileURLToPath(new URL("../../crates/slop-ui/src/render.rs", import.meta.url)), "utf8")
const rustExpr = (name) => {
  const marker = `const ${name}: &str = r##"`
  const start = rustRender.indexOf(marker)
  assert.notEqual(start, -1, `${name} missing in Rust render`)
  const body = start + marker.length
  const end = rustRender.indexOf('"##;', body)
  assert.notEqual(end, -1, `${name} terminator missing in Rust render`)
  return rustRender.slice(body, end)
}
assert.equal(rustExpr("SCROLL_EXPR"), SCROLL_EXPR, "Rust/JS scroll probe drift")
assert.equal(rustExpr("PROBE_EXPR"), PROBE_EXPR, "Rust/JS render probe drift")

const originalWs = globalThis.WebSocket, originalFetch = globalThis.fetch
let mode = "ok", closed = 0, calls = []
const baseSample = { emulatedWidth: 375, clientWidth: 375, scrollWidth: 410, headings: [], smallTargets: [{ tag: "button", width: 20, height: 20 }], contrastSamples: [], brokenMedia: [{ tag: "img", src: "https://x.test/a.png" }], iconOnly: [{ tag: "button", selector: "button.icon" }], headingLevels: [1, 3], duplicateIds: [{ id: "dup", count: 2 }], invalidAria: [{ selector: "#x", issue: "unknown role \"buton\"" }], documentMeta: { title: "", lang: "", mainCount: 0, landmarkCount: 0, hasSkipLink: false }, ariaHiddenFocus: [{ tag: "button", selector: "#hidden" }], unnamedInputs: [{ tag: "input", type: "text", selector: "#email" }], motionOffenders: [{ selector: "#spin", kind: "animation", duration: 1 }] }
const sampleFor = (index) => ({ ...baseSample, media: index % 3 === 1 ? { colorScheme: "dark", reducedMotion: false } : index % 3 === 2 ? { colorScheme: "light", reducedMotion: true } : { colorScheme: "light", reducedMotion: false } })
class MockSocket {
  constructor() { this.listeners = new Map(); this.probeCalls = 0; queueMicrotask(() => this.emit(mode === "connect-close" ? "close" : "open", {})) }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn) }
  emit(type, event) { for (const fn of this.listeners.get(type) ?? []) fn(event) }
  send(raw) {
    const { id, method, sessionId, params } = JSON.parse(raw); calls.push(method)
    if (mode === "send") throw Error("injected")
    if (mode === "timeout") return
    queueMicrotask(() => {
      if (mode === "closed") return this.emit("close", {})
      if (mode === "oversized") return this.emit("message", { data: "x".repeat(2 * 1024 * 1024 + 1) })
      if (mode === "malformed") return this.emit("message", { data: "{" })
      let result = {}
      if (method === "Target.createTarget") result = { targetId: "t" }
      if (method === "Target.attachToTarget") result = { sessionId: "s" }
      if (method === "Target.closeTarget") result = { success: true }
      if (sessionId === "s" && method === "Page.navigate") result = mode === "navigation" ? { frameId: "f", errorText: "ERR_FAILED" } : { frameId: "f", loaderId: "loader" }
      if (sessionId === "s" && method === "Page.navigate" && mode !== "load-timeout") {
        const events = mode === "request-fifo" ? [
          ...Array.from({ length: 201 }, (_, index) => ({ method: "Network.requestWillBeSent", params: { requestId: `r${index}`, request: { url: `https://example.invalid/missing-${index}.js` } } })),
          { method: "Network.loadingFailed", params: { requestId: "r0", errorText: "net::ERR_FAILED" } },
          { method: "Network.loadingFailed", params: { requestId: "r200", errorText: "net::ERR_FAILED" } },
        ] : [
          { method: "Network.requestWillBeSent", params: { requestId: "r", request: { url: "https://example.invalid/missing.js" } } },
          { method: "Network.responseReceived", params: { requestId: "r", response: { url: "https://example.invalid/missing.js", status: 404 } } },
          { method: "Runtime.consoleAPICalled", params: { type: "error", args: [{ value: "mock console failure" }] } },
          { method: "Runtime.exceptionThrown", params: { exceptionDetails: { text: "mock page exception" } } },
          { method: "Log.entryAdded", params: { entry: { source: "javascript", level: "error", text: "mock log failure" } } },
        ]
        for (const event of events) this.emit("message", { data: JSON.stringify({ ...event, sessionId: "s" }) })
        this.emit("message", { data: JSON.stringify({ method: "Page.lifecycleEvent", sessionId: "s", params: { name: "load", frameId: mode === "wrong-frame" ? "other" : "f", loaderId: mode === "wrong-loader" ? "other" : "loader" } }) })
      }
      if (sessionId === "s" && method === "Runtime.evaluate" && params?.expression === SCROLL_EXPR) result = mode === "invalid-scroll" ? { result: { value: { steps: 99, maxScroll: 0 } } } : { result: { value: { steps: 1, maxScroll: 0 } } }
      if (sessionId === "s" && method === "Runtime.evaluate" && params?.expression === PROBE_EXPR) {
        const sample = sampleFor(this.probeCalls++)
        result = mode === "exception" ? { exceptionDetails: {} } : mode === "missing" ? { result: {} } : mode === "invalid" ? { result: { value: { ...sample, clientWidth: null } } } : mode === "wrong-width" ? { result: { value: { ...sample, emulatedWidth: 300 } } } : mode === "invalid-selector" ? { result: { value: { ...sample, smallTargets: [{ tag: "button", width: 20, height: 20, selector: {} }] } } } : mode === "invalid-meta" ? { result: { value: { ...sample, documentMeta: null } } } : mode === "oversized-aria" ? { result: { value: { ...sample, invalidAria: Array.from({ length: 51 }, () => ({ selector: "#x", issue: "x" })) } } } : mode === "wrong-media" ? { result: { value: { ...sample, media: { colorScheme: "dark", reducedMotion: true } } } } : { result: { value: sample } }
      }
      this.emit("message", { data: JSON.stringify(sessionId === undefined ? { id, result } : { id, result, sessionId }) })
    })
  }
  close() { closed++ }
}
try {
  globalThis.WebSocket = MockSocket
  const run = () => runCdpRenderAudit("https://example.invalid/", { cdpUrl: "ws://example.invalid/debug", widths: [375], timeoutMs: 50 })
  const findings = await run(); assert.ok(findings.some((f) => f.rule === "ui/render-craft")); assert.ok(findings.some((f) => f.rule === "ui/a11y-basics")); assert.ok(findings.some((f) => f.rule === "ui/broken-media")); assert.ok(findings.some((f) => f.rule === "ui/icon-only-no-name")); assert.ok(findings.some((f) => f.rule === "ui/heading-order")); for (const rule of ["ui/console-errors", "ui/failed-requests", "ui/duplicate-ids", "ui/invalid-aria", "ui/page-structure", "ui/aria-hidden-focus", "ui/input-no-name-render", "ui/reduced-motion-render"]) assert.ok(findings.some((f) => f.rule === rule), rule); assert.equal(closed, 1)
  assert.ok(calls.includes("Target.createTarget") && calls.includes("Target.attachToTarget") && calls.includes("Target.closeTarget"), "dedicated target lifecycle")
  for (const item of ["navigation", "load-timeout", "wrong-frame", "wrong-loader", "exception", "missing", "invalid", "wrong-width", "invalid-selector", "invalid-scroll", "invalid-meta", "oversized-aria", "wrong-media", "closed", "connect-close", "oversized", "malformed", "send", "timeout"]) {
    mode = item; const before = closed
    await assert.rejects(run, /CDP|snapshot/); assert.equal(closed, before + 1, `${item}: socket must close`)
  }
  assert.ok(calls.includes("Page.navigate") && calls.includes("Runtime.evaluate"))
  mode = "request-fifo"
  const fifoFindings = await run()
  assert.ok(fifoFindings.some((f) => f.rule === "ui/failed-requests" && f.lines[0].includes("missing-200.js")), "newest failed request survives FIFO eviction")
  assert.ok(!fifoFindings.some((f) => f.lines[0].includes("missing-0.js")), "oldest request id is evicted")
  mode = "ok"
  await assert.rejects(() => runCdpRenderAudit("https://example.invalid/", { cdpUrl: "ws://example.invalid/devtools/page/ABC", widths: [375], timeoutMs: 50 }), /browser-level ws URL/)
  await assert.rejects(() => runCdpRenderAudit("https://example.invalid", { cdpUrl: "http://user:pass@example.invalid" }), /invalid CDP endpoint/)
  await assert.rejects(() => runCdpRenderAudit("https://example.invalid", { widths: [] }), /limits/)
  globalThis.fetch = async () => { throw new Error("connection refused") }
  await assert.rejects(() => runCdpRenderAudit("https://example.invalid", { cdp: "http://example.invalid" }), /CDP endpoint unreachable/)
  globalThis.fetch = async () => ({ ok: false, status: 404, body: null })
  await assert.rejects(() => runCdpRenderAudit("https://example.invalid", { cdp: "http://example.invalid" }), /does not look like a Chrome DevTools endpoint/)
  globalThis.fetch = async () => ({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); c.close() } }) })
  await assert.rejects(() => runCdpRenderAudit("https://example.invalid", { cdp: "http://example.invalid" }), /version response exceeds/)
  globalThis.fetch = async () => ({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"webSocketDebuggerUrl":"ws://example.invalid/devtools/browser/x"}')); c.close() } }) })
  assert.ok((await runCdpRenderAudit("https://example.invalid", { cdp: "http://example.invalid", widths: [375], timeoutMs: 50 })).length)
  globalThis.fetch = async () => ({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"foo":1}')); c.close() } }) })
  await assert.rejects(() => runCdpRenderAudit("https://example.invalid", { cdp: "http://example.invalid" }), /does not look like a Chrome DevTools endpoint/)
  const dir = mkdtempSync(join(tmpdir(), "slop-cdp-cli-"))
  try {
    writeFileSync(join(dir, "page.html"), "<html lang=\"en\"><main>ok</main></html>\n")
    const preload = join(dir, "preload.cjs")
    writeFileSync(preload, `global.WebSocket = class { constructor(){this.listeners={};queueMicrotask(()=>this.emit('open',{}))} addEventListener(t,f){(this.listeners[t]??=[]).push(f)} emit(t,e){for(const f of this.listeners[t]??[])f(e)} send(s){const {id,method,sessionId}=JSON.parse(s);queueMicrotask(()=>{let result={};if(method==='Target.createTarget')result={targetId:'t'};if(method==='Target.attachToTarget')result={sessionId:'s'};if(method==='Target.closeTarget')result={success:true};if(sessionId==='s'&&method==='Page.navigate')result={frameId:'x',errorText:'ERR_FAILED'};this.emit('message',{data:JSON.stringify({id,result})})})} close(){} };`)
    const result = spawnSync(process.execPath, ["-r", preload, resolve("skill/scripts/scan.mjs"), "--ui", "--render", "https://example.invalid/", "--cdp", "ws://example.invalid", "page.html"], { cwd: dir, encoding: "utf8", timeout: 10000 })
    assert.equal(result.error, undefined, result.error?.message); assert.equal(result.status, 2, result.stderr); assert.match(result.stderr, /navigation failed/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
  console.log("CDP protocol: mock navigation/load, snapshot validation, limits, endpoint forms, target lifecycle, failures and CLI exit passed; no browser tested")
} finally { globalThis.WebSocket = originalWs; globalThis.fetch = originalFetch }
