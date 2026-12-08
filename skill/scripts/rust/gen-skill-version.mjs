#!/usr/bin/env node
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { runGenerator } from "../lib/run-generator.mjs"

const packagePath = fileURLToPath(new URL("../../../package.json", import.meta.url))
const target = fileURLToPath(new URL("../../version.json", import.meta.url))
const { version } = JSON.parse(readFileSync(packagePath, "utf8"))
if (typeof version !== "string" || version === "") throw new Error("package version is missing")
const content = JSON.stringify({ name: "stop-ai-slop", version }, null, 2) + "\n"
runGenerator({ name: "gen-skill-version", target, content, wrote: "gen-skill-version: wrote version" })
