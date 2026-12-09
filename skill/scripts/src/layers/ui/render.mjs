import { contrastRatio, parseColor } from "./wcag.mjs"
import { T } from "../../runtime/i18n.mjs"

const ALLOWED_URL_RE = /^https?:\/\/[^\s]+$/i

export function validateRenderUrl(url) {
  if (!ALLOWED_URL_RE.test(String(url ?? ""))) {
    throw new Error(T("renderUrlRequires", url))
  }
  return url
}

export function evaluateRenderAudit(url, snapshots) {
  const findings = []
  for (const snap of snapshots) {
    const vp = `${snap.width}x${snap.height ?? 900}`
    if (typeof snap.scrollWidth === "number" && typeof snap.clientWidth === "number" && snap.scrollWidth > snap.clientWidth + 1) {
      findings.push({
        rel: url,
        rule: "ui/render-craft",
        severity: "warning",
        lineNo: 1,
        lines: [`${vp} overflow`],
        reason: `horizontal overflow at ${vp}: scrollWidth ${snap.scrollWidth}px > clientWidth ${snap.clientWidth}px`,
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
    for (const m of snap.brokenMedia ?? []) {
      findings.push({
        rel: url,
        rule: "ui/broken-media",
        severity: "error",
        lineNo: 1,
        lines: [m.tag ?? "media"],
        reason: `rendered ${m.tag ?? "media"} failed to load${m.src ? ` (${String(m.src).slice(0, 80)})` : ""} at ${vp}`,
      })
    }
    for (const el of snap.iconOnly ?? []) {
      findings.push({
        rel: url,
        rule: "ui/icon-only-no-name",
        severity: "error",
        lineNo: 1,
        lines: [el.selector ?? el.tag ?? "control"],
        reason: `icon-only ${el.tag ?? "control"} has no accessible name at ${vp}`,
      })
    }
    const levels = Array.isArray(snap.headingLevels) ? snap.headingLevels : []
    let skips = 0
    for (let k = 1; k < levels.length && skips < 5; k++) {
      if (levels[k] > levels[k - 1] + 1) {
        skips++
        findings.push({
          rel: url,
          rule: "ui/heading-order",
          severity: "warning",
          lineNo: 1,
          lines: [`h${levels[k - 1]} -> h${levels[k]}`],
          reason: `heading level skip h${levels[k - 1]} -> h${levels[k]} at ${vp}`,
        })
      }
    }
  }
  return findings
}

const MAX_CDP_BYTES = 2 * 1024 * 1024

function checkedEndpoint(url, schemes) {
  if (typeof url !== "string" || url.length > 2048) throw new Error("invalid CDP endpoint")
  let parsed
  try { parsed = new URL(url) } catch { throw new Error("invalid CDP endpoint") }
  if (!schemes.includes(parsed.protocol) || parsed.username || parsed.password) throw new Error("invalid CDP endpoint")
  return url
}

async function fetchBoundedJson(url, maxBytesError) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 5000)
  try {
    let res
    try { res = await fetch(url, { signal: ctrl.signal }) } catch { throw new Error("unreachable") }
    if (!res.ok) throw new Error("not-browser")
    if (!res.body) throw new Error("not-browser")
    const reader = res.body.getReader(), chunks = []
    let size = 0
    try {
      for (;;) {
        let read
        try { read = await reader.read() } catch { throw new Error("unreachable") }
        const { value, done } = read
        if (done) break
        size += value.byteLength
        if (size > MAX_CDP_BYTES) { ctrl.abort(); throw new Error(maxBytesError) }
        chunks.push(value)
      }
    } finally { reader.releaseLock() }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) } catch { throw new Error("not-browser") }
  } finally {
    clearTimeout(timer)
  }
}

async function resolveBrowserWsUrl(cdpEndpoint) {
  if (typeof cdpEndpoint === "string" && /^wss?:\/\//i.test(cdpEndpoint)) {
    const url = checkedEndpoint(cdpEndpoint, ["ws:", "wss:"])
    if (new URL(url).pathname.includes("/devtools/page/")) throw new Error(T("renderCdpPageTarget"))
    return url
  }
  checkedEndpoint(cdpEndpoint, ["http:", "https:"])
  const base = cdpEndpoint.replace(/\/+$/, "")
  let version
  try {
    version = await fetchBoundedJson(`${base}/json/version`, "CDP version response exceeds 2 MiB")
  } catch (error) {
    if (error instanceof Error && error.message === "unreachable") throw new Error(T("renderCdpUnreachable", cdpEndpoint))
    if (error instanceof Error && error.message === "not-browser") throw new Error(T("renderCdpNotBrowser", cdpEndpoint))
    throw error
  }
  if (typeof version?.webSocketDebuggerUrl !== "string" || !version.webSocketDebuggerUrl) throw new Error(T("renderCdpNotBrowser", cdpEndpoint))
  return checkedEndpoint(version.webSocketDebuggerUrl, ["ws:", "wss:"])
}

function validateSnapshot(value, width) {
  const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
  const metric = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 10000000
  const selector = (v) => v === undefined || (typeof v === "string" && v.length <= 256)
  if (!object(value) || !metric(value.clientWidth) || value.clientWidth === 0 || !metric(value.scrollWidth) ||
      !Array.isArray(value.headings) || value.headings.length > 20 || !Array.isArray(value.smallTargets) || value.smallTargets.length > 50 ||
      !Array.isArray(value.contrastSamples) || value.contrastSamples.length > 50 ||
      !Array.isArray(value.brokenMedia) || value.brokenMedia.length > 50 || !Array.isArray(value.iconOnly) || value.iconOnly.length > 50 ||
      !Array.isArray(value.headingLevels) || value.headingLevels.length > 50) throw new Error("invalid CDP snapshot")
  if (!value.headings.every((h) => object(h) && typeof h.text === "string" && h.text.length <= 2048 && metric(h.lineCount) && metric(h.lastLineWords)) ||
      !value.smallTargets.every((t) => object(t) && typeof t.tag === "string" && t.tag.length <= 100 && selector(t.selector) && metric(t.width) && metric(t.height)) ||
      !value.contrastSamples.every((c) => object(c) && typeof c.color === "string" && c.color.length <= 256 && typeof c.backgroundColor === "string" && c.backgroundColor.length <= 256 && selector(c.selector) && metric(c.fontSize) && metric(c.fontWeight)) ||
      !value.brokenMedia.every((m) => object(m) && typeof m.tag === "string" && m.tag.length <= 20 && (m.src === undefined || (typeof m.src === "string" && m.src.length <= 256))) ||
      !value.iconOnly.every((e) => object(e) && typeof e.tag === "string" && e.tag.length <= 100 && selector(e.selector)) ||
      !value.headingLevels.every((l) => Number.isInteger(l) && l >= 1 && l <= 6)) throw new Error("invalid CDP snapshot entries")
  return { width, height: 900, clientWidth: value.clientWidth, scrollWidth: value.scrollWidth, headings: value.headings, smallTargets: value.smallTargets, contrastSamples: value.contrastSamples, brokenMedia: value.brokenMedia, iconOnly: value.iconOnly, headingLevels: value.headingLevels }
}

export async function runCdpRenderAudit(url, { cdp = "http://127.0.0.1:9222", cdpUrl = null, widths = [375, 1280], timeoutMs = 15000 } = {}) {
  validateRenderUrl(url)
  if (!Array.isArray(widths) || widths.length < 1 || widths.length > 8 || widths.some((w) => !Number.isInteger(w) || w < 1 || w > 8192) ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error("invalid CDP audit limits")
  const endpoint = cdpUrl ?? cdp
  if (typeof globalThis.WebSocket !== "function") {
    throw new Error(T("renderNodeWebSocket"))
  }
  const wsUrl = await resolveBrowserWsUrl(endpoint)
  const ws = new globalThis.WebSocket(wsUrl)
  let seq = 0
  let sessionId = null
  let targetId = null
  const pending = new Map(), loaded = new Set()
  let loadWaiter = null
  const rejectPending = (error) => {
    for (const p of pending.values()) p.reject(error)
    pending.clear()
    if (loadWaiter) { const waiter = loadWaiter; loadWaiter = null; waiter.reject(error) }
  }
  const waitForLoad = (frameId, loaderId) => {
    const key = JSON.stringify([frameId, loaderId])
    if (loaded.has(key)) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { loadWaiter = null; reject(new Error("CDP navigation load timeout")) }, timeoutMs)
      loadWaiter = { key, resolve: () => { clearTimeout(timer); resolve() }, reject: (error) => { clearTimeout(timer); reject(error) } }
    })
  }
  const send = (method, params = {}, session = undefined) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`CDP timeout on ${method}`))
      }, timeoutMs)
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v) },
        reject: (e) => { clearTimeout(timer); reject(e) },
      })
      const frame = session === undefined ? { id, method, params } : { id, method, params, sessionId: session }
      try { ws.send(JSON.stringify(frame)) } catch {
        pending.delete(id); clearTimeout(timer); reject(new Error(`CDP send failed: ${method}`))
      }
    })
  const sendInSession = (method, params = {}) => send(method, params, sessionId)

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP connect timeout")), 5000)
      ws.addEventListener("open", () => { clearTimeout(timer); resolve() }, { once: true })
      ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("CDP connection failed")) }, { once: true })
      ws.addEventListener("close", () => { clearTimeout(timer); reject(new Error("CDP connection closed")) }, { once: true })
    }).catch((error) => {
      if (error instanceof Error && /^CDP (connect|connection)/.test(error.message)) throw new Error(T("renderCdpUnreachable", endpoint))
      throw error
    })
    ws.addEventListener("close", () => rejectPending(new Error("CDP connection closed")))
    ws.addEventListener("error", () => rejectPending(new Error("CDP connection failed")))
    ws.addEventListener("message", (ev) => {
      if (typeof ev.data !== "string" || Buffer.byteLength(ev.data) > MAX_CDP_BYTES) { rejectPending(new Error("invalid or oversized CDP message")); return }
      let msg
      try { msg = JSON.parse(ev.data) } catch { rejectPending(new Error("invalid CDP message")); return }
      if (msg?.method === "Page.lifecycleEvent" && msg.sessionId === sessionId && msg.params?.name === "load" &&
          typeof msg.params.frameId === "string" && msg.params.frameId.length <= 256 &&
          typeof msg.params.loaderId === "string" && msg.params.loaderId.length <= 256) {
        const key = JSON.stringify([msg.params.frameId, msg.params.loaderId])
        loaded.add(key)
        if (loaded.size > 128) loaded.delete(loaded.values().next().value)
        if (loadWaiter?.key === key) { const waiter = loadWaiter; loadWaiter = null; waiter.resolve() }
      }
      if (msg?.id && pending.has(msg.id)) {
        const p = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) p.reject(new Error("CDP command failed"))
        else p.resolve(msg.result)
      }
    })

    try {
      const created = await send("Target.createTarget", { url: "about:blank" })
      if (typeof created?.targetId !== "string" || !created.targetId || created.targetId.length > 256) throw new Error("bad targetId")
      targetId = created.targetId
      const attached = await send("Target.attachToTarget", { targetId, flatten: true })
      if (typeof attached?.sessionId !== "string" || !attached.sessionId || attached.sessionId.length > 256) throw new Error("bad sessionId")
      sessionId = attached.sessionId
    } catch (error) {
      throw new Error(T("renderCdpTargetFailed", error instanceof Error ? error.message : String(error)))
    }

    const probeExpr = `(() => {
      const headings = Array.prototype.slice.call(document.querySelectorAll("h1,h2,h3"), 0, 20).map((el) => {
        const text = (el.innerText || "").trim().slice(0, 2048);
        const result = { text, lineCount: 1, lastLineWords: 0 };
        if (el.childNodes.length !== 1 || el.firstChild.nodeType !== 3 || el.firstChild.length > 2048 || getComputedStyle(el).writingMode !== "horizontal-tb") return result;
        const node = el.firstChild, words = [...node.data.matchAll(/\\S+/g)];
        if (words.length === 0 || words.length > 200) return result;
        const range = document.createRange(), lines = [];
        for (const word of words) {
          range.setStart(node, word.index); range.setEnd(node, word.index + word[0].length);
          const rects = range.getClientRects();
          if (rects.length !== 1 || rects[0].width === 0 || rects[0].height === 0) return result;
          const top = rects[0].top, last = lines[lines.length - 1];
          if (!last || Math.abs(last.top - top) > 1) lines.push({ top, words: 1 });
          else last.words++;
        }
        result.lineCount = lines.length; result.lastLineWords = lines[lines.length - 1].words;
        return result;
      });
      const contrastSamples = [];
      for (const el of Array.prototype.slice.call(document.querySelectorAll("p,h1,h2,h3,h4,h5,h6,span,a,button,label,li,td,th"), 0, 50)) {
        let hasText = false;
        for (let i = 0; i < Math.min(el.childNodes.length, 256); i++) {
          const node = el.childNodes[i]; if (node.nodeType === 3 && /\\S/.test(node.data)) { hasText = true; break; }
        }
        if (!hasText) continue;
        const rect = el.getBoundingClientRect(), own = getComputedStyle(el);
        if (rect.width <= 0 || rect.height <= 0 || own.visibility !== "visible" || own.textShadow !== "none") continue;
        let background = null, safe = true, ancestor = el, depth = 0;
        while (ancestor && depth++ < 32) {
          const style = getComputedStyle(ancestor);
          if (style.opacity !== "1" || style.backgroundImage !== "none" || style.filter !== "none" || style.mixBlendMode !== "normal") { safe = false; break; }
          if (!background && style.backgroundColor !== "rgba(0, 0, 0, 0)" && style.backgroundColor !== "transparent") {
            if (!style.backgroundColor.startsWith("rgb(")) { safe = false; break; }
            background = style.backgroundColor;
          }
          ancestor = ancestor.parentElement;
        }
        if (ancestor || !safe || !background || !own.color.startsWith("rgb(")) continue;
        const fontSize = parseFloat(own.fontSize), fontWeight = parseFloat(own.fontWeight);
        if (!Number.isFinite(fontSize) || !Number.isFinite(fontWeight)) continue;
        contrastSamples.push({ color: own.color, backgroundColor: background, fontSize, fontWeight, selector: el.tagName.toLowerCase() });
      }
      const smallTargets = Array.prototype.slice.call(document.querySelectorAll("button,a,[role=button]"), 0, 50).map((el) => {
        const r = el.getBoundingClientRect();
        return { tag: el.tagName.toLowerCase(), width: r.width, height: r.height };
      }).filter((x) => x.width > 0 && x.height > 0 && (x.width < 44 || x.height < 44));
      const brokenMedia = [];
      for (const el of Array.prototype.slice.call(document.querySelectorAll("img,video,audio"), 0, 50)) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.display === "none") continue;
        if (el.getAttribute("aria-hidden") === "true" || el.getAttribute("role") === "presentation") continue;
        if (el.tagName === "IMG") {
          const src = el.currentSrc || el.getAttribute("src") || "";
          if (!el.complete || el.naturalWidth !== 0 || !src || src.startsWith("data:")) continue;
          brokenMedia.push({ tag: "img", src: src.slice(0, 256) });
        } else if (el.error) {
          brokenMedia.push({ tag: el.tagName.toLowerCase() });
        }
      }
      const iconOnly = [];
      for (const el of Array.prototype.slice.call(document.querySelectorAll("button,a[href],[role=button]"), 0, 50)) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility !== "visible" || cs.display === "none" || el.getAttribute("aria-hidden") === "true") continue;
        if ((el.innerText || "").trim()) continue;
        if (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.getAttribute("title")) continue;
        if (el.querySelector("img[alt]:not([alt='']),svg[aria-label],svg title")) continue;
        const cls = typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\\s+/)[0] : "";
        iconOnly.push({ tag: el.tagName.toLowerCase(), selector: ((el.id ? "#" + el.id : "") + cls || el.tagName.toLowerCase()).slice(0, 256) });
      }
      const headingLevels = Array.prototype.slice.call(document.querySelectorAll("h1,h2,h3,h4,h5,h6"), 0, 50).map((el) => Number(el.tagName.charAt(1)));
      return { clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth, headings, smallTargets, contrastSamples, brokenMedia, iconOnly, headingLevels };
    })()`

    const snapshots = []
    await sendInSession("Page.enable")
    await sendInSession("Page.setLifecycleEventsEnabled", { enabled: true })
    for (const width of widths) {
      await sendInSession("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width <= 480 })
      loaded.clear()
      const navigation = await sendInSession("Page.navigate", { url })
      if (!navigation || navigation.errorText || typeof navigation.frameId !== "string" || !navigation.frameId ||
          navigation.frameId.length > 256 || typeof navigation.loaderId !== "string" || !navigation.loaderId || navigation.loaderId.length > 256) throw new Error("CDP navigation failed")
      await waitForLoad(navigation.frameId, navigation.loaderId)
      const evalRes = await sendInSession("Runtime.evaluate", { expression: probeExpr, returnByValue: true })
      if (!evalRes || evalRes.exceptionDetails || !evalRes.result || !Object.hasOwn(evalRes.result, "value")) throw new Error("CDP evaluation failed")
      snapshots.push(validateSnapshot(evalRes.result.value, width))
    }
    return evaluateRenderAudit(url, snapshots)
  } finally {
    rejectPending(new Error("CDP audit closed"))
    if (targetId !== null) {
      await Promise.race([send("Target.closeTarget", { targetId }).catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2000))])
    }
    try { ws.close() } catch { /* best effort */ }
  }
}
