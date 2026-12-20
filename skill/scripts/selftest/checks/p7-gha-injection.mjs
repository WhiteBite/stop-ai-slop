import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkGhaTemplateInjection, isGhaWorkflowPath } from "../../src/layers/infra/checks.mjs"

const POSITIVES = {
  blockScalarIssueTitle: ["on: issues", "jobs:", "  x:", "    steps:", "      - run: |", "          echo \"${{ github.event.issue.title }}\""],
  singleLineRun: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.event.comment.body }}"],
  headRef: ["jobs:", "  x:", "    steps:", "      - run: |", "          git checkout ${{ github.head_ref }}"],
  quotedExpression: ["jobs:", "  x:", "    steps:", "      - run: echo '${{ github.event.issue.body }}'"],
  multiLineExpression: ["jobs:", "  x:", "    steps:", "      - run: |", "          echo \"${{", "            github.event.pull_request.body", "          }}\""],
  chompingStrip: ["jobs:", "  x:", "    steps:", "      - run: |-", "          echo ${{ github.head_ref }}"],
  foldedScalar: ["jobs:", "  x:", "    steps:", "      - run: >", "          echo ${{ github.event.review.body }}"],
  ghScriptBlock: ["jobs:", "  x:", "    steps:", "      - uses: actions/github-script@v7", "        with:", "          script: |", "            const body = \"${{ github.event.pull_request.body }}\""],
  ghScriptInline: ["jobs:", "  x:", "    steps:", "      - uses: actions/github-script@v7", "        with:", "          script: console.log('${{ github.event.issue.title }}')"],
  bracketNotation: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ github.event.issue['body'] }}\""],
  objectFilterCommits: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ github.event.commits.*.message }}\""],
  headCommitMessage: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ github.event.head_commit.message }}\""],
  workflowRunBranch: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.event.workflow_run.head_branch }}"],
  formatWrapper: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ format('pr {0}', github.event.pull_request.title) }}\""],
  deepIndent: ["jobs:", "  x:", "    steps:", "        - name: deep", "          run: |", "            echo ${{ github.head_ref }}"],
  listDashRun: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.event.discussion.body }}"],
  prHeadRef: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.event.pull_request.head.ref }}"],
  prDefaultBranch: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.event.pull_request.head.repo.default_branch }}"],
  reviewComment: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.event.review_comment.body }}"],
  labelName: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ github.event.label.name }}\""],
  commitsAuthorEmail: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ github.event.commits[0].author.email }}\""],
  committerVariant: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ github.event.head_commit.committer.name }}\""],
  workflowRunHeadCommit: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ github.event.workflow_run.head_commit.message }}\""],
  objectFilterBracketStar: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ github.event.commits[*].message }}\""],
  objectFilterEventStar: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ github.event.*.body }}\""],
  whitespaceEvasion: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ github . event . issue . title }}\""],
  comparisonConservative: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ github.event.issue.title == 'x' }}\""],
  hackerbotClawShape: [
    "on: pull_request_target",
    "jobs:",
    "  test:",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "        with:",
    "          ref: ${{ github.event.pull_request.head.sha }}",
    "      - run: |",
    "          echo \"testing ${{ github.event.pull_request.title }}\"",
    "          make test",
  ],
}

const NEGATIVES = {
  concurrencyGroupHeadRef: ["concurrency:", "  group: ${{ github.head_ref }}", "jobs:", "  x:", "    steps:", "      - run: echo hi"],
  envRemediation: ["jobs:", "  x:", "    steps:", "      - run: echo \"$TITLE\"", "        env:", "          TITLE: ${{ github.event.issue.title }}"],
  safeSha: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.event.pull_request.head.sha }}"],
  safeNumber: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.event.pull_request.number }}"],
  safeId: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.event.workflow_run.id }}"],
  safeAuthorAssoc: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.event.pull_request.author_association }}"],
  safeCommitsCount: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.event.pull_request.commits }}"],
  safeGithubSha: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.sha }}"],
  secretsInRun: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ secrets.MY_TOKEN }}"],
  withNonScriptKey: ["jobs:", "  x:", "    steps:", "      - uses: some/action@v1", "        with:", "          message: ${{ github.event.issue.title }}"],
  ifCondition: ["jobs:", "  x:", "    if: github.event.issue.title == 'x'", "    steps:", "      - run: echo hi"],
  noInterpolation: ["jobs:", "  x:", "    steps:", "      - run: echo hello world"],
  dedentedAfterBlock: ["jobs:", "  x:", "    steps:", "      - run: |", "          echo hi", "        env:", "          X: ${{ github.head_ref }}"],
  suppressLine: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.head_ref }} # stop-ai-slop-ignore-line infra/gha-template-injection -- value compared against allowlist only"],
  suppressNextLine: ["jobs:", "  x:", "    steps:", "      # stop-ai-slop-ignore-next-line infra/gha-template-injection -- written as inert data into artifact", "      - run: echo ${{ github.head_ref }}"],
  suppressFile: ["# stop-ai-slop-ignore-file infra/gha-template-injection -- audited sink writes inert data only", "jobs:", "  x:", "    steps:", "      - run: echo ${{ github.head_ref }}"],
  matrixValue: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ matrix.os }}"],
  otherJobsKeys: ["jobs:", "  x:", "    outputs:", "      out: ${{ github.head_ref }}", "    steps:", "      - run: echo hi"],
  containsWrappedBoolean: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ contains(github.event.issue.title, 'bug') }}\""],
  startsWithWrappedBoolean: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ startsWith(github.event.pull_request.head.ref, 'release/') }}\""],
  endsWithWrappedBoolean: ["jobs:", "  x:", "    steps:", "      - run: echo \"${{ endsWith(github.head_ref, '-hotfix') }}\""],
  inlineCommentOnlyExpression: ["jobs:", "  x:", "    steps:", "      - run: echo hi # example: ${{ github.event.issue.title }}"],
  embeddedYamlInNonSinkScalar: [
    "jobs:",
    "  x:",
    "    steps:",
    "      - uses: some/action@v1",
    "        with:",
    "          message: |",
    "            example workflow:",
    "            - run: echo ${{ github.event.issue.title }}",
  ],
}

const DIFF_SUPPRESSION = {
  invalidLineReasonless: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.head_ref }} # stop-ai-slop-ignore-line infra/gha-template-injection"],
  invalidNextLineReasonless: ["jobs:", "  x:", "    steps:", "      # stop-ai-slop-ignore-next-line infra/gha-template-injection", "      - run: echo ${{ github.head_ref }}"],
  invalidFileReasonless: ["# stop-ai-slop-ignore-file infra/gha-template-injection", "jobs:", "  x:", "    steps:", "      - run: echo ${{ github.head_ref }}"],
  invalidFileWeakReason: ["# stop-ai-slop-ignore-file infra/gha-template-injection -- safe", "jobs:", "  x:", "    steps:", "      - run: echo ${{ github.head_ref }}"],
  validLine: ["jobs:", "  x:", "    steps:", "      - run: echo ${{ github.head_ref }} # stop-ai-slop-ignore-line infra/gha-template-injection -- value compared against allowlist only"],
  validFile: ["# stop-ai-slop-ignore-file infra/gha-template-injection -- audited sink writes inert data only", "jobs:", "  x:", "    steps:", "      - run: echo ${{ github.head_ref }}"],
}

const WORKFLOW_PATHS = [".github/workflows/ci.yml", ".github/workflows/x.yaml", "x/.github/workflows/release.yml"]
const NON_WORKFLOW_PATHS = [".github/workflows", ".github/workflows.yml", "workflows/ci.yml", ".github/actions/x.yml", ".github/workflows/nested/deep.yml", "ci.yml", ".github/workflows/ci.json"]

export default async function ({ check, runCli }) {
  const hits = (lines) => checkGhaTemplateInjection(".github/workflows/x.yml", lines.join("\n") + "\n")
  const positiveMisses = Object.entries(POSITIVES).filter(([name, lines]) => hits(lines).length < 1).map(([name]) => name)
  check(
    "p7-gha-injection: untrusted interpolation ловится во всех формах (block/inline/multiline/quoted/filter/bracket/hackerbot-claw)",
    positiveMisses.length === 0,
    `missed: ${positiveMisses.join(", ") || "none"}`,
  )
  const negativeNoise = Object.entries(NEGATIVES).filter(([name, lines]) => hits(lines).length !== 0).map(([name]) => name)
  check(
    "p7-gha-injection: safe leaves, non-run keys, env-remediation и suppression формы не флагаются",
    negativeNoise.length === 0,
    `false positives: ${negativeNoise.join(", ") || "none"}`,
  )
  const multi = hits(POSITIVES.multiLineExpression)
  check(
    "p7-gha-injection: multi-line expression атрибутируется строке открытия `${{`",
    multi.length === 1 && multi[0].lineNo === 5,
    `got ${JSON.stringify(multi.map((f) => f.lineNo))}`,
  )
  const diffHits = (lines) => checkGhaTemplateInjection(".github/workflows/x.yml", lines.join("\n") + "\n", { onlyLines: new Set(lines.map((_, i) => i + 1)) })
  const diffExpect = {
    invalidLineReasonless: 1,
    invalidNextLineReasonless: 1,
    invalidFileReasonless: 1,
    invalidFileWeakReason: 1,
    validLine: 0,
    validFile: 0,
  }
  const diffBad = Object.entries(DIFF_SUPPRESSION).filter(([name, lines]) => diffHits(lines).length !== diffExpect[name]).map(([name]) => name)
  check(
    "p7-gha-injection: diff-режим strict — reasonless/invalid директивы не подавляют, валидные подавляют",
    diffBad.length === 0,
    `mismatched: ${diffBad.join(", ") || "none"}`,
  )
  const legacyLenient = ["invalidLineReasonless", "invalidNextLineReasonless", "invalidFileReasonless", "invalidFileWeakReason"].filter(
    (name) => hits(DIFF_SUPPRESSION[name]).length !== 0,
  )
  check(
    "p7-gha-injection: полный scan legacy-lenient — reasonless директивы подавляют только там",
    legacyLenient.length === 0,
    `legacy full-scan unexpectedly strict on: ${legacyLenient.join(", ") || "none"}`,
  )
  check(
    "p7-gha-injection: path routing — .github/workflows/*.yml в scope, прочие пути вне",
    WORKFLOW_PATHS.every((n) => isGhaWorkflowPath(n)) && NON_WORKFLOW_PATHS.every((n) => !isGhaWorkflowPath(n)),
    `wf=${WORKFLOW_PATHS.filter((n) => !isGhaWorkflowPath(n)).join(",")} nonwf=${NON_WORKFLOW_PATHS.filter((n) => isGhaWorkflowPath(n)).join(",")}`,
  )

  const work = mkdtempSync(join(tmpdir(), "slop-gate-p7gi-"))
  const dir = join(work, "cli")
  mkdirSync(join(dir, ".github", "workflows"), { recursive: true })
  writeFileSync(join(dir, ".github", "workflows", "ci.yml"), POSITIVES.hackerbotClawShape.join("\n") + "\n")
  const scan = runCli([".", "--format=agent"], dir)
  check(
    "p7-gha-injection-cli: experimental finding репортится advisory в полном scan и не валит гейт",
    scan.status === 0 && scan.out.includes("infra/gha-template-injection") && scan.out.includes("ADVISORY"),
    `exit ${scan.status}: ${scan.out.slice(0, 300)}`,
  )
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "experimentalRules: false\n")
  const off = runCli([".", "--format=agent"], dir)
  check(
    "p7-gha-injection-cli: experimentalRules: false отключает правило",
    off.status === 0 && !off.out.includes("infra/gha-template-injection"),
    `exit ${off.status}: ${off.out.slice(0, 300)}`,
  )
}
