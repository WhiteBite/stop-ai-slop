import { execFileSync } from "node:child_process"
import { lstatSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"

const LIMIT = 4 * 1024 * 1024
function info(path) { return lstatSync(path, { throwIfNoEntry: false }) }
function checkAttribute(path) {
  const stat = info(path)
  if (stat === undefined) return
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > LIMIT) throw new Error(`unsafe Git attributes file: ${path}`)
}

// Static preflight only: Git and filesystem may change after this check.
export function preflightGitAttributeRoot(root) { checkAttribute(join(root, ".gitattributes")) }
export function preflightGitAttributes(root, bytes, seen = new Set()) {
  let text
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch { throw new Error("Git diff name list contains invalid UTF-8") }
  if (text !== "" && !text.endsWith("\0")) throw new Error("incomplete Git diff name list")
  const names = text === "" ? [] : text.slice(0, -1).split("\0")
  if (names.length > 100000) throw new Error("Git path list exceeds 100000 paths")
  for (const name of names) {
    const parts = name.split("/")
    if (Buffer.byteLength(name) > 4096 || isAbsolute(name) || parts.length > 129 || parts.some((p) => !p || p === "." || p === "..") || (process.platform === "win32" && /[\\:]/.test(name))) throw new Error("unsafe Git diff name")
    let rel = ""
    for (const part of parts.slice(0, -1)) {
      rel = rel ? `${rel}/${part}` : part
      if (seen.has(rel)) continue
      if (seen.size >= 10000) throw new Error("Git attributes preflight exceeds 10000 directories")
      seen.add(rel)
      const dir = join(root, rel), stat = info(dir)
      if (stat === undefined) break
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`unsafe Git attributes directory: ${dir}`)
      checkAttribute(join(dir, ".gitattributes"))
    }
  }
}

// WHY: even name-only worktree diffs can read a FIFO; enumerate index and base tree instead.
export function preflightGitDiffTrees(root, reference = null) {
  const options = { cwd: root, timeout: 10000, killSignal: "SIGKILL", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }
  const git = (...args) => execFileSync("git", ["-c", "core.fsmonitor=false", ...args], options)
  preflightGitAttributeRoot(root)
  const checkGitPath = (raw) => {
    let path
    try { path = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw) } catch { throw new Error("invalid Git attributes path") }
    if (!path.endsWith("\n") || raw.length > 4096 || path.includes("\0")) throw new Error("invalid Git attributes path")
    path = path.slice(0, -1).replace(/\r$/, "")
    if (!path) throw new Error("invalid Git attributes path")
    checkAttribute(resolve(root, path))
  }
  checkGitPath(git("rev-parse", "--git-path", "info/attributes"))
  try { checkGitPath(git("config", "--path", "--get", "core.attributesfile")) }
  catch (error) {
    if (error?.status !== 1) throw error
    const xdg = process.env.XDG_CONFIG_HOME, home = process.env.HOME
    const base = xdg && isAbsolute(xdg) ? xdg : home && isAbsolute(home) ? join(home, ".config") : null
    if (base) checkAttribute(join(base, "git", "attributes"))
  }
  const seen = new Set()
  preflightGitAttributes(root, git("ls-files", "--cached", "-z"), seen)
  let commit = reference
  if (commit === null) {
    try { commit = git("rev-parse", "--verify", "--quiet", "HEAD^{commit}").toString("utf8").trim() }
    catch (error) { if (error?.status !== 1) throw error }
  }
  if (commit !== null) {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error("invalid Git base commit")
    preflightGitAttributes(root, git("ls-tree", "-r", "-z", "--name-only", commit, "--"), seen)
  }
}
