import { existsSync } from "node:fs"
import { readRequiredUtf8Text } from "../../ops/file-state/text-snapshot.mjs"
import { parseUnambiguousJson } from "../../gate/json.mjs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { inspect, isDeepStrictEqual } from "node:util"

export const DEFAULT_DIFF_CASES = [
  [0],
  [1],
  [-1],
  [42],
  [Number.MAX_SAFE_INTEGER],
  [""],
  [" "],
  ["  hi  "],
  ["hello"],
  ["a/b/c"],
  ["<script>"],
  [[]],
  [[1, 2, 3]],
  [{}],
  [{ a: 1, b: 2 }],
  [true],
  [false],
  [null],
  [undefined],
]

function parseSpec(spec, root) {
  const hash = String(spec ?? "").lastIndexOf("#")
  if (hash <= 0) throw new Error(`slop-gate: --diff-test expects <file.mjs#exportName> (got "${spec}")`)
  const fileRel = spec.slice(0, hash)
  const exportName = spec.slice(hash + 1)
  const abs = resolve(root, fileRel)
  if (!existsSync(abs)) throw new Error(`slop-gate: --diff-test file not found: ${fileRel}`)
  return { fileRel, abs, exportName }
}

function invokeSafe(fn, original) {
  let args
  try { args = structuredClone(original) } catch { throw new Error("slop-gate: --diff-test case cannot be cloned") }
  let result
  try {
    result = { ok: true, value: fn(...args) }
  } catch (err) {
    result = { ok: false, errorName: err instanceof Error ? err.name : typeof err, message: String(err?.message ?? err) }
  }
  if (result.ok && result.value !== null && (typeof result.value === "object" || typeof result.value === "function") && typeof result.value.then === "function") {
    // Consume rejected promises to avoid an unhandled rejection after refusing them.
    Promise.resolve(result.value).catch(() => {})
    throw new Error("slop-gate: --diff-test async results are unsupported")
  }
  if (!isDeepStrictEqual(args, original)) throw new Error("slop-gate: --diff-test function mutated its input")
  return result
}

function describe(value, limit) {
  return inspect(value, { depth: 3, maxArrayLength: 10, maxStringLength: limit, breakLength: Infinity }).slice(0, limit)
}

export function comparePureFunctions(oldFn, newFn, cases = DEFAULT_DIFF_CASES, rel = "<diff-test>") {
  const findings = []
  for (let i = 0; i < cases.length; i++) {
    const raw = cases[i]
    const args = Array.isArray(raw) ? raw : [raw]
    const a = invokeSafe(oldFn, args)
    const b = invokeSafe(newFn, args)
    const same = a.ok && b.ok ? isDeepStrictEqual(a.value, b.value) : !a.ok && !b.ok && a.errorName === b.errorName && a.message === b.message
    if (!same) {
      const inp = describe(args, 60)
      const oldDesc = a.ok ? describe(a.value, 40) : `throws ${a.errorName}: ${a.message.slice(0, 40)}`
      const newDesc = b.ok ? describe(b.value, 40) : `throws ${b.errorName}: ${b.message.slice(0, 40)}`
      findings.push({
        rel,
        rule: "verify/diff-divergence",
        severity: "error",
        lineNo: i + 1,
        lines: [inp],
        reason: `case #${i + 1} (${inp}): old=${oldDesc} vs new=${newDesc}`,
      })
    }
  }
  return findings
}

export async function runDiffTest(oldSpec, newSpec, root, { casesFile = null } = {}) {
  const left = parseSpec(oldSpec, root)
  const right = parseSpec(newSpec, root)
  let cases = DEFAULT_DIFF_CASES
  if (casesFile) {
    const absCases = resolve(root, casesFile)
    const parsed = parseUnambiguousJson(readRequiredUtf8Text(absCases, "diff-test cases"))
    if (!Array.isArray(parsed) || parsed.length > 10000) throw new Error("slop-gate: --cases JSON must be an array of at most 10000 cases")
    cases = parsed
  }
  const leftMod = await import(pathToFileURL(left.abs).href)
  const rightMod = await import(pathToFileURL(right.abs).href)
  const oldFn = leftMod[left.exportName]
  const newFn = rightMod[right.exportName]
  if (typeof oldFn !== "function") throw new Error(`slop-gate: export "${left.exportName}" is not a function in ${left.fileRel}`)
  if (typeof newFn !== "function") throw new Error(`slop-gate: export "${right.exportName}" is not a function in ${right.fileRel}`)
  return { total: cases.length, findings: comparePureFunctions(oldFn, newFn, cases, right.fileRel) }
}
