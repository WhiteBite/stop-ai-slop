import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkIntegrityFile } from "../../src/integrity/checks.mjs"

const POSITIVES = {
  jsThreeLogOnly: [
    "try { a() } catch (e) { console.log(e) }",
    "try { b() } catch (e) { console.error(e) }",
    "try { c() } catch (e) { console.warn(e) }",
  ],
  jsMixedUniformShapes: [
    "try { a() } catch (e) { console.log(e) }",
    "try { b() } catch (e) {}",
    "try { c() } catch (e) {",
    "  console.error(e)",
    "  return",
    "}",
  ],
  jsLogThenNull: [
    "function f() {",
    "  try { a() } catch (e) { console.log(e); return null }",
    "  try { b() } catch (e) { console.error(e) }",
    "  try { c() } catch (e) { console.warn(e) }",
    "}",
  ],
  jsPromiseMix: [
    "fetch(u1).then(ok).catch(e => console.log(e))",
    "try { b() } catch (e) {}",
    "p.catch(err => {",
    "  console.error(err)",
    "})",
  ],
  jsOneJustifiedStillHits: [
    "try { a() } catch (e) { console.log(e) }",
    "try { b() } catch (e) {",
    "  // cache write is best effort because the value is refreshed on next read",
    "  console.error(e)",
    "}",
    "try { c() } catch (e) { console.warn(e) }",
    "try { d() } catch (e) { console.trace(e) }",
  ],
  jsWeakJustificationStillCounts: [
    "try { a() } catch (e) {",
    "  // intentional",
    "  console.log(e)",
    "}",
    "try { b() } catch (e) { console.error(e) }",
    "try { c() } catch (e) { console.warn(e) }",
  ],
  pyThreeLogOnly: [
    "try: a()",
    "except Exception as e:",
    "    logging.error(e)",
    "try: b()",
    "except Exception:",
    "    print('x')",
    "try: c()",
    "except Exception as e:",
    "    logger.exception(e)",
  ],
  pyMixedEmptyLog: [
    "try: a()",
    "except Exception:",
    "    pass",
    "try: b()",
    "except Exception as e:",
    "    logging.error(e)",
    "try: c()",
    "except Exception as e:",
    "    logging.error(e)",
    "    return None",
  ],
}

const NEGATIVES = {
  jsTwoUniformBelowThreshold: [
    "export function load_viewport(storage) {",
    "  try {",
    "    return JSON.parse(storage.getItem('v'))",
    "  } catch {}",
    "  return null",
    "}",
    "export function save_viewport(storage, v) {",
    "  try {",
    "    storage.setItem('v', JSON.stringify(v))",
    "  } catch {}",
    "}",
  ],
  jsOneProperBreaksUniformity: [
    "try { a() } catch (e) { console.log(e) }",
    "try { b() } catch (e) {",
    "  console.error(e)",
    "  throw e",
    "}",
    "try { c() } catch (e) { console.warn(e) }",
  ],
  jsStringLiteralFallbackBreaks: [
    "const d = await res.text().catch(() => \"\")",
    "const e2 = await res.json().catch(() => \"\")",
    "try { b() } catch (e) {}",
    "try { c() } catch (e) {}",
  ],
  jsFallbackContractReturnNull: [
    "function parseA(s) { try { return JSON.parse(s) } catch { return null } }",
    "function parseB(s) { try { return JSON.parse(s) } catch { return null } }",
    "function parseC(s) { try { return JSON.parse(s) } catch { return null } }",
  ],
  jsJustifiedDropsBelowThreshold: [
    "try { a() } catch (e) {",
    "  // cache write is best effort because the value is refreshed on next read",
    "  console.log(e)",
    "}",
    "try { b() } catch (e) { console.error(e) }",
    "try { c() } catch (e) { console.warn(e) }",
  ],
  pyOneRaiseBreaks: [
    "try: a()",
    "except Exception as e:",
    "    logging.error(e)",
    "try: b()",
    "except Exception as e:",
    "    logging.error(e)",
    "    raise",
    "try: c()",
    "except Exception as e:",
    "    logging.error(e)",
  ],
  pyTwoOnly: [
    "try: a()",
    "except Exception:",
    "    pass",
    "try: b()",
    "except Exception as e:",
    "    logging.error(e)",
  ],
}

const TEST_FILE_POSITIVE = [
  "try { a() } catch (e) { console.log(e) }",
  "try { b() } catch (e) {}",
  "try { c() } catch (e) { console.warn(e) }",
]

const relFor = (name) => (name.startsWith("py") ? "src/a.py" : "src/a.js")

export default async function ({ check, runCli }) {
  const findingsFor = (rel, lines) => checkIntegrityFile(rel, lines).filter((f) => f.rule === "integrity/uniformly-hollow-handlers")
  const positiveMisses = Object.entries(POSITIVES).filter(([name, lines]) => findingsFor(relFor(name), lines).length !== 1).map(([name]) => name)
  check(
    "p7-uniform-hollow: >=3 равномерно пустых обработчика (empty/log/log+trivial, mixed shapes, weak justification не освобождает) ловятся одной агрегатной находкой",
    positiveMisses.length === 0,
    `missed: ${positiveMisses.join(", ") || "none"}`,
  )
  const negativeNoise = Object.entries(NEGATIVES).filter(([name, lines]) => findingsFor(relFor(name), lines).length !== 0).map(([name]) => name)
  check(
    "p7-uniform-hollow: пара <3, proper-обработчик, string-literal fallback, fallback-contract return null, strong justification не флагаются",
    negativeNoise.length === 0,
    `false positives: ${negativeNoise.join(", ") || "none"}`,
  )
  const testFileHits = findingsFor("src/a.test.js", TEST_FILE_POSITIVE).length + findingsFor("tests/test_x.py", TEST_FILE_POSITIVE).length
  check(
    "p7-uniform-hollow: тестовые файлы вне детекции (error-injection idiom — deliberate uniform stubs)",
    testFileHits === 0,
    `test file hits: ${testFileHits}`,
  )

  const work = mkdtempSync(join(tmpdir(), "slop-gate-p7uh-"))
  const dir = join(work, "cli")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "a.js"), POSITIVES.jsThreeLogOnly.join("\n") + "\n")
  const scan = runCli(["integrity", ".", "--format=agent"], dir)
  check(
    "p7-uniform-hollow-cli: experimental finding репортится advisory и не валит гейт",
    scan.status === 0 && scan.out.includes("integrity/uniformly-hollow-handlers") && scan.out.includes("ADVISORY"),
    `exit ${scan.status}: ${scan.out.slice(0, 300)}`,
  )
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "experimentalRules: false\n")
  const off = runCli(["integrity", ".", "--format=agent"], dir)
  check(
    "p7-uniform-hollow-config: experimentalRules false гасит правило",
    off.status === 0 && !off.out.includes("integrity/uniformly-hollow-handlers"),
    `exit ${off.status}: ${off.out.slice(0, 300)}`,
  )
}
