import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkIntegrityFile } from "../../src/integrity/checks.mjs"

const POSITIVES = {
  basicUpper: ["const q = `SELECT * FROM users WHERE id = ${id}`"],
  lowercaseShape: ["const q = `select * from users where id = ${id}`"],
  multiline: ["const q = `SELECT *", "  FROM users", "  WHERE id = ${id}`"],
  insertValues: ["const q = `INSERT INTO logs (a) VALUES (${a})`"],
  deleteForm: ["const q = `DELETE FROM sessions WHERE token = ${token}`"],
  updateSet: ["db.query(`UPDATE users SET name = ${name}`)"],
  interpBeforeStructure: ["const q = `SELECT ${cols} FROM users`"],
  nestedParensInterp: ["const q = `SELECT * FROM t WHERE x = ${cond(", "  a,", ")}`"],
  nestedTemplateInside: ["const q = `SELECT * FROM t WHERE x = ${cond(`inner ${y}`)}`"],
  cteUpperStructure: ["const q = `WITH x AS (SELECT 1) UPDATE t SET a = ${a}`"],
  partiallyEscaped: ["const q = `SELECT * FROM ${escapeIdent(t)} WHERE id = ${id}`"],
  singleArgCall: ["db.query(`SELECT * FROM users WHERE id = ${id}`)"],
  methodTaggedValue: ["const rows = await db.all(`SELECT * FROM t WHERE x = ${x}`)"],
}

const NEGATIVES = {
  placeholderQmark: ["db.query(`SELECT * FROM users WHERE id = ? AND x = ${x}`)"],
  placeholderDouble: ["db.query(`SELECT * FROM users WHERE x = ?? AND y = ${y}`)"],
  placeholderPercentS: ["db.query(`SELECT * FROM users WHERE id = %s AND x = ${x}`)"],
  placeholderDollar: ["db.query(`SELECT * FROM users WHERE id = $1 AND x = ${x}`)"],
  placeholderNamed: ["db.query(`SELECT * FROM users WHERE id = :id AND x = ${x}`)"],
  taggedSql: ["sql`SELECT * FROM users WHERE id = ${id}`"],
  taggedMember: ["db.sql`SELECT * FROM users WHERE id = ${id}`"],
  allEscapeWrapped: ["const q = `SELECT * FROM ${this.escapePath(table,",
    ")} WHERE x = ${quote(x)}`"],
  sqlFragmentRef: ["const q = `SELECT ${select.sql} FROM t`"],
  trailingCommaParams: ["this.knex.raw(", "  `SELECT * FROM t WHERE schema IN (${bindings})`,", "  this.explodedSchema,", ")"],
  proseErrorMessage: ["throw new Error(`Failed to update system prompt for ${name}`)"],
  proseVerbStart: ["throw new Error(`Update skipped for ${name}`)"],
  proseUpperNoStructure: ["throw new Error(`UPDATE failed for ${table}, retry later`)"],
  noInterpolation: ["const q = `SELECT * FROM users`"],
  nonSqlTemplate: ["const msg = `hello ${name}, welcome back`"],
  inLineComment: ["// `SELECT * FROM t WHERE x = ${y}`", "const z = 1"],
  inQuotedString: ['const s = "`SELECT * FROM t WHERE x = ${y}`"'],
  suppressNextLine: ["// stop-ai-slop-ignore-next-line integrity/sql-interpolation -- table name validated against the migration allowlist",
    "const q = `SELECT * FROM users WHERE id = ${id}`"],
}

const relFor = () => "src/a.js"

export default async function ({ check, runCli }) {
  const findingsFor = (rel, lines) => checkIntegrityFile(rel, lines).filter((f) => f.rule === "integrity/sql-interpolation")
  const positiveMisses = Object.entries(POSITIVES).filter(([name, lines]) => findingsFor(relFor(), lines).length !== 1).map(([name]) => name)
  check(
    "p7-sql-interpolation: unparameterized DML-интерполяция ловится во всех формах",
    positiveMisses.length === 0,
    `missed: ${positiveMisses.join(", ") || "none"}`,
  )
  const negativeNoise = Object.entries(NEGATIVES).filter(([name, lines]) => findingsFor(relFor(), lines).length !== 0).map(([name]) => name)
  check(
    "p7-sql-interpolation: placeholders/tagged/escaped/fragment/trailing-comma/prose формы не флагаются",
    negativeNoise.length === 0,
    `false positives: ${negativeNoise.join(", ") || "none"}`,
  )
  const testFileHits = findingsFor("src/a.test.js", POSITIVES.basicUpper)
  check(
    "p7-sql-interpolation: тестовые файлы вне детекции",
    testFileHits.length === 0,
    `hits: ${testFileHits.length}`,
  )

  const work = mkdtempSync(join(tmpdir(), "slop-gate-p7sql-"))
  const dir = join(work, "cli")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "a.js"), POSITIVES.basicUpper.join("\n") + "\n")
  const scan = runCli(["integrity", ".", "--format=agent"], dir)
  check(
    "p7-sql-interpolation-cli: experimental finding репортится advisory и не валит гейт",
    scan.status === 0 && scan.out.includes("integrity/sql-interpolation") && scan.out.includes("ADVISORY"),
    `exit ${scan.status}: ${scan.out.slice(0, 300)}`,
  )
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "experimentalRules: false\n")
  const off = runCli(["integrity", ".", "--format=agent"], dir)
  check(
    "p7-sql-interpolation-config: experimentalRules false гасит правило",
    off.status === 0 && !off.out.includes("integrity/sql-interpolation"),
    `exit ${off.status}: ${off.out.slice(0, 300)}`,
  )
}
