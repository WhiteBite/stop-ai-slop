#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { coversCycleKey, cycleKey, findSccs, shortestCycle } from "../src/arch/graph.mjs"
const target = fileURLToPath(new URL("../../../tests/oracle/v2-arch-graph.json", import.meta.url))
const cases = []
const nodes = ["a.ts", "b.ts", "c.ts"]
for (let mask = 0; mask < 512; mask++) {
  const edges = []
  for (let i = 0; i < 9; i++) {
    if (mask & (1 << i)) edges.push({ from: nodes[Math.floor(i / 3)], to: nodes[i % 3], weight: 1 + (i % 3), lineNo: i + 1, symbols: [`s${i}`] })
  }
  cases.push({ nodes, edges })
}
cases.push(
  { nodes: ["😀", "\uE000", "x"], edges: [{ from: "😀", to: "\uE000", weight: 3, lineNo: 4, symbols: [] }, { from: "\uE000", to: "😀", weight: 1, lineNo: 5, symbols: ["a"] }] },
  { nodes: ["a"], edges: [{ from: "a", to: "b", weight: 1, lineNo: 1, symbols: [] }, { from: "b", to: "a", weight: 1, lineNo: 1, symbols: [] }] },
)
for (const c of cases) {
  const adj = new Map(), info = new Map()
  for (const edge of c.edges) {
    if (!adj.has(edge.from)) adj.set(edge.from, new Set())
    if (!info.has(edge.from)) info.set(edge.from, new Map())
    adj.get(edge.from).add(edge.to)
    info.get(edge.from).set(edge.to, { weight: edge.weight, lineNo: edge.lineNo, symbols: edge.symbols })
  }
  const components = findSccs(c.nodes, adj)
  c.expected = { components, cycles: components.map((scc) => shortestCycle(scc, info)), keys: components.map(cycleKey), covers: components.map((scc) => coversCycleKey(c.nodes, scc)) }
}
const content = JSON.stringify(cases) + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-arch-graph-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-arch-graph-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-arch-graph-fixtures: in sync")
} else { console.error("usage: gen-arch-graph-fixtures.mjs --write | --check"); process.exitCode = 2 }
