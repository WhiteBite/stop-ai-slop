import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkChmodWorldWritable, isDockerfilePath, isShellScriptPath, workflowShellLines } from "../../src/layers/infra/checks.mjs"

const POSITIVES = {
  dockerfileRun777: ["FROM alpine", "RUN chmod 777 /data"],
  dockerfileRecursive: ["FROM alpine", "RUN mkdir /go && chmod -R 777 /go"],
  octalLeadingZero: ["RUN chmod 0777 /x"],
  compositeAfterAnd: ["RUN mkdir x && chmod 777 x"],
  symbolicAllRwx: ["chmod a+rwx /x"],
  symbolicUgoRwx: ["chmod ugo+rwx /x"],
  symbolicCapitalX: ["chmod a+rwX \"$dir\" && chown user:root \"$dir\""],
  symbolicOtherWrite: ["chmod o+w /x"],
  symbolicOtherEquals: ["chmod o=rwx /x"],
  symbolicGoWrite: ["chmod go+w /x"],
  octal766: ["chmod 766 f"],
  octal776: ["chmod 776 f"],
  umask000: ["umask 000", "echo hi"],
  umask0000: ["umask 0000"],
  indentedDockerfile: ["FROM x", "    RUN chmod 777 /y"],
  weakJustificationAbove: ["# permissions", "RUN chmod 777 /cache"],
  topicalNoisePermissionsFix: ["# permissions fix for the container", "RUN chmod 777 /cache"],
  bareConstraintToken: ["# volume mount", "RUN chmod 777 /data"],
  blankBreaksJustification: ["# openshift runs arbitrary uid so the cache must be open for every process here", "", "RUN chmod 777 /cache"],
  justificationTooHighUp: ["# openshift runs arbitrary uid so the cache must be open for every process here", "# filler one", "# filler two", "# filler three", "RUN chmod 777 /cache"],
}

const NEGATIVES = {
  safe755: ["RUN chmod 755 /x"],
  safe644: ["chmod 644 f"],
  sticky1777: ["RUN chmod 1777 /run"],
  stickyWithLeadingZero: ["chmod 01777 /tmp/x"],
  symbolicUserOnly: ["chmod u+rwx /x"],
  symbolicGroupWrite: ["chmod g+w /x"],
  barePlusWrite: ["chmod +w /x"],
  fullCommentLine: ["# chmod 777 /x is dangerous", "RUN echo hi"],
  referenceIndirect: ["chmod --reference=/a /b"],
  umask022: ["umask 022"],
  umask002: ["umask 002"],
  devStdoutIdiom: ["! am_i_root || chmod o+w \"$(readlink /dev/stdout)\" \"$(readlink /dev/stderr)\""],
  devStdoutLiteral: ["chmod o+w /dev/stdout /dev/stderr"],
  justifiedOpenshift: ["# openshift runs containers with an arbitrary uid so the shared cache must be writable by every process", "RUN chmod 777 /cache"],
  justifiedTrailing: ["RUN chmod 777 /data # volume mount ownership workaround: the host bind-mount uid is unknown at build time"],
  justifiedRootless: ["# rootless podman maps container root to the host user, volumes need world write for the service account", "chmod -R 777 /var/lib/app"],
  suppressLine: ["RUN chmod 777 /data # stop-ai-slop-ignore-line infra/chmod-world-writable -- openshift arbitrary-uid fleet requires world-writable cache"],
  suppressNextLine: ["# stop-ai-slop-ignore-next-line infra/chmod-world-writable -- openshift arbitrary-uid fleet requires world-writable cache", "RUN chmod 777 /data"],
  suppressFile: ["# stop-ai-slop-ignore-file infra/chmod-world-writable -- openshift arbitrary-uid fleet requires world-writable cache", "RUN chmod 777 /data"],
}

// diff-mode strictness: canonical directives suppress, reasonless/invalid ones never do
const DIFF_SUPPRESSION = {
  invalidLineReasonless: ["RUN chmod 777 /data # stop-ai-slop-ignore-line infra/chmod-world-writable"],
  invalidNextLineReasonless: ["# stop-ai-slop-ignore-next-line infra/chmod-world-writable", "RUN chmod 777 /data"],
  invalidFileReasonless: ["# stop-ai-slop-ignore-file infra/chmod-world-writable", "RUN chmod 777 /data"],
  invalidFileWeakReason: ["# stop-ai-slop-ignore-file infra/chmod-world-writable -- needed", "RUN chmod 777 /data"],
  validLine: ["RUN chmod 777 /data # stop-ai-slop-ignore-line infra/chmod-world-writable -- openshift arbitrary-uid fleet requires world-writable cache"],
  validFile: ["# stop-ai-slop-ignore-file infra/chmod-world-writable -- openshift arbitrary-uid fleet requires world-writable cache", "RUN chmod 777 /data"],
}

const WORKFLOW_POSITIVE = ["jobs:", "  x:", "    steps:", "      - run: |", "          chmod 777 \"$HOME/.apt-archives/partial\""]
const WORKFLOW_NEGATIVE_KEY = ["jobs:", "  x:", "    steps:", "      - uses: actions/checkout@v4", "        with:", "          chmod 777 /data"]
const WORKFLOW_NEGATIVE_SCRIPT = ["jobs:", "  x:", "    steps:", "      - uses: actions/github-script@v7", "        with:", "          script: |", "            chmod 777 /data"]

export default async function ({ check, runCli }) {
  const hits = (lines) => checkChmodWorldWritable("Dockerfile", lines.join("\n") + "\n")
  const positiveMisses = Object.entries(POSITIVES).filter(([name, lines]) => hits(lines).length !== 1).map(([name]) => name)
  check(
    "p7-chmod-worldwritable: octal/symbolic/umask формы ловятся, weak justification не освобождает",
    positiveMisses.length === 0,
    `missed: ${positiveMisses.join(", ") || "none"}`,
  )
  const negativeNoise = Object.entries(NEGATIVES).filter(([name, lines]) => hits(lines).length !== 0).map(([name]) => name)
  check(
    "p7-chmod-worldwritable: sticky/group-write/justified/suppressed формы не флагаются",
    negativeNoise.length === 0,
    `false positives: ${negativeNoise.join(", ") || "none"}`,
  )
  const diffHits = (lines) => checkChmodWorldWritable("Dockerfile", lines.join("\n") + "\n", { onlyLines: new Set(lines.map((_, i) => i + 1)) })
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
    "p7-chmod-worldwritable: diff-режим strict — reasonless/invalid директивы не подавляют, валидные подавляют",
    diffBad.length === 0,
    `mismatched: ${diffBad.join(", ") || "none"}`,
  )
  const wfLines = WORKFLOW_POSITIVE.join("\n") + "\n"
  const shellLines = workflowShellLines(wfLines.split("\n"))
  check(
    "p7-chmod-worldwritable: workflow run-блок сканируется",
    checkChmodWorldWritable(".github/workflows/x.yml", wfLines, { shellLines }).length === 1,
    "run-block chmod not flagged",
  )
  check(
    "p7-chmod-worldwritable: workflow non-run ключи и script: блоки не сканируются",
    checkChmodWorldWritable(".github/workflows/x.yml", WORKFLOW_NEGATIVE_KEY.join("\n") + "\n", { shellLines: workflowShellLines(WORKFLOW_NEGATIVE_KEY.join("\n").split("\n")) }).length === 0
      && checkChmodWorldWritable(".github/workflows/x.yml", WORKFLOW_NEGATIVE_SCRIPT.join("\n") + "\n", { shellLines: workflowShellLines(WORKFLOW_NEGATIVE_SCRIPT.join("\n").split("\n")) }).length === 0,
    "non-shell yaml content flagged",
  )
  check(
    "p7-chmod-worldwritable: filename routing — dockerfile/containerfile и shell-расширения в scope",
    ["Dockerfile", "dockerfile", "app.Dockerfile", "Dockerfile.dev", "deploy/Containerfile"].every((n) => isDockerfilePath(n))
      && !isDockerfilePath("docker-compose.yml") && !isDockerfilePath("Dockerfilex")
      && ["x.sh", "x.bash", "x.zsh", "deploy/x.sh"].every((n) => isShellScriptPath(n))
      && !isShellScriptPath("x.sh.txt") && !isShellScriptPath("Dockerfile"),
    "routing mismatch",
  )

  const work = mkdtempSync(join(tmpdir(), "slop-gate-p7cw-"))
  const dir = join(work, "cli")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "Dockerfile"), POSITIVES.dockerfileRun777.join("\n") + "\n")
  const scan = runCli([".", "--format=agent"], dir)
  check(
    "p7-chmod-worldwritable-cli: experimental finding репортится advisory в полном scan и не валит гейт",
    scan.status === 0 && scan.out.includes("infra/chmod-world-writable") && scan.out.includes("ADVISORY"),
    `exit ${scan.status}: ${scan.out.slice(0, 300)}`,
  )
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "experimentalRules: false\n")
  const off = runCli([".", "--format=agent"], dir)
  check(
    "p7-chmod-worldwritable-cli: experimentalRules: false отключает правило",
    off.status === 0 && !off.out.includes("infra/chmod-world-writable"),
    `exit ${off.status}: ${off.out.slice(0, 300)}`,
  )
}
