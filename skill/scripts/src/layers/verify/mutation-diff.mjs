import { execFileSync } from "node:child_process"
import { TextDecoder } from "node:util"
import { isExcludedPath } from "../../runtime/paths.mjs"
import { preflightGitDiffTrees } from "../../gate/git-attributes-preflight.mjs"
import { GIT_OPTIONS } from "../../runtime/git.mjs"
import { isMutationSource } from "./mutation-policy.mjs"

const MAX_DIFF_BYTES = 16 * 1024 * 1024
const MAX_FILES = 10000
const MAX_SOURCE_BYTES = 4 * 1024 * 1024

function git(root, args, maxBuffer = MAX_DIFF_BYTES) {
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", ...args], { ...GIT_OPTIONS, cwd: root, maxBuffer, stdio: ["ignore", "pipe", "pipe"] })
  } catch (error) {
    throw new Error(`mutation git command failed: ${error.message}`)
  }
}

function utf8(bytes, context) {
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch { throw new Error(`${context} is not UTF-8`) }
}

function safeName(name) {
  return name !== "" && !/^[A-Za-z]:/.test(name) && !name.includes("\\") && !name.split("/").some((part) => part === "" || part === "." || part === "..")
}

function parseAddedLines(text) {
  const added = []
  let line = 0
  let inHunk = false
  for (const raw of text.split("\n")) {
    if (raw.startsWith("@@ ")) {
      const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
      if (!match) throw new Error("invalid mutation diff hunk")
      line = Number(match[1])
      inHunk = true
    } else if (inHunk && raw.startsWith("+")) {
      added.push({ lineNo: line++, text: raw.slice(1).replace(/\r$/, "") })
    } else if (inHunk && raw.startsWith(" ")) line++
  }
  return added
}

export function selectMutationChanges(root, { staged, diffRef, excludePaths = [] }) {
  if (staged && diffRef) throw new Error("--mutate cannot combine --staged and --diff")
  if (!staged && !diffRef) return null
  if (utf8(git(root, ["rev-parse", "--is-inside-work-tree"]), "git result").trim() !== "true") throw new Error("mutation diff requires a Git working tree")
  if (git(root, ["ls-files", "--unmerged", "-z"]).length !== 0) throw new Error("unmerged Git index is unsupported for mutation diff")
  let commit = null
  if (diffRef) {
    if (diffRef.startsWith("-") || diffRef.includes("..") || diffRef.includes("\0")) throw new Error("--diff requires a single commit reference")
    commit = utf8(git(root, ["rev-parse", "--verify", "--end-of-options", `${diffRef}^{commit}`]), "git revision").trim()
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error("invalid resolved mutation revision")
  }
  const base = ["-c", "core.quotepath=false", "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", "--diff-filter=AM", ...(staged ? ["--cached"] : [commit])]
  preflightGitDiffTrees(root, staged ? null : commit)
  const namesBytes = git(root, [...base, "--name-only", "-z", "--"])
  const names = utf8(namesBytes, "mutation diff paths").split("\0")
  if (names.pop() !== "") throw new Error("invalid mutation diff path list")
  if (names.length > MAX_FILES) throw new Error("mutation diff exceeds file limit")
  const selection = new Map()
  let totalBytes = namesBytes.length
  for (const name of names.sort()) {
    if (!safeName(name)) throw new Error(`unsafe path in mutation diff: ${name}`)
    if (isExcludedPath(name, excludePaths)) continue
    if (!isMutationSource(name)) continue
    const bytes = git(root, [...base, "--text", "-U0", "--", `:(literal)${name}`])
    totalBytes += bytes.length
    if (totalBytes > MAX_DIFF_BYTES) throw new Error("mutation diff exceeds 16 MiB")
    if (bytes.includes(0)) throw new Error(`mutation diff contains binary data: ${name}`)
    const added = parseAddedLines(utf8(bytes, "mutation diff"))
    if (added.length) selection.set(name, added)
  }
  return selection
}

export function assertMatchesIndex(root, rel, bytes) {
  const spec = `:${rel}`
  const sizeText = utf8(git(root, ["cat-file", "-s", spec]), "staged object size").trim()
  if (!/^\d+$/.test(sizeText) || Number(sizeText) > MAX_SOURCE_BYTES) throw new Error(`${rel}: staged file exceeds 4 MiB or has an invalid size`)
  const indexed = git(root, ["cat-file", "blob", spec], MAX_SOURCE_BYTES + 1)
  if (!bytes.equals(indexed)) throw new Error(`${rel}: working file differs from staged version`)
}
