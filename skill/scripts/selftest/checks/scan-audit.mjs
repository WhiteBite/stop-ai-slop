import { mkdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { appendAudit } from "../../scan.mjs"
import { appendScanAudit, hitCountsFromEntries, scanAuditEnabled, scanHitRecord, scanRuleUniverse } from "../../src/gate/audit.mjs"

export default async function ({ check, dir }) {
  const root = join(dir, "scan-audit-hits")
  mkdirSync(root, { recursive: true })
  try {
    const findings = [
      { rel: "secret/path.ts", rule: "multi-line-comment", lineNo: 3, lines: ["private content here"] },
      { rel: "secret/path.ts", rule: "multi-line-comment", lineNo: 9, lines: ["more private content"] },
      { rel: "b.ts", rule: "vend/generic-todo", lineNo: 1, lines: ["todo text"] },
    ]
    const record = scanHitRecord("scan", 2, findings)
    check(
      "scan-audit: hit-record — только счётчики, без путей/контента/строк",
      JSON.stringify(record) === JSON.stringify({ event: "scan", mode: "scan", files: 2, findings: 3, hits: { "multi-line-comment": 2, "vend/generic-todo": 1 } }) &&
        !JSON.stringify(record).includes("secret") &&
        !JSON.stringify(record).includes("private content"),
      JSON.stringify(record),
    )

    const logPath = join(root, "hits.jsonl")
    appendScanAudit("scan", 2, findings, logPath)
    appendScanAudit("diff", 1, [findings[2]], logPath)
    appendAudit({ verdict: "blocked", tool: "write", filePath: "x.ts", rules: ["multi-line-comment"] }, logPath)
    appendAudit({ verdict: "passed", tool: "edit", filePath: "y.ts" }, logPath)
    const entries = readFileSync(logPath, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l))
    const agg = hitCountsFromEntries(entries, ["multi-line-comment", "vend/generic-todo", "vend/step-numbered"])
    const mlc = agg.perRule.get("multi-line-comment")
    const todo = agg.perRule.get("vend/generic-todo")
    check(
      "scan-audit: агрегация per-rule — scan hits, scans, gate hits",
      agg.scans === 2 && agg.files === 3 && mlc?.scanHits === 2 && mlc?.scans === 1 && mlc?.gateHits === 1 && todo?.scanHits === 2 && todo?.scans === 2 && todo?.gateHits === 0,
      JSON.stringify({ scans: agg.scans, files: agg.files, mlc, todo }),
    )
    check(
      "scan-audit: neverObserved — правило universe без срабатываний детектится, стрелявшее — нет",
      agg.neverObserved.includes("vend/step-numbered") && !agg.neverObserved.includes("multi-line-comment"),
      agg.neverObserved.join(","),
    )
    check(
      "scan-audit: lastTs — максимальный ts записей с правилом",
      typeof mlc?.lastTs === "string" && mlc.lastTs.length >= 10,
      String(mlc?.lastTs),
    )

    const empty = hitCountsFromEntries([])
    check("scan-audit: пустой лог агрегируется без ошибок", empty.scans === 0 && empty.perRule.size === 0, JSON.stringify({ scans: empty.scans }))

    const malformed = hitCountsFromEntries([{ ts: "2026-01-01T00:00:00.000Z", event: "scan", hits: { good: 2, bad: "x", neg: -1 } }], ["good"])
    check(
      "scan-audit: нечисловые и неположительные счётчики в hits отбрасываются",
      malformed.perRule.get("good")?.scanHits === 2 && !malformed.perRule.has("bad") && !malformed.perRule.has("neg"),
      JSON.stringify([...malformed.perRule.keys()]),
    )

    check(
      "scan-audit: scanAuditEnabled выключен без env, universe непуст",
      scanAuditEnabled() === false && scanRuleUniverse().length > 0 && scanRuleUniverse().includes("multi-line-comment"),
      `enabled=${scanAuditEnabled()} universe=${scanRuleUniverse().length}`,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
