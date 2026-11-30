export function findSccs(nodes, adj) {
  const index = new Map()
  const low = new Map()
  const onStack = new Set()
  const stack = []
  const sccs = []
  let nextIdx = 0

  const sortedNodes = [...nodes].sort()

  for (const start of sortedNodes) {
    if (index.has(start)) continue
    const frames = [{ v: start, neighbors: [...(adj.get(start) ?? [])].sort(), i: 0, entered: false }]
    while (frames.length > 0) {
      const top = frames[frames.length - 1]
      const { v } = top
      if (!top.entered) {
        top.entered = true
        index.set(v, nextIdx)
        low.set(v, nextIdx)
        nextIdx++
        stack.push(v)
        onStack.add(v)
      }
      if (top.i < top.neighbors.length) {
        const w = top.neighbors[top.i++]
        if (!index.has(w)) {
          frames.push({ v: w, neighbors: [...(adj.get(w) ?? [])].sort(), i: 0, entered: false })
        } else if (onStack.has(w)) {
          low.set(v, Math.min(low.get(v), index.get(w)))
        }
        continue
      }
      if (low.get(v) === index.get(v)) {
        const comp = []
        let w
        do {
          w = stack.pop()
          onStack.delete(w)
          comp.push(w)
        } while (w !== v)
        if (comp.length > 1) sccs.push(comp.sort())
      }
      frames.pop()
      if (frames.length > 0) {
        const parent = frames[frames.length - 1].v
        low.set(parent, Math.min(low.get(parent), low.get(v)))
      }
    }
  }

  return sccs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
}

export function shortestCycle(scc, edgeInfo) {
  const members = new Set(scc)
  const internalEdges = []
  for (const u of scc) {
    const out = edgeInfo.get(u)
    if (!out) continue
    for (const [v, meta] of out) {
      if (u !== v && members.has(v)) {
        internalEdges.push({ from: u, to: v, weight: meta.weight ?? 1, lineNo: meta.lineNo ?? 1, symbols: meta.symbols ?? [] })
      }
    }
  }
  internalEdges.sort((a, b) => {
    if (a.weight !== b.weight) return a.weight - b.weight
    if (a.from !== b.from) return a.from < b.from ? -1 : 1
    return a.to < b.to ? -1 : a.to > b.to ? 1 : 0
  })
  const cut = internalEdges[0]
  if (!cut) return null

  const prev = new Map([[cut.to, null]])
  const queue = [cut.to]
  let qi = 0
  while (qi < queue.length) {
    const cur = queue[qi++]
    if (cur === cut.from) break
    const out = edgeInfo.get(cur)
    if (!out) continue
    const nexts = [...out.keys()].filter((n) => members.has(n) && n !== cur).sort()
    for (const nxt of nexts) {
      if (!prev.has(nxt)) {
        prev.set(nxt, cur)
        queue.push(nxt)
      }
    }
  }

  const path = []
  let cur = cut.from
  while (cur !== null && cur !== undefined) {
    path.push(cur)
    cur = prev.get(cur)
  }
  path.reverse()
  if (path.length === 0 || path[0] !== cut.to) return null

  const steps = []
  for (let i = 0; i < path.length - 1; i++) {
    const from = path[i]
    const to = path[i + 1]
    const meta = edgeInfo.get(from)?.get(to) ?? { weight: 1, lineNo: 1, symbols: [] }
    steps.push({ from, to, weight: meta.weight, lineNo: meta.lineNo, symbols: meta.symbols })
  }
  steps.push({
    from: cut.from,
    to: cut.to,
    weight: cut.weight,
    lineNo: cut.lineNo,
    symbols: cut.symbols,
    isCut: true,
  })
  return {
    steps,
    cut,
    rest: Math.max(0, scc.length - path.length),
  }
}

export function cycleKey(members) {
  return [...new Set(members)].sort().join(" <-> ")
}

export function coversCycleKey(allowedMembers, actualMembers) {
  const allowed = new Set(allowedMembers)
  return actualMembers.length > 0 && actualMembers.every((m) => allowed.has(m))
}
