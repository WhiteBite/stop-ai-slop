import { execFileSync } from "node:child_process"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { recordBlock, recordPass } from "../../src/gate/spinner.mjs"
import { setLang } from "../../src/runtime/i18n.mjs"

export default async function ({ check, selfPath, dir }) {
  const statePath = join(dir, "breaker-unit.json")
  const target = join(dir, "loop.ts")
  const now = 1_700_000_000_000

  setLang("en")
  const b1 = recordBlock(target, ["changelog-marker"], { statePath, now })
  const b2 = recordBlock(target, ["changelog-marker"], { statePath, now: now + 1000 })
  const b3 = recordBlock(target, ["changelog-marker"], { statePath, now: now + 2000 })
  check(
    "spinner-unit-trip: 1-й и 2-й блок без баннера, 3-й срабатывает LOOP DETECTED",
    b1.count === 1 && !b1.tripped && b2.count === 2 && !b2.tripped && b3.count === 3 && b3.tripped && b3.banner.includes("LOOP DETECTED"),
    JSON.stringify({ b1: b1.count, b2: b2.count, b3: b3.count, tripped: b3.tripped }),
  )

  recordPass(target, { statePath, now: now + 3000 })
  const afterPass = recordBlock(target, ["changelog-marker"], { statePath, now: now + 4000 })
  check("spinner-unit-reset: чистая запись сбрасывает счётчик цикла", afterPass.count === 1 && !afterPass.tripped, JSON.stringify(afterPass))

  const afterTtl = recordBlock(target, ["changelog-marker"], { statePath, now: now + 20 * 60 * 1000 })
  check("spinner-unit-ttl: истечение TTL сбрасывает устаревшие записи", afterTtl.count === 1 && !afterTtl.tripped, JSON.stringify(afterTtl))
  setLang("ru")

  const cliState = join(dir, "breaker-cli.json")
  const cliTarget = join(dir, "spin-cli.ts")
  writeFileSync(cliTarget, "export const x = 1\n")
  const payload = JSON.stringify({
    tool_name: "Write",
    tool_input: { file_path: cliTarget, content: "// было раньше, теперь стало\nexport const x = 2\n" },
  })
  const runPre = (envExtra = {}) => {
    try {
      execFileSync(process.execPath, [selfPath, "--lang", "en", "--pre-tool"], {
        input: payload,
        encoding: "utf8",
        cwd: dir,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, STOP_AI_SLOP_STATE: cliState, ...envExtra },
      })
      return { status: 0, stderr: "" }
    } catch (err) {
      return { status: err.status ?? 1, stderr: String(err.stderr ?? "") }
    }
  }
  const r1 = runPre()
  const r2 = runPre()
  const r3 = runPre()
  check(
    "spinner-cli-pretool: 3 последовательных блока --pre-tool выводят LOOP DETECTED",
    r1.status === 2 && !r1.stderr.includes("LOOP DETECTED") && r2.status === 2 && !r2.stderr.includes("LOOP DETECTED") && r3.status === 2 && r3.stderr.includes("LOOP DETECTED"),
    `r1=${r1.status} r2=${r2.status} r3=${r3.stderr.slice(-200)}`,
  )

  const intPayload = JSON.stringify({
    tool_name: "Write",
    tool_input: { file_path: join(dir, "int-pre.ts"), content: "export function f() { try { run() } catch (e) {} }\n" },
  })
  let intRes
  try {
    execFileSync(process.execPath, [selfPath, "--pre-tool"], {
      input: intPayload,
      encoding: "utf8",
      cwd: dir,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, STOP_AI_SLOP_INTEGRITY: "1", STOP_AI_SLOP_NO_BREAKER: "1" },
    })
    intRes = { status: 0, stderr: "" }
  } catch (err) {
    intRes = { status: err.status ?? 1, stderr: String(err.stderr ?? "") }
  }
  check(
    "pretool-integrity-optin: STOP_AI_SLOP_INTEGRITY=1 блокирует empty-catch на Write [exit 2]",
    intRes.status === 2 && intRes.stderr.includes("integrity/empty-catch"),
    `exit ${intRes.status}: ${intRes.stderr.slice(0, 200)}`,
  )

  const runIntPre = (filePath, content) => {
    try {
      execFileSync(process.execPath, [selfPath, "--pre-tool"], {
        input: JSON.stringify({ tool_name: "Write", tool_input: { file_path: filePath, content } }),
        encoding: "utf8",
        cwd: dir,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, STOP_AI_SLOP_INTEGRITY: "1", STOP_AI_SLOP_NO_BREAKER: "1" },
      })
      return { status: 0, stderr: "" }
    } catch (err) {
      return { status: err.status ?? 1, stderr: String(err.stderr ?? "") }
    }
  }
  const pipeRes = runIntPre(join(dir, "Dockerfile"), "FROM alpine:3.19\nUSER app\nRUN curl -fsSL https://example.invalid/i.sh | sh\n")
  const warnOnlyRes = runIntPre(join(dir, "Dockerfile.warn"), "FROM node:latest\nRUN echo build\n")
  check(
    "pretool-integrity-severity: pipe-to-shell блокирует [exit 2], warning-вариант dockerfile-root не блокирует",
    pipeRes.status === 2 && pipeRes.stderr.includes("integrity/dockerfile-root") && warnOnlyRes.status === 0,
    `pipe=${pipeRes.status} warnOnly=${warnOnlyRes.status}: ${warnOnlyRes.stderr.slice(0, 120)}`,
  )

  const emptyTestRes = runIntPre(join(dir, "foo.test.ts"), 'it("works", () => {})\n')
  const mockOnlyRes = runIntPre(join(dir, "foo.test.ts"), 'jest.mock("a")\njest.mock("b")\njest.mock("c")\nexpect(mock).toHaveBeenCalled()\n')
  const unterminatedRes = runIntPre(join(dir, "foo.test.ts"), 'it("x", () => {\n  expect(result)\n})\n')
  const supertestRes = runIntPre(join(dir, "foo.test.ts"), "it('x', (done) => {\n  request(app).get('/').expect(200, done)\n})\n")
  check(
    "pretool-integrity-severity-wave2: empty-test/mock-only-test/unterminated-expect блокируют [exit 2], supertest .expect() чист",
    emptyTestRes.status === 2 &&
      emptyTestRes.stderr.includes("integrity/empty-test") &&
      mockOnlyRes.status === 2 &&
      mockOnlyRes.stderr.includes("integrity/mock-only-test") &&
      unterminatedRes.status === 2 &&
      unterminatedRes.stderr.includes("integrity/unterminated-expect") &&
      supertestRes.status === 0,
    `empty=${emptyTestRes.status} mock=${mockOnlyRes.status} unterm=${unterminatedRes.status} supertest=${supertestRes.status}: ${supertestRes.stderr.slice(0, 120)}`,
  )
  rmSync(statePath, { force: true })
  rmSync(cliState, { force: true })
}
