import { existsSync, opendirSync } from "node:fs"
import { readAuxText } from "../ops/file-state/aux-text.mjs"
import { builtinModules } from "node:module"
import { dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from "node:path"
import { isExcludedPath, MAX_SELECTED_FILES, MAX_WALK_ENTRIES, selectedPath, toRel } from "../runtime/paths.mjs"
import { readScannableSnapshot } from "../runtime/diskio.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { assertScanCount, collectFiles, countScanBytes } from "../runtime/git.mjs"
import { buildImportContext, extractRawImports, resolveLocalImport } from "../arch/imports.mjs"
import { checkContextFiles } from "../context/checks.mjs"
import { checkMetaArtifacts } from "../layers/meta/checks.mjs"

const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith("node:") ? m.slice(5) : `node:${m}`)),
])

const VIRTUAL_PREFIXES = ["node:", "virtual:", "bun:", "cloudflare:", "astro:", "deno:", "jsr:", "npm:", "http://", "https://", "data:"]

const ASSET_EXTS = new Set([
  ".json", ".css", ".scss", ".less", ".sass", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp",
  ".wasm", ".txt", ".md", ".yaml", ".yml", ".toml", ".html", ".xml", ".csv", ".ico", ".woff", ".woff2", ".ttf",
])

const DOC_PATH_EXT_RE = /\.(?:m?js|c?js|m?ts|c?ts|tsx|jsx|json|ya?ml|md|py|go|rs|kt|kts|java|sh|toml|html|css|txt|sql)$/i

const PY_STDLIB = new Set([
  "abc", "aifc", "argparse", "array", "ast", "asyncio", "atexit", "base64", "bdb", "binascii",
  "bisect", "builtins", "bz2", "calendar", "cgi", "cmath", "cmd", "code", "codecs", "collections",
  "colorsys", "compileall", "concurrent", "configparser", "contextlib", "contextvars", "copy",
  "copyreg", "cProfile", "csv", "ctypes", "curses", "dataclasses", "datetime", "dbm", "decimal",
  "difflib", "dis", "doctest", "email", "encodings", "enum", "errno", "faulthandler", "fcntl",
  "filecmp", "fileinput", "fnmatch", "fractions", "ftplib", "functools", "gc", "getopt", "getpass",
  "gettext", "glob", "graphlib", "grp", "gzip", "hashlib", "heapq", "hmac", "html", "http", "imaplib",
  "importlib", "inspect", "io", "ipaddress", "itertools", "json", "keyword", "linecache", "locale",
  "logging", "lzma", "mailbox", "marshal", "math", "mimetypes", "mmap", "modulefinder", "multiprocessing",
  "netrc", "numbers", "operator", "optparse", "os", "pathlib", "pdb", "pickle", "pickletools", "pkgutil",
  "platform", "plistlib", "poplib", "posix", "posixpath", "pprint", "profile", "pstats", "pty", "pwd",
  "py_compile", "pyclbr", "pydoc", "queue", "quopri", "random", "re", "readline", "reprlib", "resource",
  "rlcompleter", "runpy", "sched", "secrets", "select", "selectors", "shelve", "shlex", "shutil", "signal",
  "site", "smtplib", "socket", "socketserver", "sqlite3", "ssl", "stat", "statistics", "string",
  "stringprep", "struct", "subprocess", "sys", "sysconfig", "syslog", "tarfile", "tempfile", "termios",
  "test", "textwrap", "threading", "time", "timeit", "tkinter", "token", "tokenize", "tomllib", "trace",
  "traceback", "tracemalloc", "tty", "turtle", "types", "typing", "unicodedata", "unittest", "urllib",
  "uuid", "venv", "warnings", "wave", "weakref", "webbrowser", "winreg", "wsgiref", "xml", "xmlrpc",
  "zipapp", "zipfile", "zipimport", "zlib", "zoneinfo", "__future__",
])

// Import names that diverge from their PEP 503-normalized distribution names (PIL/pillow, yaml/pyyaml, …).
const PY_IMPORT_DIST = {
  pil: ["pillow"],
  yaml: ["pyyaml"],
  cv2: ["opencv_python", "opencv_contrib_python", "opencv_python_headless", "opencv_contrib_python_headless"],
  sklearn: ["scikit_learn"],
  bs4: ["beautifulsoup4"],
  dateutil: ["python_dateutil"],
}

function readJsonSafe(path, problems) {
  const input = readAuxText(path, `drift metadata ${path}`)
  if (input === null) return null
  try { return JSON.parse(input.text) } catch (error) {
    if (Array.isArray(problems)) problems.push({ path, detail: error instanceof Error ? error.message : String(error) })
    return null
  }
}

export function manifestParseFindings(root, problems) {
  const seen = new Set()
  const findings = []
  for (const { path, detail } of problems) {
    if (seen.has(path)) continue
    seen.add(path)
    const rel = toRel(root, path)
    findings.push({
      rel,
      rule: "drift/manifest-unparseable",
      severity: "advisory",
      lineNo: 1,
      lines: [],
      reason: `manifest ${rel} is not valid JSON (${detail}); dependency analysis treats it as absent`,
      fixHint: `fix the JSON syntax in ${rel} so dependency declarations are visible to drift analysis`,
    })
  }
  return findings
}

export function findNearestPackageJson(root, relFile, problems) {
  let dir = resolve(root, dirname(relFile))
  const normRoot = resolve(root)
  const pkgs = []
  while (true) {
    const fromRoot = relative(normRoot, dir)
    if (fromRoot === ".." || fromRoot.startsWith(".." + sep) || isAbsolute(fromRoot)) break
    const parsed = readJsonSafe(join(dir, "package.json"), problems)
    if (parsed) pkgs.push({ dir, pkg: parsed })
    if (dir === normRoot) break
    dir = dirname(dir)
  }
  return pkgs
}

export function collectDeclaredJsPackages(pkgs) {
  const names = new Set()
  for (const { pkg } of pkgs) {
    if (typeof pkg.name === "string") names.add(pkg.name)
    if (typeof pkg.engines?.vscode === "string") names.add("vscode")
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      const obj = pkg[field]
      if (obj && typeof obj === "object") {
        for (const k of Object.keys(obj)) names.add(k)
      }
    }
  }
  return names
}

export function barePackageName(spec) {
  if (spec.startsWith("@")) {
    const parts = spec.split("/")
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec
  }
  return spec.split("/")[0]
}

export function matchesTsAlias(spec, tsPaths) {
  if (!tsPaths || tsPaths.entries.length === 0) return false
  for (const entry of tsPaths.entries) {
    if (entry.hasWildcard) {
      if (spec.startsWith(entry.prefix) && spec.endsWith(entry.suffix)) return true
    } else if (spec === entry.prefix) {
      return true
    }
  }
  return false
}

export function loadPythonDeps(root) {
  const deps = new Set()
  let hasManifest = false
  const pyproject = join(root, "pyproject.toml")
  const pyInput = readAuxText(pyproject, "drift metadata pyproject.toml")
  if (pyInput !== null) {
    hasManifest = true
    const text = pyInput.text
    for (const m of text.matchAll(/["']([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*(?:[><=!~;]|["'])/g)) {
      const norm = m[1].toLowerCase().replaceAll("-", "_")
      deps.add(norm)
    }
  }
  const reqs = join(root, "requirements.txt")
  const reqInput = readAuxText(reqs, "drift metadata requirements.txt")
  if (reqInput !== null) {
    hasManifest = true
    for (const line of reqInput.text.split("\n")) {
      const clean = line.split("#")[0].trim()
      const m = /^([A-Za-z0-9_.-]+)/.exec(clean)
      if (m) deps.add(m[1].toLowerCase().replaceAll("-", "_"))
    }
  }
  return { hasManifest, deps }
}

const RUST_STD_CRATES = new Set(["std", "core", "alloc", "proc_macro", "test"])

export function loadCargoDeps(root) {
  const p = join(root, "Cargo.toml")
  const input = readAuxText(p, "drift metadata Cargo.toml")
  if (input === null) return { hasManifest: false, crates: new Set() }
  const crates = new Set()
  {
    const lines = input.text.split(/\r?\n/)
    let section = ""
    for (const raw of lines) {
      const line = raw.split("#")[0].trim()
      if (line === "") continue
      const secM = /^\[([^\]]+)\]$/.exec(line)
      if (secM) {
        section = secM[1].trim()
        continue
      }
      if (section === "package" || section === "lib") {
        const nameM = /^name\s*=\s*"([^"]+)"/.exec(line)
        if (nameM) crates.add(nameM[1].replaceAll("-", "_"))
      } else if (/(?:^|\.)(?:dependencies|dev-dependencies|build-dependencies)$/.test(section)) {
        const depM = /^([A-Za-z0-9_-]+)(?:\.workspace)?\s*=/.exec(line)
        if (depM) crates.add(depM[1].replaceAll("-", "_"))
      }
    }
  }
  return { hasManifest: true, crates }
}

export function nearestCargoDeps(root, relFile) {
  const boundary = resolve(root)
  let dir = resolve(root, dirname(relFile))
  while (true) {
    const fromRoot = relative(boundary, dir)
    if (fromRoot === ".." || fromRoot.startsWith(".." + sep) || isAbsolute(fromRoot)) break
    const manifest = loadCargoDeps(dir)
    if (manifest.hasManifest) return manifest
    if (dir === boundary) break
    dir = dirname(dir)
  }
  return { hasManifest: false, crates: new Set() }
}

export function loadGoRequires(root) {
  const p = join(root, "go.mod")
  const input = readAuxText(p, "drift metadata go.mod")
  if (input === null) return { hasManifest: false, requires: [] }
  const requires = []
  {
    const lines = input.text.split(/\r?\n/)
    let inBlock = false
    for (const raw of lines) {
      const line = raw.split("//")[0].trim()
      if (line === "") continue
      if (!inBlock) {
        if (/^require\s*\($/.test(line)) {
          inBlock = true
          continue
        }
        const single = /^require\s+(\S+)\s+\S+/.exec(line)
        if (single) requires.push(single[1])
      } else {
        if (line.startsWith(")")) {
          inBlock = false
          continue
        }
        const entry = /^(\S+)\s+\S+/.exec(line)
        if (entry) requires.push(entry[1])
      }
    }
  }
  return { hasManifest: true, requires }
}

function pushUnresolved(findings, r, imp, spec, reason, fixHint, lines = [spec], severity = "error") {
  findings.push({
    rel: r.rel,
    rule: "drift/unresolved-import",
    severity,
    lineNo: imp.lineNo,
    lines,
    reason,
    fixHint,
  })
}

function checkJsImport(findings, r, imp, spec, env) {
  const { root, ctx, getDeclaredJs } = env
  if (VIRTUAL_PREFIXES.some((p) => spec.startsWith(p))) return
  if (spec.startsWith("#")) return

  if (spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..") {
    const cleanSpec = spec.split("?")[0].split("#")[0]
    const resolved = resolveLocalImport(r.rel, "js", cleanSpec, ctx)
    if (resolved !== null) return
    const absDirect = resolve(root, dirname(r.rel), cleanSpec)
    if (existsSync(absDirect)) return
    const ext = extname(cleanSpec).toLowerCase()
    if (ASSET_EXTS.has(ext) && existsSync(absDirect)) return
    pushUnresolved(
      findings, r, imp, spec,
      `relative import "${spec}" does not resolve to an existing file`,
      `fix the import path "${spec}" to point to a real file in ${posix.dirname(r.rel)}`,
    )
    return
  }

  if (matchesTsAlias(spec, ctx.tsPaths)) {
    const resolved = resolveLocalImport(r.rel, "js", spec, ctx)
    if (resolved === null) {
      pushUnresolved(
        findings, r, imp, spec,
        `tsconfig path alias "${spec}" does not resolve to an existing file`,
        `verify "${spec}" against tsconfig.json paths and existing files`,
      )
    }
    return
  }

  if (NODE_BUILTINS.has(spec)) return
  const pkgName = barePackageName(spec)
  if (NODE_BUILTINS.has(pkgName)) return

  const pkgInfo = getDeclaredJs(r.rel)
  if (!pkgInfo.hasPkg) return
  if (pkgInfo.names.has(pkgName)) return
  // Split invariant: manifest declaration and physical resolvability are independent facts with distinct severity classes.
  const inNodeModules = pkgInfo.pkgs.some((p) => existsSync(join(p.dir, "node_modules", pkgName)))
  if (inNodeModules) {
    pushUnresolved(
      findings, r, imp, spec,
      `package "${pkgName}" is not declared in package.json but is present in node_modules; resolution depends on the local install layout, so clean/CI builds are not guaranteed to provide it`,
      `declare "${pkgName}" explicitly in package.json or replace it with a declared dependency`,
      [spec],
      "warning",
    )
    return
  }
  pushUnresolved(
    findings, r, imp, spec,
    `package "${pkgName}" is not declared in package.json and cannot be resolved locally`,
    `replace "${pkgName}" with an installed dependency or ask the user before adding it to package.json`,
  )
}

function checkPyImport(findings, r, imp, spec, env) {
  const { root, ctx, pyManifest } = env
  if (spec.startsWith(".")) {
    if (resolveLocalImport(r.rel, "py", spec, ctx) === null) {
      pushUnresolved(
        findings, r, imp, spec,
        `relative Python import "${spec}" does not resolve`,
        `fix relative import "${spec}" to match an existing module`,
      )
    }
    return
  }
  const top = spec.split(".")[0]
  if (PY_STDLIB.has(top)) return
  if (resolveLocalImport(r.rel, "py", spec, ctx) !== null) return
  if (resolveLocalImport(r.rel, "py", top, ctx) !== null) return
  if (existsSync(join(root, top)) || existsSync(join(root, "src", top))) return
  const distNames = PY_IMPORT_DIST[top.toLowerCase()] ?? []
  const pyDeclared = pyManifest.deps.has(top.toLowerCase()) || distNames.some((d) => pyManifest.deps.has(d))
  if (pyManifest.hasManifest && !pyDeclared) {
    pushUnresolved(
      findings, r, imp, spec,
      `Python package "${top}" is not in stdlib, local modules, or pyproject.toml/requirements.txt`,
      `verify "${top}" is installed or ask the user before adding a new dependency`,
    )
  }
}

function checkRsImport(findings, r, imp, spec, env) {
  const { root, ctx, cargoCache } = env
  const dir = posix.dirname(r.rel)
  if (!cargoCache.has(dir)) cargoCache.set(dir, nearestCargoDeps(root, r.rel))
  const cargoManifest = cargoCache.get(dir)
  if (spec.startsWith("mod::") && resolveLocalImport(r.rel, "rs", spec, ctx) === null) {
    pushUnresolved(
      findings, r, imp, spec,
      `Rust module "${spec.slice(5)}" has no matching .rs or mod.rs file`,
      `create or fix the module path for \`mod ${spec.slice(5)};\``,
    )
  } else if (spec.startsWith("ext::") && cargoManifest.hasManifest) {
    const crateName = spec.slice(5)
    if (!RUST_STD_CRATES.has(crateName) && !cargoManifest.crates.has(crateName)) {
      pushUnresolved(
        findings, r, imp, crateName,
        `Rust crate "${crateName}" is not declared in Cargo.toml`,
        `replace "${crateName}" with a declared crate or ask the user before adding it to Cargo.toml`,
        [crateName],
      )
    }
  }
}

function checkGoImport(findings, r, imp, spec, env) {
  const { root, ctx, goManifest } = env
  if (ctx.goModule && (spec === ctx.goModule || spec.startsWith(ctx.goModule + "/"))) {
    const sub = spec === ctx.goModule ? "." : spec.slice(ctx.goModule.length + 1)
    if (sub !== "." && !existsSync(join(root, sub))) {
      pushUnresolved(
        findings, r, imp, spec,
        `Go intra-module package "${spec}" directory does not exist`,
        `fix the Go import path "${spec}"`,
      )
    }
  } else if (goManifest.hasManifest && spec.split("/")[0].includes(".")) {
    const declared = goManifest.requires.some((req) => spec === req || spec.startsWith(req + "/"))
    if (!declared) {
      pushUnresolved(
        findings, r, imp, spec,
        `Go module "${spec}" is not listed in go.mod require`,
        `use a module from go.mod or ask the user before adding "${spec}"`,
      )
    }
  }
}

export function checkUnresolvedImports(paths, root, opts) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const changedFiles = opts.changedFiles instanceof Set ? opts.changedFiles : null
  const scan = opts.scanContext ?? null
  const allFiles = scan?.codeFiles() ?? collectFiles(paths, root, excludePaths)
  const records = []
  assertScanCount(allFiles)
  let totalBytes = 0
  for (const abs of allFiles) {
    const input = scan?.record(abs) ?? readScannableSnapshot(abs)
    totalBytes = countScanBytes(totalBytes, input.bytes)
    const text = input.text
    if (text === null) continue
    const rel = scan?.logicalRel(abs) ?? toRel(root, abs)
    if (isExcludedPath(rel, excludePaths)) continue
    if (scan ? scan.generated(abs, "logical") : isGeneratedFile(rel, text, genCtx)) continue
    records.push({ abs, rel, text })
  }

  const relFiles = allFiles.map((file) => scan?.logicalRel(file) ?? toRel(root, file))
  const ctx = scan?.importContext("drift", relFiles) ?? buildImportContext(root, relFiles)
  const pyManifest = loadPythonDeps(root)
  const cargoCache = new Map()
  const goManifest = loadGoRequires(root)
  const pkgCache = new Map()
  const findings = []
  const manifestProblems = []

  const getDeclaredJs = (rel) => {
    const dir = posix.dirname(rel)
    if (!pkgCache.has(dir)) {
      const pkgs = findNearestPackageJson(root, rel, manifestProblems)
      pkgCache.set(dir, { hasPkg: pkgs.length > 0, names: collectDeclaredJsPackages(pkgs), pkgs })
    }
    return pkgCache.get(dir)
  }

  const env = { root, ctx, getDeclaredJs, pyManifest, cargoCache, goManifest }
  for (const r of records) {
    if (changedFiles !== null && !changedFiles.has(r.rel)) continue
    const { lang, imports } = scan?.imports(r.abs) ?? extractRawImports(r.rel, r.text)
    if (lang === null) continue

    for (const imp of imports) {
      const spec = imp.spec.trim()
      if (spec === "") continue
      if (lang === "js") checkJsImport(findings, r, imp, spec, env)
      else if (lang === "py") checkPyImport(findings, r, imp, spec, env)
      else if (lang === "rs") checkRsImport(findings, r, imp, spec, env)
      else if (lang === "go") checkGoImport(findings, r, imp, spec, env)
    }
  }

  findings.push(...manifestParseFindings(root, manifestProblems))
  return findings
}

const JS_SYMBOL_EXTS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx", ".jsx"])
const SOURCE_SYMBOL_EXTS = new Set([...JS_SYMBOL_EXTS, ".py", ".rs", ".go"])

function extKind(cleanPath) {
  const ext = extname(cleanPath).toLowerCase()
  if (JS_SYMBOL_EXTS.has(ext)) return "js"
  if (ext === ".py") return "py"
  if (ext === ".rs") return "rs"
  if (ext === ".go") return "go"
  return null
}

function addMatches(set, text, re, group = 1) {
  for (const m of text.matchAll(re)) {
    if (m[group]) set.add(m[group])
  }
}

export function extractDefinedSymbols(text, kind) {
  const names = new Set()
  if (kind === "js") {
    addMatches(names, text, /(?:^|[^\w$])(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g)
    addMatches(names, text, /(?:^|[^\w$])(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g)
    addMatches(names, text, /(?:^|[^\w$])(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)
    addMatches(names, text, /(?:^|\n)\s*(?:export\s+)?(?:declare\s+)?(?:interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/g)
    addMatches(names, text, /\bexports\.([A-Za-z_$][\w$]*)\s*=/g)
    for (const m of text.matchAll(/\bexport\s*\{([^}]*)\}/g)) {
      for (const part of m[1].split(",")) {
        const piece = part.trim()
        if (piece === "") continue
        const asM = /\bas\s+([A-Za-z_$][\w$]*)\s*$/.exec(piece)
        const plainM = /^([A-Za-z_$][\w$]*)\s*$/.exec(piece)
        if (asM) names.add(asM[1])
        else if (plainM) names.add(plainM[1])
      }
    }
    for (const m of text.matchAll(/\bexport\s+default\s*\{([\s\S]*?)\}/g)) {
      for (const km of m[1].matchAll(/([A-Za-z_$][\w$]*)\s*[,:=}]/g)) names.add(km[1])
    }
  } else if (kind === "py") {
    addMatches(names, text, /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/gm)
    addMatches(names, text, /^\s*class\s+([A-Za-z_]\w*)/gm)
    addMatches(names, text, /^([A-Za-z_]\w*)\s*=(?!=)/gm)
  } else if (kind === "rs") {
    addMatches(names, text, /\bfn\s+([A-Za-z_]\w*)/g)
    addMatches(names, text, /\b(?:struct|enum|trait|union|type|mod)\s+([A-Za-z_]\w*)/g)
    addMatches(names, text, /\b(?:const|static)\s+([A-Za-z_]\w*)/g)
    addMatches(names, text, /\bmacro_rules!\s*([A-Za-z_]\w*)/g)
  } else if (kind === "go") {
    addMatches(names, text, /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm)
    addMatches(names, text, /^\s*type\s+([A-Za-z_]\w*)/gm)
  }
  return names
}

function optionalInfo(path) {
  try { return selectedPath(path) } catch (error) {
    if (error?.code === "ENOENT") return null
    throw error
  }
}

function directoryEntries(path, visit) {
  const info = optionalInfo(path)
  if (info === null) return
  if (!info.isDirectory()) throw new Error(`expected directory: ${path}`)
  const handle = opendirSync(path)
  try {
    let entry, count = 0
    while ((entry = handle.readSync()) !== null) {
      if (++count > MAX_WALK_ENTRIES) throw new Error("documentation directory exceeds 100000 entries")
      visit(entry)
    }
  } finally { handle.closeSync() }
}

function collectDocTargets(root) {
  const candidates = ["AGENTS.md", "CLAUDE.md", "SKILL.md", "skill/SKILL.md"]
  const docs = []
  const add = (abs, rel) => {
    docs.push({ abs, rel })
    if (docs.length > MAX_SELECTED_FILES) throw new Error("documentation selection exceeds 10000 files")
  }
  for (const rel of candidates) {
    const abs = join(root, rel), info = optionalInfo(abs)
    if (info !== null) {
      if (!info.isFile()) throw new Error(`documentation target is not a file: ${abs}`)
      add(abs, rel)
    }
  }
  const docsDir = join(root, "docs")
  directoryEntries(docsDir, (entry) => {
    if (entry.isFile() && entry.name.endsWith(".md")) add(join(docsDir, entry.name), `docs/${entry.name}`)
  })
  return docs
}

function topLevelDirs(root) {
  const dirs = new Set()
  directoryEntries(root, (entry) => {
    if (entry.isDirectory() && entry.name !== ".git" && entry.name !== "node_modules") dirs.add(entry.name)
  })
  return dirs
}

function slugifyHeading(title) {
  return String(title)
    .toLowerCase()
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
}

function extractMarkdownAnchors(filePath, cache, readDocument) {
  if (cache.has(filePath)) return cache.get(filePath)
  const anchors = new Set()
  const text = readDocument(filePath)
  if (text !== null) {
    const counts = new Map()
    let inFence = false
    for (const raw of text.replaceAll("\r\n", "\n").split("\n")) {
      if (/^\s*```/.test(raw)) {
        inFence = !inFence
        continue
      }
      if (inFence) continue
      const hm = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(raw)
      if (hm !== null) {
        const base = slugifyHeading(hm[1])
        if (base === "") continue
        const n = counts.get(base) ?? 0
        counts.set(base, n + 1)
        anchors.add(n === 0 ? base : `${base}-${n}`)
      }
    }
  }
  cache.set(filePath, anchors)
  return anchors
}

function looseSymbolTest(body, symbol) {
  const symRe = new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`)
  return symRe.test(body)
}

function checkDocAnchors(env, doc, raw, lineNo) {
  for (const lm of raw.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
    const href = lm[1]
    if (/^https?:\/\/|^mailto:/.test(href) || !href.includes("#")) continue
    const hashIdx = href.indexOf("#")
    const targetPart = href.slice(0, hashIdx)
    const anchor = decodeURIComponent(href.slice(hashIdx + 1)).toLowerCase()
    if (anchor === "") continue
    const targetAbs = targetPart === "" ? doc.abs : resolve(dirname(doc.abs), targetPart)
    if (!existsSync(targetAbs)) continue
    if (!targetAbs.endsWith(".md")) continue
    const anchors = extractMarkdownAnchors(targetAbs, env.anchorCache, env.readDocument)
    if (!anchors.has(anchor)) {
      env.pushDocRef(doc.rel, lineNo, href, `markdown anchor "#${anchor}" not found in ${targetPart || doc.rel}`, `update or remove broken heading anchor "${href}" in ${doc.rel}`)
    }
  }
}

function checkDocPathToken(env, doc, token, lineNo) {
  if (!token.includes("/") || token.includes(" ")) return
  if (/[*?{}<>[\]$~]|\.\.\.|:\/\//.test(token)) return
  if (token.startsWith("/") || token.startsWith("./") || token.startsWith("../")) return
  const hashIdx = token.indexOf("#")
  const pathPart = hashIdx !== -1 ? token.slice(0, hashIdx) : token
  const symbolOrAnchor = hashIdx !== -1 ? token.slice(hashIdx + 1) : null
  const cleanPath = pathPart.replace(/:\d+(?::\d+)?$/, "")
  if (!DOC_PATH_EXT_RE.test(cleanPath)) return
  if (!env.topDirs.has(cleanPath.split("/")[0])) return
  const absTarget = join(env.root, cleanPath)
  if (!existsSync(absTarget)) {
    env.pushDocRef(doc.rel, lineNo, cleanPath, `referenced path "${cleanPath}" does not exist`, `update or remove stale path "${cleanPath}" in ${doc.rel}`)
  } else if (symbolOrAnchor && /^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(symbolOrAnchor)) {
    if (cleanPath.endsWith(".md")) {
      const anchors = extractMarkdownAnchors(absTarget, env.anchorCache, env.readDocument)
      if (!anchors.has(symbolOrAnchor.toLowerCase())) {
        env.pushDocRef(doc.rel, lineNo, token, `markdown anchor "#${symbolOrAnchor}" not found in ${cleanPath}`, `update or remove stale anchor "${token}" in ${doc.rel}`)
      }
    } else if (!env.symbolDefined(absTarget, symbolOrAnchor)) {
      env.pushDocRef(doc.rel, lineNo, token, `symbol "${symbolOrAnchor}" not found in ${cleanPath}`, `update spec reference "${token}" in ${doc.rel}`)
    }
  }
}

function checkDocCommand(env, doc, token, lineNo) {
  if (env.knownFlags !== null && /(?:^|\s)(?:npx\s+)?(?:stop-ai-slop|node\s+skill\/scripts\/scan\.mjs)\s+--[a-z0-9-]+/.test(token)) {
    for (const fm of token.matchAll(/(?:^|\s)(--[a-z][a-z0-9-]*)(?==|\s|$)/g)) {
      if (!env.knownFlags.has(fm[1])) {
        env.pushDocRef(doc.rel, lineNo, token, `documented CLI flag "${fm[1]}" is not recognized by CLI`, `update or remove stale CLI flag "${fm[1]}" in ${doc.rel}`)
      }
    }
  }
  if (env.rootScripts !== null) {
    const runM = /\bnpm\s+run\s+([A-Za-z0-9:_-]+)/.exec(token)
    if (runM && !Object.prototype.hasOwnProperty.call(env.rootScripts, runM[1])) {
      env.pushDocRef(doc.rel, lineNo, token, `script "npm run ${runM[1]}" does not exist in package.json`, `update or remove "npm run ${runM[1]}" in ${doc.rel}`)
    }
  }
}

const SHELL_FENCE_LANG_RE = /^(?:bash|sh|shell|console|zsh)?$/i
const FENCE_PROMPT_RE = /^\s*[$>]\s+/
const FENCE_PLACEHOLDER_RE = /<|\.\.\.|YOUR_/

function checkFenceLine(env, doc, raw, lineNo) {
  const line = raw.replace(FENCE_PROMPT_RE, "").trim()
  if (line === "" || line.startsWith("#")) return
  if (FENCE_PLACEHOLDER_RE.test(line)) return
  checkDocCommand(env, doc, line, lineNo)
}

function checkDocToken(env, doc, token, lineNo) {
  checkDocCommand(env, doc, token, lineNo)
  if (token === "" || token.includes(" ")) return
  checkDocPathToken(env, doc, token, lineNo)
}

// Unambiguous symbol inference: exactly one existing source file on the line anchors bare `name()` tokens
function checkImplicitRefs(env, doc, inlineTokens, lineNo) {
  const sourceTargets = new Map()
  for (const token of inlineTokens) {
    if (token === "" || token.includes(" ") || !token.includes("/")) continue
    if (/[*?{}<>[\]$~]|\.\.\.|:\/\//.test(token)) continue
    if (token.startsWith("/") || token.startsWith("./") || token.startsWith("../")) continue
    const hashIdx = token.indexOf("#")
    const pathPart = hashIdx !== -1 ? token.slice(0, hashIdx) : token
    const cleanPath = pathPart.replace(/:\d+(?::\d+)?$/, "")
    if (!DOC_PATH_EXT_RE.test(cleanPath)) continue
    if (!env.topDirs.has(cleanPath.split("/")[0])) continue
    const absTarget = join(env.root, cleanPath)
    if (!existsSync(absTarget) || extKind(cleanPath) === null) continue
    sourceTargets.set(cleanPath, absTarget)
  }
  if (sourceTargets.size !== 1) return
  const [cleanPath, absTarget] = [...sourceTargets.entries()][0]
  const seen = new Set()
  for (const token of inlineTokens) {
    const fnM = /^([A-Za-z_$][A-Za-z0-9_$]*)\(\)$/.exec(token)
    if (fnM === null || seen.has(fnM[1])) continue
    seen.add(fnM[1])
    if (!env.symbolMentioned(absTarget, fnM[1])) {
      env.pushDocRef(doc.rel, lineNo, token, `referenced function "${fnM[1]}" not found in ${cleanPath}`, `update or remove stale reference "${token}" in ${doc.rel}`)
    }
  }
}

export function checkBrokenDocRefs(root, opts = {}) {
  const changedFiles = opts.changedFiles instanceof Set ? opts.changedFiles : null
  const docs = collectDocTargets(root)
  if (docs.length === 0) return []
  const manifestProblems = []
  const rootPkg = readJsonSafe(join(root, "package.json"), manifestProblems)
  const rootScripts = rootPkg && typeof rootPkg.scripts === "object" && rootPkg.scripts !== null ? rootPkg.scripts : null
  const documentCache = new Map()
  const symbolCache = new Map()
  let documentBytes = 0
  const readDocument = (path) => {
    if (documentCache.has(path)) return documentCache.get(path)
    if (documentCache.size >= MAX_SELECTED_FILES) throw new Error("documentation reads exceed 10000 files")
    const input = readScannableSnapshot(path)
    documentBytes = countScanBytes(documentBytes, input.bytes)
    documentCache.set(path, input.text)
    return input.text
  }
  const definedSymbols = (absTarget, body) => {
    if (!symbolCache.has(absTarget)) symbolCache.set(absTarget, extractDefinedSymbols(body, extKind(absTarget)))
    return symbolCache.get(absTarget)
  }
  const symbolDefined = (absTarget, symbol) => {
    const body = readDocument(absTarget) ?? ""
    if (extKind(absTarget) === null) return looseSymbolTest(body, symbol)
    return definedSymbols(absTarget, body).has(symbol)
  }
  const symbolMentioned = (absTarget, symbol) => looseSymbolTest(readDocument(absTarget) ?? "", symbol)
  const findings = []
  const env = {
    root,
    topDirs: topLevelDirs(root),
    rootScripts,
    knownFlags: opts.knownFlags instanceof Set ? opts.knownFlags : null,
    anchorCache: new Map(),
    readDocument,
    symbolDefined,
    symbolMentioned,
    pushDocRef: (rel, lineNo, token, reason, fixHint) => {
      findings.push({ rel, rule: "drift/broken-doc-ref", severity: "warning", lineNo, lines: [token], reason, fixHint })
    },
  }

  for (const doc of docs) {
    if (changedFiles !== null && !changedFiles.has(doc.rel)) continue
    const text = readDocument(doc.abs)
    if (text === null) continue
    const lines = text.replaceAll("\r\n", "\n").split("\n")
    let inFence = false
    let fenceShell = false

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i]
      const fenceM = /^\s*```([A-Za-z]*)/.exec(raw)
      if (fenceM !== null) {
        inFence = !inFence
        fenceShell = inFence && SHELL_FENCE_LANG_RE.test(fenceM[1])
        continue
      }
      if (inFence) {
        if (fenceShell && !/stop-ai-slop-ignore-line/i.test(raw)) checkFenceLine(env, doc, raw, i + 1)
        continue
      }
      if (/stop-ai-slop-ignore-line/i.test(raw)) continue

      // Drift v2: verify Markdown [label](file.md#anchor) and [label](#anchor) links
      checkDocAnchors(env, doc, raw, i + 1)
      const inlineTokens = [...raw.matchAll(/`([^`\n]+)`/g)].map((m) => m[1].trim())
      for (const token of inlineTokens) checkDocToken(env, doc, token, i + 1)
      checkImplicitRefs(env, doc, inlineTokens, i + 1)
    }
  }

  findings.push(...manifestParseFindings(root, manifestProblems))
  return findings
}

export function checkDrift(paths, root, opts = {}) {
  const importFindings = checkUnresolvedImports(paths, root, opts)
  const docFindings = opts.skipDocs === true ? [] : checkBrokenDocRefs(root, opts)
  const contextFindings = opts.skipContext === true ? [] : checkContextFiles(root, opts)
  const metaFindings = opts.skipMeta === true ? [] : checkMetaArtifacts(paths, root, opts)
  return [...importFindings, ...docFindings, ...contextFindings, ...metaFindings]
}
