import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadImportFindings, parseImportReport } from "../../src/ops/import.mjs"

const fixture = (selfRoot, name) => readFileSync(join(selfRoot, "tests", "import", name), "utf8")

export default async function ({ check, runCli, selfRoot }) {
  const sarif = parseImportReport(fixture(selfRoot, "trivy.sarif"), "trivy.sarif")
  check(
    "import-sarif: SARIF 2.1.0 → ext/trivy/*, pass-результаты пропускаются",
    sarif.tool === "sarif" &&
      sarif.findings.length === 2 &&
      sarif.findings[0].rule === "ext/trivy/CVE-2024-0001" &&
      sarif.findings[0].severity === "error" &&
      sarif.findings[0].rel === "package-lock.json" &&
      sarif.findings[0].lineNo === 12 &&
      sarif.findings[1].rule === "ext/trivy/AVD-DS-0002" &&
      sarif.findings[1].severity === "warning",
    JSON.stringify(sarif),
  )

  const gitleaks = parseImportReport(fixture(selfRoot, "gitleaks.json"), "gitleaks.json")
  check(
    "import-gitleaks: массив находок → error, секрет не попадает в reason",
    gitleaks.tool === "gitleaks" &&
      gitleaks.findings.length === 2 &&
      gitleaks.findings.every((f) => f.severity === "error" && f.rule.startsWith("ext/gitleaks/")) &&
      gitleaks.findings[0].rel === "src/config.ts" &&
      gitleaks.findings[0].lineNo === 7 &&
      !JSON.stringify(gitleaks).includes("AKIAIOSFODNN7EXAMPLE") &&
      !JSON.stringify(gitleaks).includes("sk-live"),
    JSON.stringify(gitleaks),
  )

  const checkov = parseImportReport(fixture(selfRoot, "checkov.json"), "checkov.json")
  check(
    "import-checkov: failed/unknown checks, leading slash срезается, severity по check_result",
    checkov.tool === "checkov" &&
      checkov.findings.length === 2 &&
      checkov.findings[0].rel === "Dockerfile" &&
      checkov.findings[0].lineNo === 3 &&
      checkov.findings[0].severity === "error" &&
      checkov.findings[0].rule === "ext/checkov/CKV_DOCKER_2" &&
      checkov.findings[1].rel === "k8s/pod.yaml" &&
      checkov.findings[1].severity === "warning",
    JSON.stringify(checkov),
  )

  const trivy = parseImportReport(fixture(selfRoot, "trivy.json"), "trivy.json")
  check(
    "import-trivy: vulnerabilities+misconfigurations, severity CRITICAL/HIGH→error, LOW→advisory, image-target пропускается",
    trivy.tool === "trivy" &&
      trivy.findings.length === 3 &&
      trivy.findings.some((f) => f.rule === "ext/trivy/CVE-2024-1111" && f.severity === "error" && f.rel === "package-lock.json") &&
      trivy.findings.some((f) => f.rule === "ext/trivy/CVE-2024-2222" && f.severity === "advisory") &&
      trivy.findings.some((f) => f.rule === "ext/trivy/AVD-DS-0002" && f.severity === "error" && f.lineNo === 14 && f.rel === "deployment.yaml") &&
      !trivy.findings.some((f) => f.rule === "ext/trivy/CVE-2024-9999"),
    JSON.stringify(trivy),
  )

  const zizmor = parseImportReport(fixture(selfRoot, "zizmor.json"), "zizmor.json")
  check(
    "import-zizmor: findings → warning, файл/строка из locations, находка без файла пропускается",
    zizmor.tool === "zizmor" &&
      zizmor.findings.length === 1 &&
      zizmor.findings[0].rule === "ext/zizmor/artipacked" &&
      zizmor.findings[0].severity === "warning" &&
      zizmor.findings[0].rel === ".github/workflows/ci.yml" &&
      zizmor.findings[0].lineNo === 20,
    JSON.stringify(zizmor),
  )

  const generic = parseImportReport(fixture(selfRoot, "generic.json"), "generic.json")
  check(
    "import-generic: eslint-образный {results:[...]} → ext/json/*, числовой severity → warning",
    generic.tool === "json" &&
      generic.findings.length === 2 &&
      generic.findings[0].rule === "ext/json/no-unused-vars" &&
      generic.findings[0].severity === "error" &&
      generic.findings[1].rule === "ext/json/eqeqeq" &&
      generic.findings[1].severity === "warning",
    JSON.stringify(generic),
  )

  let badThrew = false
  try {
    parseImportReport(fixture(selfRoot, "bad.json"), "bad.json")
  } catch {
    badThrew = true
  }
  check("import-bad-json: невалидный JSON → ошибка", badThrew, "no throw")

  let unknownThrew = false
  try {
    parseImportReport(fixture(selfRoot, "unknown.json"), "unknown.json")
  } catch {
    unknownThrew = true
  }
  check("import-unknown: нераспознанный формат → ошибка", unknownThrew, "no throw")

  const scanDir = mkdtempSync(join(tmpdir(), "slop-gate-import-"))
  try {
    writeFileSync(join(scanDir, "clean.ts"), "export const x = 1\n")
    const gitleaksPath = join(selfRoot, "tests", "import", "gitleaks.json")
    const run = runCli(["scan", ".", "--import", gitleaksPath], scanDir)
    check(
      "import-cli-scan: --import gitleaks → exit 1, находка ext/gitleaks/* в выводе",
      run.status === 1 && run.out.includes("ext/gitleaks/aws-access-token") && run.out.includes("src/config.ts:7"),
      `exit ${run.status}: ${run.out.slice(0, 300)}`,
    )

    const jsonRun = runCli(["scan", ".", "--import", gitleaksPath, "--format", "json"], scanDir)
    let jsonOk = false
    try {
      const parsed = JSON.parse(jsonRun.out)
      jsonOk =
        jsonRun.status === 1 &&
        Array.isArray(parsed.diagnostics) &&
        parsed.diagnostics.some((d) => d.ruleId === "ext/gitleaks/aws-access-token" && d.severity === "ERROR")
    } catch {
      jsonOk = false
    }
    check("import-cli-json: --format json несёт ext/-находки в rdjson", jsonOk, `exit ${jsonRun.status}: ${jsonRun.out.slice(0, 300)}`)

    const sarifRun = runCli(["scan", ".", "--import", join(selfRoot, "tests", "import", "trivy.sarif")], scanDir)
    check(
      "import-cli-sarif: --import *.sarif → exit 1, ext/trivy/* в text-выводе",
      sarifRun.status === 1 && sarifRun.out.includes("ext/trivy/CVE-2024-0001"),
      `exit ${sarifRun.status}: ${sarifRun.out.slice(0, 300)}`,
    )

    const missing = runCli(["scan", ".", "--import", join(scanDir, "nope.json")], scanDir)
    check("import-cli-missing: несуществующий файл → exit 2", missing.status === 2, `exit ${missing.status}: ${missing.out.slice(0, 200)}`)

    const bad = runCli(["scan", ".", "--import", join(selfRoot, "tests", "import", "bad.json")], scanDir)
    check("import-cli-bad: битый JSON → exit 2", bad.status === 2, `exit ${bad.status}: ${bad.out.slice(0, 200)}`)

    const unknown = runCli(["scan", ".", "--import", join(selfRoot, "tests", "import", "unknown.json")], scanDir)
    check("import-cli-unknown: нераспознанный отчёт → exit 2", unknown.status === 2, `exit ${unknown.status}: ${unknown.out.slice(0, 200)}`)

    mkdirSync(join(scanDir, "reports"))
    writeFileSync(join(scanDir, "reports", "checkov.json"), fixture(selfRoot, "checkov.json"))
    writeFileSync(join(scanDir, ".stop-ai-slop.yaml"), "importReports:\n  - reports/checkov.json\n")
    const cfgRun = runCli(["scan", "."], scanDir)
    check(
      "import-config: importReports: в .stop-ai-slop.yaml сливает отчёт без флага",
      cfgRun.status === 1 && cfgRun.out.includes("ext/checkov/CKV_DOCKER_2"),
      `exit ${cfgRun.status}: ${cfgRun.out.slice(0, 300)}`,
    )

    const multi = runCli(
      ["scan", ".", "--import", gitleaksPath, "--import", join(selfRoot, "tests", "import", "zizmor.json")],
      scanDir,
    )
    check(
      "import-cli-multi: повторяемый --import сливает оба отчёта",
      multi.status === 1 && multi.out.includes("ext/gitleaks/generic-api-key") && multi.out.includes("ext/zizmor/artipacked"),
      `exit ${multi.status}: ${multi.out.slice(0, 300)}`,
    )
  } finally {
    rmSync(scanDir, { recursive: true, force: true })
  }
}
