import { spawnSync } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
if (process.platform !== "linux") {
  console.log("node-zlib symbols: Linux-only nm check skipped")
} else {
  const build = "target/release/build"
  const dirs = readdirSync(build, { withFileTypes: true }).filter((entry) => entry.isDirectory() && (entry.name === "slop-prose" || entry.name.startsWith("slop-prose-")))
  const libs = dirs.flatMap((entry) => {
    const base = join(build, entry.name)
    const candidates = [join(base, "out", "libslop_node_deflate.a")]
    if (entry.name === "slop-prose") for (const hash of readdirSync(base, { withFileTypes: true })) if (hash.isDirectory()) candidates.push(join(base, hash.name, "out", "libslop_node_deflate.a"))
    return candidates.filter(existsSync)
  })
  if (!libs.length) throw new Error(`Node zlib static archive not found; build directories: ${readdirSync(build).join(", ")}`)
  for (const lib of libs) {
    const out = spawnSync("nm", ["-g", "--defined-only", lib], { encoding: "utf8" })
    if (out.error) throw out.error
    if (out.status !== 0) throw new Error(out.stderr)
    const symbols = out.stdout.split("\n").map((s) => /\b[ABCDGRSTVW] (\S+)$/.exec(s)?.[1]).filter(Boolean)
    const foreign = symbols.filter((s) => !s.startsWith("slop_node_"))
    if (!symbols.length || foreign.length) throw new Error(`${lib}: unprefixed symbols ${foreign.join(", ")}`)
  }
  console.log(`node-zlib symbols: ${libs.length} archive(s) use the private namespace`)
}
