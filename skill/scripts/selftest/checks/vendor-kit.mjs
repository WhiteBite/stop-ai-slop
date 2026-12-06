import { createHash } from "node:crypto"
import { lstatSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"

const VENDORED_DIRS = ["src", "types", "registry"]
const LOCKED_FILES = ["registry/harnesses.json", "registry/harnesses.schema.json"]
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
const hash = (path) => createHash("sha256").update(readFileSync(path, "utf8").replace(/\r\n/g, "\n")).digest("hex")

export function verifyVendor(vendorRoot) {
  const problems = []
  const readJson = (name) => {
    try {
      const file = join(vendorRoot, name)
      if (lstatSync(file).isSymbolicLink()) throw new Error("symlink")
      const value = JSON.parse(readFileSync(file, "utf8"))
      if (!object(value)) throw new Error("not an object")
      return value
    } catch {
      problems.push(`${name} отсутствует или не JSON-объект`)
      return null
    }
  }
  const manifest = readJson("manifest.json")
  const lock = readJson("harness-kit.lock")
  const registry = readJson("registry/harnesses.json")
  if (manifest && (manifest.kit !== "@whitebite/harness-kit" || !object(manifest.files) || typeof manifest.kitVersion !== "string" || typeof manifest.registryVersion !== "string")) {
    problems.push("manifest.json: некорректные files или версии")
  }
  if (lock && manifest) {
    if (lock.lockVersion !== 1 || lock.kitVersion !== manifest.kitVersion || lock.registryVersion !== manifest.registryVersion || lock.tag !== `v${manifest.kitVersion}`) {
      problems.push("harness-kit.lock: версия, tag или lockVersion не совпадают с manifest")
    }
    if (registry && (registry.registryVersion !== lock.registryVersion || registry.schemaVersion !== lock.schemaVersion)) {
      problems.push("harness-kit.lock: версия registry/schema не совпадает с registry")
    }
    if (!object(lock.files) || LOCKED_FILES.some((file) => lock.files[file] !== manifest.files?.[file])) {
      problems.push("harness-kit.lock: хеши registry/schema не совпадают с manifest")
    }
  }
  const walk = (dir, out) => {
    if (lstatSync(dir).isSymbolicLink()) throw new Error("symlink")
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry)
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) problems.push(`symlink в vendor/harness-kit: ${relative(vendorRoot, full)}`)
      else if (stat.isDirectory()) walk(full, out)
      else if (stat.isFile()) out.push(full)
      else problems.push(`необычный тип файла в vendor/harness-kit: ${relative(vendorRoot, full)}`)
    }
    return out
  }
  const onDisk = new Set()
  if (manifest && object(manifest.files)) {
    for (const dir of VENDORED_DIRS) {
      let files = []
      try { files = walk(join(vendorRoot, dir), []) } catch { problems.push(`каталог vendor/harness-kit/${dir} отсутствует или недоступен`) }
      for (const file of files) {
        const rel = relative(vendorRoot, file).split("\\").join("/")
        onDisk.add(rel)
        if (manifest.files[rel] === undefined) problems.push(`файл вне manifest.json: ${rel}`)
        else {
          try { if (hash(file) !== manifest.files[rel]) problems.push(`sha256 не совпадает с manifest.json: ${rel}`) }
          catch { problems.push(`не удалось прочитать vendor/harness-kit/${rel}`) }
        }
      }
    }
    for (const rel of Object.keys(manifest.files)) {
      if (!onDisk.has(rel)) problems.push(`запись manifest.json без файла: ${rel}`)
    }
  }
  return problems
}

export default async function ({ check, selfPath }) {
  const problems = verifyVendor(join(dirname(selfPath), "vendor", "harness-kit"))
  check("vendor-kit: vendored harness-kit и lock совпадают с manifest.json (sha256, LF)", problems.length === 0, problems.join("; "))
}
