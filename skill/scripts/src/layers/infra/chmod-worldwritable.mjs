import { collectLineFindings, justificationPresent } from "./friction.mjs"

export const RULE_ID = "infra/chmod-world-writable"

// mirrors DOCKERFILE_RE in integrity/trust.mjs; duplicated so the infra layer stays self-contained
const DOCKERFILE_PATH_RE = /(?:^|\/)(?:[^/]*\.)?(?:dockerfile|containerfile)(?:\.[^/]*)?$/i
export const isDockerfilePath = (rel) => DOCKERFILE_PATH_RE.test(String(rel).replaceAll("\\", "/"))

const SHELL_SCRIPT_RE = /\.(?:ba|z)?sh$/i
export const isShellScriptPath = (rel) => SHELL_SCRIPT_RE.test(String(rel).replaceAll("\\", "/"))

// sticky bit means the standard shared-tmp idiom (1777), which is the correct way to do world-writable scratch
const otherWriteOctal = (digits) => {
  if (!/^[0-7]{3,4}$/.test(digits)) return false
  const mode = Number.parseInt(digits, 8)
  if ((mode & 0o1000) !== 0) return false
  return (mode & 0o002) !== 0
}

// symbolic clause: explicit who containing a/o with a write perm; bare +w is umask-masked, not reliably world-writable
const symbolicWorldWrite = (mode) => {
  for (const clause of mode.split(",")) {
    const m = /^([augo]+)[+=]([rwxXst]+)$/.exec(clause.trim())
    if (m === null) continue
    if ((m[1].includes("a") || m[1].includes("o")) && m[2].includes("w")) return true
  }
  return false
}

export const modeIsWorldWritable = (token) => otherWriteOctal(token) || symbolicWorldWrite(token)

// chmod-ing /dev/stdout|stderr (the bitnami non-root logging idiom) touches no filesystem object — not the defect class
const DEV_STD_REF_RE = /"?\$\(\s*readlink\s+[^\s)]*\/dev\/std(?:out|err)\s*\)"?|"?\/dev\/std(?:out|err)"?/g
const targetsOnlyDevStd = (rest) => {
  const stripped = rest.replace(DEV_STD_REF_RE, " ").split(/\s+/).filter((t) => t !== "" && !t.startsWith("-") && !/^["()]+$/.test(t))
  return stripped.length === 0
}

const TOKEN_RE = /[^\s;&|()]+/g

// lexical scan: chmod inside quotes or heredoc prose is an accepted FP residual, friction/directives carry it
const chmodInvocation = (line) => {
  const tokens = []
  for (const m of line.matchAll(TOKEN_RE)) tokens.push({ tok: m[0], end: m.index + m[0].length })
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].tok !== "chmod") continue
    let indirect = false
    let j = i + 1
    while (j < tokens.length && tokens[j].tok.startsWith("-")) {
      if (tokens[j].tok.startsWith("--reference")) indirect = true
      j++
    }
    if (indirect) continue
    if (j < tokens.length) return { mode: tokens[j].tok, rest: line.slice(tokens[j].end) }
  }
  return null
}

const UMASK_RE = /\bumask\s+0{2,4}\b/

// friction model: comment must name the constraint class itself; topical tokens never count toward the content minimum
const CONSTRAINT_RE = /\bopenshift\b|\barbitrary[\s-]uid|\brandom[\s-]uid|\brootless\b|\bvolume\b|\bmount\b|\bownership\b/i
const CONSTRAINT_PLACEHOLDERS = new Set([
  "chmod", "umask", "permissions", "permission", "perms", "mode", "world", "writable", "write",
  "docker", "container", "dockerfile", "openshift", "rootless", "uid", "arbitrary", "random", "volume", "mount", "ownership",
])
const frictionExempt = (lines, idx) => justificationPresent(lines, idx, CONSTRAINT_RE, CONSTRAINT_PLACEHOLDERS)

const RUN_KEY_RE = /^(\s*)(?:-\s+)?run\s*:\s*(.*)$/
const BLOCK_SCALAR_RE = /^[|>]/

// indentation-tracked extraction of `run:` block contents; `script:` is JS, not shell, and stays out
export function workflowShellLines(lines) {
  const shell = new Set()
  for (let i = 0; i < lines.length; i++) {
    const km = RUN_KEY_RE.exec(lines[i] ?? "")
    if (km === null) continue
    const keyIndent = km[1].length
    const inline = km[2]
    if (inline !== "" && !BLOCK_SCALAR_RE.test(inline.trimStart())) {
      shell.add(i + 1)
      continue
    }
    let contentIndent = -1
    for (let k = i + 1; k < lines.length; k++) {
      const raw = lines[k] ?? ""
      if (raw.trim() === "") continue
      const indent = raw.length - raw.trimStart().length
      if (indent <= keyIndent) break
      if (contentIndent === -1) contentIndent = indent
      if (indent < contentIndent) break
      shell.add(k + 1)
    }
  }
  return shell
}

export function checkChmodWorldWritable(rel, text, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  // U+FEFF survives input decoding as a character; strip a leading one
  const lines = text.replaceAll("\r\n", "\n").replace(/^\uFEFF/, "").split("\n")
  const onlyLines = opts.onlyLines instanceof Set ? opts.onlyLines : null
  const shellLines = opts.shellLines instanceof Set ? opts.shellLines : null
  return collectLineFindings({
    rel: normRel,
    lines,
    ruleId: RULE_ID,
    onlyLines,
    hitAt: (raw, i) => {
      if (raw.trimStart().startsWith("#")) return null
      if (shellLines !== null && !shellLines.has(i + 1)) return null
      if (UMASK_RE.test(raw)) return { umask: true }
      const invocation = chmodInvocation(raw)
      if (invocation !== null && modeIsWorldWritable(invocation.mode) && !targetsOnlyDevStd(invocation.rest)) return invocation
      return null
    },
    reasonAt: (hit) => hit.umask === true
      ? "umask 000 makes every created file world-writable"
      : `chmod mode ${hit.mode} grants write access to all users`,
    friction: frictionExempt,
  })
}
