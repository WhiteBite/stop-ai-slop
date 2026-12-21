import { preflightGitDiffTrees } from "../gate/git-attributes-preflight.mjs"
import { isHarnessConfig, isBaselineFile } from "../integrity/file-policy.mjs"
import { isSupplyChainTarget } from "../integrity/security.mjs"
import { execFileSync } from "node:child_process"
import { lstatSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import { SECURITY_RULES } from "../rules.mjs"
import { addSelected, isExcludedPath, selectedPath, toRel, toRelPhysical, walkMatchingFiles, windowsPhysicalPath } from "./paths.mjs"
import { CLI_SKIPPED_SEGMENTS, PROFILES, profileFor } from "../profiles.mjs"
import { detectCommentSlop, detectSecuritySlop, isCodePath } from "../detect.mjs"
import { readScannableSnapshot } from "./diskio.mjs"
import { isGeneratedFile, loadGitattributesGenerated } from "../generated.mjs"
import { classifyGitSpawnError, ERROR_CODES, infraError, T } from "./i18n.mjs"
import { noteFileScanned, noteFileSkipped } from "./report.mjs"
const GIT_TIMEOUT_MS = 10000
export const GIT_OPTIONS = { timeout: GIT_TIMEOUT_MS, killSignal: "SIGKILL" }
export function isProcessLimitError(error) {
  return error?.code === "ETIMEDOUT" || error?.code === "ENOBUFS" || error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || error?.signal != null
}
export const MAX_SCAN_FILES = 10000
// Collection may exceed the scan cap so truncation can pick the first sorted slice deterministically.
const SCAN_COLLECT_HARD_CAP = 100000
// Scan-scope degradation warnings: stderr once per process plus the machine-readable channel.
import { emitScanWarning, resetScanWarnings } from "./diskio.mjs"
export { resetScanWarnings }
export function scanWarnOnce(code, message) {
  emitScanWarning(code, message)
}
function runGitLsFiles(root, env, extraArgs) {
  return execFileSync("git", ["-c", "core.fsmonitor=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard", ...extraArgs], {
    ...GIT_OPTIONS,
    cwd: root,
    env,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  })
}
function parseGitLsFiles(out) {
  let text
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(out) } catch { throw new Error("git ls-files emitted non-UTF-8 paths") }
  if (text !== "" && !text.endsWith("\0")) throw new Error("git ls-files emitted incomplete paths")
  // Embedded git repos surface as trailing-slash directory entries, never scannable files
  const names = text.split("\0").filter((s) => s !== "" && !s.endsWith("/"))
  if (names.length > 100000) throw new Error("git ls-files exceeds 100000 entries")
  for (const name of names) {
    if (name.length > 4096 || isAbsolute(name) || name.split("/").some((part) => part === "" || part === "." || part === "..") || (process.platform === "win32" && name.includes("\\"))) throw new Error("git ls-files emitted unsafe path")
  }
  return names
}
export function gitListedFiles(root, env = undefined) {
  try {
    return parseGitLsFiles(runGitLsFiles(root, env, []))
  } catch (error) {
    if (isNotARepoError(error)) return null
    throw gitFail("git ls-files failed", error)
  }
}
// Positive-only cache: a missing or moved worktree must not pin a stale negative answer.
const externalToplevels = new Map()
export function gitToplevelOf(dir, env = undefined) {
  const key = resolve(dir)
  if (externalToplevels.has(key)) return externalToplevels.get(key)
  let top = null
  try {
    const out = execFileSync("git", ["-C", key, "rev-parse", "--show-toplevel"], { ...GIT_OPTIONS, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
    if (out !== "" && isAbsolute(out)) top = out
  } catch { top = null }
  if (top !== null && externalToplevels.size < 256) externalToplevels.set(key, top)
  return top
}
// Pathspec-scoped ls-files against the external worktree so its .gitignore applies; null means the caller walks.
function gitListedFilesUnder(toplevel, pathspec, env = undefined) {
  try {
    return parseGitLsFiles(runGitLsFiles(toplevel, env, ["--", pathspec]))
  } catch (error) {
    // Genuine not-a-repo falls back to walking silently; timeouts, missing git and unsafe output are loud.
    if (!isNotARepoError(error)) scanWarnOnce("walk-fallback", T("scanWalkFallback", gitErrorText(error)))
    return null
  }
}
export function collectFiles(paths, root, excludePaths = [], { gitEnv, coverage = null } = {}) {
  if (paths.length > 10000) throw new Error("selection exceeds 10000 paths")
  const out = new Set(), insideDirs = [], outsideDirs = []
  for (const p of paths) {
    const abs = resolve(root, p), info = selectedPath(abs), rel = toRelPhysical(root, abs)
    if (isExcludedPath(rel, excludePaths)) {
      noteFileSkipped(coverage, "excluded")
      continue
    }
    if (!info.isDirectory()) {
      if (profileFor(rel) !== null) addSelected(out, abs, SCAN_COLLECT_HARD_CAP)
      else noteFileSkipped(coverage, "nonCode")
    } else if (rel.startsWith("../") || rel === ".." || isAbsolute(rel)) outsideDirs.push(abs)
    else insideDirs.push(abs)
  }
  if (insideDirs.length > 0) {
    const listed = gitListedFiles(root, gitEnv)
    if (listed !== null) {
      const prefixes = new Set(insideDirs.map((abs) => toRelPhysical(root, abs)))
      for (const rel of listed) {
        let parent = rel, included = prefixes.has("") || prefixes.has(rel)
        while (!included) {
          const slash = parent.lastIndexOf("/")
          if (slash < 0) break
          parent = parent.slice(0, slash)
          included = prefixes.has(parent)
        }
        if (!included) continue
        if (isExcludedPath(rel, excludePaths)) {
          noteFileSkipped(coverage, "excluded")
          continue
        }
        if (!isCodePath(rel, [...CLI_SKIPPED_SEGMENTS])) {
          noteFileSkipped(coverage, "nonCode")
          continue
        }
        const abs = join(root, rel)
        // Git includes deleted tracked paths; those are not working-tree scan inputs.
        if (lstatSync(abs, { throwIfNoEntry: false }) === undefined) {
          noteFileSkipped(coverage, "deleted")
          continue
        }
        addSelected(out, abs, SCAN_COLLECT_HARD_CAP)
      }
    } else outsideDirs.push(...insideDirs)
  }
  const walkDirs = []
  for (const abs of outsideDirs) {
    const toplevel = gitToplevelOf(abs, gitEnv)
    let listed = null, relInRepo = null
    if (toplevel !== null) {
      relInRepo = toRelPhysical(toplevel, abs)
      if (relInRepo === ".." || relInRepo.startsWith("../") || isAbsolute(relInRepo)) relInRepo = null
      else listed = gitListedFilesUnder(toplevel, relInRepo === "" ? "." : `:(literal)${relInRepo}`, gitEnv)
    }
    if (listed === null || toplevel === null || relInRepo === null) {
      walkDirs.push(abs)
      continue
    }
    for (const name of listed) {
      if (relInRepo !== "" && name !== relInRepo && !name.startsWith(relInRepo + "/")) continue
      const fileAbs = join(toplevel, name)
      const rel = toRelPhysical(root, fileAbs)
      if (isExcludedPath(rel, excludePaths)) {
        noteFileSkipped(coverage, "excluded")
        continue
      }
      if (!isCodePath(rel, [...CLI_SKIPPED_SEGMENTS])) {
        noteFileSkipped(coverage, "nonCode")
        continue
      }
      if (lstatSync(fileAbs, { throwIfNoEntry: false }) === undefined) {
        noteFileSkipped(coverage, "deleted")
        continue
      }
      addSelected(out, fileAbs, SCAN_COLLECT_HARD_CAP)
    }
  }
  const walkPredicate = (rel) => {
    if (isExcludedPath(rel, excludePaths)) {
      noteFileSkipped(coverage, "excluded")
      return false
    }
    if (!isCodePath(rel, [...CLI_SKIPPED_SEGMENTS])) {
      noteFileSkipped(coverage, "nonCode")
      return false
    }
    return true
  }
  const walkEnter = (_name, rel) => {
    if (!isExcludedPath(rel, excludePaths)) return true
    noteFileSkipped(coverage, "excluded")
    return false
  }
  walkMatchingFiles(walkDirs, root, walkPredicate, [], CLI_SKIPPED_SEGMENTS, out, walkEnter, SCAN_COLLECT_HARD_CAP)
  const selected = [...out].sort()
  const truncated = truncateScanScope(selected)
  noteFileSkipped(coverage, "scanLimit", selected.length - truncated.length)
  return truncated
}
// Degrades oversized scopes to the deterministic first slice instead of aborting the scan.
export function truncateScanScope(files) {
  if (files.length <= MAX_SCAN_FILES) return files
  scanWarnOnce("scan-scope-truncated", T("scanScopeTruncated", MAX_SCAN_FILES, files.length))
  return files.slice(0, MAX_SCAN_FILES)
}
// Kept under the old name for existing callers; now truncates in place with a warning instead of throwing.
export function assertScanCount(files) {
  if (files.length > MAX_SCAN_FILES) {
    scanWarnOnce("scan-scope-truncated", T("scanScopeTruncated", MAX_SCAN_FILES, files.length))
    files.sort()
    files.length = MAX_SCAN_FILES
  }
}
export function countScanBytes(total, bytes) {
  const next = total + bytes
  if (next > 256 * 1024 * 1024) throw infraError(ERROR_CODES.scanScopeExceeded, "scan scope exceeds 256 MiB")
  return next
}
// Unknown extensions scan as legacy comments in every pipeline.
export function scanProfile(path) {
  return profileFor(path) ?? PROFILES.legacy
}
// Baseline keys are git-visible paths; toRelPhysical keeps Windows aliases on the same key.
export function scanRel(root, path) {
  return toRelPhysical(root, path)
}
export function applyGeneratedFilter(visible, generated) {
  return generated ? visible.filter((f) => SECURITY_RULES.has(f.rule)) : visible
}
export function generatedVisible(visible, rel, text, genCtx) {
  return applyGeneratedFilter(visible, isGeneratedFile(rel, text, genCtx))
}
export function scanFileText(root, file, text, options = null, genCtx = null, scan = null, relFor = null, coverage = null) {
  const rel = scan?.scanRel(file) ?? relFor?.(file) ?? scanRel(root, file)
  const profile = scan?.profile(file) ?? scanProfile(file)
  const generated = scan ? scan.generated(file, "scan") : isGeneratedFile(rel, text, genCtx)
  if (generated) noteFileSkipped(coverage, "generatedExempt")
  else noteFileScanned(coverage)
  const lines = scan !== null && scan.text(file) === text ? scan.lines(file) : text.replaceAll("\r\n", "\n").split("\n")
  const baseOptions = scan?.detectOptions ?? options
  const detectOpts = { ...(baseOptions ?? {}), filePath: rel }
  const visible = generated
    ? detectSecuritySlop(lines, profile, false, null)
    : detectCommentSlop(lines, profile, false, null, detectOpts)
  return visible.map((v) => ({ rel, ...v }))
}
export function scanFiles(files, root, options = null, genCtx = null, scan = null, coverage = null) {
  const findings = []
  const requestedFiles = files.length
  assertScanCount(files)
  noteFileSkipped(coverage, "scanLimit", requestedFiles - files.length)
  const scanOptions = scan?.detectOptions ?? (typeof options?.ticketPattern === "string" && options.ticketPattern !== "" ? { ...options, ticketRe: new RegExp(options.ticketPattern) } : options)
  let total = 0, physicalRoot
  const relFor = scan !== null || process.platform !== "win32" ? null : (file) => {
    if (physicalRoot === undefined) physicalRoot = windowsPhysicalPath(root)
    return toRel(physicalRoot, windowsPhysicalPath(file))
  }
  let skippedOversize = 0, skippedNul = 0
  for (const file of files) {
    const input = scan?.record(file) ?? readScannableSnapshot(file)
    total = countScanBytes(total, input.bytes)
    if (input.skipped === "oversize") {
      skippedOversize++
      noteFileSkipped(coverage, "oversize")
    }
    if (input.skipped === "nul") {
      skippedNul++
      noteFileSkipped(coverage, "binary")
    }
    if (input.text === null) continue
    findings.push(...scanFileText(root, file, input.text, scanOptions, genCtx, scan, relFor, coverage))
  }
  if (skippedOversize > 0) scanWarnOnce("file-oversize-skipped", T("scanOversizeSkipped", skippedOversize))
  if (skippedNul > 0) scanWarnOnce("file-nul-skipped", T("scanNulSkipped", skippedNul))
  return findings
}
export function gitToplevel(root) {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { ...GIT_OPTIONS, cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
  } catch (error) {
    if (isNotARepoError(error)) return root
    throw gitFail("git rev-parse failed", error)
  }
}
export function isNotARepoError(error) {
  return error?.code !== "ENOENT" && /not a git repository/i.test(String(error?.stderr ?? ""))
}
export function gitErrorText(error) {
  const stderr = String(error.stderr ?? "").trim()
  return stderr === "" ? String(error.message ?? error) : stderr
}
// Spawn-level failures (git absent, timeout) get taxonomy codes; parse/validation errors stay untagged.
function gitFail(prefix, error) {
  const message = `${prefix}: ${gitErrorText(error)}`
  const code = classifyGitSpawnError(error)
  return code === null ? new Error(message) : infraError(code, message)
}
function decodeGitDiff(bytes) {
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch { throw new Error("Git diff contains invalid UTF-8") }
}
function diffRelevantBinary(name) {
  return profileFor(name) !== null || isHarnessConfig(name) || isBaselineFile(name) || isSupplyChainTarget(name)
}
function runGitDiff(root, diffArgs) {
  loadGitattributesGenerated(root)
  try {
    execFileSync("git", ["-c", "core.quotepath=false", "rev-parse", "--is-inside-work-tree"], { ...GIT_OPTIONS, cwd: root, stdio: "pipe" })
    const unmerged = execFileSync("git", ["-c", "core.fsmonitor=false", "ls-files", "--unmerged", "-z"], {
      ...GIT_OPTIONS, cwd: root, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    })
    if (unmerged.length !== 0) throw new Error("unmerged Git index is unsupported for diff")
    const args = ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "diff", ...diffArgs, "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-relative", "--src-prefix=a/", "--dst-prefix=b/"]
    const run = (extra) => execFileSync("git", [...args, ...extra], { ...GIT_OPTIONS, cwd: root, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
    preflightGitDiffTrees(root, diffArgs[0] === "--cached" ? null : diffArgs[0])
    const initial = run(["-U0", "--"])
    let diff = decodeGitDiff(initial), total = initial.length
    const stats = run(["--numstat", "-z", "--"])
    total += stats.length
    if (total > 64 * 1024 * 1024) throw new Error("Git diff exceeds total output limit")
    const statText = decodeGitDiff(stats)
    if (statText !== "" && !statText.endsWith("\0")) throw new Error("incomplete Git diff numstat")
    const relevant = []
    for (const record of statText === "" ? [] : statText.slice(0, -1).split("\0")) {
      const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(record)
      if (!match || (match[1] === "-") !== (match[2] === "-")) throw new Error("invalid Git diff numstat")
      if (match[1] === "-" && diffRelevantBinary(match[3])) relevant.push(match[3])
    }
    if (relevant.length > 256) throw new Error("Git diff exceeds binary source limit")
    for (const name of relevant) {
      const patch = run(["--text", "-U0", "--", `:(literal)${name}`])
      total += patch.length
      if (total > 64 * 1024 * 1024) throw new Error("Git diff exceeds total output limit")
      if (patch.includes(0)) throw new Error(`Git diff contains binary data for ${JSON.stringify(name)}`)
      diff += decodeGitDiff(patch)
    }
    return diff
  } catch (error) {
    if (isNotARepoError(error)) return null
    const code = classifyGitSpawnError(error)
    if (code !== null) throw infraError(code, `git diff failed: ${gitErrorText(error)}`)
    throw error
  }
}
export function gitStagedDiff(root) {
  return runGitDiff(root, ["--cached"])
}
const C_ESCAPES = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", '"': '"', "\\": "\\" }
function cUnquote(quoted) {
  let text = ""
  const bytes = []
  const flush = () => {
    if (bytes.length > 0) {
      try { text += new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.from(bytes)) }
      catch { throw new Error("Git diff path contains invalid UTF-8") }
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
      const byte = Number.parseInt(digits, 8)
      if (digits.length !== 3 || byte > 255) throw new Error("invalid Git diff path escape")
      bytes.push(byte)
    } else {
      flush()
      const escape = quoted[++i]
      if (!Object.hasOwn(C_ESCAPES, escape)) throw new Error("invalid Git diff path escape")
      text += C_ESCAPES[escape]
    }
  }
  flush()
  return text
}
// Git quotes tabs, newlines and other unusual path bytes using C-style escapes.
export function diffHeaderPath(header, side) {
  let path
  if (header.startsWith('"')) {
    let end = 1
    for (; end < header.length; end++) {
      if (header[end] === "\\") { end++; continue }
      if (header[end] === '"') break
    }
    if (end >= header.length || (header.slice(end + 1) !== "" && !header.slice(end + 1).startsWith("\t"))) throw new Error("invalid quoted diff path")
    path = cUnquote(header.slice(1, end))
  } else {
    path = header.split("\t", 1)[0]
  }
  if (path === "/dev/null") return null
  if (!path.startsWith(`${side}/`)) throw new Error("invalid diff path prefix")
  path = path.slice(2)
  if (path === "" || path.includes("\0") || path.startsWith("/") || /^[A-Za-z]:/.test(path) ||
      path.split("/").some((part) => part === "" || part === "." || part === "..") || (process.platform === "win32" && path.includes("\\"))) throw new Error("unsafe diff path")
  return path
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
      file = diffHeaderPath(raw.slice(4), "b")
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
export function resolveCommitRef(ref, root) {
  if (typeof ref !== "string" || ref === "" || ref.length > 1024 || ref.startsWith("-") || ref.includes("..") || ref.includes("\0")) throw new Error("--diff requires a single commit reference")
  let resolved
  try {
    resolved = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], {
      ...GIT_OPTIONS, cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    }).trim()
  } catch (error) {
    if (isNotARepoError(error)) return null
    throw gitFail(`git revision lookup failed for ${JSON.stringify(ref)}`, error)
  }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(resolved)) throw new Error("git returned an invalid commit id")
  return resolved
}
export function gitDiffRef(ref, root) {
  const resolved = resolveCommitRef(ref, root)
  if (resolved === null) return null
  return runGitDiff(root, [resolved])
}
function gitShowBytes(sha, rel, root) {
  // ls-tree probes existence first: cat-file conflates a missing path with real object-store failures
  let probe
  try {
    probe = execFileSync("git", ["ls-tree", "--end-of-options", sha, "--", rel], { ...GIT_OPTIONS, cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
  } catch (error) {
    throw gitFail(`git ls-tree failed for ${rel}`, error)
  }
  if (probe.trim() === "") return null
  let out
  try {
    out = execFileSync("git", ["cat-file", "blob", `${sha}:${rel}`], { ...GIT_OPTIONS, cwd: root, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
  } catch (error) {
    throw gitFail(`git cat-file failed for ${rel}`, error)
  }
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(out) } catch { throw new Error(`${rel} at ${sha.slice(0, 12)} contains invalid UTF-8`) }
}
// Policy inputs under --policy-ref must fail closed: a malformed base config errors rather than falling back to head policy.
export function gitPolicyFileAtRef(sha, rel, root) {
  if (!/^[0-9a-f]{40,64}$/.test(sha) || rel.includes("\0") || rel.startsWith("-")) throw new Error("policy lookup requires a resolved commit and a safe path")
  return gitShowBytes(sha, rel, root)
}
export function gitTreePathsAtRef(sha, root) {
  let out
  try {
    out = execFileSync("git", ["ls-tree", "-r", "--name-only", "-z", "--end-of-options", sha], { ...GIT_OPTIONS, cwd: root, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
  } catch (error) {
    throw gitFail("git ls-tree failed", error)
  }
  let text
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(out) } catch { throw new Error("git ls-tree emitted non-UTF-8 paths") }
  if (text !== "" && !text.endsWith("\0")) throw new Error("git ls-tree emitted incomplete paths")
  const names = text.split("\0").filter((s) => s !== "")
  if (names.length > 100000) throw new Error("git ls-tree exceeds 100000 entries")
  return names
}