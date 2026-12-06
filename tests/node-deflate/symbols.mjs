import { spawnSync } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
if (process.platform !== "linux") {
  console.log("node-zlib symbols: Linux-only nm check skipped")
} else {
  const build = "target/release/build"
  const libs = readdirSync(build).filter((d) => d.startsWith("slop-prose-")).map((d) => join(build, d, "out", "libslop_node_deflate.a")).filter(existsSync)
  if (!libs.length) throw new Error(`Node zlib static archive not found; build directories: ${readdirSync(build).filter((d) => d.startsWith("slop-prose-")).map((d) => { const p = join(build, d, "out"); return `${p}: ${existsSync(p) ? readdirSync(p).join(", ") : "no output directory"}` }).join("; ")}`)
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
