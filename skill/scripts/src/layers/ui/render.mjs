import { contrastRatio, parseColor } from "./wcag.mjs"
import { T } from "../../runtime/i18n.mjs"

const ALLOWED_URL_RE = /^https?:\/\/[^\s]+$/i
const MAX_EVENT_ENTRIES = 20
const MAX_EVENT_TEXT = 1024
const MAX_REQUESTS = 200

export function validateRenderUrl(url) {
  if (!ALLOWED_URL_RE.test(String(url ?? ""))) {
    throw new Error(T("renderUrlRequires", url))
  }
  return url
}

function compactNumber(value) {
  if (Number.isInteger(value)) return String(value)
  return Number(value).toFixed(6).replace(/0+$/, "").replace(/\.$/, "")
}

function addRenderFinding(findings, seen, key, finding) {
  if (seen.has(key)) return
  seen.add(key)
  findings.push(finding)
}

function modeSuffix(snap) {
  if (snap.media?.reducedMotion === true) return " reduced-motion"
  if (snap.media?.colorScheme === "dark") return " dark"
  return ""
}

export function evaluateRenderAudit(url, snapshots) {
  const findings = []
  const seen = new Set()
  let structureChecked = false
  for (const snap of snapshots) {
    const vp = `${snap.width}x${snap.height ?? 900}${modeSuffix(snap)}`
    const add = (key, rule, severity, lines, reason) => addRenderFinding(findings, seen, key, { rel: url, rule, severity, lineNo: 1, lines, reason })
    if (typeof snap.scrollWidth === "number" && typeof snap.clientWidth === "number" && snap.scrollWidth > snap.clientWidth + 1) {
      add(`overflow|${snap.width}`, "ui/render-craft", "warning", [`${snap.width}x${snap.height ?? 900} overflow`], `horizontal overflow at ${vp}: scrollWidth ${compactNumber(snap.scrollWidth)}px > clientWidth ${compactNumber(snap.clientWidth)}px`)
    }
    for (const h of snap.headings ?? []) {
      const words = String(h.text ?? "").trim().split(/\s+/).filter(Boolean)
      const lastLineWords = typeof h.lastLineWords === "number" ? h.lastLineWords : null
      if (words.length >= 4 && h.lineCount >= 2 && lastLineWords === 1) {
        add(`widow|${snap.width}|${h.text}`, "ui/render-craft", "warning", [h.text], `Gate F26 widow word on heading at ${vp}: "${String(h.text).slice(0, 50)}"`)
      }
    }
    for (const el of snap.smallTargets ?? []) {
      if ((el.width < 44 || el.height < 44) && el.width > 0 && el.height > 0) {
        const label = el.selector ?? el.tag ?? "interactive"
        add(`target|${snap.width}|${label}`, "ui/a11y-basics", "error", [label], `rendered touch target ${Math.round(el.width)}x${Math.round(el.height)}px < 44px at ${vp}`)
      }
    }
    for (const pair of snap.contrastSamples ?? []) {
      const fg = parseColor(pair.color)
      const bg = parseColor(pair.backgroundColor)
      const ratio = contrastRatio(fg, bg)
      const threshold = pair.fontSize >= 24 || (pair.fontSize >= 18.66 && pair.fontWeight >= 700) ? 3.0 : 4.5
      if (ratio !== null && ratio < threshold) {
        const label = pair.selector ?? "text"
        add(`contrast|${snap.width}|${label}|${pair.color}|${pair.backgroundColor}`, "ui/wcag-contrast", "error", [label], `computed WCAG contrast ${ratio.toFixed(2)}:1 < ${threshold}:1 at ${vp}`)
      }
    }
    for (const m of snap.brokenMedia ?? []) {
      const label = m.tag ?? "media"
      add(`media|${snap.width}|${label}|${m.src ?? ""}`, "ui/broken-media", "error", [label], `rendered ${label} failed to load${m.src ? ` (${String(m.src).slice(0, 80)})` : ""} at ${vp}`)
    }
    for (const el of snap.iconOnly ?? []) {
      const label = el.selector ?? el.tag ?? "control"
      add(`icon|${snap.width}|${label}`, "ui/icon-only-no-name", "error", [label], `icon-only ${el.tag ?? "control"} has no accessible name at ${vp}`)
    }
    const levels = Array.isArray(snap.headingLevels) ? snap.headingLevels : []
    let skips = 0
    for (let k = 1; k < levels.length && skips < 5; k++) {
      if (levels[k] > levels[k - 1] + 1) {
        skips++
        add(`heading|${snap.width}|${levels[k - 1]}|${levels[k]}`, "ui/heading-order", "warning", [`h${levels[k - 1]} -> h${levels[k]}`], `heading level skip h${levels[k - 1]} -> h${levels[k]} at ${vp}`)
      }
    }
    for (const entry of snap.consoleErrors ?? []) {
      const text = String(entry.text ?? "").trim()
      if (!text) continue
      add(`console|${text}`, "ui/console-errors", "error", [text], `browser console/page error (${entry.source ?? "console"}): ${text.slice(0, 160)}`)
    }
    for (const request of snap.failedRequests ?? []) {
      const requestUrl = String(request.url ?? "")
      const errorText = String(request.errorText ?? "failed")
      if (!requestUrl) continue
      add(`request|${requestUrl}|${errorText}`, "ui/failed-requests", "error", [requestUrl.slice(0, 256)], `network request failed (${errorText.slice(0, 120)}): ${requestUrl.slice(0, 160)}`)
    }
    for (const duplicate of snap.duplicateIds ?? []) {
      const id = String(duplicate.id ?? "")
      if (!id) continue
      add(`duplicate-id|${id}`, "ui/duplicate-ids", "error", [`#${id}`], `duplicate rendered id "#${id}" used ${duplicate.count} times`)
    }
    for (const issue of snap.invalidAria ?? []) {
      const selector = String(issue.selector ?? "element")
      const detail = String(issue.issue ?? "invalid ARIA")
      add(`aria|${selector}|${detail}`, "ui/invalid-aria", "error", [selector], `invalid ARIA on ${selector}: ${detail}`)
    }
    if (!structureChecked && snap.documentMeta !== null && typeof snap.documentMeta === "object") {
      structureChecked = true
      const meta = snap.documentMeta
      if (String(meta.title ?? "").trim() === "") add("structure|title", "ui/page-structure", "error", ["<title>"], "document structure: missing or empty <title>")
      const lang = String(meta.lang ?? "").trim()
      if (lang === "") add("structure|lang-missing", "ui/page-structure", "error", ["<html>"], "document structure: missing html lang")
      else if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(lang)) add("structure|lang-invalid", "ui/page-structure", "error", [lang], `document structure: invalid html lang "${lang.slice(0, 64)}"`)
      if (meta.mainCount === 0) add("structure|main-missing", "ui/page-structure", "error", ["<main>"], "document structure: missing main landmark")
      else if (meta.mainCount > 1) add("structure|main-multiple", "ui/page-structure", "error", ["<main>"], `document structure: ${meta.mainCount} main landmarks`)
      if (meta.landmarkCount < 2) add("structure|landmarks", "ui/page-structure", "warning", ["landmarks"], "document structure: page has fewer than two landmarks")
      if (meta.hasSkipLink !== true) add("structure|skip-link", "ui/page-structure", "warning", ["skip link"], "document structure: missing skip link to main content")
    }
    for (const el of snap.ariaHiddenFocus ?? []) {
      const label = el.selector ?? el.tag ?? "focusable"
      add(`aria-hidden-focus|${label}`, "ui/aria-hidden-focus", "error", [label], `focusable element inside an aria-hidden subtree: ${label}`)
    }
    for (const input of snap.unnamedInputs ?? []) {
      const label = input.selector ?? input.tag ?? "input"
      add(`unnamed-input|${label}`, "ui/input-no-name-render", "error", [label], `visible ${input.tag ?? "input"}${input.type ? `[type=${input.type}]` : ""} has no accessible name`)
    }
    if (snap.media?.reducedMotion === true) {
      for (const offender of snap.motionOffenders ?? []) {
        const label = offender.selector ?? "element"
        add(`motion|${label}|${offender.kind ?? "motion"}`, "ui/reduced-motion-render", "warning", [label], `motion remains enabled under prefers-reduced-motion: ${offender.kind ?? "motion"} ${compactNumber(offender.duration ?? 0)}s on ${label}`)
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

function cleanEventText(value, maxLength = MAX_EVENT_TEXT) {
  if (typeof value !== "string") return ""
  return value.replace(/\s+/g, " ").trim().slice(0, maxLength)
}

function createEventState() {
  return { consoleErrors: [], consoleKeys: new Set(), failedRequests: [], requestKeys: new Set(), requestUrls: new Map() }
}

function rememberConsoleError(state, source, text) {
  const cleanText = cleanEventText(text)
  const cleanSource = cleanEventText(source, 32) || "console"
  if (!cleanText) return
  const key = `${cleanSource}\0${cleanText}`
  if (state.consoleKeys.has(key) || state.consoleErrors.length >= MAX_EVENT_ENTRIES) return
  state.consoleKeys.add(key)
  state.consoleErrors.push({ text: cleanText, source: cleanSource })
}

function rememberFailedRequest(state, url, errorText) {
  const cleanUrl = cleanEventText(url, 2048)
  const cleanError = cleanEventText(errorText, 256) || "failed"
  if (!cleanUrl) return
  const key = `${cleanUrl}\0${cleanError}`
  if (state.requestKeys.has(key) || state.failedRequests.length >= MAX_EVENT_ENTRIES) return
  state.requestKeys.add(key)
  state.failedRequests.push({ url: cleanUrl, errorText: cleanError })
}

function runtimeValueText(value) {
  if (value === null || typeof value !== "object") return ""
  if (typeof value.value === "string") return value.value
  if (typeof value.description === "string") return value.description
  if (typeof value.value === "number" || typeof value.value === "boolean") return String(value.value)
  return ""
}

function recordRuntimeEvent(state, params) {
  if (params.type !== "error" && params.type !== "assert") return
  const args = Array.isArray(params.args) ? params.args.slice(0, 4).map(runtimeValueText).filter(Boolean) : []
  rememberConsoleError(state, "console", args.join(" ") || "console error")
}

function recordExceptionEvent(state, params) {
  const details = params.exceptionDetails
  if (details === null || typeof details !== "object") return
  const exception = details.exception
  const text = typeof exception?.description === "string" && exception.description ? exception.description : details.text
  rememberConsoleError(state, "exception", typeof text === "string" ? text : "page exception")
}

function recordLogEvent(state, params) {
  const entry = params.entry
  if (entry === null || typeof entry !== "object" || entry.level !== "error" || entry.source === "network") return
  rememberConsoleError(state, typeof entry.source === "string" ? entry.source : "log", entry.text)
}

function recordNetworkEvent(state, method, params) {
  const requestId = typeof params.requestId === "string" && params.requestId.length <= 256 ? params.requestId : ""
  if (method === "Network.requestWillBeSent" && requestId) {
    const url = params.request?.url
    if (typeof url === "string" && url.length <= 2048) {
      if (!state.requestUrls.has(requestId)) {
        if (state.requestUrls.size >= MAX_REQUESTS) state.requestUrls.delete(state.requestUrls.keys().next().value)
        state.requestUrls.set(requestId, url)
      }
    }
    return
  }
  if (method === "Network.responseReceived") {
    const response = params.response
    const status = typeof response?.status === "number" && Number.isInteger(response.status) ? response.status : 0
    const url = typeof response?.url === "string" ? response.url : ""
    if (status >= 400 && status <= 599) rememberFailedRequest(state, url, `HTTP ${status}`)
    return
  }
  if (method === "Network.loadingFailed" && requestId && params.canceled !== true) {
    rememberFailedRequest(state, state.requestUrls.get(requestId) ?? "", typeof params.errorText === "string" ? params.errorText : "failed")
  }
}

function recordAuditEvent(state, message) {
  if (state === null || message?.sessionId === undefined) return
  const method = message.method
  const params = message.params
  if (typeof method !== "string" || params === null || typeof params !== "object") return
  if (method === "Runtime.consoleAPICalled") recordRuntimeEvent(state, params)
  else if (method === "Runtime.exceptionThrown") recordExceptionEvent(state, params)
  else if (method === "Log.entryAdded") recordLogEvent(state, params)
  else if (method.startsWith("Network.")) recordNetworkEvent(state, method, params)
}

function validateSnapshot(value, width) {
  const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
  const metric = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 10000000
  const integer = (v, max) => Number.isInteger(v) && v >= 0 && v <= max
  const bounded = (v, max) => typeof v === "string" && v.length <= max
  const selector = (v) => v === undefined || bounded(v, 256)
  // visualViewport excludes the classic scrollbar (~15px); mobile overlay scrollbars do not shrink it.
  const widthDrift = width - value.emulatedWidth
  const badWidth = !metric(value.emulatedWidth) || value.emulatedWidth - width > 2 || widthDrift > 20
  if (!object(value) || badWidth || !metric(value.clientWidth) || value.clientWidth === 0 || !metric(value.scrollWidth) ||
      !Array.isArray(value.headings) || value.headings.length > 20 || !Array.isArray(value.smallTargets) || value.smallTargets.length > 50 ||
      !Array.isArray(value.contrastSamples) || value.contrastSamples.length > 50 ||
      !Array.isArray(value.brokenMedia) || value.brokenMedia.length > 50 || !Array.isArray(value.iconOnly) || value.iconOnly.length > 50 ||
      !Array.isArray(value.headingLevels) || value.headingLevels.length > 50 ||
      !Array.isArray(value.consoleErrors) || value.consoleErrors.length > 20 || !Array.isArray(value.failedRequests) || value.failedRequests.length > 20 ||
      !Array.isArray(value.duplicateIds) || value.duplicateIds.length > 20 || !Array.isArray(value.invalidAria) || value.invalidAria.length > 50 ||
      !Array.isArray(value.ariaHiddenFocus) || value.ariaHiddenFocus.length > 20 || !Array.isArray(value.unnamedInputs) || value.unnamedInputs.length > 20 ||
      !Array.isArray(value.motionOffenders) || value.motionOffenders.length > 20 || !object(value.documentMeta) || !object(value.media)) throw new Error("invalid CDP snapshot")
  if (!value.headings.every((h) => object(h) && bounded(h.text, 2048) && metric(h.lineCount) && metric(h.lastLineWords)) ||
      !value.smallTargets.every((t) => object(t) && bounded(t.tag, 100) && selector(t.selector) && metric(t.width) && metric(t.height)) ||
      !value.contrastSamples.every((c) => object(c) && bounded(c.color, 256) && bounded(c.backgroundColor, 256) && selector(c.selector) && metric(c.fontSize) && metric(c.fontWeight)) ||
      !value.brokenMedia.every((m) => object(m) && bounded(m.tag, 20) && (m.src === undefined || bounded(m.src, 256))) ||
      !value.iconOnly.every((e) => object(e) && bounded(e.tag, 100) && selector(e.selector)) ||
      !value.headingLevels.every((l) => Number.isInteger(l) && l >= 1 && l <= 6) ||
      !value.consoleErrors.every((e) => object(e) && bounded(e.text, 1024) && bounded(e.source, 32)) ||
      !value.failedRequests.every((r) => object(r) && bounded(r.url, 2048) && bounded(r.errorText, 256)) ||
      !value.duplicateIds.every((d) => object(d) && bounded(d.id, 256) && integer(d.count, 10000) && d.count >= 2) ||
      !value.invalidAria.every((a) => object(a) && bounded(a.selector, 256) && bounded(a.issue, 256)) ||
      !value.ariaHiddenFocus.every((e) => object(e) && bounded(e.tag, 100) && selector(e.selector)) ||
      !value.unnamedInputs.every((e) => object(e) && bounded(e.tag, 100) && bounded(e.type, 50) && selector(e.selector)) ||
      !value.motionOffenders.every((e) => object(e) && bounded(e.kind, 20) && selector(e.selector) && metric(e.duration))) throw new Error("invalid CDP snapshot entries")
  const meta = value.documentMeta
  if (!bounded(meta.title, 256) || !bounded(meta.lang, 64) || !integer(meta.mainCount, 100) || !integer(meta.landmarkCount, 100) || typeof meta.hasSkipLink !== "boolean") throw new Error("invalid CDP snapshot entries")
  if ((value.media.colorScheme !== "light" && value.media.colorScheme !== "dark") || typeof value.media.reducedMotion !== "boolean") throw new Error("invalid CDP snapshot entries")
  return {
    width,
    height: 900,
    clientWidth: value.clientWidth,
    scrollWidth: value.scrollWidth,
    headings: value.headings,
    smallTargets: value.smallTargets,
    contrastSamples: value.contrastSamples,
    brokenMedia: value.brokenMedia,
    iconOnly: value.iconOnly,
    headingLevels: value.headingLevels,
    consoleErrors: value.consoleErrors,
    failedRequests: value.failedRequests,
    duplicateIds: value.duplicateIds,
    invalidAria: value.invalidAria,
    documentMeta: value.documentMeta,
    ariaHiddenFocus: value.ariaHiddenFocus,
    unnamedInputs: value.unnamedInputs,
    motionOffenders: value.motionOffenders,
    media: value.media,
  }
}

export const SCROLL_EXPR = String.raw`(async () => {
      const root = document.documentElement;
      const viewport = Math.max(1, window.innerHeight || 900);
      let lastY = -1, stable = 0, steps = 0, maxScroll = 0;
      for (let i = 0; i < 8; i++) {
        maxScroll = Math.max(0, (root.scrollHeight || 0) - viewport);
        window.scrollTo(0, Math.min(maxScroll, (i + 1) * viewport));
        steps++;
        await new Promise((resolve) => setTimeout(resolve, 120));
        const currentY = window.scrollY || 0;
        if (Math.abs(currentY - lastY) < 1) {
          stable++;
          if (stable >= 2) break;
        } else stable = 0;
        lastY = currentY;
        maxScroll = Math.max(0, (document.documentElement.scrollHeight || 0) - viewport);
        if (currentY >= maxScroll - 1 && i >= 1) break;
      }
      window.scrollTo(0, 0);
      await new Promise((resolve) => setTimeout(resolve, 80));
      return { steps, maxScroll: Math.max(0, (document.documentElement.scrollHeight || 0) - viewport) };
    })()`

export const PROBE_EXPR = String.raw`(() => {
      const boundedNodes = (nodes, limit) => Array.prototype.slice.call(nodes, 0, limit);
      const visible = (el) => {
        const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility === "visible" && style.display !== "none";
      };
      const simpleSelector = (el) => {
        const id = el.getAttribute("id");
        const cls = typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/)[0] : "";
        return ((id ? "#" + id : "") + cls || el.tagName.toLowerCase()).slice(0, 256);
      };
      const textOf = (el) => (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      const headings = boundedNodes(document.querySelectorAll("h1,h2,h3"), 20).map((el) => {
        const text = (el.innerText || "").trim().slice(0, 2048);
        const result = { text, lineCount: 1, lastLineWords: 0 };
        if (el.childNodes.length !== 1 || el.firstChild.nodeType !== 3 || el.firstChild.length > 2048 || getComputedStyle(el).writingMode !== "horizontal-tb") return result;
        const node = el.firstChild, words = [...node.data.matchAll(/\S+/g)];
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
      for (const el of boundedNodes(document.querySelectorAll("p,h1,h2,h3,h4,h5,h6,span,a,button,label,li,td,th"), 50)) {
        let hasText = false;
        for (let i = 0; i < Math.min(el.childNodes.length, 256); i++) {
          const node = el.childNodes[i]; if (node.nodeType === 3 && /\S/.test(node.data)) { hasText = true; break; }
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
      const smallTargets = boundedNodes(document.querySelectorAll("button,a,[role=button]"), 50).map((el) => {
        const r = el.getBoundingClientRect();
        return { tag: el.tagName.toLowerCase(), width: r.width, height: r.height };
      }).filter((x) => x.width > 0 && x.height > 0 && (x.width < 44 || x.height < 44));
      const brokenMedia = [];
      for (const el of boundedNodes(document.querySelectorAll("img,video,audio"), 50)) {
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
      for (const el of boundedNodes(document.querySelectorAll("button,a[href],[role=button]"), 50)) {
        if (!visible(el) || el.getAttribute("aria-hidden") === "true") continue;
        if ((el.innerText || "").trim()) continue;
        if (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.getAttribute("title")) continue;
        if (el.querySelector("img[alt]:not([alt='']),svg[aria-label],svg title")) continue;
        iconOnly.push({ tag: el.tagName.toLowerCase(), selector: simpleSelector(el) });
      }
      const headingLevels = boundedNodes(document.querySelectorAll("h1,h2,h3,h4,h5,h6"), 50).map((el) => Number(el.tagName.charAt(1)));
      const idCounts = new Map();
      for (const el of boundedNodes(document.querySelectorAll("[id]"), 1000)) {
        const id = el.getAttribute("id") || "";
        if (!id || id.length > 256) continue;
        idCounts.set(id, (idCounts.get(id) || 0) + 1);
      }
      const duplicateIds = [];
      for (const [id, count] of idCounts) {
        if (count > 1 && duplicateIds.length < 20) duplicateIds.push({ id, count: Math.min(count, 10000) });
      }
      const validRoles = new Set(("alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox comment complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img insertion link list listbox listitem log main mark marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status strong subscript superscript suggestion switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem").split(" "));
      const validAria = new Set(("aria-activedescendant aria-atomic aria-autocomplete aria-braillelabel aria-brailleroledescription aria-busy aria-checked aria-colcount aria-colindex aria-colindextext aria-colspan aria-controls aria-current aria-describedby aria-description aria-details aria-disabled aria-dropeffect aria-errormessage aria-expanded aria-flowto aria-grabbed aria-haspopup aria-hidden aria-invalid aria-keyshortcuts aria-label aria-labelledby aria-level aria-live aria-modal aria-multiline aria-multiselectable aria-orientation aria-owns aria-placeholder aria-posinset aria-pressed aria-readonly aria-relevant aria-required aria-roledescription aria-rowcount aria-rowindex aria-rowindextext aria-rowspan aria-selected aria-setsize aria-sort aria-valuemax aria-valuemin aria-valuenow aria-valuetext").split(" "));
      const booleanAttrs = new Set("aria-atomic aria-busy aria-disabled aria-expanded aria-grabbed aria-hidden aria-modal aria-multiline aria-multiselectable aria-readonly aria-required aria-selected".split(" "));
      const triStateAttrs = new Set(["aria-checked", "aria-pressed"]);
      const idRefAttrs = ["aria-activedescendant", "aria-controls", "aria-describedby", "aria-details", "aria-errormessage", "aria-flowto", "aria-labelledby", "aria-owns"];
      const invalidAria = [];
      const pushAria = (el, issue) => {
        if (invalidAria.length < 50) invalidAria.push({ selector: simpleSelector(el), issue: issue.slice(0, 256) });
      };
      for (const el of boundedNodes(document.querySelectorAll("body *"), 500)) {
        const role = (el.getAttribute("role") || "").trim();
        if (role) {
          for (const token of role.split(/\s+/).slice(0, 8)) {
            if (token && !validRoles.has(token.toLowerCase())) pushAria(el, "unknown role \"" + token.slice(0, 100) + "\"");
          }
        }
        for (const attr of Array.prototype.slice.call(el.attributes, 0, 100)) {
          const name = attr.name.toLowerCase();
          if (!name.startsWith("aria-")) continue;
          const value = attr.value.slice(0, 100);
          if (!validAria.has(name)) {
            pushAria(el, "unknown aria attribute \"" + name + "\"");
            continue;
          }
          if (booleanAttrs.has(name) && value !== "true" && value !== "false") pushAria(el, "invalid " + name + " value \"" + value + "\"");
          if (triStateAttrs.has(name) && !["true", "false", "mixed"].includes(value)) pushAria(el, "invalid " + name + " value \"" + value + "\"");
          if (name === "aria-autocomplete" && !["none", "inline", "list", "both"].includes(value)) pushAria(el, "invalid aria-autocomplete value \"" + value + "\"");
          if (name === "aria-current" && !["true", "false", "page", "step", "location", "date", "time"].includes(value)) pushAria(el, "invalid aria-current value \"" + value + "\"");
          if (name === "aria-haspopup" && !["true", "false", "menu", "listbox", "tree", "grid", "dialog"].includes(value)) pushAria(el, "invalid aria-haspopup value \"" + value + "\"");
          if (name === "aria-invalid" && !["true", "false", "grammar", "spelling"].includes(value)) pushAria(el, "invalid aria-invalid value \"" + value + "\"");
          if (name === "aria-live" && !["off", "polite", "assertive"].includes(value)) pushAria(el, "invalid aria-live value \"" + value + "\"");
          if (name === "aria-orientation" && !["horizontal", "vertical", "undefined"].includes(value)) pushAria(el, "invalid aria-orientation value \"" + value + "\"");
          if (name === "aria-sort" && !["ascending", "descending", "none", "other"].includes(value)) pushAria(el, "invalid aria-sort value \"" + value + "\"");
          if (idRefAttrs.includes(name)) {
            const tokens = attr.value.trim().split(/\s+/).filter(Boolean).slice(0, 16);
            if (tokens.length === 0) pushAria(el, "empty " + name + " reference");
            for (const token of tokens) {
              if (!document.getElementById(token)) pushAria(el, "dangling " + name + " reference \"" + token.slice(0, 100) + "\"");
            }
          }
        }
      }
      const mainCount = Math.min(document.querySelectorAll("main,[role=main]").length, 100);
      const landmarkSelector = "main,nav,aside,header,footer,[role=main],[role=navigation],[role=complementary],[role=banner],[role=contentinfo],[role=search],[role=form],[role=region]";
      const landmarkCount = Math.min(boundedNodes(document.querySelectorAll(landmarkSelector), 100).length, 100);
      let hasSkipLink = false;
      for (const link of boundedNodes(document.querySelectorAll("a[href^='#']"), 30)) {
        const href = link.getAttribute("href") || "";
        if (href.length < 2 || href.length > 256) continue;
        const target = document.getElementById(href.slice(1));
        if (!target) continue;
        const following = (link.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        const label = textOf(link).toLowerCase();
        if (following && (target.matches("main,[role=main]") || label.includes("skip"))) { hasSkipLink = true; break; }
      }
      const documentMeta = {
        title: (document.title || "").trim().slice(0, 256),
        lang: (document.documentElement.getAttribute("lang") || "").trim().slice(0, 64),
        mainCount,
        landmarkCount,
        hasSkipLink,
      };
      const focusableSelector = "a[href],button,input,select,textarea,summary,audio[controls],video[controls],[tabindex],[contenteditable]";
      const ariaHiddenFocus = [];
      const focusSeen = new Set();
      for (const root of boundedNodes(document.querySelectorAll("[aria-hidden='true']"), 100)) {
        const candidates = [];
        if (root.matches(focusableSelector)) candidates.push(root);
        candidates.push(...boundedNodes(root.querySelectorAll(focusableSelector), 100));
        for (const el of candidates) {
          if (ariaHiddenFocus.length >= 20 || focusSeen.has(el) || !visible(el)) continue;
          const type = (el.getAttribute("type") || "").toLowerCase();
          if (el.disabled || type === "hidden") continue;
          focusSeen.add(el);
          ariaHiddenFocus.push({ tag: el.tagName.toLowerCase(), selector: simpleSelector(el) });
        }
      }
      const labels = boundedNodes(document.querySelectorAll("label"), 200);
      const unnamedInputs = [];
      for (const el of boundedNodes(document.querySelectorAll("input,select,textarea"), 100)) {
        if (!visible(el) || el.disabled) continue;
        const type = (el.getAttribute("type") || "text").toLowerCase();
        if (["hidden", "submit", "button", "reset", "image"].includes(type)) continue;
        let name = (el.getAttribute("aria-label") || "").trim();
        if (!name && el.getAttribute("aria-labelledby")) {
          const parts = [];
          for (const id of (el.getAttribute("aria-labelledby") || "").trim().split(/\s+/).filter(Boolean).slice(0, 4)) {
            const ref = document.getElementById(id);
            if (ref) parts.push(textOf(ref));
          }
          name = parts.join(" ").trim();
        }
        if (!name) name = (el.getAttribute("title") || "").trim();
        if (!name && el.id) {
          for (const label of labels) {
            if (label.htmlFor === el.id) { name = textOf(label); break; }
          }
        }
        if (!name) {
          const wrapping = el.closest("label");
          if (wrapping) name = textOf(wrapping);
        }
        if (!name) unnamedInputs.push({ tag: el.tagName.toLowerCase(), type: type.slice(0, 50), selector: simpleSelector(el) });
        if (unnamedInputs.length >= 20) break;
      }
      const seconds = (value) => {
        let out = 0;
        for (const part of String(value || "").split(",").slice(0, 10)) {
          const item = part.trim();
          if (!item) continue;
          const number = parseFloat(item);
          if (!Number.isFinite(number)) continue;
          const scale = item.endsWith("ms") ? 0.001 : item.endsWith("s") ? 1 : 0;
          if (scale) out = Math.max(out, number * scale);
        }
        return out;
      };
      const motionOffenders = [];
      for (const el of boundedNodes(document.querySelectorAll("body *"), 200)) {
        if (motionOffenders.length >= 20 || !visible(el)) continue;
        const style = getComputedStyle(el);
        const animationDuration = seconds(style.animationDuration);
        if (style.animationName !== "none" && animationDuration > 0.01) {
          motionOffenders.push({ selector: simpleSelector(el), kind: "animation", duration: Math.round(animationDuration * 1000) / 1000 });
          continue;
        }
        const transitionDuration = seconds(style.transitionDuration);
        const transitionProperty = style.transitionProperty.toLowerCase();
        if (transitionDuration > 0.15 && /(?:^|,|\s)(?:all|transform|width|height|top|left|right|bottom|margin|padding)(?:\s|,|$)/.test(transitionProperty)) {
          motionOffenders.push({ selector: simpleSelector(el), kind: "transition", duration: Math.round(transitionDuration * 1000) / 1000 });
        }
      }
      const media = {
        colorScheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
        reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      };
      const emulatedWidth = window.visualViewport ? window.visualViewport.width * window.visualViewport.scale : window.innerWidth;
      return { emulatedWidth, clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth, headings, smallTargets, contrastSamples, brokenMedia, iconOnly, headingLevels, duplicateIds, invalidAria, documentMeta, ariaHiddenFocus, unnamedInputs, motionOffenders, media };
    })()`

function validScrollResult(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Number.isInteger(value.steps) && value.steps >= 0 && value.steps <= 8 &&
    typeof value.maxScroll === "number" && Number.isFinite(value.maxScroll) && value.maxScroll >= 0 && value.maxScroll <= 10000000
}

function emulationParams(pass) {
  return {
    features: [
      { name: "prefers-color-scheme", value: pass.colorScheme },
      { name: "prefers-reduced-motion", value: pass.reducedMotion ? "reduce" : "no-preference" },
    ],
  }
}

export async function runCdpRenderAudit(url, { cdp = "http://127.0.0.1:9222", cdpUrl = null, widths = [375, 1280], timeoutMs = 15000 } = {}) {
  validateRenderUrl(url)
  if (!Array.isArray(widths) || widths.length < 1 || widths.length > 8 || widths.some((w) => !Number.isInteger(w) || w < 1 || w > 8192) ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error("invalid CDP audit limits")
  const endpoint = cdpUrl ?? cdp
  const deadline = Date.now() + Math.min(timeoutMs * (5 * widths.length + 7), 120000)
  const remainingTimeout = () => Math.max(1, Math.min(timeoutMs, deadline - Date.now()))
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
  let eventState = null
  const rejectPending = (error) => {
    for (const p of pending.values()) p.reject(error)
    pending.clear()
    if (loadWaiter) { const waiter = loadWaiter; loadWaiter = null; waiter.reject(error) }
  }
  const waitForLoad = (frameId, loaderId) => {
    const key = JSON.stringify([frameId, loaderId])
    if (loaded.has(key)) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { loadWaiter = null; reject(new Error("CDP navigation load timeout")) }, remainingTimeout())
      loadWaiter = { key, resolve: () => { clearTimeout(timer); resolve() }, reject: (error) => { clearTimeout(timer); reject(error) } }
    })
  }
  const send = (method, params = {}, session = undefined) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`CDP timeout on ${method}`))
      }, remainingTimeout())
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
      if (msg?.sessionId === sessionId) recordAuditEvent(eventState, msg)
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

    const snapshots = []
    const passes = [
      { colorScheme: "light", reducedMotion: false },
      { colorScheme: "dark", reducedMotion: false },
      { colorScheme: "light", reducedMotion: true },
    ]
    await sendInSession("Page.enable")
    await sendInSession("Page.setLifecycleEventsEnabled", { enabled: true })
    await sendInSession("Runtime.enable")
    await sendInSession("Log.enable")
    await sendInSession("Network.enable")
    for (const width of widths) {
      await sendInSession("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width <= 480 })
      await sendInSession("Emulation.setEmulatedMedia", emulationParams(passes[0]))
      loaded.clear()
      eventState = createEventState()
      const navigation = await sendInSession("Page.navigate", { url })
      if (!navigation || navigation.errorText || typeof navigation.frameId !== "string" || !navigation.frameId ||
          navigation.frameId.length > 256 || typeof navigation.loaderId !== "string" || !navigation.loaderId || navigation.loaderId.length > 256) throw new Error("CDP navigation failed")
      await waitForLoad(navigation.frameId, navigation.loaderId)
      const rawSnapshots = []
      for (const [passIndex, pass] of passes.entries()) {
        if (passIndex > 0) await sendInSession("Emulation.setEmulatedMedia", emulationParams(pass))
        if (passIndex === 0) {
          const scrollRes = await sendInSession("Runtime.evaluate", { expression: SCROLL_EXPR, returnByValue: true, awaitPromise: true })
          if (!scrollRes || scrollRes.exceptionDetails || !scrollRes.result || !Object.hasOwn(scrollRes.result, "value") || !validScrollResult(scrollRes.result.value)) throw new Error("CDP scroll failed")
        }
        const evalRes = await sendInSession("Runtime.evaluate", { expression: PROBE_EXPR, returnByValue: true })
        if (!evalRes || evalRes.exceptionDetails || !evalRes.result || !Object.hasOwn(evalRes.result, "value")) throw new Error("CDP evaluation failed")
        const raw = evalRes.result.value
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("CDP evaluation failed")
        rawSnapshots.push({ raw, pass, passIndex })
      }
      const events = eventState ?? createEventState()
      eventState = null
      for (const { raw, pass, passIndex } of rawSnapshots) {
        raw.consoleErrors = passIndex === 0 ? events.consoleErrors : []
        raw.failedRequests = passIndex === 0 ? events.failedRequests : []
        const snapshot = validateSnapshot(raw, width)
        if (snapshot.media.colorScheme !== pass.colorScheme || snapshot.media.reducedMotion !== pass.reducedMotion) throw new Error("CDP emulation failed")
        snapshots.push(snapshot)
      }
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
