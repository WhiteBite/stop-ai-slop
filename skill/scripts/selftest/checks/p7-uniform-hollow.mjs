import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkIntegrityDiff, checkIntegrityFile, isTestFile } from "../../src/integrity/checks.mjs"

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
  jsFunctionCallbacks: [
    "p.catch(function (e) { console.log(e) })",
    "q.catch(function named(e) { console.error(e) })",
    "r.catch(function (e) { console.warn(e) })",
  ],
  jsChainSharedJustificationDoesNotCoverBoth: [
    "p.catch(e => console.log(e)).catch(e => console.error(e)) // cache write is best effort because the value is refreshed on next read",
    "try { b() } catch (e) { console.error(e) }",
    "try { c() } catch (e) { console.warn(e) }",
  ],
  jsChainPrecedingJustificationCoversEarliestOnly: [
    "const x = 0; /* cache write is best effort because the value is refreshed on next read */ p.catch(e => console.log(e)).catch(e => console.error(e))",
    "try { b() } catch (e) { console.error(e) }",
    "try { c() } catch (e) { console.warn(e) }",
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
  jsBooleanValidatorLoggedFalse: [
    "function isA(x) { try { checkA(x); return true } catch (e) { log.debug(e); return false } }",
    "function isB(x) { try { checkB(x); return true } catch (e) { log.debug(e); return false } }",
    "function isC(x) { try { checkC(x); return true } catch (e) { log.debug(e); return false } }",
  ],
  javaBooleanValidatorLoggedFalse: [
    "boolean isA(String t) { try { parseA(t); return true; } catch (MalformedJwtException e) { log.debug(e); return false; } }",
    "boolean isB(String t) { try { parseB(t); return true; } catch (MalformedJwtException e) { log.debug(e); return false; } }",
    "boolean isC(String t) { try { parseC(t); return true; } catch (MalformedJwtException e) { log.debug(e); return false; } }",
  ],
  jsLoggedTrueBreaksUniformity: [
    "try { a() } catch (e) { console.log(e) }",
    "try { b() } catch (e) { console.error(e); return true }",
    "try { c() } catch (e) { console.warn(e) }",
  ],
  jsJustifiedDropsBelowThreshold: [
    "try { a() } catch (e) {",
    "  // cache write is best effort because the value is refreshed on next read",
    "  console.log(e)",
    "}",
    "try { b() } catch (e) { console.error(e) }",
    "try { c() } catch (e) { console.warn(e) }",
  ],
  jsChainSeparatelyJustified: [
    "p.catch(function (e) { console.log(e) /* cache write is best effort because the value is refreshed on next read */ }).catch(function (e) { console.error(e) /* cache write is best effort because the value is refreshed on next read */ })",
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
  const overmatchedNames = ["latest.js", "contest.ts", "protest.py", "attest.java"].filter((rel) => isTestFile(rel))
  const missedRealTestNames = ["foo.test.js", "foo_spec.ts", "foo-test.js", "FooTest.java", "tests/test_x.py", "test/helper.js"].filter((rel) => !isTestFile(rel))
  check(
    "p7-uniform-hollow-test-matcher: lowercase embedded suffixes не test-files, реальные runner-имена остаются test-files",
    overmatchedNames.length === 0 && missedRealTestNames.length === 0,
    `overmatched: ${overmatchedNames.join(",") || "none"}; missed: ${missedRealTestNames.join(",") || "none"}`,
  )
  const justifiedHit = findingsFor("src/a.js", POSITIVES.jsOneJustifiedStillHits)[0]
  const precedingHit = findingsFor("src/a.js", POSITIVES.jsChainPrecedingJustificationCoversEarliestOnly)[0]
  check(
    "p7-uniform-hollow-message: счётчик честно сообщает N undocumented of M, preceding comment на shared line принадлежит только earliest opener",
    justifiedHit?.reason.includes("3 undocumented of 4 error handlers") === true &&
      precedingHit?.reason.includes("3 undocumented of 4 error handlers") === true,
    JSON.stringify({ justified: justifiedHit?.reason ?? "missing finding", preceding: precedingHit?.reason ?? "missing finding" }),
  )

  const h1 = "try { a() } catch (e) { console.log(e) }"
  const h2 = "try { b() } catch (e) { console.error(e) }"
  const h3 = "try { c() } catch (e) { console.warn(e) }"
  const proper = "try { d() } catch (e) { console.error(e); throw e }"
  const diffFindings = (postLines, operations, header) => {
    const diffWork = mkdtempSync(join(tmpdir(), "slop-gate-p7uhd-"))
    mkdirSync(join(diffWork, "src"), { recursive: true })
    writeFileSync(join(diffWork, "src", "a.js"), postLines.join("\n") + "\n")
    const diffText = ["diff --git a/src/a.js b/src/a.js", "--- a/src/a.js", "+++ b/src/a.js", header, ...operations, ""].join("\n")
    return checkIntegrityDiff(diffText, diffWork).filter((f) => f.rule === "integrity/uniformly-hollow-handlers")
  }
  const appendTransition = diffFindings([h1, h2, h3], [` ${h1}`, ` ${h2}`, `+${h3}`], "@@ -1,2 +1,3 @@")
  const alreadyUniform = diffFindings(
    [h1, h2, h3, "try { d() } catch (e) { console.trace(e) }"],
    [` ${h1}`, ` ${h2}`, ` ${h3}`, "+try { d() } catch (e) { console.trace(e) }"],
    "@@ -1,3 +1,4 @@",
  )
  const deletionTransition = diffFindings([h1, h2, h3], [` ${h1}`, ` ${h2}`, ` ${h3}`, `-${proper}`], "@@ -1,4 +1,3 @@")
  const zeroWork = mkdtempSync(join(tmpdir(), "slop-gate-p7uhd0-"))
  mkdirSync(join(zeroWork, "src"), { recursive: true })
  writeFileSync(join(zeroWork, "src", "a.js"), [h1, h2, h3].join("\n") + "\n")
  const zeroContextText = [
    "diff --git a/src/a.js b/src/a.js",
    "--- a/src/a.js",
    "+++ b/src/a.js",
    "@@ -1 +0,0 @@",
    `-${proper}`,
    "@@ -3,0 +3 @@",
    `+${h3}`,
    "",
  ].join("\n")
  const zeroContextTransition = checkIntegrityDiff(zeroContextText, zeroWork).filter((f) => f.rule === "integrity/uniformly-hollow-handlers")
  check(
    "p7-uniform-hollow-diff: false→true transition ловится и при добавлении третьего handler, и при удалении lone proper; уже-равномерный файл не шумит",
    appendTransition.length === 1 &&
      appendTransition[0].lineNo === 3 &&
      deletionTransition.length === 1 &&
      zeroContextTransition.length === 1 &&
      zeroContextTransition[0].lineNo === 3 &&
      alreadyUniform.length === 0,
    JSON.stringify({ appendTransition, alreadyUniform, deletionTransition, zeroContextTransition }),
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
