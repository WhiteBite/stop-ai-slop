import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkComposeObsoleteVersion, isComposeFilePath } from "../../src/layers/infra/checks.mjs"

const POSITIVES = {
  basic: ["version: \"3.8\"", "services:", "  web:", "    image: nginx"],
  singleQuote: ["version: '3'", "services:", "  x:", "    image: y"],
  bareNumber: ["version: 3", "services: {}"],
  v2Legacy: ["version: \"2.4\"", "services: {}"],
  emptyValue: ["version:", "services: {}"],
  afterDocMarker: ["---", "version: \"3.8\"", "services: {}"],
  afterHeaderComments: ["# production stack", "# owned by platform team", "version: \"3.8\"", "services: {}"],
  trailingWhitespace: ["version: \"3.8\"   ", "services: {}"],
  secondDocument: ["services: {}", "---", "version: \"3.8\"", "services: {}"],
  weakTrailing: ["version: \"3.8\" # legacy", "services: {}"],
  weakAbove: ["# needed", "version: \"3.8\"", "services: {}"],
  blankBreaksJustification: ["# pinned for docker-compose v1 hosts in the east datacenter", "", "version: \"2.4\"", "services: {}"],
  quotedKey: ["\"version\": \"3.8\"", "services: {}"],
  quotedKeySingle: ["'version': '3'", "services: {}"],
}

const NEGATIVES = {
  noVersion: ["name: mystack", "services:", "  web:", "    image: nginx"],
  nestedVersion: ["services:", "  web:", "    image: x", "    version: 3"],
  extensionKey: ["x-version: \"3.8\"", "services: {}"],
  justifiedAbove: ["# pinned for docker-compose v1 hosts in the east datacenter", "version: \"2.4\"", "services: {}"],
  justifiedTrailing: ["version: \"2.4\" # pinned for docker-compose v1 hosts in the east datacenter", "services: {}"],
  suppressLine: ["version: \"3.8\" # stop-ai-slop-ignore-line infra/compose-obsolete-version", "services: {}"],
  suppressNextLine: ["# stop-ai-slop-ignore-next-line infra/compose-obsolete-version", "version: \"3.8\"", "services: {}"],
  suppressFile: ["# stop-ai-slop-ignore-file infra/compose-obsolete-version -- legacy v1 fleet", "version: \"3.8\"", "services: {}"],
  versionInStringValue: ["services:", "  web:", "    image: x", "    labels:", "      - \"version: 3.8\""],
}

const COMPOSE_NAMES = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml", "docker-compose.prod.yml", "docker-compose.override.yaml", "compose.override.yml", "deploy/compose.yml"]
const NON_COMPOSE_NAMES = ["values.yaml", "Chart.yaml", "compose-schema.yml.notyaml", "my-compose-notes.yml", "docker-compose.yml.j2"]

export default async function ({ check, runCli }) {
  const hits = (lines) => checkComposeObsoleteVersion("docker-compose.yml", lines.join("\n") + "\n")
  const positiveMisses = Object.entries(POSITIVES).filter(([name, lines]) => hits(lines).length !== 1).map(([name]) => name)
  check(
    "p7-compose-version: top-level version key ловится во всех формах, weak justification не освобождает",
    positiveMisses.length === 0,
    `missed: ${positiveMisses.join(", ") || "none"}`,
  )
  const negativeNoise = Object.entries(NEGATIVES).filter(([name, lines]) => hits(lines).length !== 0).map(([name]) => name)
  check(
    "p7-compose-version: nested/extension/justified/suppressed формы не флагаются",
    negativeNoise.length === 0,
    `false positives: ${negativeNoise.join(", ") || "none"}`,
  )
  check(
    "p7-compose-version: filename routing — официальные и override-имена compose в scope, прочие yaml вне",
    COMPOSE_NAMES.every((n) => isComposeFilePath(n)) && NON_COMPOSE_NAMES.every((n) => !isComposeFilePath(n)),
    `compose=${COMPOSE_NAMES.filter((n) => !isComposeFilePath(n)).join(",")} noncompose=${NON_COMPOSE_NAMES.filter((n) => isComposeFilePath(n)).join(",")}`,
  )

  const work = mkdtempSync(join(tmpdir(), "slop-gate-p7cv-"))
  const dir = join(work, "cli")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "docker-compose.yml"), POSITIVES.basic.join("\n") + "\n")
  const scan = runCli([".", "--format=agent"], dir)
  check(
    "p7-compose-version-cli: experimental finding репортится advisory в полном scan и не валит гейт",
    scan.status === 0 && scan.out.includes("infra/compose-obsolete-version") && scan.out.includes("ADVISORY"),
    `exit ${scan.status}: ${scan.out.slice(0, 300)}`,
  )
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "experimentalRules: false\n")
  const off = runCli([".", "--format=agent"], dir)
  check(
    "p7-compose-version-cli: experimentalRules: false отключает правило",
    off.status === 0 && !off.out.includes("infra/compose-obsolete-version"),
    `exit ${off.status}: ${off.out.slice(0, 300)}`,
  )
}
