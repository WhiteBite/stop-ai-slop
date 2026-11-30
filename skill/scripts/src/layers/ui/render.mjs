import { contrastRatio, parseColor } from "./wcag.mjs"

const ALLOWED_URL_RE = /^https?:\/\/[^\s]+$/i

export function validateRenderUrl(url) {
  if (!ALLOWED_URL_RE.test(String(url ?? ""))) {
    throw new Error(`slop-gate: --render requires an http:// or https:// URL (got "${url}")`)
  }
  return url
}

export function evaluateRenderAudit(url, snapshots) {
  const findings = []
  for (const snap of snapshots) {
    const vp = `${snap.width}x${snap.height ?? 900}`
    if (typeof snap.scrollWidth === "number" && typeof snap.innerWidth === "number" && snap.scrollWidth > snap.innerWidth + 1) {
      findings.push({
        rel: url,
        rule: "ui/render-craft",
        severity: "warning",
        lineNo: 1,
        lines: [`${vp} overflow`],
        reason: `horizontal overflow at ${vp}: scrollWidth ${snap.scrollWidth}px > innerWidth ${snap.innerWidth}px`,
      })
    }
    for (const h of snap.headings ?? []) {
      const words = String(h.text ?? "").trim().split(/\s+/).filter(Boolean)
      const lastLineWords = typeof h.lastLineWords === "number" ? h.lastLineWords : null
      if (words.length >= 4 && h.lineCount >= 2 && lastLineWords === 1) {
        findings.push({
          rel: url,
          rule: "ui/render-craft",
          severity: "warning",
          lineNo: 1,
          lines: [h.text],
          reason: `Gate F26 widow word on heading at ${vp}: "${String(h.text).slice(0, 50)}"`,
        })
      }
    }
    for (const el of snap.smallTargets ?? []) {
      if ((el.width < 44 || el.height < 44) && el.width > 0 && el.height > 0) {
        findings.push({
          rel: url,
          rule: "ui/a11y-basics",
          severity: "error",
          lineNo: 1,
          lines: [el.selector ?? el.tag ?? "interactive"],
          reason: `rendered touch target ${Math.round(el.width)}x${Math.round(el.height)}px < 44px at ${vp}`,
        })
      }
    }
    for (const pair of snap.contrastSamples ?? []) {
      const fg = parseColor(pair.color)
      const bg = parseColor(pair.backgroundColor)
      const ratio = contrastRatio(fg, bg)
      const threshold = pair.fontSize >= 24 || (pair.fontSize >= 18.66 && pair.fontWeight >= 700) ? 3.0 : 4.5
      if (ratio !== null && ratio < threshold) {
        findings.push({
          rel: url,
          rule: "ui/wcag-contrast",
          severity: "error",
          lineNo: 1,
          lines: [pair.selector ?? "text"],
          reason: `computed WCAG contrast ${ratio.toFixed(2)}:1 < ${threshold}:1 at ${vp}`,
        })
      }
    }
  }
  return findings
}

async function resolveCdpWsUrl(cdpEndpoint) {
  if (cdpEndpoint.startsWith("ws://") || cdpEndpoint.startsWith("wss://")) return cdpEndpoint
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 5000)
  try {
    const res = await fetch(`${cdpEndpoint.replace(/\/+$/, "")}/json/list`, { signal: ctrl.signal })
    if (!res.ok) throw new Error(`CDP HTTP ${res.status}`)
    const list = await res.json()
    const page = Array.isArray(list) ? list.find((t) => t.type === "page" && t.webSocketDebuggerUrl) : null
    if (!page) throw new Error("no inspectable CDP page target found")
    return page.webSocketDebuggerUrl
  } finally {
    clearTimeout(timer)
  }
}

export async function runCdpRenderAudit(url, { cdp = "http://127.0.0.1:9222", cdpUrl = null, widths = [375, 1280], timeoutMs = 15000 } = {}) {
  validateRenderUrl(url)
  const endpoint = cdpUrl ?? cdp
  if (typeof globalThis.WebSocket !== "function") {
    throw new Error("slop-gate: --render requires Node WebSocket support (Node 22+)")
  }
  const wsUrl = await resolveCdpWsUrl(endpoint)
  const ws = new globalThis.WebSocket(wsUrl)
  let seq = 0
  const pending = new Map()
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`CDP timeout on ${method}`))
      }, timeoutMs)
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
      ws.send(JSON.stringify({ id, method, params }))
    })

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP connect timeout")), 5000)
    ws.addEventListener("open", () => {
      clearTimeout(timer)
      resolve()
    })
    ws.addEventListener("error", (e) => {
      clearTimeout(timer)
      reject(new Error(`CDP connection failed: ${e.message ?? "error"}`))
    })
  })
  ws.addEventListener("message", (ev) => {
    try {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) p.reject(new Error(msg.error.message ?? "CDP error"))
        else p.resolve(msg.result)
      }
    } catch {
      // ignore non-JSON frames
    }
  })

  const probeExpr = `(() => {
    const headings = [...document.querySelectorAll("h1,h2,h3")].slice(0, 20).map((el) => {
      const text = (el.innerText || "").trim();
      const cs = getComputedStyle(el);
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2 || 24;
      const rect = el.getBoundingClientRect();
      const lineCount = Math.max(1, Math.round(rect.height / lh));
      return { text, lineCount, lastLineWords: lineCount >= 2 ? 0 : text.split(/\\s+/).length };
    });
    const smallTargets = [...document.querySelectorAll("button,a,[role=button]")].slice(0, 50).map((el) => {
      const r = el.getBoundingClientRect();
      return { tag: el.tagName.toLowerCase(), width: r.width, height: r.height };
    }).filter((x) => x.width > 0 && x.height > 0 && (x.width < 44 || x.height < 44));
    return { innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, headings, smallTargets, contrastSamples: [] };
  })()`

  const snapshots = []
  try {
    await send("Page.enable")
    for (const width of widths) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width <= 480 })
      await send("Page.navigate", { url })
      await new Promise((r) => setTimeout(r, 800))
      const evalRes = await send("Runtime.evaluate", { expression: probeExpr, returnByValue: true })
      if (evalRes?.result?.value) snapshots.push({ width, height: 900, ...evalRes.result.value })
    }
  } finally {
    ws.close()
  }
  return evaluateRenderAudit(url, snapshots)
}
