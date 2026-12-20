import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkIntegrityFile } from "../../src/integrity/checks.mjs"

const POSITIVES = {
  jsBasic: ["function f() {", "  try {", "    x()", "  } catch (e) {", "    console.log(e)", "  }", "}"],
  jsOneLine: ["try { x() } catch (e) { console.log(e) }"],
  jsMultiLog: ["try { x() } catch (e) {", "  console.error(\"failed\")", "  console.error(e)", "}"],
  jsMultilineCall: ["try { x() } catch (e) {", "  console.error(", "    \"failed\",", "    e,", "  )", "}"],
  jsObjectArg: ["try { x() } catch (e) {", "  console.log({ err: e })", "}"],
  jsConsoleVariants: ["try { x() } catch (e) { console.warn(e) }"],
  jsNoBinding: ["try { x() } catch {", "  console.error(\"operation failed\")", "}"],
  promiseExpr: ["fetch(url).then(ok).catch(e => console.log(e))"],
  promiseBlock: ["p.catch(err => {", "  console.error(err)", "})"],
  promiseMultilineChain: ["fetch(url)", "  .then(ok)", "  .catch((err) => console.error(err))"],
  promiseChainCommentAboveStart: ["// best-effort cache write, stale data acceptable here", "fetch(url)", "  .then(ok)", "  .catch((err) => console.error(err))"],
  promisePointfreeLog: ["p.catch(console.log)"],
  promisePointfreeError: ["fetch(url).catch(console.error)"],
  promiseAsyncArrow: ["p.catch(async e => console.error(e))"],
  promiseAsyncArrowBlock: ["p.catch(async (e) => {", "  console.error(e)", "})"],
  promiseFunctionBlock: ["p.catch(function (e) { console.error(e) })"],
  promiseNamedFunctionBlock: ["p.catch(function named(e) {", "  console.error(e)", "})"],
  jsStderrWrite: ["try { x() } catch (e) {", "  process.stderr.write(String(e))", "}"],
  kotlinBarePrintln: ["try { x() } catch (e: Exception) {", "  println(\"boom\")", "}"],
  javaPrintStack: ["void f() {", "  try {", "    x()", "  } catch (IOException e) {", "    e.printStackTrace()", "  }", "}"],
  javaSlf4j: ["try { x() } catch (Exception e) {", "  log.error(\"failed\", e)", "}"],
  javaSysErr: ["try { x() } catch (Exception e) {", "  System.err.println(e)", "}"],
  kotlinLogger: ["try { x() } catch (e: Exception) {", "  logger.error(\"x\")", "}"],
  pyBasic: ["def f():", "    try:", "        x()", "    except Exception as e:", "        logging.error(e)"],
  pyPrint: ["try: x()", "except Exception:", "    print(\"boom\")"],
  pyOneLine: ["try: x()", "except Exception: print(\"x\")"],
  pyLoggerException: ["try: x()", "except Exception:", "    logger.exception(\"failed\")"],
  pyTraceback: ["try: x()", "except Exception:", "    traceback.print_exc()"],
  pySysStderrWrite: ["try: x()", "except Exception as e:", "    sys.stderr.write(str(e))"],
  pyMultilineCall: ["try: x()", "except Exception as e:", "    logging.error(", "        \"x\", e,", "    )"],
  pyBareExcept: ["try: x()", "except:", "    logging.error(\"x\")"],
  jsCommentX: ["try { x() } catch (e) {", "  // x", "  console.log(e)", "}"],
  jsCommentNote: ["try { x() } catch (e) {", "  // note", "  console.log(e)", "}"],
  jsCommentIntentional: ["try { x() } catch (e) {", "  // intentional", "  console.log(e)", "}"],
  jsCommentBestEffortBare: ["try { x() } catch (e) {", "  // best-effort", "  console.log(e)", "}"],
  pyCommentWeak: ["try: x()", "except Exception as e:", "    # deliberate", "    logging.error(e)"],
  pyChainedOneLogOnly: ["try: x()", "except ValueError:", "    logging.warning(\"bad value\")", "except TypeError:", "    raise"],
}

const NEGATIVES = {
  jsRethrow: ["try { x() } catch (e) {", "  console.log(e)", "  throw e", "}"],
  jsEnrichment: ["try { x() } catch (e) {", "  console.error(e)", "  throw new Error(\"wrap\", { cause: e })", "}"],
  jsFallbackReturn: ["function f() {", "  try { return x() } catch (e) {", "    console.warn(e)", "    return cache.get(k)", "  }", "}"],
  jsReturnNull: ["function f() {", "  try { return x() } catch (e) {", "    console.log(e)", "    return null", "  }", "}"],
  jsRetry: ["try { x() } catch (e) {", "  console.log(e)", "  retry()", "}"],
  jsConditionalLog: ["try { x() } catch (e) {", "  if (debug) console.log(e)", "}"],
  jsErrorTypeBranch: ["try { x() } catch (e) {", "  console.log(e)", "  if (e instanceof FatalError) throw e", "}"],
  jsJustifiedInline: ["try { x() } catch (e) {", "  console.log(e) // cache write is best effort because the value is refreshed on next read", "}"],
  jsJustifiedAbove: ["try { x() }", "catch (e) {", "  // best-effort cache write, stale data acceptable here", "  console.log(e)", "}"],
  jsTerseNonCritical: ["try { x() } catch (e) {", "  // non-critical", "  console.log(e)", "}"],
  promiseJustifiedInline: ["await rm(dir)", "  .catch(/* istanbul ignore next -- rm with force rarely fails */", "    er => log.warn(\"cleanup\", er))"],
  promiseJustifiedAbove: ["// cache write is best effort because the value is refreshed on next read", "p.catch(e => console.warn(e))"],
  promiseRethrow: ["p.catch(err => { console.error(err); throw err })"],
  promiseAsyncRethrow: ["p.catch(async err => { console.error(err); throw err })"],
  promiseFunctionRethrow: ["p.catch(function (err) { console.error(err); throw err })"],
  promiseFnRef: ["p.catch(handleErr)"],
  promiseBoundRef: ["p.catch(console.log.bind(console))"],
  promiseRecovery: ["p.catch(err => { console.error(err); return fallback() })"],
  emptyCatchOwnedBySibling: ["try { x() } catch (e) {}"],
  javaRethrow: ["try { x() } catch (Exception e) {", "  log.error(\"x\", e)", "  throw new RuntimeException(e)", "}"],
  pyRaise: ["def f():", "    try:", "        x()", "    except Exception as e:", "        logging.error(e)", "        raise"],
  pyRaiseFrom: ["try: x()", "except Exception as e:", "    logging.error(e)", "    raise ConfigError(\"bad\") from e"],
  pyFallbackAssign: ["try:", "    v = int(s)", "except ValueError:", "    logging.warning(\"bad input\")", "    v = 0"],
  pyReturnConstant: ["def f():", "    try:", "        return x()", "    except Exception as e:", "        logging.error(e)", "        return None"],
  pyJustified: ["try: x()", "except Exception as e:", "    # cache write is best effort since stale values are acceptable here", "    logging.error(e)"],
  pyTerseNonCritical: ["try: x()", "except Exception as e:", "    # non-critical", "    logging.error(e)"],
  pyNestedTry: ["try: x()", "except Exception as e:", "    logging.error(e)", "    try:", "        cleanup()", "    except Exception:", "        raise"],
  pyExceptPassSibling: ["try: x()", "except Exception:", "    pass"],
  pyStrConcatLog: ["try: x()", "except Exception as e:", "    msg = \"failed: \" + str(e)", "    logging.error(msg)"],
}

const FILES = {
  js: "src/a.js",
  promise: "src/a.js",
  empty: "src/a.js",
  java: "src/A.java",
  kotlin: "src/A.kt",
  py: "src/a.py",
}

const relFor = (name) => {
  if (name.startsWith("java")) return FILES.java
  if (name.startsWith("kotlin")) return FILES.kotlin
  if (name.startsWith("py")) return FILES.py
  return FILES.js
}

export default async function ({ check, runCli }) {
  const findingsFor = (rel, lines) => checkIntegrityFile(rel, lines).filter((f) => f.rule === "integrity/catch-only-log")
  const positiveMisses = Object.entries(POSITIVES).filter(([name, lines]) => findingsFor(relFor(name), lines).length !== 1).map(([name]) => name)
  check(
    "p7-catch-only-log: js/ts/java/kt/python формы log-only обработчиков ловятся, weak justification не освобождает",
    positiveMisses.length === 0,
    `missed: ${positiveMisses.join(", ") || "none"}`,
  )
  const negativeNoise = Object.entries(NEGATIVES).filter(([name, lines]) => findingsFor(relFor(name), lines).length !== 0).map(([name]) => name)
  check(
    "p7-catch-only-log: rethrow/enrichment/fallback/retry/justified/sibling-owned формы не флагаются",
    negativeNoise.length === 0,
    `false positives: ${negativeNoise.join(", ") || "none"}`,
  )

  const work = mkdtempSync(join(tmpdir(), "slop-gate-p7cl-"))
  const dir = join(work, "cli")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "a.js"), POSITIVES.jsBasic.join("\n") + "\n")
  const scan = runCli(["integrity", ".", "--format=agent"], dir)
  check(
    "p7-catch-only-log-cli: experimental finding репортится advisory и не валит гейт",
    scan.status === 0 && scan.out.includes("integrity/catch-only-log") && scan.out.includes("ADVISORY"),
    `exit ${scan.status}: ${scan.out.slice(0, 300)}`,
  )
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "experimentalRules: false\n")
  const off = runCli(["integrity", ".", "--format=agent"], dir)
  check(
    "p7-catch-only-log-config: experimentalRules false гасит правило",
    off.status === 0 && !off.out.includes("integrity/catch-only-log"),
    `exit ${off.status}: ${off.out.slice(0, 300)}`,
  )
}
