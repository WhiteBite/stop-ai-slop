import { resolve } from "node:path"
import { CLI_SKIPPED_SEGMENTS, PROFILES, PROSE_PROFILES, profileFor } from "../profiles.mjs"
import { PLACEHOLDER_SKIP_PATH_RE } from "./reward.mjs"
import { MAX_SELECTED_FILES, addSelected, isExcludedPath, selectedPath, toRel, walkMatchingFiles } from "../runtime/paths.mjs"

export const SECRET_SHAPE_RES = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/, "PEM/OpenSSH private key block"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, "AWS access key ID"],
  [/\bghp_[A-Za-z0-9]{30,}\b/, "GitHub personal access token"],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}\b/, "GitHub fine-grained personal access token"],
  [/\bglpat-[A-Za-z0-9_-]{20}\b/, "GitLab personal access token"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, "Slack API token"],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}\b/, "Anthropic API key"],
  [/\bsk-[A-Za-z0-9][A-Za-z0-9_-]{19,}\b/, "OpenAI-style API key"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, "Google API key"],
  [/\bnpm_[A-Za-z0-9]{30,}\b/, "npm access token"],
  [/\bpypi-[A-Za-z0-9_-]{16,}\b/, "PyPI API token"],
]

export const SECRET_EXEMPT_RE =
  /example|sample|dummy|fake|placeholder|redacted|changeme|change[-_ ]?me|your[-_ ]|insert[-_ ]|replace[-_ ]|xxxxx|\*{3,}|<[^>]*>|\$\{?|\.\.\.|not[-_ ]?real|test[-_ ]?key|documentation|docs?\b/i

export function secretTokenExempt(token) {
  const t = token.trim()
  if (t.length < 12) return true
  if (SECRET_EXEMPT_RE.test(t)) return true
  const alnum = t.replace(/[^A-Za-z0-9]/g, "")
  if (alnum.length >= 8 && new Set(alnum).size === 1) return true
  return false
}

// PEM headers in string/regex literals are detector patterns, not keys; a real key carries base64 after the header
const BASE64_PAYLOAD_RE = /[A-Za-z0-9+/]{32,}={0,2}/
// line-context words that mark documentation/example material; token-shape exemptions stay in SECRET_EXEMPT_RE
const SECRET_CONTEXT_EXEMPT_RE = /\b(?:examples?|samples?|dummy|fake|placeholders?|redacted|not[-_ ]?real|test[-_ ]?keys?|documentation|docs?)\b/i

function pemIsPatternContext(raw, m) {
  if (m.index === 0 || !m[0].startsWith("-----BEGIN")) return false
  const before = raw.slice(0, m.index)
  if (!/["'`/]/.test(before)) return false
  return !BASE64_PAYLOAD_RE.test(raw.slice(m.index + m[0].length))
}

export function secretShapeInLine(raw) {
  if (SECRET_CONTEXT_EXEMPT_RE.test(raw)) return null
  for (const [re, label] of SECRET_SHAPE_RES) {
    const m = re.exec(raw)
    if (m === null || secretTokenExempt(m[0])) continue
    if (pemIsPatternContext(raw, m)) continue
    return label
  }
  return null
}

export const ENV_FILE_RE = /(?:^|\/)\.env(?:\.[A-Za-z0-9_-]+)?$/i
export const ENV_EXAMPLE_RE = /(?:^|\/)\.env\.(?:example|template|sample|dist|defaults?)$/i
export const GHA_WORKFLOW_RE = /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i
export const DOCKERFILE_RE = /(?:^|\/)(?:[^/]*\.)?(?:dockerfile|containerfile)(?:\.[^/]*)?$/i
export const DEP_MANIFEST_RE =
  /(?:^|\/)(?:package\.json|(?:requirements|constraints)[^/]*\.txt|requirements\/[^/]+\.txt|Pipfile)$/i
export const CARGO_MANIFEST_RE = /(?:^|\/)Cargo\.toml$/i
export const PYPROJECT_RE = /(?:^|\/)pyproject\.toml$/i

export const TRUST_TARGET_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]*)?|package\.json|(?:requirements|constraints)[^/]*\.txt|requirements\/[^/]+\.txt|Pipfile|Cargo\.toml|pyproject\.toml)$/i

export function isTrustTarget(rel) {
  return TRUST_TARGET_RE.test(String(rel).replaceAll("\\", "/"))
}

export const GHA_USES_RE = /^\s*-?\s*uses:\s*(\S+)/
export const GHA_SHA_RE = /^[0-9a-f]{40}$/i
export const GHA_PERMS_RE = /^\s*permissions:\s*write-all\b/

export const ENV_ASSIGN_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\S.*?)\s*$/
export const ENV_SECRET_KEY_RE = /(?:KEY|SECRET|TOKEN|PASS|PWD|CREDENTIAL|PRIVATE|AUTH)/i
export const ENV_PLACEHOLDER_RE =
  /^(?:|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^>]*>|\*+|x+|your[-_ ].*|change[-_ ].*|example.*|sample.*|test.*|dummy.*|fake.*|placeholder.*|redacted.*|none|null|true|false|\d+)$/i
export const ENV_CRED_URL_RE = /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^@\s/]+@/i

function envAssignmentSecretish(key, value) {
  const v = value.trim().replace(/^['"]|['"]$/g, "")
  if (v === "" || ENV_PLACEHOLDER_RE.test(v)) return false
  if (ENV_CRED_URL_RE.test(v)) return true
  return ENV_SECRET_KEY_RE.test(key)
}

export const K8S_KEY_RES = [
  [/(^|\s)privileged:\s*true\s*(?:#.*)?$/, "privileged: true"],
  [/(^|\s)hostNetwork:\s*true\s*(?:#.*)?$/, "hostNetwork: true"],
  [/(^|\s)hostPID:\s*true\s*(?:#.*)?$/, "hostPID: true"],
  [/(^|\s)hostIPC:\s*true\s*(?:#.*)?$/, "hostIPC: true"],
  [/(^|\s)runAsUser:\s*"?0"?\s*(?:#.*)?$/, "runAsUser: 0"],
  [/(^|\s)allowPrivilegeEscalation:\s*true\s*(?:#.*)?$/, "allowPrivilegeEscalation: true"],
]

export const DOCKER_USER_RE = /^\s*USER\s+(\S+)/i
export const DOCKER_FROM_RE = /^\s*FROM\s+(.+)$/i
export const DOCKER_SHELL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:env\s+)?(?:ba|z|da)?sh\b/i

function dockerImageRef(rest) {
  const tokens = rest.trim().split(/\s+/).filter((t) => !t.startsWith("--"))
  return tokens[0] ?? ""
}

function dockerImageMutable(image) {
  if (image === "" || image.includes("$") || image === "scratch") return null
  if (/@[0-9a-f]{7,64}$/i.test(image)) return null
  const lastSeg = image.slice(image.lastIndexOf("/") + 1)
  const at = lastSeg.lastIndexOf(":")
  if (at === -1) return `untagged base image "${image}"`
  if (lastSeg.slice(at + 1) === "latest") return `base image "${image}" uses :latest`
  return null
}

export const NPM_DEP_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
export const NPM_SECTION_RE = /^"([^"]+)"\s*:\s*\{/
export const NPM_KV_RE = /^"([^"]+)"\s*:\s*"([^"]*)"/
export const GIT_URL_RE = /^(?:git\+|git@|github:|gitlab:|bitbucket:|[\w.-]+\/[\w.-]+(?:#|$))/i
export const REMOTE_TARBALL_RE = /^https?:\/\/\S+\.(?:tgz|tar\.gz|tar\.bz2|zip)(?:[?#]|$)/i
export const GIT_SHA_RE = /#[0-9a-f]{40}\b/i

function depSpecMutable(spec, kind) {
  const s = spec.trim().replace(/^['"]|['"]$/g, "")
  if (s === "") return null
  if (kind === "npm") {
    if (/^(?:\*|x|X|latest)$/.test(s)) return `mutable version "${s}"`
    if (REMOTE_TARBALL_RE.test(s)) return `remote tarball dependency "${s}"`
    if (GIT_URL_RE.test(s)) {
      if (GIT_SHA_RE.test(s)) return null
      return `git dependency without commit SHA "${s}"`
    }
    return null
  }
  if (kind === "python") {
    if (/git\+https?:\/\//i.test(s) && !GIT_SHA_RE.test(s)) return `mutable git dependency "${s}"`
    if (REMOTE_TARBALL_RE.test(s)) return `remote tarball dependency "${s}"`
    const at = s.indexOf(" @ ")
    if (at !== -1 && /(?:git\+|https?:\/\/)/i.test(s.slice(at + 3)) && !GIT_SHA_RE.test(s)) {
      return `mutable direct reference "${s}"`
    }
    if (/\bgit\s*=/.test(s) && !/(?:rev|commit)\s*=\s*["'][0-9a-f]{40}["']/i.test(s)) {
      return `git dependency without commit SHA`
    }
    if (/version\s*=\s*["']\*["']/.test(s)) return `mutable version "*"`
    if (/^(?:\*|latest|x)$/i.test(s)) return `mutable version "${s}"`
    return null
  }
  if (kind === "cargo") {
    if (/^\*$/.test(s)) return `mutable version "*"`
    if (/\bgit\s*=/.test(s)) {
      if (/\brev\s*=\s*"[0-9a-f]{40}"/i.test(s)) return null
      return `git dependency without rev commit SHA`
    }
    return null
  }
  return null
}

function checkPackageJson(lines, push) {
  let inSection = false
  let depth = 0
  let sectionOpenDepth = -1
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const t = raw.trim()
    if (!inSection) {
      const m = NPM_SECTION_RE.exec(t)
      const openDepth = depth
      for (const ch of raw) {
        if (ch === "{") depth++
        else if (ch === "}") depth--
      }
      if (m !== null && NPM_DEP_SECTIONS.includes(m[1])) {
        inSection = true
        sectionOpenDepth = openDepth
      }
      continue
    }
    const kv = NPM_KV_RE.exec(t)
    if (kv !== null) {
      const why = depSpecMutable(kv[2], "npm")
      if (why !== null) push(i, `${why} (${kv[1]})`)
    }
    for (const ch of raw) {
      if (ch === "{") depth++
      else if (ch === "}") depth--
    }
    if (depth <= sectionOpenDepth) inSection = false
  }
}

export const TOML_SECTION_RE = /^\s*\[([^\]]+)\]/
export const TOML_DEP_SECTION_RE = /(?:^|\.)(?:dev-|build-)?dependencies$|^dependencies$/i
export const TOML_TARGET_DEP_RE = /^target\..*\.dependencies$/i
export const TOML_KV_RE = /^[A-Za-z0-9_-]+\s*=\s*(.+)$/
export const PY_DEPS_ARRAY_RE = /(?:^|\s)(?:optional-)?dependencies\s*=\s*\[/
export const QUOTED_ITEM_RE = /"([^"]+)"|'([^']+)'/g
export const REQ_FILE_RE = /(?:^|\/)(?:requirements|constraints)[^/]*\.txt$|(?:^|\/)requirements\/[^/]+\.txt$/i
export const NPM_MANIFEST_RE = /(?:^|\/)package\.json$/i
export const PIPFILE_RE = /(?:^|\/)Pipfile$/i
export const PIPFILE_KV_RE = /^[^=]+=\"?([^\"]+)\"?$/

function checkTomlDeps(lines, kind, push) {
  let section = ""
  let inDeps = false
  let inArray = false
  const checkItem = (i, item) => {
    const s = item.trim().replace(/^['"]|['"],?\s*$/g, "")
    if (s === "") return
    const why = depSpecMutable(s, kind)
    if (why !== null) push(i, why)
  }
  for (let i = 0; i < lines.length; i++) {
    const t = (lines[i] ?? "").trim()
    const sec = TOML_SECTION_RE.exec(t)
    if (sec !== null) {
      section = sec[1].replace(/^['"]|['"]$/g, "")
      inDeps = TOML_DEP_SECTION_RE.test(section) || TOML_TARGET_DEP_RE.test(section)
      inArray = false
      continue
    }
    if (t === "" || t.startsWith("#")) continue
    if (inArray) {
      for (const m of t.matchAll(QUOTED_ITEM_RE)) checkItem(i, m[1] ?? m[2])
      if (t.includes("]")) inArray = false
      continue
    }
    if (kind === "python" && section === "project" && PY_DEPS_ARRAY_RE.test(t)) {
      const inner = t.slice(t.indexOf("[") + 1)
      const closed = inner.includes("]")
      const body = closed ? inner.slice(0, inner.indexOf("]")) : inner
      for (const m of body.matchAll(QUOTED_ITEM_RE)) checkItem(i, m[1] ?? m[2])
      inArray = !closed
      continue
    }
    if (!inDeps) continue
    const kv = TOML_KV_RE.exec(t)
    if (kv === null) continue
    const name = kv[0].split("=")[0].trim()
    const why = depSpecMutable(kv[1], kind)
    if (why !== null) push(i, `${why} (${name})`)
  }
}

function checkRequirements(lines, push) {
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const t = raw.trim()
    if (t === "" || t.startsWith("#")) continue
    let spec = t
    if (/^(?:-e|--editable)\s+/.test(spec)) spec = spec.replace(/^(?:-e|--editable)\s+/, "")
    else if (spec.startsWith("-")) continue
    if (/git\+/i.test(spec) && !GIT_SHA_RE.test(spec)) {
      push(i, `mutable git dependency "${spec.slice(0, 60)}"`)
    } else if (REMOTE_TARBALL_RE.test(spec)) {
      push(i, `remote tarball dependency "${spec.slice(0, 60)}"`)
    }
  }
}

export function checkTrustFile(normRel, lines, opts = {}) {
  const rel = String(normRel).replaceAll("\\", "/")
  const base = rel.split("/").pop() ?? rel
  const allowedLines = opts.onlyLines instanceof Set ? opts.onlyLines : null
  const isSuppressed = opts.isSuppressed ?? (() => false)
  const findings = []
  const push = (rule, severity, lineIdx, reason) => {
    const lineNo = lineIdx + 1
    if (allowedLines !== null && !allowedLines.has(lineNo)) return
    if (isSuppressed(lineIdx, rule)) return
    findings.push({ rel, rule, severity, lineNo, lines: [lines[lineIdx] ?? ""], reason })
  }

  const profile = profileFor(rel) ?? PROFILES.legacy
  const isEnvFile = ENV_FILE_RE.test(rel)
  const scanSecrets = !PROSE_PROFILES.has(profile) && !ENV_EXAMPLE_RE.test(rel) && !PLACEHOLDER_SKIP_PATH_RE.test(rel) && !isEnvFile
  const isEnv = isEnvFile && !ENV_EXAMPLE_RE.test(rel)
  const isGha = GHA_WORKFLOW_RE.test(rel)
  const isDocker = DOCKERFILE_RE.test(base)
  const isCargo = CARGO_MANIFEST_RE.test(rel)
  const isPyproject = PYPROJECT_RE.test(rel)
  const isRequirements = REQ_FILE_RE.test(rel)
  const isNpm = NPM_MANIFEST_RE.test(rel)
  const isPipfile = PIPFILE_RE.test(rel)

  const looksK8s =
    /\.ya?ml$/i.test(rel) &&
    lines.some((l) => /^apiVersion\s*:/m.test(l)) &&
    lines.some((l) => /^kind\s*:/m.test(l))

  let lastFrom = -1
  let userRootLine = -1
  let userAnyAfterFrom = false
  if (isDocker) {
    for (let i = 0; i < lines.length; i++) {
      const m = DOCKER_FROM_RE.exec(lines[i] ?? "")
      if (m !== null) {
        lastFrom = i
        userAnyAfterFrom = false
      } else if (lastFrom !== -1) {
        const u = DOCKER_USER_RE.exec(lines[i] ?? "")
        if (u !== null) {
          userAnyAfterFrom = true
          if (u[1] === "root") userRootLine = i
        }
      }
    }
  }

  let envFlagged = false
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const t = raw.trim()
    if (t === "") continue

    if (scanSecrets) {
      const label = secretShapeInLine(raw)
      if (label !== null) push("integrity/secret-shape", "error", i, `possible ${label} committed to source`)
    }

    if (isEnv && !envFlagged) {
      const m = ENV_ASSIGN_RE.exec(raw)
      if (m !== null && envAssignmentSecretish(m[1], m[2])) {
        envFlagged = true
        push("integrity/committed-env", "error", i, "committed env file contains secret-looking assignment(s)")
      }
    }

    if (isGha) {
      const u = GHA_USES_RE.exec(raw)
      if (u !== null) {
        const ref = u[1]
        if (!ref.startsWith("./") && !ref.startsWith("docker://")) {
          const at = ref.lastIndexOf("@")
          const pinned = at !== -1 && GHA_SHA_RE.test(ref.slice(at + 1))
          if (!pinned) push("integrity/gha-unpinned", "warning", i, `action ref "${ref}" is not pinned to a 40-char commit SHA`)
        }
      } else if (GHA_PERMS_RE.test(raw)) {
        push("integrity/gha-unpinned", "error", i, "workflow grants write-all permissions")
      }
    }

    if (isDocker) {
      if (DOCKER_SHELL_PIPE_RE.test(raw)) {
        push("integrity/dockerfile-root", "error", i, "curl/wget piped to shell in Dockerfile")
      }
      const f = DOCKER_FROM_RE.exec(raw)
      if (f !== null) {
        const why = dockerImageMutable(dockerImageRef(f[1]))
        if (why !== null) push("integrity/dockerfile-root", "warning", i, why)
      }
      const usr = DOCKER_USER_RE.exec(raw)
      if (usr !== null && usr[1] === "root") {
        push("integrity/dockerfile-root", "warning", i, "explicit USER root in Dockerfile")
      }
    }

    if (looksK8s) {
      for (const [re, label] of K8S_KEY_RES) {
        if (re.test(t)) {
          push("integrity/k8s-privileged", label === "runAsUser: 0" ? "warning" : "error", i, `Kubernetes manifest sets ${label}`)
          break
        }
      }
    }
  }

  if (isDocker && lastFrom !== -1 && userRootLine === -1 && !userAnyAfterFrom) {
    push("integrity/dockerfile-root", "warning", lastFrom, "no USER instruction in final stage (runs as root)")
  }

  if (isNpm) {
    checkPackageJson(lines, (i, reason) => push("integrity/dep-mutable", "warning", i, reason))
  } else if (isCargo || isPyproject) {
    checkTomlDeps(lines, isCargo ? "cargo" : "python", (i, reason) => push("integrity/dep-mutable", "warning", i, reason))
  } else if (isRequirements) {
    checkRequirements(lines, (i, reason) => push("integrity/dep-mutable", "warning", i, reason))
  } else if (isPipfile) {
    for (let i = 0; i < lines.length; i++) {
      const t = (lines[i] ?? "").trim()
      if (t === "" || t.startsWith("#") || t.startsWith("[")) continue
      const m = /^[^=]+="?([^"]+)"?$/.exec(t)
      if (m !== null) {
        const why = depSpecMutable(m[1], "python")
        if (why !== null) push("integrity/dep-mutable", "warning", i, `${why} (${t.split("=")[0].trim()})`)
      }
    }
  }

  return findings
}

export function collectTrustFiles(paths, root, excludePaths = []) {
  if (paths.length > MAX_SELECTED_FILES) throw new Error("selection exceeds 10000 files")
  const out = new Set()
  const dirs = []
  for (const p of paths) {
    const abs = resolve(root, p)
    const info = selectedPath(abs)
    const rel = toRel(root, abs)
    if (isExcludedPath(rel, excludePaths)) continue
    if (info.isDirectory()) dirs.push(abs)
    else if (isTrustTarget(rel)) addSelected(out, abs)
  }
  return [...walkMatchingFiles(dirs, root, (rel) => isTrustTarget(rel), excludePaths, CLI_SKIPPED_SEGMENTS, out)].sort()
}
