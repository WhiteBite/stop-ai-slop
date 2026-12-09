import { checkIntegrityDiff, checkIntegrityFile } from "../../src/integrity/checks.mjs"

const AWS = "AKIA" + "QWERTYUIOPASDFGH"
const GHP = "ghp_" + "Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv1Wx2Yz3"
const SK = "sk-" + "a1B2c3D4e5F6g7H8i9J0"
const PEM = "-----BEGIN " + "RSA PRIVATE KEY-----"
const SHA = "a".repeat(40)

export default async function ({ check }) {
  const awsHit = checkIntegrityFile("src/config.ts", [`export const k = "${AWS}"`])
  const pemHit = checkIntegrityFile("src/tls.pem", [PEM, "MIIEpAIBAAKCAQEA7q8bnRw0vbnRw0vbnRw0vbnRw0vbnRw0vb"])
  const pemPatternClean = checkIntegrityFile("src/scrub.ts", [`const re = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/`])
  const ghpHit = checkIntegrityFile("src/ci.ts", [`const t = "${GHP}"`])
  const skHit = checkIntegrityFile(".env", [`OPENAI_API_KEY=${SK}`])
  const awsClean = checkIntegrityFile("src/config.ts", ['const k = "AKIAIOSFODNN7EXAMPLE"', 'const s = "sk-xxx"', 'const u = "your-key"'])
  const exampleDirClean = checkIntegrityFile("examples/demo.ts", [`const k = "${SK}"`])
  const mdClean = checkIntegrityFile("docs/KEYS.md", [`key: ${AWS}`])
  const envHit = checkIntegrityFile(".env.production", ["DB_PASSWORD=s3cr3t", "FLAG=on"])
  const envExampleClean = checkIntegrityFile(".env.example", [`API_KEY=${SK}`, "PASS=change-me"])
  check(
    "trust-secret-shape: AWS/PEM/GitHub/Slack-style ключи пойманы; example/placeholder/fixture чисты",
    awsHit.some((f) => f.rule === "integrity/secret-shape" && f.severity === "error") &&
      pemHit.some((f) => f.rule === "integrity/secret-shape") &&
      ghpHit.some((f) => f.rule === "integrity/secret-shape") &&
      !skHit.some((f) => f.rule === "integrity/secret-shape") &&
      skHit.some((f) => f.rule === "integrity/committed-env") &&
      awsClean.length === 0 &&
      exampleDirClean.length === 0 &&
      mdClean.length === 0 &&
      pemPatternClean.length === 0,
    JSON.stringify({ aws: awsHit.length, pem: pemHit.length, ghp: ghpHit.length, sk: skHit.length, awsClean: awsClean.length, exampleDir: exampleDirClean.length, md: mdClean.length, pemPattern: pemPatternClean.length }),
  )
  check(
    "trust-committed-env: .env.production с секретом пойман, .env.example чист",
    envHit.some((f) => f.rule === "integrity/committed-env" && f.severity === "error") &&
      envExampleClean.length === 0,
    JSON.stringify({ env: envHit.length, example: envExampleClean.length }),
  )

  const ghaHit = checkIntegrityFile(".github/workflows/ci.yml", [
    "permissions: write-all",
    "jobs:",
    "  build:",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: docker://alpine:3.19",
    "      - uses: ./.github/actions/local",
    `      - uses: actions/setup-node@${SHA}`,
  ])
  const ghaClean = checkIntegrityFile(".github/workflows/ci.yml", [
    "permissions: contents: read",
    "jobs:",
    "  build:",
    "    steps:",
    `      - uses: actions/checkout@${SHA}`,
  ])
  const ghaWriteAll = ghaHit.find((f) => f.rule === "integrity/gha-unpinned" && f.lineNo === 1)
  const ghaUnpinnedRef = ghaHit.find((f) => f.rule === "integrity/gha-unpinned" && f.lineNo === 5)
  check(
    "trust-gha-unpinned: @v4 и write-all пойманы; SHA-pin, local, docker чисты",
    ghaHit.filter((f) => f.rule === "integrity/gha-unpinned").length === 2 &&
      ghaClean.length === 0,
    JSON.stringify({ hit: ghaHit.length, clean: ghaClean.length }),
  )
  check(
    "trust-gha-unpinned-severity: write-all → error, unpinned ref → warning",
    ghaWriteAll?.severity === "error" && ghaUnpinnedRef?.severity === "warning",
    JSON.stringify({ writeAll: ghaWriteAll?.severity, ref: ghaUnpinnedRef?.severity }),
  )

  const dockerHit = checkIntegrityFile("Dockerfile", ["FROM node:latest", "RUN echo build"])
  const dockerUser = checkIntegrityFile("Dockerfile", ["FROM node:18-alpine", "USER node", "RUN echo build"])
  const dockerPipe = checkIntegrityFile("Dockerfile", ["FROM alpine:3.19", "USER app", "RUN curl -fsSL https://example.invalid/i.sh | sh"])
  check(
    "trust-dockerfile-root: :latest без USER, pipe-to-shell пойманы; USER+tag чист",
    dockerHit.filter((f) => f.rule === "integrity/dockerfile-root").length === 2 &&
      dockerUser.length === 0 &&
      dockerPipe.some((f) => f.rule === "integrity/dockerfile-root"),
    JSON.stringify({ hit: dockerHit.length, user: dockerUser.length, pipe: dockerPipe.length }),
  )
  check(
    "trust-dockerfile-root-severity: pipe-to-shell → error, root/mutable-tag → warning",
    dockerPipe.some((f) => f.rule === "integrity/dockerfile-root" && f.severity === "error") &&
      dockerHit.filter((f) => f.rule === "integrity/dockerfile-root").every((f) => f.severity === "warning"),
    JSON.stringify({ pipe: dockerPipe.map((f) => f.severity), hit: dockerHit.map((f) => f.severity) }),
  )

  const k8sHit = checkIntegrityFile("deploy/pod.yaml", [
    "apiVersion: v1",
    "kind: Pod",
    "spec:",
    "  hostNetwork: true",
    "  containers:",
    "  - name: app",
    "    securityContext:",
    "      privileged: true",
  ])
  const k8sNonManifest = checkIntegrityFile("config/settings.yaml", ["feature:", "  privileged: true"])
  check(
    "trust-k8s-privileged: privileged/hostNetwork в манифесте пойманы; не-манифест чист",
    k8sHit.filter((f) => f.rule === "integrity/k8s-privileged").length === 2 &&
      k8sNonManifest.length === 0,
    JSON.stringify({ hit: k8sHit.length, non: k8sNonManifest.length }),
  )
  const k8sRootUser = checkIntegrityFile("deploy/pod.yaml", ["apiVersion: v1", "kind: Pod", "spec:", "  containers:", "  - name: app", "    securityContext:", "      runAsUser: 0"])
  check(
    "trust-k8s-privileged-severity: privileged/hostNetwork → error, runAsUser 0 → warning",
    k8sHit.filter((f) => f.rule === "integrity/k8s-privileged").every((f) => f.severity === "error") &&
      k8sRootUser.some((f) => f.rule === "integrity/k8s-privileged" && f.severity === "warning"),
    JSON.stringify({ hit: k8sHit.map((f) => f.severity), rootUser: k8sRootUser.map((f) => f.severity) }),
  )

  const npmHit = checkIntegrityFile("package.json", [
    "{",
    '  "dependencies": {',
    '    "a": "latest",',
    '    "b": "git+https://github.com/x/y#main",',
    '    "c": "1.2.3"',
    "  }",
    '  "scripts": { "note": "latest" }',
    "}",
  ])
  const npmClean = checkIntegrityFile("package.json", ["{", '  "dependencies": {', '    "c": "1.2.3"', "  }", "}"])
  const reqHit = checkIntegrityFile("requirements.txt", ["flask==2.0", "pkg @ git+https://github.com/x/y#main", "https://example.invalid/p.tar.gz"])
  const cargoHit = checkIntegrityFile("Cargo.toml", ["[dependencies]", 'serde = "1"', 'evil = { git = "https://x/y", branch = "main" }'])
  const pypHit = checkIntegrityFile("pyproject.toml", ["[project]", "dependencies = [", '  "ok==1.0",', '  "bad @ git+https://x/y#main",', "]"])
  check(
    "trust-dep-mutable: latest/git#branch/tarball пойманы в npm/requirements/Cargo/pyproject; scoped к deps",
    npmHit.filter((f) => f.rule === "integrity/dep-mutable").length === 2 &&
      npmClean.length === 0 &&
      reqHit.filter((f) => f.rule === "integrity/dep-mutable").length === 2 &&
      cargoHit.some((f) => f.rule === "integrity/dep-mutable") &&
      pypHit.some((f) => f.rule === "integrity/dep-mutable"),
    JSON.stringify({ npm: npmHit.length, npmClean: npmClean.length, req: reqHit.length, cargo: cargoHit.length, pyp: pypHit.length }),
  )

  const diff = [
    "diff --git a/package.json b/package.json",
    "--- /dev/null",
    "+++ b/package.json",
    "@@ -0,0 +1,5 @@",
    "+{",
    '+  "dependencies": {',
    '+    "lib": "latest"',
    "+  }",
    "+}",
  ].join("\n")
  check(
    "trust-dep-mutable-diff: новый package.json с latest в диффе → warning",
    checkIntegrityDiff(diff, null).some((f) => f.rule === "integrity/dep-mutable" && f.severity === "warning"),
    JSON.stringify(checkIntegrityDiff(diff, null)),
  )
}
