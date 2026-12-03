import { existsSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { toRel } from "../../runtime/paths.mjs"
import { collectFiles } from "../../runtime/git.mjs"
import { parseDiffChanges } from "../../integrity/checks.mjs"
import { assertMutationPath, createMutationWorkspace, readMutationFile } from "./mutation-workspace.mjs"

const MUTATABLE_EXT_RE = /\.(?:[cm]?[jt]sx?|py)$/i
const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__|selftest)\/|\.(?:test|spec)\.[^.]+$|_test\.[^.]+$/i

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

export function generateLineMutants(rel, text, targetLines = null, maxCandidates = Infinity) {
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
      if (mutants.length >= maxCandidates) return mutants
    }
  }
  return mutants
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
  if (!Number.isInteger(maxMutants) || maxMutants < 1 || maxMutants > 1000) throw new Error("slop-gate: --max-mutants must be between 1 and 1000")
  const excludePaths = opts.excludePaths ?? []

  const candidates = []
  const sourceHashes = new Map()
  function addCandidates(rel, abs, lineSet) {
    assertMutationPath(root, abs)
    const { bytes } = readMutationFile(abs)
    let text
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) } catch { throw new Error(`${rel}: non-UTF-8 mutation source`) }
    const normalized = text.replaceAll("\r\n", "\n")
    if (normalized.includes("\r") || (text.includes("\r\n") && (normalized.match(/\n/g) ?? []).length !== (text.match(/\r\n/g) ?? []).length)) {
      throw new Error(`${rel}: mixed line endings unsupported`)
    }
    sourceHashes.set(rel, createHash("sha256").update(bytes).digest("hex"))
    candidates.push(...generateLineMutants(rel, text, lineSet, maxMutants - candidates.length))
  }
  if (opts.diffText !== null && opts.diffText !== undefined) {
    const changes = parseDiffChanges(opts.diffText)
    for (const [rel, entry] of changes) {
      if (candidates.length >= maxMutants) break
      if (entry.isDeleted || !MUTATABLE_EXT_RE.test(rel) || TEST_FILE_RE.test(rel)) continue
      const abs = resolve(root, rel)
      // Validate containment even when the diff refers to a missing file.
      const relativePath = relative(resolve(root), abs)
      if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) throw new Error(`slop-gate: --mutate path outside workspace: ${rel}`)
      if (!existsSync(abs)) continue
      const lineSet = new Set(entry.added.map((a) => a.lineNo))
      addCandidates(rel, abs, lineSet)
    }
  } else {
    for (const path of paths) assertMutationPath(root, path, true)
    const files = collectFiles(paths, root, excludePaths)
    for (const abs of files) {
      if (candidates.length >= maxMutants) break
      const rel = toRel(root, abs)
      if (!MUTATABLE_EXT_RE.test(rel) || TEST_FILE_RE.test(rel)) continue
      addCandidates(rel, abs, null)
    }
  }

  const selected = candidates.slice(0, maxMutants)
  if (selected.length === 0) {
    throw new Error("slop-gate: --mutate has no mutation candidates; test effectiveness not measured")
  }

  const workspace = createMutationWorkspace(root)
  try {
    for (const rel of new Set(selected.map((m) => m.rel))) {
      const target = join(workspace.seed, rel)
      assertMutationPath(workspace.seed, target)
      const digest = createHash("sha256").update(readMutationFile(target).bytes).digest("hex")
      if (digest !== sourceHashes.get(rel)) throw new Error(`${rel}: mutation source changed while preparing workspace`)
    }
    const baseline = workspace.copy("baseline")
    const baselineExit = runTestCmd(testCmd, baseline, timeoutMs)
    if (baselineExit !== 0) {
      throw new Error(`slop-gate: --mutate baseline test command failed (exit ${baselineExit}) before any mutation`)
    }
    workspace.remove(baseline)
    let killed = 0
    const findings = []
    for (const [index, m] of selected.entries()) {
      const workDir = workspace.copy(`run-${index}`)
      const targetAbs = join(workDir, m.rel)
      assertMutationPath(workDir, targetAbs)
      const original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readMutationFile(targetAbs).bytes)
      const eol = original.includes("\r\n") ? "\r\n" : "\n"
      const lines = original.replaceAll("\r\n", "\n").split("\n")
      if (lines[m.idx]?.trim() !== m.before) throw new Error(`${m.rel}: mutation source changed before execution`)
      lines[m.idx] = m.mutatedLine
      writeFileSync(targetAbs, lines.join(eol))
      let code
      try {
        code = runTestCmd(testCmd, workDir, timeoutMs)
      } catch (error) {
        throw new Error(`${m.rel}:${m.lineNo} ${m.op}: ${error instanceof Error ? error.message : String(error)}`)
      }
      workspace.remove(workDir)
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
    workspace.dispose()
  }
}
