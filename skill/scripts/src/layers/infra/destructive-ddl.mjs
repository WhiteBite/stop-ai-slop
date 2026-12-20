import { collectLineFindings, justificationPresent } from "./friction.mjs"

export const RULE_ID = "infra/destructive-ddl"

// migration path conventions across ecosystems; filename-gating is the precision mechanism, same as the compose rule
const MIGRATION_PATH_RE = /(?:^|\/)(?:db\/migrate|database\/migrations|alembic\/versions|priv\/repo\/migrations|migrations?)\//i
const MIGRATION_EXT_RE = /\.(?:rb|py|php|js|ts|sql|exs)$/i
const EXCLUDED_PATH_RE = /(?:^|\/)(?:node_modules|vendor|tests?|spec|fixtures?|examples?|__tests__)(?:\/|$)|(?:\.test|\.spec|_test|_spec)\.[^./]+$/i

export const isMigrationPath = (rel) => {
  const norm = String(rel).replaceAll("\\", "/")
  return MIGRATION_PATH_RE.test(norm) && MIGRATION_EXT_RE.test(norm) && !EXCLUDED_PATH_RE.test(norm)
}

// raw SQL destructive ops; ALTER TABLE...DROP is same-line lexical, multi-line statements are an accepted recall miss
const RAW_SQL_RE = /\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bALTER\s+TABLE\b[^;]*\bDROP\b/i
// ORM-level destructive ops across rails/django/alembic/knex/typeorm/sequelize/laravel migration DSLs
const ORM_RE = /\b(?:drop_table|drop_column|dropTable|dropColumn|remove_column|remove_columns|drop_join_table|DeleteModel|RemoveField|dropIfExists|op\.drop)\b|\bSchema::drop/

// hits at/after the first down-section opener are rollback-inverse and suppressed; rails `def change` is forward-only
const DOWN_BOUNDARY_RES = [
  /^\s*def\s+(?:self\.)?down\b/,
  /^\s*def\s+downgrade\b/,
  /^\s*exports\.down\b/,
  /^\s*module\.exports\.down\b/,
  /^\s*public\s+function\s+down\b/,
  /^\s*(?:public\s+)?async\s+down\s*\(/,
  /^\s*down\s*[:=]\s*(?:async\s+)?(?:function\b|\()/,
]

export const firstDownBoundary = (lines) => {
  for (let i = 0; i < lines.length; i++) {
    if (DOWN_BOUNDARY_RES.some((re) => re.test(lines[i] ?? ""))) return i
  }
  return -1
}

const COMMENT_START_RE = /^\s*(?:#|\/\/|--)/

// friction model: comment must name the constraint class itself; topical tokens never count toward the content minimum
const CONSTRAINT_RE = /\bbackfill(?:ed|ing)?\b|\bdata\s+migration\b|\bdeprecated\s+since\b|\bno\s+production\s+data\b|\birreversible\b|\bconfirmed\b|\brename[ds]?\b/i
const CONSTRAINT_PLACEHOLDERS = new Set([
  "drop", "dropped", "table", "column", "truncate", "alter", "migration", "migrations", "schema", "remove", "removed",
  "destructive", "ddl", "database", "db", "backfill", "backfilled", "backfilling", "data", "deprecated", "since",
  "production", "irreversible", "confirmed", "rename", "renamed", "renames",
])

const commentMarkersFor = (rel) => {
  if (/\.sql$/i.test(rel)) return ["--"]
  if (/\.(?:js|ts|php)$/i.test(rel)) return ["//"]
  return ["#"]
}

export function checkDestructiveDdl(rel, text, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  const lines = text.replaceAll("\r\n", "\n").replace(/^\uFEFF/, "").split("\n")
  const onlyLines = opts.onlyLines instanceof Set ? opts.onlyLines : null
  const downAt = firstDownBoundary(lines)
  const markers = commentMarkersFor(normRel)
  return collectLineFindings({
    rel: normRel,
    lines,
    ruleId: RULE_ID,
    onlyLines,
    hitAt: (raw, i) => {
      if (downAt !== -1 && i >= downAt) return null
      if (COMMENT_START_RE.test(raw)) return null
      if (RAW_SQL_RE.test(raw)) return { sql: true }
      if (ORM_RE.test(raw)) return { sql: false }
      return null
    },
    reasonAt: (hit) => hit.sql === true
      ? "raw SQL destructive DDL in a migration forward section — irreversible data loss if production rows exist"
      : "ORM-level destructive op in a migration forward section — irreversible data loss if production rows exist",
    friction: (ls, idx) => justificationPresent(ls, idx, CONSTRAINT_RE, CONSTRAINT_PLACEHOLDERS, markers),
  })
}
