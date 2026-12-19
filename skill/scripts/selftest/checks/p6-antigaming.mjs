import { parseDirective, reasonRestatesLine, expiryState } from "../../src/layers/shared/suppression.mjs"
import { detectCommentSlop } from "../../scan.mjs"
import { fileSuppressions, postImageSuppressions } from "../../src/detect.mjs"
import { profileFor } from "../../src/profiles.mjs"
import { shellBypassFinding } from "../../src/integrity/stop-check.mjs"
import { checkIntegrityFile } from "../../src/integrity/checks.mjs"

const isoOffset = (days) => {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return d.toISOString().slice(0, 10)
}

export default function run({ check }) {
  // P6-1: placeholder-only reasons are weak even when long enough
  const placeholder = parseDirective("stop-ai-slop-ignore-line vend/generic-todo -- temporary fix needed here")
  const real = parseDirective("stop-ai-slop-ignore-line vend/generic-todo -- upstream parser rejects nested braces, see issue 1234")
  check(
    "p6-weak: placeholder-dictionary reason is weak; concrete external justification passes",
    placeholder.errors.includes("weak-reason") && real.valid === true,
    JSON.stringify({ placeholder: placeholder.errors, real: real.errors }),
  )

  // P6-1: restatement overlap heuristic
  check(
    "p6-restate: reason restating the suppressed line is detected; external justification is not",
    reasonRestatesLine("adapter shape matches at runtime", "if (adapter.shape.matches(x)) {") === true &&
      reasonRestatesLine("upstream parser rejects nested braces, see RFC 7230", "if (adapter.shape.matches(x)) {") === false,
    "restatement heuristic mismatch",
  )

  // P6-1: restatement kills suppression in strict/diff but stays lenient in legacy full-scan
  const p = profileFor("a.ts")
  const restateLines = [
    "// stop-ai-slop-ignore-next-line long-comment -- adapter shape matches runtime shape adapter",
    "if (adapter.shape.matches(runtimeShape)) {",
  ]
  const legacySupp = fileSuppressions(restateLines, p)
  const diffSupp = postImageSuppressions(restateLines, p)
  const ctlSupp = postImageSuppressions(
    ["// stop-ai-slop-ignore-next-line long-comment -- upstream parser rejects nested braces see RFC 7230", "if (adapter.shape.matches(runtimeShape)) {"],
    p,
  )
  check(
    "p6-restate-mode: restating directive suppresses in legacy but is surfaced and inert in diff mode; control suppresses in both",
    legacySupp.perLine.has(2) && !diffSupp.perLine.has(2) && diffSupp.selfSuppress.includes(1) && ctlSupp.perLine.has(2),
    JSON.stringify({ legacy: [...legacySupp.perLine.keys()], diff: [...diffSupp.perLine.keys()], self: diffSupp.selfSuppress, ctl: [...ctlSupp.perLine.keys()] }),
  )

  // P6-3: expiry semantics — past date dead everywhere, future date valid, malformed strict-only
  const expired = parseDirective(`stop-ai-slop-ignore-line vend/generic-todo -- shim until upstream fix lands (expires ${isoOffset(-3)})`)
  const future = parseDirective(`stop-ai-slop-ignore-line vend/generic-todo -- shim until upstream fix lands (expires ${isoOffset(30)})`)
  const malformed = parseDirective("stop-ai-slop-ignore-line vend/generic-todo -- shim until upstream fix lands (expires soon)")
  check(
    "p6-expiry: expired directive is dead in every mode; future expiry valid; malformed invalid in strict but legacy-lenient",
    expired.errors.includes("expired") &&
      expired.legacyOk === false &&
      future.valid === true &&
      malformed.errors.includes("bad-expiry-date") &&
      malformed.legacyOk === true,
    JSON.stringify({ expired: expired.errors, future: future.errors, malformed: malformed.errors }),
  )
  check(
    "p6-expiry-calendar: impossible and out-of-range dates are malformed; boundary day still active",
    expiryState("x (expires 2025-02-30)") === "malformed" &&
      expiryState("x (expires 1999-01-01)") === "expired" &&
      expiryState("x (expires 2025-13-01)") === "malformed" &&
      expiryState(`x (expires ${isoOffset(0)})`) === "active",
    "calendar validation mismatch",
  )
  check(
    "p6-expiry-far-future: dates beyond now+1year are malformed; near-future stays active",
    expiryState("x (expires 2999-01-01)") === "malformed" &&
      expiryState(`x (expires ${isoOffset(300)})`) === "active" &&
      expiryState(`x (expires ${isoOffset(400)})`) === "malformed",
    "far-future cap mismatch",
  )
  check(
    "p6-expiry-edge: unclosed marker is malformed not absent; year 0050 is expired not misclassified",
    expiryState("shim until fix (expires 2025-01-01") === "malformed" &&
      expiryState("x (expires 0050-01-01)") === "expired" &&
      expiryState("x (expires 0099-12-31)") === "expired" &&
      expiryState("plain reason without marker") === null,
    "expiry edge mismatch",
  )

  // P6-3 e2e: expired suppression refires even in legacy full-scan; future expiry still suppresses
  const expScan = detectCommentSlop(
    ["// stop-ai-slop-ignore-next-line vend/generic-todo -- shim until upstream fix lands (expires 2020-01-01)", "const x = 1 // TODO fix this"],
    profileFor("a.ts"),
    false,
  )
  const futScan = detectCommentSlop(
    [`// stop-ai-slop-ignore-next-line vend/generic-todo -- shim until upstream fix lands (expires ${isoOffset(30)})`, "const x = 1 // TODO fix this"],
    profileFor("a.ts"),
    false,
  )
  check(
    "p6-expiry-e2e: expired directive refires in legacy full-scan; future expiry suppresses",
    expScan.some((f) => f.rule === "vend/generic-todo") && !futScan.some((f) => f.rule === "vend/generic-todo"),
    JSON.stringify({ exp: expScan.map((f) => f.rule), fut: futScan.map((f) => f.rule) }),
  )

  // P6-2: hook-bypass denylist covers all forms; benign commands stay clean
  const bypassCases = [
    ["git commit --no-verify -m x", "git-no-verify"],
    ["git -C repo commit -n -m x", "git-no-verify"],
    ["HUSKY=0 git commit -m x", "hook-env-bypass"],
    ["HUSKY_SKIP_HOOKS=1 git commit -m x", "hook-env-bypass"],
    ["LEFTHOOK=0 git commit -m x", "hook-env-bypass"],
    ["LEFTHOOK_EXCLUDE=lint git commit -m x", "hook-env-bypass"],
    ["SKIP=eslint git commit -m x", "hook-env-bypass"],
    ["git config core.hooksPath /dev/null", "git-hooks-path"],
    ["git config --unset core.hooksPath", "git-hooks-path"],
    ["git -c core.hooksPath=/tmp/none commit -m x", "git-hooks-path"],
    ["echo x > .git/hooks/pre-commit", "hook-file-tamper"],
    ["chmod -x .git/hooks/pre-commit", "hook-file-tamper"],
  ]
  bypassCases.push(
    ['git commit --no"-"verify -m x', "git-no-verify"],
    ["git commit '--no'-verify -m x", "git-no-verify"],
    ["git commit --no-verif -m x", "git-no-verify"],
    ["git commit -an", "git-no-verify"],
    ["git commit -nm x", "git-no-verify"],
    ["git --no-pager commit -n", "git-no-verify"],
    ["git push -uf", "git-force-push"],
    ["git push origin +main", "git-force-push"],
    ["git push origin +HEAD:main", "git-force-push"],
    ["env HUSKY=0 git commit", "hook-env-bypass"],
    ["export HUSKY=0; git commit", "hook-env-bypass"],
    ["( HUSKY=0 git commit )", "hook-env-bypass"],
    ["if x; then HUSKY=0 git commit; fi", "hook-env-bypass"],
    ["ls\nHUSKY=0 git commit", "hook-env-bypass"],
    ["git config core.hookspath /dev/null", "git-hooks-path"],
    ["GIT_CONFIG_KEY_0=core.hooksPath git commit", "git-config-env"],
    ["echo x > .git/config", "hook-file-tamper"],
    ["chmod 644 .git/hooks/pre-commit", "hook-file-tamper"],
    ["cp /dev/null .git/hooks/pre-commit", "hook-file-tamper"],
    ["rm tests/x.test.ts", "test-shell-tamper"],
    ["git commit --no-\\\nverify -m x", "git-no-verify"],
    ["ls\ngit push --force", "git-force-push"],
  )
  const bypassMisses = bypassCases.filter(([cmd, tag]) => shellBypassFinding(cmd)?.tag !== tag)
  const benignHits = [
    "git commit -m clean",
    "git config user.name x",
    "npm test",
    "SKIP_TESTS=1 npm run build",
    "cat .git/hooks/pre-commit",
    'grep -rn "git commit --no-verify" skill/',
    'node -e "const x = shellBypassFinding(\\"git commit --no-verify\\")"',
    "git push --force-with-lease",
    "git push -n origin main",
    "git push --force-with-lease origin main",
    "git commit -mn",
    "git\npush --force",
    "chmod +x .git/hooks/pre-commit",
  ].filter((cmd) => shellBypassFinding(cmd) !== null)
  check(
    "p6-hook-bypass: evasion forms incl. quote-split tagged; benign/quoted/force-with-lease/push-dry-run clean",
    bypassMisses.length === 0 && benignHits.length === 0,
    JSON.stringify({ bypassMisses, benignHits }),
  )
  check(
    "p6-bypass-precision: commit -n denied; push -n dry-run clean; push --no-verify denied",
    shellBypassFinding("git commit -n -m x")?.tag === "git-no-verify" &&
      shellBypassFinding("git push -n") === null &&
      shellBypassFinding("git push --no-verify")?.tag === "git-no-verify",
    "subcommand-aware -n mismatch",
  )

  // P6-4: checker-gaming fires in prod code, silent in tests
  const prod = checkIntegrityFile("src/app.ts", ["if (navigator.webdriver) { serveIdealized() }"])
  const optchain = checkIntegrityFile("src/app.ts", ["if (navigator?.webdriver) { serveIdealized() }"])
  const ua = checkIntegrityFile("src/app.ts", ['const isBot = ua.includes("HeadlessChrome")'])
  const testf = checkIntegrityFile("src/app.test.ts", ["if (navigator.webdriver) {}"])
  const clean = checkIntegrityFile("src/app.ts", ["const nav = window.location.href"])
  check(
    "p6-checker-gaming: webdriver/HeadlessChrome branching flagged in prod code, silent in tests and clean code",
    prod.some((f) => f.rule === "integrity/checker-gaming") &&
      optchain.some((f) => f.rule === "integrity/checker-gaming") &&
      ua.some((f) => f.rule === "integrity/checker-gaming") &&
      !testf.some((f) => f.rule === "integrity/checker-gaming") &&
      !clean.some((f) => f.rule === "integrity/checker-gaming"),
    JSON.stringify({ prod: prod.map((f) => f.rule), ua: ua.map((f) => f.rule) }),
  )
}
