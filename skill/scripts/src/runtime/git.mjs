import { execFileSync } from "node:child_process"
import { existsSync, lstatSync, readdirSync, statSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import { SECURITY_RULES } from "../rules.mjs"
import { isExcludedPath, toRel } from "./paths.mjs"
import { CLI_SKIPPED_SEGMENTS, PROFILES, profileFor } from "../profiles.mjs"
import { detectCommentSlop, isCodePath } from "../detect.mjs"
import { readScannableSnapshot } from "./diskio.mjs"
import { assertNoSymlinkComponents } from "../../vendor/harness-kit/src/atomic.mjs"
import { isGeneratedFile, loadGitattributesGenerated } from "../generated.mjs"
import { T } from "./i18n.mjs"

const GIT_TIMEOUT_MS = 10000
const GIT_OPTIONS = { timeout: GIT_TIMEOUT_MS, killSignal: "SIGKILL" }

export function gitListedFiles(root) {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      ...GIT_OPTIONS,
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    })
    return out.split("\0").filter((s) => s !== "")
  } catch (error) {
    if (isNotARepoError(error)) return null
    throw new Error(`git ls-files failed: ${gitErrorText(error)}`)
  }
}

export function collectFiles(paths, root, excludePaths = []) {
  const out = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!CLI_SKIPPED_SEGMENTS.has(entry.name) && !isExcludedPath(toRel(root, full), excludePaths)) walk(full)
      } else if (isCodePath(toRel(root, full), [...CLI_SKIPPED_SEGMENTS]) && !isExcludedPath(toRel(root, full), excludePaths)) {
        out.push(full)
      }
    }
  }
  const outsideDirs = []
  for (const p of paths) {
    const abs = resolve(root, p)
    assertNoSymlinkComponents(abs)
    if (!existsSync(abs)) throw new Error(T("pathMissing", p))
    if (!statSync(abs).isDirectory()) {
      if (profileFor(toRel(root, abs)) !== null && !isExcludedPath(toRel(root, abs), excludePaths)) out.push(abs)
      continue
    }
    const rel = toRel(root, abs)
    if (rel.startsWith("../") || rel === ".." || isAbsolute(rel)) outsideDirs.push(abs)
  }
  const listed = gitListedFiles(root)
  if (listed !== null) {
    const prefixes = paths
      .map((p) => resolve(root, p))
      .filter((abs) => existsSync(abs) && statSync(abs).isDirectory() && !outsideDirs.includes(abs))
      .map((abs) => toRel(root, abs))
    for (const rel of listed) {
      if (!isCodePath(rel, [...CLI_SKIPPED_SEGMENTS])) continue
      if (isExcludedPath(rel, excludePaths)) continue
      if (!prefixes.some((p) => p === "" || rel === p || rel.startsWith(p + "/"))) continue
      const abs = join(root, rel)
      // Git includes deleted tracked paths; those are not working-tree scan inputs.
      if (lstatSync(abs, { throwIfNoEntry: false }) === undefined) continue
      out.push(abs)
    }
    for (const d of outsideDirs) walk(d)
    return [...new Set(out)].sort()
  }
  for (const p of paths) {
    const abs = resolve(root, p)
    if (existsSync(abs) && statSync(abs).isDirectory() && !outsideDirs.includes(abs)) walk(abs)
  }
  for (const d of outsideDirs) walk(d)
  return [...new Set(out)]
}

export function assertScanCount(files) {
  if (files.length > 10000) throw new Error("scan scope exceeds 10000 files")
}
export function countScanBytes(total, bytes) {
  const next = total + bytes
  if (next > 256 * 1024 * 1024) throw new Error("scan scope exceeds 256 MiB")
  return next
}

export function scanFiles(files, root, options = null, genCtx = null) {
  const findings = []
  assertScanCount(files)
  let total = 0
  for (const file of files) {
    const input = readScannableSnapshot(file)
    total = countScanBytes(total, input.bytes)
    const text = input.text
    if (text === null) continue
    const rel = toRel(root, file)
    const visible = detectCommentSlop(text.replaceAll("\r\n", "\n").split("\n"), profileFor(file) ?? PROFILES.legacy, false, null, options)
    for (const v of isGeneratedFile(rel, text, genCtx) ? visible.filter((f) => SECURITY_RULES.has(f.rule)) : visible) {
      findings.push({ rel, ...v })
    }
  }
  return findings
}
export function gitToplevel(root) {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { ...GIT_OPTIONS, cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
  } catch (error) {
    if (isNotARepoError(error)) return root
    throw new Error(`git rev-parse failed: ${gitErrorText(error)}`)
  }
}
export function isNotARepoError(error) {
  return error.code === "ENOENT" || /not a git repository/i.test(String(error.stderr ?? ""))
}

export function gitErrorText(error) {
  const stderr = String(error.stderr ?? "").trim()
  return stderr === "" ? String(error.message ?? error) : stderr
}

function runGitDiff(root, diffArgs) {
  loadGitattributesGenerated(root)
  try {
    execFileSync("git", ["-c", "core.quotepath=false", "rev-parse", "--is-inside-work-tree"], { ...GIT_OPTIONS, cwd: root, stdio: "pipe" })
    return execFileSync("git", ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "diff", ...diffArgs, "-U0", "--no-color", "--no-ext-diff", "--no-textconv"], {
      ...GIT_OPTIONS,
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch (error) {
    if (isNotARepoError(error)) return null
    throw new Error(gitErrorText(error))
  }
}

export function gitStagedDiff(root) {
  return runGitDiff(root, ["--cached"])
}

const C_ESCAPES = { a: "\a", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", '"': '"', "\\": "\\" }

function cUnquote(quoted) {
  let text = ""
  const bytes = []
  const flush = () => {
    if (bytes.length > 0) {
      text += Buffer.from(bytes).toString("utf8")
      bytes.length = 0
    }
  }
  for (let i = 0; i < quoted.length; i++) {
    const ch = quoted[i]
    if (ch !== "\\") {
      flush()
      text += ch
    } else if (quoted[i + 1] >= "0" && quoted[i + 1] <= "7") {
      let digits = ""
      while (digits.length < 3 && quoted[i + 1] >= "0" && quoted[i + 1] <= "7") digits += quoted[++i]
      bytes.push(Number.parseInt(digits, 8))
    } else {
      flush()
      text += C_ESCAPES[quoted[++i]] ?? quoted[i] ?? "\\"
    }
  }
  flush()
  return text
}

export function parseUnifiedDiff(diff) {
  const byFile = new Map()
  let file = null
  let inHunk = false
  let newLine = 0
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      file = null
      inHunk = false
      continue
    }
    if (!inHunk && raw.startsWith("+++ ")) {
      let p = raw.slice(4).trim()
      if (p.length >= 2 && p.startsWith('"') && p.endsWith('"')) p = cUnquote(p.slice(1, -1))
      file = p === "/dev/null" ? null : p.replace(/^b\//, "")
      continue
    }
    if (raw.startsWith("@@ ")) {
      const m = /\+(\d+)/.exec(raw)
      newLine = m === null ? 0 : Number(m[1])
      inHunk = true
      continue
    }
    if (!inHunk || file === null) continue
    if (raw.startsWith("+")) {
      if (!byFile.has(file)) byFile.set(file, [])
      byFile.get(file).push({ lineNo: newLine, text: raw.slice(1).replace(/\r$/, "") })
      newLine++
    } else if (raw.startsWith("-") || raw.startsWith("\\")) {
      continue
    } else {
      newLine++
    }
  }
  return byFile
}

export function consecutiveRuns(lines) {
  const runs = []
  let current = []
  for (const entry of lines) {
    if (current.length > 0 && entry.lineNo !== current[current.length - 1].lineNo + 1) {
      runs.push(current)
      current = []
    }
    current.push(entry)
  }
  if (current.length > 0) runs.push(current)
  return runs
}

export function gitDiffRef(ref, root) {
  return runGitDiff(root, [ref])
}
