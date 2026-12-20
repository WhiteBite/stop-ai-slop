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
  inversionUnescape: ["const q = `SELECT * FROM users WHERE id = ${unescape(id)}`"],
  inversionDesanitize: ["const q = `SELECT * FROM users WHERE x = ${desanitize(x)}`"],
  inversionUnquote: ["const q = `SELECT * FROM users WHERE x = ${unquote(x)}`"],
  bareIdentifierVar: ["const q = `SELECT * FROM users WHERE id = ${identifier}`"],
  encodeUriNotEscape: ["const q = `SELECT * FROM users WHERE x = ${encodeURIComponent(x)}`"],
  likePercentSearch: ["const q = `SELECT * FROM t WHERE name LIKE '%search%' AND x = ${x}`"],
  percentSNotJsPlaceholder: ["const q = `SELECT * FROM t WHERE id = %s AND x = ${x}`"],
  timeLiteralNotPlaceholder: ["const q = `SELECT * FROM t WHERE start > '12:30' AND x = ${x}`"],
  postgresCastNotPlaceholder: ["const q = `SELECT * FROM t WHERE y::text = 'a' AND x = ${x}`"],
  sqlCommentQuestionNotPlaceholder: ["const q = `SELECT * FROM t /* why? */ WHERE x = ${x}`"],
  identityTagInterpolates: ["const q = identity`SELECT * FROM users WHERE id = ${id}`"],
  dedentTagInterpolates: ["const q = dedent`SELECT * FROM users WHERE id = ${id}`"],
  taggedRawInside: ["const r = prisma.$queryRaw`SELECT * FROM users WHERE email = ${Prisma.raw(email)}`"],
  taggedNestedSqlRaw: ["const r = sql`SELECT * FROM t WHERE x = ${sql.raw(x)}`"],
  taggedUnsafeInside: ["const r = sql`SELECT * FROM t WHERE x = ${conn.unsafe(x)}`"],
  arrowBodyTemplate: ["const f = () => `SELECT * FROM users WHERE id = ${id}`"],
  directusTrailingCommaOneArg: ["const results = await this.knex.raw(",
    "  `SELECT COUNT(*) AS ct FROM pragma_table_xinfo('${table}') WHERE name = '${column}'`,",
    ")"],
  returnKeywordNotTag: ["function f(id) {", "  return `SELECT * FROM users WHERE id = ${id}`", "}"],
  throwKeywordNotTag: ["function f(id) {", "  throw `SELECT * FROM users WHERE id = ${id}`", "}"],
  typeofKeywordNotTag: ["const q = typeof `SELECT * FROM t WHERE x = ${x}`"],
  caseKeywordNotTag: ["switch (x) {", "  case `SELECT * FROM t WHERE x = ${x}`:", "    break", "}"],
  awaitKeywordNotTag: ["async function f(x) {", "  const r = await `SELECT * FROM t WHERE x = ${x}`", "}"],
  commentEscapeNotWrapped: ["const q = `SELECT * FROM users WHERE id = ${id /* escape(x) */}`"],
  plusEscapeNotWrapped: ["const q = `SELECT * FROM users WHERE id = ${id + escape(dummy)}`"],
  ternaryEscapeNotWrapped: ["const q = `SELECT * FROM t WHERE x = ${cond ? escape(a) : b}`"],
  commaSeqEscapeNotWrapped: ["const q = `SELECT * FROM t WHERE x = ${(a, escape(b))}`"],
  escapeTrailingCallChain: ["const q = `SELECT * FROM t WHERE x = ${escape(x).trim()}`"],
  rawCommentInterleaved: ["const r = sql`SELECT * FROM t WHERE x = ${sql.raw/*c*/(x)}`"],
  rawNewlineBeforeDot: ["const r = sql`SELECT * FROM t WHERE x = ${sql", "  .raw(x)}`"],
  trailingCommaCommentBeforeCloser: ["this.knex.raw(", "  `SELECT * FROM t WHERE x = ${x}`, // trailing", ")"],
  trailingCommaBlockCommentCloser: ["this.knex.raw(", "  `SELECT * FROM t WHERE x = ${x}`, /* args */", ")"],
  dashDashInsideSqlString: ["const q = `SELECT * FROM t WHERE note = 'a--b' AND x = ${x}`"],
  nestedBlockCommentQmark: ["const q = `SELECT * FROM t /* x /* y */ ? z */ WHERE x = ${x}`"],
  namedPlaceholderInsideString: ["const q = `SELECT * FROM t WHERE note = 'error :name' AND x = ${x}`"],
  dollarPlaceholderInsideString: ["const q = `SELECT * FROM t WHERE note = '$1 coupon' AND x = ${x}`"],
  stringRawTagNeverBinds: ["const q = String.raw`SELECT * FROM users WHERE id = ${id}`"],
  sqlRawTagNeverBinds: ["const q = sql.raw`SELECT * FROM users WHERE id = ${id}`"],
  oneLineTagNeverBinds: ["const q = oneLine`SELECT * FROM users WHERE id = ${id}`"],
  stripMarginTagNeverBinds: ["const q = stripMargin`SELECT * FROM users WHERE id = ${id}`"],
}

const NEGATIVES = {
  placeholderQmark: ["db.query(`SELECT * FROM users WHERE id = ? AND x = ${x}`)"],
  placeholderDouble: ["db.query(`SELECT * FROM users WHERE x = ?? AND y = ${y}`)"],
  placeholderDollar: ["db.query(`SELECT * FROM users WHERE id = $1 AND x = ${x}`)"],
  placeholderNamed: ["db.query(`SELECT * FROM users WHERE id = :id AND x = ${x}`)"],
  placeholderMssqlAt: ["db.query(`SELECT * FROM users WHERE id = @0 AND x = ${x}`)"],
  placeholderMssqlNamed: ["db.query(`SELECT * FROM users WHERE id = @id AND x = ${x}`)"],
  taggedSql: ["sql`SELECT * FROM users WHERE id = ${id}`"],
  taggedMember: ["db.sql`SELECT * FROM users WHERE id = ${id}`"],
  taggedTypeArgs: ["const r = prisma.$queryRaw<User[]>`SELECT * FROM users WHERE id = ${id}`"],
  taggedPrismaBound: ["const r = prisma.$queryRaw`SELECT * FROM users WHERE id = ${id}`"],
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
  optChainEscapeWrapped: ["const q = `SELECT * FROM t WHERE x = ${db.escape?.(x)}`"],
  computedMemberEscapeWrapped: ["const q = `SELECT * FROM t WHERE x = ${db[\"escape\"](x)}`"],
  commentInterleavedEscapeCallee: ["const q = `SELECT * FROM t WHERE x = ${db./*c*/escape(x)}`"],
  escapeCommentTailWrapped: ["const q = `SELECT * FROM t WHERE x = ${escape(x) /* driver-level escape */}`"],
  returnTaggedSqlStaysSafe: ["function f(id) {", "  return sql`SELECT * FROM users WHERE id = ${id}`", "}"],
  placeholderAfterStringLiteral: ["db.query(`SELECT * FROM t WHERE n = 'a' AND id = ? AND x = ${x}`)"],
  namedPlaceholderReal: ["db.query(`SELECT * FROM t WHERE note = 'x' AND id = :id AND x = ${x}`)"],
  sqlFragmentWrappedMemberChain: ["const q = `SELECT ${this.fragments.select.sql} FROM t`"],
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
  const diffLines = POSITIVES.multiline
  const diffHits = checkIntegrityFile(relFor(), diffLines, { onlyLines: new Set([3]) }).filter((f) => f.rule === "integrity/sql-interpolation")
  check(
    "p7-sql-interpolation: diff-режим re-anchors на первую добавленную строку внутри template span",
    diffHits.length === 1 && diffHits[0].lineNo === 3,
    `hits: ${diffHits.length} lineNo: ${diffHits[0]?.lineNo}`,
  )

  const suppressedSpan = [
    "// stop-ai-slop-ignore-next-line integrity/sql-interpolation -- table name validated against the migration allowlist",
    "const q = `SELECT *",
    "  FROM users",
    "  WHERE id = ${id}`",
  ]
  const suppressedDiffHits = checkIntegrityFile(relFor(), suppressedSpan, { onlyLines: new Set([3]) }).filter((f) => f.rule === "integrity/sql-interpolation")
  check(
    "p7-sql-interpolation: suppression на opener-line действует при diff re-anchor на interior line",
    suppressedDiffHits.length === 0,
    `hits: ${suppressedDiffHits.length}`,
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
