import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path"
import { toRel } from "../../runtime/paths.mjs"
import { collectFiles } from "../../runtime/git.mjs"
import { parseDiffChanges } from "../../integrity/checks.mjs"

const MUTATABLE_EXT_RE = /\.(?:[cm]?[jt]sx?|py)$/i
const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__|selftest)\/|\.(?:test|spec)\.[^.]+$|_test\.[^.]+$/i
const SKIP_COPY = new Set([".git", "node_modules", ".stop-ai-slop", ".next", "dist", "build", "target", ".venv"])

export const MUTATION_OPS = [
  { name: "strict-eq", re: /===/, replace: "!==" },
  { name: "strict-neq", re: /!==/, replace: "===" },
  { name: "gte", re: />=/, replace: ">" },
  { name: "lte", re: /<=/, replace: "<" },
  { name: "and-to-or", re: /&&/, replace: "||" },
  { name: "or-to-and", re: /\|\|/, replace: "&&" },
  { name: "return-true", re: /\breturn\s+true\b/, replace: "return false" },
  { name: "return-false", re: /\breturn\s+false\b/, replace: "return true" },
  { name: "py-return-true", re: /\breturn\s+True\b/, replace: "return False" },
  { name: "py-return-false", re: /\breturn\s+False\b/, replace: "return True" },
  { name: "py-eq", re: /(?<![=!<>])==(?!=)/, replace: "!=" },
  { name: "py-neq", re: /!=(?!=)/, replace: "==" },
]

function isSkippableCodeLine(line) {
  const t = line.trim()
  if (t === "" || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*") || t.startsWith("#")) return true
  if (/^(?:import|export\s+\{|from\s+\S+\s+import)\b/.test(t)) return true
  return false
}

export function generateLineMutants(rel, text, targetLines = null) {
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const mutants = []
  const isPy = /\.py$/i.test(rel)
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    if (targetLines !== null && !targetLines.has(lineNo)) continue
    const line = lines[i] ?? ""
    if (isSkippableCodeLine(line)) continue
    for (const op of MUTATION_OPS) {
      if (op.name.startsWith("py-") && !isPy) continue
      if (!op.name.startsWith("py-") && isPy && (op.name === "strict-eq" || op.name === "strict-neq" || op.name === "and-to-or" || op.name === "or-to-and")) continue
      if (!op.re.test(line)) continue
      const mutated = line.replace(op.re, op.replace)
      if (mutated === line) continue
      mutants.push({ rel, lineNo, op: op.name, before: line.trim(), after: mutated.trim(), idx: i, mutatedLine: mutated })
    }
  }
  return mutants
}

// Preflight only: path components can still change after these checks.
function assertMutationPath(root, path, allowDirectory = false) {
  const absRoot = resolve(root)
  const abs = resolve(absRoot, path)
  const rel = relative(absRoot, abs)
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`slop-gate: --mutate path outside workspace: ${path}`)
  }
  let current = absRoot
  const parts = rel ? rel.split(sep) : []
  const rootInfo = lstatSync(current)
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error("slop-gate: --mutate workspace must be a directory, not a symlink")
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    const info = lstatSync(current)
    if (info.isSymbolicLink()) throw new Error(`slop-gate: --mutate refuses symlink path: ${path}`)
    if (index < parts.length - 1 && !info.isDirectory()) throw new Error(`slop-gate: --mutate parent is not a directory: ${path}`)
    if (index === parts.length - 1 && !info.isFile() && !(allowDirectory && info.isDirectory())) {
      throw new Error(`slop-gate: --mutate requires a regular file: ${path}`)
    }
  }
  if (!allowDirectory && parts.length === 0) throw new Error("slop-gate: --mutate requires a regular file")
}

function copyWorkspaceForMutation(root) {
  const workDir = mkdtempSync(join(tmpdir(), "slop-mutate-"))
  cpSync(root, workDir, {
    recursive: true,
    filter: (src) => {
      if (src === root) return true
      return !SKIP_COPY.has(basename(src))
    },
  })
  const nm = join(root, "node_modules")
  if (existsSync(nm)) {
    try {
      symlinkSync(nm, join(workDir, "node_modules"), "dir")
    } catch {
      // ignore symlink failure on restricted filesystems
    }
  }
  return workDir
}

function runTestCmd(cmd, cwd, timeoutMs) {
  const res = spawnSync(cmd, { cwd, shell: true, encoding: "utf8", timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 })
  if (res.error) {
    const detail = res.error.code === "ETIMEDOUT" ? "timed out" :
      res.error.code === "ENOBUFS" ? "output limit exceeded" : `could not run: ${res.error.message}`
    throw new Error(`slop-gate: --mutate test command ${detail}`)
  }
  if (res.signal !== null || typeof res.status !== "number") {
    throw new Error(`slop-gate: --mutate test shell terminated without an exit status${res.signal ? ` (${res.signal})` : ""}`)
  }
  return res.status
}

export function runMutationTest(paths, root, opts = {}) {
  const testCmd = opts.testCmd
  if (!testCmd) throw new Error("slop-gate: --mutate requires --test-cmd \"<command>\"")
  const maxMutants = opts.maxMutants ?? 25
  const timeoutMs = opts.timeoutMs ?? 30000
  const excludePaths = opts.excludePaths ?? []

  const candidates = []
  if (opts.diffText) {
    const changes = parseDiffChanges(opts.diffText)
    for (const [rel, entry] of changes) {
      if (entry.isDeleted || !MUTATABLE_EXT_RE.test(rel) || TEST_FILE_RE.test(rel)) continue
      const abs = resolve(root, rel)
      // Validate containment even when the diff refers to a missing file.
      const relativePath = relative(resolve(root), abs)
      if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) throw new Error(`slop-gate: --mutate path outside workspace: ${rel}`)
      if (!existsSync(abs)) continue
      assertMutationPath(root, abs)
      const lineSet = new Set(entry.added.map((a) => a.lineNo))
      candidates.push(...generateLineMutants(rel, readFileSync(abs, "utf8"), lineSet))
    }
  } else {
    for (const path of paths) assertMutationPath(root, path, true)
    const files = collectFiles(paths, root, excludePaths)
    for (const abs of files) {
      const rel = toRel(root, abs)
      if (!MUTATABLE_EXT_RE.test(rel) || TEST_FILE_RE.test(rel)) continue
      assertMutationPath(root, abs)
      candidates.push(...generateLineMutants(rel, readFileSync(abs, "utf8"), null))
    }
  }

  const selected = candidates.slice(0, maxMutants)
  if (selected.length === 0) {
    throw new Error("slop-gate: --mutate has no mutation candidates; test effectiveness not measured")
  }

  const workDir = copyWorkspaceForMutation(root)
  try {
    const baselineExit = runTestCmd(testCmd, workDir, timeoutMs)
    if (baselineExit !== 0) {
      throw new Error(`slop-gate: --mutate baseline test command failed (exit ${baselineExit}) before any mutation`)
    }
    let killed = 0
    const findings = []
    for (const m of selected) {
      const targetAbs = join(workDir, m.rel)
      assertMutationPath(workDir, targetAbs)
      const original = readFileSync(targetAbs, "utf8")
      const lines = original.replaceAll("\r\n", "\n").split("\n")
      lines[m.idx] = m.mutatedLine
      writeFileSync(targetAbs, lines.join("\n"))
      let code
      try {
        code = runTestCmd(testCmd, workDir, timeoutMs)
      } catch (error) {
        throw new Error(`${m.rel}:${m.lineNo} ${m.op}: ${error instanceof Error ? error.message : String(error)}`)
      }
      assertMutationPath(workDir, targetAbs)
      writeFileSync(targetAbs, original)
      if (code !== 0) {
        killed++
      } else {
        findings.push({
          rel: m.rel,
          rule: "verify/mutant-survived",
          severity: "warning",
          lineNo: m.lineNo,
          lines: [m.before],
          reason: `mutant survived (${m.op}): "${m.before.slice(0, 45)}" -> "${m.after.slice(0, 45)}"`,
        })
      }
    }
    const total = selected.length
    const survived = total - killed
    const score = Math.round((killed / total) * 100)
    return { total, killed, survived, score, findings }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}
