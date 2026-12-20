import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkDestructiveDdl, isMigrationPath } from "../../src/layers/infra/destructive-ddl.mjs"
import { evaluateEdit } from "../../scan.mjs"

const RB = "db/migrate/20240101000000_x.rb"
const PY = "app/migrations/0001_initial.py"
const SQL = "prisma/migrations/20240101000000_x/migration.sql"
const TS = "src/migrations/1700000000000-X.ts"

const POSITIVES = {
  railsRawSqlUp: { rel: RB, lines: ["  def up", '    execute("DROP TABLE users")', "  end"] },
  railsDropTableUp: { rel: RB, lines: ["  def up", "    drop_table :users", "  end"] },
  railsRemoveColumnChange: { rel: RB, lines: ["  def change", "    remove_column :users, :legacy_token", "  end"] },
  djangoRemoveField: { rel: PY, lines: ["operations = [", "    migrations.RemoveField(", '        model_name="user",', '        name="token",', "    ),", "]"] },
  djangoDeleteModel: { rel: PY, lines: ["operations = [", '    migrations.DeleteModel(name="Legacy"),', "]"] },
  alembicOpDrop: { rel: "alembic/versions/abc123_x.py", lines: ["def upgrade():", "    op.drop_table('users')"] },
  prismaRawDrop: { rel: SQL, lines: ["-- CreateTable", "DROP TABLE \"User\";"] },
  prismaAlterDrop: { rel: SQL, lines: ['ALTER TABLE "User" DROP COLUMN "token";'] },
  prismaTruncate: { rel: SQL, lines: ["TRUNCATE sessions;"] },
  knexDropColumn: { rel: TS, lines: ["export async function up(knex) {", "  await knex.schema.dropColumn('users', 'token')", "}"] },
  knexDropTable: { rel: TS, lines: ["exports.up = function(knex) {", "  return knex.schema.dropTable('users')", "}"] },
  typeormUpDrop: { rel: TS, lines: ["  public async up(queryRunner) {", "    await queryRunner.dropTable('users')", "  }", "  public async down(queryRunner) {", "    await queryRunner.createTable('users')", "  }"] },
  laravelSchemaDrop: { rel: "database/migrations/2024_01_01_000000_x.php", lines: ["  public function up() {", "    Schema::drop('users');", "  }"] },
  laravelDropIfExists: { rel: "database/migrations/2024_01_01_000000_x.php", lines: ["  public function up() {", "    Schema::dropIfExists('users');", "  }"] },
  ectoDrop: { rel: "priv/repo/migrations/20240101_x.exs", lines: ["  def up do", "    drop table(:users)", "  end"] },
  weakJustification: { rel: RB, lines: ["# cleanup", "  def up", "    drop_table :users", "  end"] },
  topicalNoise: { rel: RB, lines: ["# drop table migration", "  def up", "    drop_table :users", "  end"] },
  blankBreaksJustification: { rel: RB, lines: ["# deprecated since v2.0 and the backfill finished so no production data remains", "", "  def up", "    drop_table :users", "  end"] },
}

const NEGATIVES = {
  railsDownSection: { rel: RB, lines: ["  def up", "    create_table :users", "  end", "  def down", "    drop_table :users", "  end"] },
  railsSelfDown: { rel: RB, lines: ["  def self.up", "    create_table :users", "  end", "  def self.down", "    drop_table :users", "  end"] },
  knexExportsDown: { rel: TS, lines: ["exports.up = function(knex) {", "  return knex.schema.createTable('users')", "}", "exports.down = function(knex) {", "  return knex.schema.dropTable('users')", "}"] },
  typeormDownOnly: { rel: TS, lines: ["  public async up(queryRunner) {", "    await queryRunner.createTable('x')", "  }", "  public async down(queryRunner) {", "    await queryRunner.dropTable('x')", "  }"] },
  laravelDown: { rel: "database/migrations/2024_01_01_000000_x.php", lines: ["  public function up() {", "    Schema::create('users');", "  }", "  public function down() {", "    Schema::dropIfExists('users');", "  }"] },
  alembicDowngrade: { rel: "alembic/versions/abc123_x.py", lines: ["def upgrade():", "    op.create_table('users')", "", "def downgrade():", "    op.drop_table('users')"] },
  sequelizeObjectDown: { rel: TS, lines: ["  async up(queryInterface) {", "    await queryInterface.createTable('x')", "  },", "  async down(queryInterface) {", "    await queryInterface.dropTable('x')", "  }"] },
  fullCommentLine: { rel: RB, lines: ["# drop_table :users was here before the rewrite", "  def up", "    create_table :users", "  end"] },
  justifiedDeprecated: { rel: RB, lines: ["    # deprecated since v2.3 and the backfill finished, no production data remains in this column", "    remove_column :users, :legacy_token"] },
  justifiedTrailing: { rel: RB, lines: ["    drop_table :user_tokens # irreversible confirmed with product: tokens migrated to vault in backfill 20240110"] },
  justifiedRename: { rel: TS, lines: ["  // rename completed in the previous release, confirmed no production data reads the old table", "  await knex.schema.dropTable('legacy_users')"] },
  suppressLine: { rel: RB, lines: ["    drop_table :users # stop-ai-slop-ignore-line infra/destructive-ddl -- deprecated since v2, no production data, confirmed with ops"] },
  suppressFile: { rel: SQL, lines: ["-- stop-ai-slop-ignore-file infra/destructive-ddl -- data migration rebuild of the reporting schema, confirmed irreversible", 'DROP TABLE "Report";'] },
}

// diff-mode strictness: canonical directives suppress, reasonless ones never do
const DIFF_SUPPRESSION = {
  invalidLineReasonless: { lines: ["    drop_table :users # stop-ai-slop-ignore-line infra/destructive-ddl"], expect: 1 },
  validLine: { lines: ["    drop_table :users # stop-ai-slop-ignore-line infra/destructive-ddl -- deprecated since v2, no production data, confirmed with ops"], expect: 0 },
  validFile: { lines: ["# stop-ai-slop-ignore-file infra/destructive-ddl -- data migration rebuild of the reporting schema, confirmed irreversible", "    drop_table :users"], expect: 0 },
}

export default async function ({ check, selfPath }) {
  const positiveMisses = Object.entries(POSITIVES).filter(([, c]) => checkDestructiveDdl(c.rel, c.lines.join("\n") + "\n").length !== 1).map(([name]) => name)
  check(
    "p7-destructive-ddl: raw SQL/ORM drop формы во forward-секциях ловятся, weak justification не освобождает",
    positiveMisses.length === 0,
    `missed: ${positiveMisses.join(", ") || "none"}`,
  )
  const negativeNoise = Object.entries(NEGATIVES).filter(([, c]) => checkDestructiveDdl(c.rel, c.lines.join("\n") + "\n").length !== 0).map(([name]) => name)
  check(
    "p7-destructive-ddl: down-секции/justified/suppressed формы не флагаются",
    negativeNoise.length === 0,
    `false positives: ${negativeNoise.join(", ") || "none"}`,
  )
  const diffBad = Object.entries(DIFF_SUPPRESSION).filter(([, c]) => {
    const onlyLines = new Set(c.lines.map((_, i) => i + 1))
    return checkDestructiveDdl(RB, c.lines.join("\n") + "\n", { onlyLines }).length !== c.expect
  }).map(([name]) => name)
  check(
    "p7-destructive-ddl: diff-режим strict — reasonless директивы не подавляют, валидные подавляют",
    diffBad.length === 0,
    `mismatched: ${diffBad.join(", ") || "none"}`,
  )
  check(
    "p7-destructive-ddl: direction boundary — hit до down флагается, hit после подавляется; def change forward-only",
    checkDestructiveDdl(RB, ["  def up", "    drop_table :a", "  end", "  def down", "    drop_table :b", "  end"].join("\n")).length === 1
      && checkDestructiveDdl(RB, ["  def change", "    drop_table :a", "  end"].join("\n")).length === 1,
    "boundary mismatch",
  )
  check(
    "p7-destructive-ddl: filename routing — миграционные конвенции в scope, test/fixture пути вне",
    ["db/migrate/1_x.rb", "database/migrations/1_x.php", "app/migrations/0001_x.py", "alembic/versions/a.py", "prisma/migrations/1_x/migration.sql", "priv/repo/migrations/1_x.exs", "src/migrations/1.ts"].every((p) => isMigrationPath(p))
      && !isMigrationPath("test/migrations/1.ts") && !isMigrationPath("spec/migrations/1.rb") && !isMigrationPath("examples/migrations/1.ts")
      && !isMigrationPath("src/models/user.ts") && !isMigrationPath("db/migrate/1_x.txt"),
    "routing mismatch",
  )

  const work = mkdtempSync(join(tmpdir(), "slop-gate-p7ddl-"))
  const dir = join(work, "repo")
  mkdirSync(join(dir, "db/migrate"), { recursive: true })
  const mig = join(dir, "db/migrate/20240101_x.rb")
  const unjustified = ["class X < ActiveRecord::Migration[7.0]", "  def up", "    drop_table :users", "  end", "end", ""].join("\n")
  const blocked = evaluateEdit("write", { filePath: mig, content: unjustified }, { root: dir })
  check(
    "p7-destructive-ddl-gate: write-time gate блокирует необоснованный forward drop",
    blocked.blocked === true && blocked.violations.some((v) => v.rule === "infra/destructive-ddl"),
    `blocked=${blocked.blocked} rules=${blocked.violations.map((v) => v.rule).join(",")}`,
  )
  const justified = ["class X < ActiveRecord::Migration[7.0]", "  def up", "    # deprecated since v2.3, no production data remains after the rename backfill finished", "    drop_table :users", "  end", "end", ""].join("\n")
  const passed = evaluateEdit("write", { filePath: mig, content: justified }, { root: dir })
  check(
    "p7-destructive-ddl-gate: justification в том же write освобождает (friction, не блок)",
    passed.blocked === false,
    `blocked=${passed.blocked}`,
  )
  writeFileSync(mig, unjustified)
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "experimentalRules: false\n")
  const off = evaluateEdit("write", { filePath: mig, content: unjustified }, { root: dir })
  check(
    "p7-destructive-ddl-gate: experimentalRules: false отключает write-time перехват",
    off.blocked === false,
    `blocked=${off.blocked}`,
  )
}
