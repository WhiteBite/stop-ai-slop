import { readFileSync, writeFileSync } from "node:fs"

export function runGenerator({ name, target, content, wrote = `${name}: wrote fixtures`, inSync = `${name}: in sync`, outOfSync = `${name}: out of sync`, usage = `usage: ${name}.mjs --write | --check` }) {
  if (process.argv[2] === "--write") { writeFileSync(target, content); console.log(wrote) }
  else if (process.argv[2] === "--check") {
    if (readFileSync(target, "utf8") !== content) { console.error(outOfSync); process.exitCode = 1 }
    else console.log(inSync)
  } else { console.error(usage); process.exitCode = 2 }
}
