import { collectLineFindings, justificationPresent } from "./friction.mjs"

export const RULE_ID = "infra/destructive-ddl"

// migration path conventions across ecosystems; filename-gating is the precision mechanism, same as the compose rule
const MIGRATION_PATH_RE = /(?:^|\/)(?:db\/migrate|database\/migrations|alembic\/versions|priv\/repo\/migrations|migrations?)\//i
const MIGRATION_EXT_RE = /\.(?:rb|py|php|js|ts|sql|exs)$/i
const EXCLUDED_PATH_RE = /(?:^|\/)(?:node_modules|vendor|tests?|spec|fixtures?|examples?|__tests__)(?:\/|$)|(?:\.test|\.spec|_test|_spec)\.[^./]+$/i
const ROLLBACK_FILE_RE = /(?:^|\/)[^/]*\.down\.sql$/i

export const isMigrationPath = (rel) => {
  const norm = String(rel).replaceAll("\\", "/")
  return MIGRATION_PATH_RE.test(norm) && MIGRATION_EXT_RE.test(norm) && !EXCLUDED_PATH_RE.test(norm)
}

// raw SQL destructive ops; ALTER TABLE...DROP is same-line lexical, multi-line statements are an accepted recall miss
const RAW_SQL_RE = /\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bALTER\s+TABLE\b[^;]*\bDROP\b/i
// ORM-level destructive ops across rails/django/alembic/knex/typeorm/sequelize/laravel migration DSLs
const ORM_RES = [
  /\b(?:drop_table|drop_column|drop_join_table|remove_column|remove_columns)\b/,
  /\b(?:dropTableIfExists|dropColumnIfExists|dropTables|dropColumns|dropTable|dropColumn|dropIfExists)\b/,
  /\b(?:DeleteModel|RemoveField)\b/,
  /\bop\.drop(?:_[A-Za-z0-9]+)*\b/,
  /\bSchema::drop(?:IfExists)?\b/i,
]
const PHP_CASELESS_ORM_RE = /\b(?:dropIfExists|dropColumn)\b/i
const RAILS_CHANGE_TABLE_RE = /^\s*change_table\b.*\bdo\b/
const RAILS_T_REMOVE_RE = /\bt\.remove\b/
const RAILS_REVERSIBLE_RE = /^\s*reversible\s+do\s*\|\s*(\w+)\s*\|/

// rails reversible idiom: <param>.down do … end inside `def change` is rollback-inverse like any down section
const railsDirDownRanges = (lines) => {
  // dir/direction documented; change is wild-observed (diaspora reversible(&method(:up_down)) shape)
  const names = new Set(["dir", "direction", "change"])
  for (const line of lines) {
    const match = line.match(RAILS_REVERSIBLE_RE)
    if (match !== null) names.add(match[1])
  }
  const downRe = new RegExp(`^\\s*(?:${[...names].join("|")})\\.down\\s+do\\b`)
  return lines.flatMap((line, i) => downRe.test(line) ? [{ start: i, end: indentedSectionEnd(lines, i) }] : [])
}

const pair = (syntax, up, down) => [
  { direction: "up", syntax, re: up },
  { direction: "down", syntax, re: down },
]

// both directions are bounded so a rollback method before the forward method cannot mask forward hits
const SECTION_BOUNDARIES = [
  ...pair("sql", /^\s*--\s*\+goose\s+Up\b/, /^\s*--\s*\+goose\s+Down\b/),
  ...pair("sql", /^\s*--\s*migrate:up\b/, /^\s*--\s*migrate:down\b/),
  ...pair("indent", /^\s*def\s+(?:self\.)?up\b/, /^\s*def\s+(?:self\.)?down\b/),
  ...pair("indent", /^\s*def\s+upgrade\b/, /^\s*def\s+downgrade\b/),
  ...pair("brace", /^\s*(?:exports|module\.exports)\.up\s*=/, /^\s*(?:exports|module\.exports)\.down\s*=/),
  ...pair("brace", /^\s*export\s+(?:async\s+)?function\s+up\b/, /^\s*export\s+(?:async\s+)?function\s+down\b/),
  ...pair("brace", /^\s*export\s+const\s+up\s*=/, /^\s*export\s+const\s+down\s*=/),
  ...pair("brace", /^\s*(?:public\s+)?(?:async\s+)?up\s*\(/, /^\s*(?:public\s+)?(?:async\s+)?down\s*\(/),
  ...pair("brace", /^\s*up\s*[:=]\s*(?:async\s+)?(?:function\b|\(|[$A-Z_a-z][\w$]*\s*=>)/, /^\s*down\s*[:=]\s*(?:async\s+)?(?:function\b|\(|[$A-Z_a-z][\w$]*\s*=>)/),
  ...pair("brace", /^\s*(?:public\s+)?function\s+up\b/, /^\s*(?:public\s+)?function\s+down\b/),
]

const indentOf = (line) => (line.match(/^\s*/)?.[0] ?? "").replaceAll("\t", "  ").length

const indentedSectionEnd = (lines, start) => {
  const base = indentOf(lines[start] ?? "")
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? ""
    if (line.trim() === "") continue
    if (indentOf(line) <= base) return i - 1
  }
  return lines.length - 1
}

const QUOTED_RUN_RE = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g
const LINE_COMMENT_RE = /\/\/.*$|#.*$/
const BLOCK_COMMENT_RE = /\/\*.*?(?:\*\/|$)/g

const countCharOutsideStrings = (line, wanted) => {
  const code = line.replace(QUOTED_RUN_RE, "").replace(LINE_COMMENT_RE, "").replace(BLOCK_COMMENT_RE, "")
  let count = 0
  for (const ch of code) if (ch === wanted) count++
  return count
}

const braceDelta = (line) => countCharOutsideStrings(line, "{") - countCharOutsideStrings(line, "}")

const braceSectionEnd = (lines, start) => {
  const first = lines[start] ?? ""
  if (first.includes("=>") && !first.includes("{")) return indentedSectionEnd(lines, start)
  let depth = 0
  let opened = false
  for (let i = start; i < lines.length; i++) {
    depth += braceDelta(lines[i] ?? "")
    if (depth > 0) opened = true
    if (opened && depth <= 0) return i
  }
  return opened ? lines.length - 1 : indentedSectionEnd(lines, start)
}

export const sectionBoundaries = (lines) => {
  const code = []
  const sql = []
  for (let i = 0; i < lines.length; i++) {
    const boundary = SECTION_BOUNDARIES.find((b) => b.re.test(lines[i] ?? ""))
    if (boundary === undefined) continue
    if (boundary.syntax === "sql") sql.push({ ...boundary, start: i, end: -1 })
    else code.push({ ...boundary, start: i, end: boundary.syntax === "brace" ? braceSectionEnd(lines, i) : indentedSectionEnd(lines, i) })
  }
  sql.sort((a, b) => a.start - b.start)
  for (let i = 0; i < sql.length; i++) sql[i].end = i + 1 < sql.length ? sql[i + 1].start - 1 : lines.length - 1
  return [...code, ...sql].sort((a, b) => a.start - b.start)
}

const sectionDirectionAt = (boundaries, index) => {
  let winner = null
  for (const boundary of boundaries) {
    if (index < boundary.start || index > boundary.end) continue
    if (winner === null || boundary.start > winner.start) winner = boundary
  }
  return winner?.direction ?? null
}

const COMMENT_START_RE = /^\s*(?:#|\/\/|--)/
const PURE_IMPORT_RE = /^\s*(?:import(?:\s+type)?\b[^;]*;?|from\s+[\w.]+\s+import\b[^;]*|(?:const|let|var)\s+[^;=]+\s*=\s*require\([^)]*\)\s*;?)\s*$/
const JS_IMPORT_START_RE = /^\s*import(?:\s+type)?\b/
const PY_IMPORT_START_RE = /^\s*from\s+[\w.]+\s+import\b/
const REQUIRE_DESTRUCTURE_START_RE = /^\s*(?:const|let|var)\s+\{/

const hasCodeAfterSemicolon = (line) => {
  const at = line.indexOf(";")
  if (at === -1) return false
  const rest = line.slice(at + 1).trimStart()
  return rest !== "" && !rest.startsWith("//") && !rest.startsWith("#")
}

const importOnlyLines = (lines) => {
  const out = new Set()
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ""
    if (JS_IMPORT_START_RE.test(line) && line.includes("{") && !line.includes("}")) {
      let balance = 0
      for (let j = i; j < lines.length; j++) {
        balance += countCharOutsideStrings(lines[j] ?? "", "{") - countCharOutsideStrings(lines[j] ?? "", "}")
        out.add(j)
        if (balance <= 0) break
      }
      continue
    }
    if (PY_IMPORT_START_RE.test(line) && line.includes("(") && !line.includes(")")) {
      let balance = 0
      for (let j = i; j < lines.length; j++) {
        balance += countCharOutsideStrings(lines[j] ?? "", "(") - countCharOutsideStrings(lines[j] ?? "", ")")
        out.add(j)
        if (balance <= 0) break
      }
      continue
    }
    if (REQUIRE_DESTRUCTURE_START_RE.test(line) && !line.includes("}")) {
      let balance = 0
      const range = []
      let required = false
      for (let j = i; j < lines.length && j < i + 100; j++) {
        const current = lines[j] ?? ""
        balance += countCharOutsideStrings(current, "{") - countCharOutsideStrings(current, "}")
        range.push(j)
        if (balance <= 0) {
          required = /^\s*\}\s*=\s*require\s*\(/.test(current)
          break
        }
      }
      if (required) for (const j of range) out.add(j)
    }
    if (PURE_IMPORT_RE.test(line)) out.add(i)
  }
  return out
}

// friction model: comment must name the constraint class itself; topical tokens never count toward the content minimum
const CONSTRAINT_RE = /\bbackfill(?:ed|ing)?\b|\bdata\s+migration\b|\bdeprecated\s+since\b|\bno\s+production\s+data\b|\birreversible\b|\bconfirmed\b|\brename[ds]?\b/i
const CONSTRAINT_PLACEHOLDERS = new Set([
  "drop", "dropped", "table", "column", "truncate", "alter", "migration", "migrations", "schema", "remove", "removed",
  "destructive", "ddl", "database", "db", "backfill", "backfilled", "backfilling", "data", "deprecated", "since",
  "production", "irreversible", "confirmed", "rename", "renamed", "renames",
])

const commentMarkersFor = (rel) => {
  if (/\.sql$/i.test(rel)) return ["--"]
  if (/\.php$/i.test(rel)) return ["//", "#"]
  if (/\.(?:js|ts)$/i.test(rel)) return ["//"]
  return ["#"]
}

export function checkDestructiveDdl(rel, text, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  if (ROLLBACK_FILE_RE.test(normRel)) return []
  const lines = text.replaceAll("\r\n", "\n").replace(/^\uFEFF/, "").split("\n")
  const onlyLines = opts.onlyLines instanceof Set ? opts.onlyLines : null
  const boundaries = sectionBoundaries(lines)
  const changeTableRanges = lines.flatMap((line, i) => RAILS_CHANGE_TABLE_RE.test(line) ? [{ start: i, end: indentedSectionEnd(lines, i) }] : [])
  const dirDownRanges = railsDirDownRanges(lines)
  const imports = importOnlyLines(lines)
  const markers = commentMarkersFor(normRel)
  return collectLineFindings({
    rel: normRel,
    lines,
    ruleId: RULE_ID,
    onlyLines,
    hitAt: (raw, i) => {
      if (sectionDirectionAt(boundaries, i) === "down") return null
      if (dirDownRanges.some((range) => i >= range.start && i <= range.end)) return null
      if (COMMENT_START_RE.test(raw)) return null
      if (imports.has(i) && !hasCodeAfterSemicolon(raw)) return null
      if (RAW_SQL_RE.test(raw)) return { sql: true }
      if (RAILS_T_REMOVE_RE.test(raw) && changeTableRanges.some((range) => i >= range.start && i <= range.end)) return { sql: false }
      if (/\.php$/i.test(normRel) && PHP_CASELESS_ORM_RE.test(raw)) return { sql: false }
      if (ORM_RES.some((re) => re.test(raw))) return { sql: false }
      return null
    },
    reasonAt: (hit) => hit.sql === true
      ? "raw SQL destructive DDL in a migration forward section — irreversible data loss if production rows exist"
      : "ORM-level destructive op in a migration forward section — irreversible data loss if production rows exist",
    friction: (ls, idx) => justificationPresent(ls, idx, CONSTRAINT_RE, CONSTRAINT_PLACEHOLDERS, markers),
  })
}
