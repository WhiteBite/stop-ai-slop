import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkIntegrityFile } from "../../src/integrity/checks.mjs"

const POSITIVES = {
  basic: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "  return nil", "}"],
  oneLineWhitespace: ["package p", "func f() (int, error) {", "  x, err := run()", "  if err != nil { log.Print( err ) }", "  _ = x", "  return 0, nil", "}"],
  shortInitMultilineCall: ["package p", "func f() error {", "  if err := run(); err != nil {", "    log.Println(", "      err,", "    )", "  }", "  return nil", "}"],
  method: ["package p", "func (s *S) f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "  return nil", "}"],
  compactWhitespace: ["package p", "func f() error{err:=run();if err!=nil{log.Println(err)};return nil}"],
  returnNilInside: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "    return nil", "  }", "  return nil", "}"],
  contextualPrintf: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    log.Printf(\"operation failed: %v\", err)", "  }", "  return nil", "}"],
  provenanceGap: ["package p", "func f() error {", "  err := run()", "  x := compute()", "  _ = x", "  if err != nil {", "    log.Println(err)", "  }", "  return nil", "}"],
  aliasImport: ["package p", "import lg \"log\"", "func f() error {", "  err := run()", "  if err != nil {", "    lg.Println(err)", "  }", "  return nil", "}"],
  logrusAsLog: ["package p", "import log \"github.com/sirupsen/logrus\"", "func f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "  return nil", "}"],
  errgroupClosure: ["package p", "func f() error {", "  g.Go(func() error {", "    err := run()", "    if err != nil {", "      log.Println(err)", "    }", "    return nil", "  })", "  return nil", "}"],
  slogError: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    slog.Error(\"operation failed\", \"err\", err)", "  }", "  return nil", "}"],
  nestedNilExit: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "  if done {", "    return nil", "  }", "  return err", "}"],
  nestedOverwrite: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "  if retry {", "    err = other()", "  }", "  return err", "}"],
  primaryClose: ["package p", "func f() error {", "  err := x.Close()", "  if err != nil {", "    log.Println(err)", "  }", "  return nil", "}"],
  errMethodExtraction: ["package p", "func f() (string, error) {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "  return err.Error(), nil", "}"],
  unaliasedLogrus: ["package p", "import \"github.com/sirupsen/logrus\"", "func f() error {", "  err := run()", "  if err != nil {", "    logrus.Println(err)", "  }", "  return nil", "}"],
  multiNamedReturnNil: ["package p", "func f() (err, x error) {", "  err = run()", "  if err != nil {", "    log.Println(err)", "  }", "  return nil, nil", "}"],
  batchContinue: ["package p", "func f() error {", "  for _, id := range ids {", "    x, err := get(id)", "    if err != nil {", "      slog.Error(\"skip\", \"err\", err)", "      continue", "    }", "    use(x)", "  }", "  return nil", "}"],
  commentX: ["package p", "func f() error {", "  err := flush()", "  if err != nil {", "    // x", "    log.Println(err)", "  }", "  return nil", "}"],
  commentNote: ["package p", "func f() error {", "  err := flush()", "  if err != nil {", "    // note", "    log.Println(err)", "  }", "  return nil", "}"],
  commentBareBestEffort: ["package p", "func f() error {", "  err := flush()", "  if err != nil {", "    // best-effort", "    log.Println(err)", "  }", "  return nil", "}"],
  commentIntentional: ["package p", "func f() error {", "  err := flush()", "  if err != nil {", "    // intentional", "    log.Println(err)", "  }", "  return nil", "}"],
  commentDeliberately: ["package p", "func f() error {", "  err := flush()", "  if err != nil {", "    // deliberately", "    log.Println(err)", "  }", "  return nil", "}"],
  commentPlaceholderOnly: ["package p", "func f() error {", "  err := flush()", "  if err != nil {", "    // best effort intentional design", "    log.Println(err)", "  }", "  return nil", "}"],
  scopedShortInitBareReturn: ["package p", "func f() (err error) {", "  if err := run(); err != nil {", "    log.Println(err)", "  }", "  return", "}"],
  scopedShortInitReturnErr: ["package p", "func f() error {", "  err := error(nil)", "  if err := run(); err != nil {", "    log.Println(err)", "  }", "  return err", "}"],
  fakeRetryShadow: ["package p", "func f() error {", "  var err error", "  for {", "    err := connect()", "    if err != nil {", "      log.Println(err)", "      continue", "    }", "    break", "  }", "  return err", "}"],
}

const NEGATIVES = {
  returnsInside: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "    return err", "  }", "  return nil", "}"],
  returnsAfter: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "  return err", "}"],
  teeNonAdjacent: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "  cleanup()", "  releaseResources()", "  return err", "}"],
  teeNamedResult: ["package p", "func f() (err error) {", "  err = run()", "  if err != nil {", "    log.Println(err)", "  }", "  cleanup()", "  return", "}"],
  teeWrapAfter: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "  cleanup()", "  return fmt.Errorf(\"run: %w\", err)", "}"],
  lineStartIife: ["package p", "func f() error {", "  func() {", "    err := serve()", "    if err != nil {", "      log.Println(err)", "    }", "  }()", "  return nil", "}"],
  noErrorContract: ["package p", "func f() {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "}"],
  deferCleanup: ["package p", "func f() error {", "  defer func() {", "    err := close()", "    if err != nil {", "      log.Println(err)", "    }", "  }()", "  return nil", "}"],
  goroutineClosure: ["package p", "func f() error {", "  go func() {", "    err := serve()", "    if err != nil {", "      log.Println(err)", "    }", "  }()", "  return nil", "}"],
  wrapThroughAssign: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "  err = fmt.Errorf(\"run: %w\", err)", "  return err", "}"],
  nestedPropOnly: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "  if fatal {", "    return err", "  }", "  return err", "}"],
  multiNamedBareReturn: ["package p", "func f() (err, x error) {", "  err = run()", "  if err != nil {", "    log.Println(err)", "  }", "  cleanup()", "  return", "}"],
  nonStdlibLog: ["package p", "import log \"example.com/mylog\"", "func f() error {", "  err := run()", "  if err != nil {", "    log.Println(err)", "  }", "  return nil", "}"],
  retryLoop: ["package p", "func f() error {", "  err := error(nil)", "  for {", "    err = connect()", "    if err != nil {", "      log.Println(err)", "      continue", "    }", "    break", "  }", "  return err", "}"],
  justificationComment: ["package p", "func f() error {", "  err := flush()", "  if err != nil {", "    log.Println(err) // flush is best effort because the transaction is already committed", "  }", "  return nil", "}"],
  fatalLog: ["package p", "func f() error {", "  err := run()", "  if err != nil {", "    log.Fatal(err)", "  }", "  return nil", "}"],
  indirectProvenance: ["package p", "func f(err error) error {", "  if err != nil {", "    log.Println(err)", "  }", "  return nil", "}"],
  terseNonCritical: ["package p", "func f() error {", "  err := flush()", "  if err != nil {", "    // non-critical", "    log.Println(err)", "  }", "  return nil", "}"],
  bestEffortCacheWrite: ["package p", "func f() error {", "  err := flush()", "  if err != nil {", "    // best-effort cache write", "    log.Println(err)", "  }", "  return nil", "}"],
  shortInitReturnsInside: ["package p", "func f() error {", "  if err := run(); err != nil {", "    log.Println(err)", "    return err", "  }", "  return nil", "}"],
  retryLoopInnerPropagate: ["package p", "func f() error {", "  for {", "    err := connect()", "    if err != nil {", "      log.Println(err)", "      continue", "    }", "    return err", "  }", "}"],
}

export default async function ({ check, runCli }) {
  const findingsFor = (lines) => checkIntegrityFile("src/a.go", lines).filter((f) => f.rule === "integrity/go-log-and-continue")
  const positiveMisses = Object.entries(POSITIVES).filter(([, lines]) => findingsFor(lines).length !== 1).map(([name]) => name)
  check(
    "p7-go-log-continue: multiline/one-line/short-init/method/compact-whitespace формы в error-контракте ловятся",
    positiveMisses.length === 0,
    `missed: ${positiveMisses.join(", ") || "none"}`,
  )
  const negativeNoise = Object.entries(NEGATIVES).filter(([, lines]) => findingsFor(lines).length !== 0).map(([name]) => name)
  check(
    "p7-go-log-continue: propagation/no-contract/closure/cleanup/justification/context/fatal/indirect не флагаются",
    negativeNoise.length === 0,
    `false positives: ${negativeNoise.join(", ") || "none"}`,
  )

  const work = mkdtempSync(join(tmpdir(), "slop-gate-p7-"))
  const dir = join(work, "cli")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "a.go"), POSITIVES.basic.join("\n") + "\n")
  const scan = runCli(["integrity", ".", "--format=agent"], dir)
  check(
    "p7-go-log-continue-cli: experimental finding репортится advisory и не валит гейт",
    scan.status === 0 && scan.out.includes("integrity/go-log-and-continue") && scan.out.includes("ADVISORY"),
    `exit ${scan.status}: ${scan.out.slice(0, 300)}`,
  )
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "experimentalRules: false\n")
  const off = runCli(["integrity", ".", "--format=agent"], dir)
  check(
    "p7-go-log-continue-config: experimentalRules false гасит правило",
    off.status === 0 && !off.out.includes("integrity/go-log-and-continue"),
    `exit ${off.status}: ${off.out.slice(0, 300)}`,
  )
}
