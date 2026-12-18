export const INTERNAL_HREF_RE = /<(?:a|A|Link|NavLink|NuxtLink|router-link)\b[^>]*\b(?:[Hh][Rr][Ee][Ff]|to)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["']([^"']*)["']\s*\}|\{\s*`([^`]*)`\s*\})/g
export const ROUTE_DECL_RE = /<Route\b[^>]*\bpath\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["']([^"']*)["']\s*\})|\bpath\s*:\s*["'`]([^"'`]+)["'`]/gi

const STATIC_ASSET_RE = /\.(?:apng|avif|css|csv|gif|ico|jpe?g|js|json|map|mp3|mp4|ogg|pdf|png|svg|txt|webm|webp|woff2?|xml|zip)(?:$|[?#])/i

export function extractInternalHrefs(text) {
  const out = []
  for (const m of String(text).matchAll(INTERNAL_HREF_RE)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? m[4] ?? ""
    if (raw.startsWith("/") && !raw.startsWith("//")) out.push({ href: raw, index: m.index })
  }
  return out
}

export function extractDeclaredRoutes(text) {
  const out = []
  for (const m of String(text).matchAll(ROUTE_DECL_RE)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? m[4] ?? ""
    if (raw.startsWith("/")) out.push(raw)
  }
  return out
}

export function normalizeRoutePath(value) {
  let path = String(value).split(/[?#]/, 1)[0].trim()
  if (path === "") return "/"
  if (!path.startsWith("/")) path = `/${path}`
  path = path.replace(/\/{2,}/g, "/")
  if (path.length > 1) path = path.replace(/\/+$/, "")
  return path
}

function normalizeRouteSegments(value) {
  return normalizeRoutePath(value).split("/").filter(Boolean)
    .filter((part) => !/^\(.*\)$/.test(part))
    .map((part, index, parts) => {
      if (/^\[\[\.\.\.[^\]]+\]\]$/.test(part)) return "**?"
      if (/^\[\.\.\.[^\]]+\]$/.test(part)) return "**"
      if ((part === "*" || part === "$") && index === parts.length - 1) return "**?"
      if (/^\[[^\]]+\]$/.test(part) || part.startsWith(":") || part.startsWith("$")) return "*"
      return part
    })
}

function routeKey(parts) {
  return parts.join("/")
}

function addRoute(set, value) {
  const parts = normalizeRouteSegments(value)
  set.add(routeKey(parts))
}

function addIndexRoute(set, value) {
  addRoute(set, String(value).replace(/\/index$/, "").replace(/^index$/, ""))
}

function addFileRoute(set, rel) {
  const clean = String(rel).replaceAll("\\", "/")
  const nextApp = /(?:^|\/)app\/(?:(.*)\/)?page\.(?:jsx?|tsx?|mdx?)$/i.exec(clean)
  if (nextApp !== null) {
    addRoute(set, nextApp[1] ?? "")
    return "framework"
  }
  const nextPage = /(?:^|\/)pages\/(.*)\.(?:jsx?|tsx?|mdx?)$/i.exec(clean)
  if (nextPage !== null && !/(?:^|\/)(?:_app|_document|_error)$/.test(nextPage[1]) && !nextPage[1].startsWith("api/")) {
    addIndexRoute(set, nextPage[1])
    return "framework"
  }
  const svelte = /(?:^|\/)routes\/(?:(.*)\/)?\+page\.svelte$/i.exec(clean)
  if (svelte !== null) {
    addRoute(set, svelte[1] ?? "")
    return "framework"
  }
  const astro = /(?:^|\/)src\/pages\/(.*)\.astro$/i.exec(clean)
  if (astro !== null) {
    addIndexRoute(set, astro[1])
    return "framework"
  }
  const nuxt = /(?:^|\/)pages\/(.*)\.vue$/i.exec(clean)
  if (nuxt !== null) {
    addIndexRoute(set, nuxt[1])
    return "framework"
  }
  const remix = /(?:^|\/)app\/routes\/(.*)\.(?:jsx?|tsx?)$/i.exec(clean)
  if (remix !== null) {
    const flat = remix[1]
      .replaceAll(".", "/")
      .replace(/(?:^|\/)index$/, "")
      .replace(/(?:^|\/)_index$/, "")
    addRoute(set, flat)
    return "framework"
  }
  const html = /^(.*)\.html?$/i.exec(clean)
  if (html !== null) {
    const noExt = html[1].replace(/^(?:public|dist|build|out)\//, "")
    addIndexRoute(set, noExt)
    addRoute(set, `${noExt}.html`)
    return "static-html"
  }
  return null
}

function matchRoute(patternParts, pathParts) {
  if (patternParts.length === 0 && pathParts.length === 0) return true
  if (patternParts.length === 0) return false
  const [head, ...rest] = patternParts
  if (head === "**?") return true
  if (head === "**") return pathParts.length > 0
  if (pathParts.length === 0) return false
  if (head !== "*" && head !== pathParts[0]) return false
  return matchRoute(rest, pathParts.slice(1))
}

export function makeRouteIndex() {
  const routes = new Set()
  return {
    addFile(rel) { return addFileRoute(routes, rel) },
    addDeclared(path) { addRoute(routes, path) },
    size() { return routes.size },
    has(path) {
      const target = normalizeRouteSegments(path)
      for (const pattern of routes) {
        if (matchRoute(pattern === "" ? [] : pattern.split("/"), target)) return true
      }
      return false
    },
  }
}

export function routableHref(href) {
  const path = normalizeRoutePath(href)
  if (path.startsWith("/api/")) return null
  if (STATIC_ASSET_RE.test(path)) return null
  return path
}
