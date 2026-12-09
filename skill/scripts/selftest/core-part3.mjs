import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { RULES, RULE_BY_ID, KNOWN_FLAGS, CONFIG_KEYS, resolveLang, profileFor, detectCommentSlop, addedFromToolArgs, appendAudit, loadConfig, scanFiles, collectFiles, loadGitattributesGenerated, readDisk, benchDelta } from "../scan.mjs"
import { PROFILES } from "../src/profiles.mjs"

const CP = (...cps) => String.fromCodePoint(...cps)
const BS = CP(0x5c)
export async function runCorePart3({ check, skip, runCli, selfPath, dir, narrative, byRel }) {
    const stdinPayload = JSON.stringify({ tool_input: { file_path: join(dir, "sabotage.ts") } })
    let stdinBlocked = false
    try {
      execFileSync(process.execPath, [selfPath, "--stdin-path"], { input: stdinPayload, stdio: "pipe" })
    } catch (error) {
      stdinBlocked = error.status === 2 && String(error.stderr ?? "").includes("multi-line-comment")
    }
    check("hook: --stdin-path блокирует slop-файл из payload, находки в stderr [exit 2]", stdinBlocked)
    let stdinCleanOk = true
    try {
      execFileSync(process.execPath, [selfPath, "--stdin-path"], {
        input: JSON.stringify({ tool_input: { file_path: join(dir, "clean.ts") } }),
        stdio: "pipe",
      })
    } catch {
      stdinCleanOk = false
    }
    check("hook: --stdin-path чистый файл проходит [exit 0]", stdinCleanOk)
    const baseDir = mkdtempSync(join(tmpdir(), "slop-gate-baseline-"))
    try {
      writeFileSync(join(baseDir, "slop.ts"), narrative + "\nconst x = 1\n")
      const written = runCli(["--baseline-write"], baseDir)
      check("baseline: --baseline-write [exit 0]", written.status === 0, written.out)
      const cleanRun = runCli(["scan", "."], baseDir)
      check("baseline: после записи скан чист [exit 0]", cleanRun.status === 0, cleanRun.out)
      writeFileSync(join(baseDir, "slop.ts"), narrative + "\nconst x = 1\n" + narrative + "\n")
      const newRun = runCli(["scan", "."], baseDir)
      check("baseline: новый слоп поверх легаси блокирует [exit 1]", newRun.status === 1, newRun.out)
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
    const fpShiftDir = mkdtempSync(join(tmpdir(), "slop-gate-fp-shift-"))
    try {
      writeFileSync(join(fpShiftDir, "slop.ts"), "// this fixes the cache miss\n// second line\nconst x = 1\n")
      runCli(["--baseline-write"], fpShiftDir)
      writeFileSync(join(fpShiftDir, "slop.ts"), "const top = 1\n// this fixes the cache miss\n// second line\nconst x = 1\n")
      const shifted = runCli(["scan", "."], fpShiftDir)
      check("fp: правка выше baselined-строки не воскрешает легаси [exit 0]", shifted.status === 0, `exit ${shifted.status}: ${shifted.out}`)
    } finally {
      rmSync(fpShiftDir, { recursive: true, force: true })
    }
    const fpTextDir = mkdtempSync(join(tmpdir(), "slop-gate-fp-text-"))
    try {
      writeFileSync(join(fpTextDir, "slop.ts"), "// this fixes the cache miss\n// second line\nconst x = 1\n")
      runCli(["--baseline-write"], fpTextDir)
      writeFileSync(join(fpTextDir, "slop.ts"), "// must take over the cache miss\n// second line\nconst x = 1\n")
      const changed = runCli(["scan", "."], fpTextDir)
      check("fp: изменённый текст находки флагается как новый слоп [exit 1]", changed.status === 1, `exit ${changed.status}: ${changed.out}`)
    } finally {
      rmSync(fpTextDir, { recursive: true, force: true })
    }
    const fpV1Dir = mkdtempSync(join(tmpdir(), "slop-gate-fp-v1-"))
    try {
      writeFileSync(join(fpV1Dir, "slop.ts"), "// this fixes the cache miss\n// second line\nconst x = 1\n")
      writeFileSync(join(fpV1Dir, "stop-ai-slop.baseline.txt"), "# slop-gate baseline: relpath:line\nslop.ts:1\n")
      const v1Run = runCli(["scan", "."], fpV1Dir)
      check("fp: v1-baseline продолжает маскировать по rel:line [exit 0]", v1Run.status === 0, `exit ${v1Run.status}: ${v1Run.out}`)
    } finally {
      rmSync(fpV1Dir, { recursive: true, force: true })
    }
    const fpPruneDir = mkdtempSync(join(tmpdir(), "slop-gate-fp-prune-"))
    try {
      writeFileSync(join(fpPruneDir, "slop.ts"), "// this fixes the cache miss\n// second line\nconst x = 1\n")
      runCli(["--baseline-write"], fpPruneDir)
      writeFileSync(join(fpPruneDir, "slop.ts"), "const x = 1\n")
      const pruned = runCli(["--baseline-prune"], fpPruneDir)
      const body = readFileSync(join(fpPruneDir, "stop-ai-slop.baseline.txt"), "utf8")
      check(
        "fp: prune v2-базелайна удаляет обе записи пары [exit 0]",
        pruned.status === 0 && !body.includes("slop.ts:1") && !body.split(/\r?\n/).some((l) => l.startsWith("fp:")),
        `exit ${pruned.status}: ${body}`,
      )
    } finally {
      rmSync(fpPruneDir, { recursive: true, force: true })
    }
    const fpScopeDir = mkdtempSync(join(tmpdir(), "slop-gate-fp-scope-"))
    try {
      writeFileSync(join(fpScopeDir, "a.ts"), narrative + "\nconst x = 1\n")
      runCli(["--baseline-write"], fpScopeDir)
      writeFileSync(join(fpScopeDir, "b.ts"), narrative + "\nconst x = 1\n")
      const stdinRun = (file) => {
        try {
          execFileSync(process.execPath, [selfPath, "--stdin-path"], {
            cwd: fpScopeDir,
            input: JSON.stringify({ tool_input: { file_path: join(fpScopeDir, file) } }),
            stdio: "pipe",
          })
          return 0
        } catch (error) {
          return error.status ?? 1
        }
      }
      check("fp-scope: --stdin-path маскирует baselined-находку в своём файле [exit 0]", stdinRun("a.ts") === 0)
      check("fp-scope: --stdin-path флагает baselined-текст, перенесённый в чужой файл [exit 2]", stdinRun("b.ts") === 2)
    } finally {
      rmSync(fpScopeDir, { recursive: true, force: true })
    }
    mkdirSync(join(dir, "adir.ts"))
    let refused = false
    try { addedFromToolArgs("write", { filePath: join(dir, "adir.ts"), content: narrative + "\nconst x = 1\n" }) } catch { refused = true }
    check("readDisk: неподходящий файл отклоняется", refused)
    const pruneDir = mkdtempSync(join(tmpdir(), "slop-gate-prune-"))
    try {
      writeFileSync(join(pruneDir, "slop.ts"), narrative + "\nconst x = 1\n")
      runCli(["--baseline-write"], pruneDir)
      writeFileSync(join(pruneDir, "slop.ts"), "const x = 1\n")
      const pruned = runCli(["--baseline-prune"], pruneDir)
      check("prune: --baseline-prune [exit 0]", pruned.status === 0, pruned.out)
      writeFileSync(join(pruneDir, "slop.ts"), narrative + "\nconst x = 1\n")
      const resurfaced = runCli(["scan", "."], pruneDir)
      check("prune: удалённый легаси не маскирует новый слоп [exit 1]", resurfaced.status === 1, resurfaced.out)
    } finally {
      rmSync(pruneDir, { recursive: true, force: true })
    }
    const subDir = mkdtempSync(join(tmpdir(), "slop-gate-root-"))
    try {
      execFileSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", "init", "-q", "-b", "main"], {
        cwd: subDir,
        stdio: "pipe",
      })
      mkdirSync(join(subDir, "deep"))
      writeFileSync(join(subDir, "deep", "slop.ts"), narrative + "\nconst x = 1\n")
      runCli(["--baseline-write"], subDir)
      const fromSub = runCli(["scan", "."], join(subDir, "deep"))
      check("root: baseline из корня git работает из подкаталога [exit 0]", fromSub.status === 0, fromSub.out)
    } finally {
      rmSync(subDir, { recursive: true, force: true })
    }
    const jsonRun = runCli(["scan", "sabotage.ts", "--format", "json"], dir)
    let jsonParsed = null
    try {
      jsonParsed = JSON.parse(jsonRun.out)
    } catch {
      jsonParsed = null
    }
    check(
      "format: --format json парсится, несёт ruleId и line [exit 1]",
      jsonRun.status === 1 &&
        jsonParsed !== null &&
        !jsonRun.out.includes("slop-gate:") &&
        jsonParsed.diagnostics.some((d) => d.ruleId === "multi-line-comment" && d.location.path === "sabotage.ts" && d.location.range.start.line === 1),
      `exit ${jsonRun.status}: ${jsonRun.out.slice(0, 200)}`,
    )
    const sarifRun = runCli(["scan", "sabotage.ts", "--format", "sarif"], dir)
    let sarifParsed = null
    try {
      sarifParsed = JSON.parse(sarifRun.out)
    } catch {
      sarifParsed = null
    }
    check(
      "format: --format sarif 2.1.0, rules = все RULES, results = находки [exit 1]",
      sarifRun.status === 1 &&
        sarifParsed !== null &&
        sarifParsed.version === "2.1.0" &&
        sarifParsed.runs[0].tool.driver.rules.length === RULES.length &&
        sarifParsed.runs[0].results.length === byRel("sabotage.ts").length,
      `exit ${sarifRun.status}: ${sarifRun.out.slice(0, 200)}`,
    )
    const cleanJson = runCli(["scan", "clean.ts", "--format", "json"], dir)
    let cleanParsed = null
    try {
      cleanParsed = JSON.parse(cleanJson.out)
    } catch {
      cleanParsed = null
    }
    check(
      "format: чистый файл --format json → diagnostics пуст [exit 0]",
      cleanJson.status === 0 && cleanParsed !== null && cleanParsed.diagnostics.length === 0,
      `exit ${cleanJson.status}: ${cleanJson.out.slice(0, 200)}`,
    )
    const badFormat = runCli(["scan", ".", "--format", "yaml"], dir)
    check("format: неизвестный формат [exit 2]", badFormat.status === 2, `exit ${badFormat.status}: ${badFormat.out}`)
    const PROBLEM_MATCHER = /^(.+):(\d+)\s+(\S+)\s+\[(error|warning)\]\s+(.+)$/
    const reasonCases = [
      { rel: "transition-before-this.ts", rule: "changelog-marker", reason: "strong-marker", exit: 1 },
      { rel: "ru-bad.ts", rule: "changelog-marker", reason: "weak-marker-pair", exit: 1 },
      { rel: "inline.ts", rule: "changelog-marker", reason: "inline-weak-marker-pair", exit: 1 },
      { rel: "step.ts", rule: "vend/step-numbered", reason: "step-word", exit: 0 },
      { rel: "step-bare.ts", rule: "vend/step-numbered", reason: "bare-number", exit: 0 },
      { rel: "div.ts", rule: "vend/section-divider", reason: "comment-marked", exit: 0 },
      { rel: "div-html.html", rule: "vend/section-divider", reason: "comment-marked", exit: 0 },
      { rel: "div-bare.ts", rule: "vend/section-divider", reason: "bare-line", exit: 1 },
      { rel: "md.ts", rule: "vend/markdown-in-comment", reason: "bold", exit: 0 },
      { rel: "md-list.ts", rule: "vend/markdown-in-comment", reason: "list", exit: 0 },
      { rel: "md-table.ts", rule: "vend/markdown-in-comment", reason: "table", exit: 0 },
      { rel: "plan-ref.ts", rule: "vend/ai-plan-narration", reason: "plan-reference", exit: 0 },
      { rel: "plan-ack.ts", rule: "vend/ai-plan-narration", reason: "instruction-ack", exit: 0 },
    ]
    for (const { rel, rule, reason, exit } of reasonCases) {
      const res = runCli(["scan", rel], dir)
      const hit = res.out.split("\n").find((l) => l.includes(`${rule} [`))
      check(
        `reason: ${rule} (${reason}) в text-выводе, строка матчится под problem-matcher`,
        res.status === exit && hit !== undefined && hit.endsWith(`(${reason})`) && PROBLEM_MATCHER.test(hit),
        `exit ${res.status}: ${res.out.slice(0, 200)}`,
      )
    }
    const noReason = runCli(["scan", "todo.ts"], dir)
    const noReasonLine = noReason.out.split("\n").find((l) => l.includes("vend/generic-todo ["))
    check(
      "reason: single-trigger правило без reason-суффикса",
      noReason.status === 0 && noReasonLine === "todo.ts:1 vend/generic-todo [warning] TODO/FIXME/XXX без ссылки на тикет",
      `exit ${noReason.status}: ${noReason.out.slice(0, 200)}`,
    )
    const reasonJson = runCli(["scan", "transition-before-this.ts", "--format", "json"], dir)
    let reasonJsonParsed = null
    try {
      reasonJsonParsed = JSON.parse(reasonJson.out)
    } catch {
      reasonJsonParsed = null
    }
    check(
      "reason: rdjson diagnostic message несёт reason [exit 1]",
      reasonJson.status === 1 &&
        reasonJsonParsed !== null &&
        reasonJsonParsed.diagnostics.some((d) => d.ruleId === "changelog-marker" && d.message.endsWith("(strong-marker)")),
      `exit ${reasonJson.status}: ${reasonJson.out.slice(0, 200)}`,
    )
    const plainJson = runCli(["scan", "todo.ts", "--format", "json"], dir)
    let plainJsonParsed = null
    try {
      plainJsonParsed = JSON.parse(plainJson.out)
    } catch {
      plainJsonParsed = null
    }
    check(
      "reason: rdjson у single-trigger правила без reason [exit 0]",
      plainJson.status === 0 &&
        plainJsonParsed !== null &&
        plainJsonParsed.diagnostics.length === 1 &&
        plainJsonParsed.diagnostics[0].message === "TODO/FIXME/XXX без ссылки на тикет",
      `exit ${plainJson.status}: ${plainJson.out.slice(0, 200)}`,
    )
    const reasonSarif = runCli(["scan", "transition-before-this.ts", "--format", "sarif"], dir)
    let reasonSarifParsed = null
    try {
      reasonSarifParsed = JSON.parse(reasonSarif.out)
    } catch {
      reasonSarifParsed = null
    }
    check(
      "reason: sarif result message.text несёт reason [exit 1]",
      reasonSarif.status === 1 &&
        reasonSarifParsed !== null &&
        reasonSarifParsed.runs[0].results.some((r) => r.ruleId === "changelog-marker" && r.message.text.endsWith("(strong-marker)")),
      `exit ${reasonSarif.status}: ${reasonSarif.out.slice(0, 200)}`,
    )
    const cfgDir = mkdtempSync(join(tmpdir(), "slop-gate-cfg-"))
    try {
      writeFileSync(join(cfgDir, "a.ts"), "// первая строка блока\n// вторая строка блока\nconst x = 1\n")
      writeFileSync(join(cfgDir, ".stop-ai-slop.yaml"), "rules:\n  multi-line-comment: off\n")
      const offRun = runCli(["scan", "."], cfgDir)
      check(
        "cfg-off: правило отключено конфигом [exit 0]",
        offRun.status === 0 && !offRun.out.includes("multi-line-comment"),
        `exit ${offRun.status}: ${offRun.out}`,
      )
      writeFileSync(join(cfgDir, ".stop-ai-slop.yaml"), "rules:\n  vend/step-numbered: error\n")
      writeFileSync(join(cfgDir, "a.ts"), "// Step 3: x\nconst x = 1\n")
      const sevRun = runCli(["scan", "."], cfgDir)
      check(
        "cfg-sev: warning повышен до error конфигом [exit 1]",
        sevRun.status === 1 && sevRun.out.includes("vend/step-numbered"),
        `exit ${sevRun.status}: ${sevRun.out}`,
      )
      writeFileSync(join(cfgDir, ".stop-ai-slop.yaml"), "maxCommentLength: 40\n")
      writeFileSync(join(cfgDir, "a.ts"), "// " + "y".repeat(58) + "\nconst x = 1\n")
      const lenRun = runCli(["scan", "."], cfgDir)
      check(
        "cfg-len: maxCommentLength из конфига [exit 1]",
        lenRun.status === 1 && lenRun.out.includes("long-comment"),
        `exit ${lenRun.status}: ${lenRun.out}`,
      )
      mkdirSync(join(cfgDir, "sub"), { recursive: true })
      writeFileSync(join(cfgDir, "sub", "slop.ts"), "// первая строка блока\n// вторая строка блока\nconst x = 1\n")
      writeFileSync(join(cfgDir, "a.ts"), "const x = 1\n")
      writeFileSync(join(cfgDir, ".stop-ai-slop.yaml"), "excludePaths:\n  - sub\n")
      const exclRun = runCli(["scan", "."], cfgDir)
      check(
        "cfg-exclude: excludePaths исключает каталог [exit 0]",
        exclRun.status === 0 && !exclRun.out.includes("sub/slop.ts"),
        `exit ${exclRun.status}: ${exclRun.out}`,
      )
      writeFileSync(join(cfgDir, ".stop-ai-slop.yaml"), "rules:\n  vend/step-numbered: maybe\n")
      const badRun = runCli(["scan", "."], cfgDir)
      check(
        "cfg-bad: недопустимое severity [exit 2]",
        badRun.status === 2 && badRun.out.includes(".stop-ai-slop.yaml"),
        `exit ${badRun.status}: ${badRun.out}`,
      )
      writeFileSync(join(cfgDir, ".stop-ai-slop.yaml"), "rules:\nmulti-line-comment: off\n")
      const flatRun = runCli(["scan", "."], cfgDir)
      check(
        "cfg-flat: rule-id верхним ключом → exit 2 с подсказкой про отступ [exit 2]",
        flatRun.status === 2 && flatRun.out.includes("rules:"),
        `exit ${flatRun.status}: ${flatRun.out}`,
      )
    } finally {
      rmSync(cfgDir, { recursive: true, force: true })
    }
    const shapeDir = mkdtempSync(join(tmpdir(), "slop-gate-shape-"))
    try {
      const noCfg = loadConfig(shapeDir)
      writeFileSync(join(shapeDir, ".stop-ai-slop.yaml"), "maxCommentLength: 100\nrules:\n  multi-line-comment: off\n")
      const shapeCfg = loadConfig(shapeDir)
      check(
        "types-shape: loadConfig runtime shape",
        noCfg === null &&
          shapeCfg !== null &&
          shapeCfg.rules instanceof Map &&
          Array.isArray(shapeCfg.excludePaths) &&
          Array.isArray(shapeCfg.generatedPaths) &&
          typeof shapeCfg.maxCommentLength === "number" &&
          shapeCfg.scanGenerated === null &&
          CONFIG_KEYS.every((key) => Object.hasOwn(shapeCfg, key)),
        JSON.stringify({ noCfg, shapeCfg }),
      )
    } finally {
      rmSync(shapeDir, { recursive: true, force: true })
    }
    const genCfgDir = mkdtempSync(join(tmpdir(), "slop-gate-gencfg-"))
    try {
      writeFileSync(join(genCfgDir, "api2_pb2.py"), "# первая строка блока\n# вторая строка блока\nx = 1\n")
      writeFileSync(join(genCfgDir, ".stop-ai-slop.yaml"), "scanGenerated: true\n")
      const genOnRun = runCli(["scan", "."], genCfgDir)
      check(
        "gen-cfg-on: scanGenerated: true снимает эксемпт [exit 1]",
        genOnRun.status === 1 && genOnRun.out.includes("api2_pb2.py") && genOnRun.out.includes("multi-line-comment"),
        `exit ${genOnRun.status}: ${genOnRun.out}`,
      )
      mkdirSync(join(genCfgDir, "codegen"), { recursive: true })
      writeFileSync(join(genCfgDir, "codegen", "slop.ts"), "// первая строка блока\n// вторая строка блока\nconst x = 1\n")
      writeFileSync(join(genCfgDir, ".stop-ai-slop.yaml"), "generatedPaths:\n  - codegen\n")
      const genPathsRun = runCli(["scan", "."], genCfgDir)
      check(
        "gen-cfg-paths: generatedPaths эксемптит каталог [exit 0]",
        genPathsRun.status === 0 && !genPathsRun.out.includes("codegen/slop.ts"),
        `exit ${genPathsRun.status}: ${genPathsRun.out}`,
      )
    } finally {
      rmSync(genCfgDir, { recursive: true, force: true })
    }
    writeFileSync(join(dir, "stop-ai-slop.baseline.txt"), "# slop-gate baseline: relpath:line\nwasnow.ts:1\n")
    const mcpLines = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "slop_explain", arguments: { ruleId: "changelog-marker" } } }),
      JSON.stringify({ jsonrpc: "2.0", id: 4, method: "bogus/method" }),
      JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "slop_scan", arguments: { path: dir } } }),
      JSON.stringify({ jsonrpc: "2.0", id: 7, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "0" } } }),
      JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "slop_baseline", arguments: {} } }),
      "not json{",
    ]
    let mcpOut = ""
    let mcpStatus = 0
    try {
      mcpOut = execFileSync(process.execPath, [selfPath, "--mcp"], { input: mcpLines.join("\n") + "\n", encoding: "utf8", stdio: "pipe", cwd: dir })
    } catch (error) {
      mcpStatus = error.status ?? 1
      mcpOut = String(error.stdout ?? "")
    }
    const mcpResponses = []
    let mcpAllJson = true
    for (const line of mcpOut.split("\n")) {
      if (line.trim() === "") continue
      try {
        mcpResponses.push(JSON.parse(line))
      } catch {
        mcpAllJson = false
      }
    }
    const mcpById = new Map(mcpResponses.filter((r) => typeof r === "object" && r !== null && "id" in r).map((r) => [r.id, r]))
    const init = mcpById.get(1)
    check(
      "mcp-handshake: неизвестная версия → latest, повторная инициализация отклонена [exit 0]",
      mcpStatus === 0 &&
        init?.result !== undefined &&
        init.result.protocolVersion === "2026-07-28" &&
        mcpById.get(7)?.error?.code === -32002 &&
        init.result.capabilities?.tools !== undefined &&
        init.result.serverInfo?.name === "stop-ai-slop",
      `exit ${mcpStatus}: ${mcpOut.slice(0, 300)}`,
    )
    const toolsList = mcpById.get(2)?.result?.tools
    const toolNames = new Set((toolsList ?? []).map((t) => t.name))
    check(
      "mcp-tools-list: ровно 4 инструмента с inputSchema.type object",
      Array.isArray(toolsList) &&
        toolsList.length === 4 &&
        toolNames.size === 4 &&
        ["slop_scan", "slop_explain", "slop_baseline", "slop_harness"].every((n) => toolNames.has(n)) &&
        toolsList.every((t) => t.inputSchema?.type === "object"),
      String(JSON.stringify(mcpById.get(2))).slice(0, 300),
    )
    const explainCall = mcpById.get(3)
    check(
      "mcp-call-explain: slop_explain возвращает текст правила",
      !explainCall?.result?.isError && explainCall?.result?.content?.[0]?.type === "text" && explainCall.result.content[0].text.includes("changelog"),
      String(JSON.stringify(explainCall)).slice(0, 300),
    )
    const scanCall = mcpById.get(5)
    check(
      "mcp-call-scan: slop_scan находит multi-line-comment",
      scanCall?.result?.content?.[0]?.text?.includes("multi-line-comment") === true,
      String(JSON.stringify(scanCall)).slice(0, 300),
    )
    check("mcp-unknown-method: bogus/method → error -32601", mcpById.get(4)?.error?.code === -32601, String(JSON.stringify(mcpById.get(4))))
    check("mcp-bad-json: невалидная строка → error -32700, id null", mcpById.get(null)?.error?.code === -32700, String(JSON.stringify(mcpById.get(null))))
    check("mcp-stdout-purity: каждая непустая строка stdout — валидный JSON", mcpAllJson, mcpOut.slice(0, 300))
    const baselineCall = mcpById.get(8)
    check(
      "mcp-call-baseline: slop_baseline печатает записи baseline",
      baselineCall?.result?.isError !== true && baselineCall?.result?.content?.[0]?.text?.includes("wasnow.ts:1") === true,
      String(JSON.stringify(baselineCall)).slice(0, 300),
    )
    const preTool = (payload) => {
      const run = spawnSync(process.execPath, [selfPath, "--pre-tool"], { input: JSON.stringify(payload), encoding: "utf8" })
      return { status: run.status ?? 1, stderr: String(run.stderr ?? ""), stdout: String(run.stdout ?? "") }
    }
    const blockedWrite = preTool({
      tool_name: "Write",
      tool_input: { file_path: join(dir, "slop-write.ts"), content: "// стало иначе\n// было по-другому\nconst x = 1\n" },
    })
    check(
      "pre-tool-blocked: Write со слопом [exit 2]",
      blockedWrite.status === 2 && blockedWrite.stderr.includes("changelog-marker"),
      `exit ${blockedWrite.status}: ${blockedWrite.stderr.slice(0, 300)}`,
    )
    const cleanWrite = preTool({ tool_name: "Write", tool_input: { file_path: join(dir, "slop-clean.ts"), content: "const x = 1\n" } })
    check("pre-tool-clean: чистый Write [exit 0]", cleanWrite.status === 0 && cleanWrite.stderr === "", `exit ${cleanWrite.status}: ${cleanWrite.stderr}`)
    writeFileSync(join(dir, "edit-target.ts"), "const a = 1\n")
    const editDelta = preTool({
      tool_name: "Edit",
      tool_input: { file_path: join(dir, "edit-target.ts"), old_string: "const a = 1\n", new_string: "const a = 1\n// было иначе, стало так\n" },
    })
    check("pre-tool-edit-delta: Edit, добавляющий слоп [exit 2]", editDelta.status === 2, `exit ${editDelta.status}: ${editDelta.stderr.slice(0, 300)}`)
    const silentRead = preTool({ tool_name: "Read", tool_input: { file_path: join(dir, "clean.ts") } })
    check("pre-tool-silent: Read игнорируется [exit 0]", silentRead.status === 0 && silentRead.stderr === "", `exit ${silentRead.status}: ${silentRead.stderr}`)
    const multiEdit = preTool({
      tool_name: "MultiEdit",
      tool_input: {
        file_path: join(dir, "edit-target.ts"),
        edits: [{ old_string: "", new_string: "// было так, стало иначе\n" }],
      },
    })
    check(
      "pre-tool-multiedit: MultiEdit со слопом [exit 2]",
      multiEdit.status === 2 && multiEdit.stderr.includes("changelog-marker"),
      `exit ${multiEdit.status}: ${multiEdit.stderr.slice(0, 300)}`,
    )
    const writeFileDeny = preTool({
      tool_name: "write_file",
      tool_input: { file_path: join(dir, "x.ts"), content: "const a = 1\n// было так, стало иначе\n" },
    })
    check(
      "pretool-write_file-deny: Gemini write_file со слопом [exit 2]",
      writeFileDeny.status === 2 && writeFileDeny.stderr.includes("changelog-marker"),
      `exit ${writeFileDeny.status}: ${writeFileDeny.stderr.slice(0, 300)}`,
    )
    const writeFileAllow = preTool({ tool_name: "write_file", tool_input: { file_path: join(dir, "x.ts"), content: "const a = 1\n" } })
    check(
      "pretool-write_file-allow: чистый write_file [exit 0]",
      writeFileAllow.status === 0 && writeFileAllow.stderr === "",
      `exit ${writeFileAllow.status}: ${writeFileAllow.stderr}`,
    )
    const replaceDeny = preTool({
      tool_name: "replace",
      tool_input: { file_path: join(dir, "edit-target.ts"), old_string: "const a = 1\n", new_string: "const a = 1\n// было так, стало иначе\n" },
    })
    check("pretool-replace-deny: Qwen replace со слопом [exit 2]", replaceDeny.status === 2, `exit ${replaceDeny.status}: ${replaceDeny.stderr.slice(0, 300)}`)
    const replaceAllow = preTool({
      tool_name: "replace",
      tool_input: { file_path: join(dir, "edit-target.ts"), old_string: "const a = 1\n", new_string: "const a = 1\nconst b = 2\n" },
    })
    check(
      "pretool-replace-allow: чистый replace [exit 0]",
      replaceAllow.status === 0 && replaceAllow.stderr === "",
      `exit ${replaceAllow.status}: ${replaceAllow.stderr}`,
    )
    const patchDeny = preTool({
      tool_name: "apply_patch",
      tool_input: { command: "*** Begin Patch\n*** Add File: slop.ts\n+const a = 1\n+// было так, стало иначе\n*** End Patch\n" },
    })
    check(
      "pretool-apply_patch-deny: Codex apply_patch со слопом [exit 2]",
      patchDeny.status === 2 && patchDeny.stderr.includes("slop.ts"),
      `exit ${patchDeny.status}: ${patchDeny.stderr.slice(0, 300)}`,
    )
    const patchMulti = preTool({
      tool_name: "apply_patch",
      tool_input: {
        command:
          "*** Begin Patch\n*** Update File: clean.ts\n const x = 1\n+const y = 2\n*** Update File: dirty.py\n+# было так, стало иначе\n*** End Patch\n",
      },
    })
    check(
      "pretool-apply_patch-multifile: слоп только в dirty.py [exit 2]",
      patchMulti.status === 2 && patchMulti.stderr.includes("dirty.py") && !patchMulti.stderr.includes("clean.ts"),
      `exit ${patchMulti.status}: ${patchMulti.stderr.slice(0, 300)}`,
    )
    const patchMove = preTool({
      tool_name: "apply_patch",
      tool_input: { command: "*** Begin Patch\n*** Update File: old.ts\n*** Move to: new.ts\n+// было так, стало иначе\n*** End Patch\n" },
    })
    check(
      "pretool-apply_patch-move: слоп после Move to относится к new.ts [exit 2]",
      patchMove.status === 2 && patchMove.stderr.includes("new.ts"),
      `exit ${patchMove.status}: ${patchMove.stderr.slice(0, 300)}`,
    )
    const patchAllow = preTool({
      tool_name: "apply_patch",
      tool_input: { command: "*** Begin Patch\n*** Add File: clean.ts\n+const a = 1\n*** End Patch\n" },
    })
    check(
      "pretool-apply_patch-allow: чистый apply_patch [exit 0]",
      patchAllow.status === 0 && patchAllow.stderr === "",
      `exit ${patchAllow.status}: ${patchAllow.stderr}`,
    )
    const shapeWriteDeny = preTool({
      tool_name: "strReplaceEditor",
      tool_input: { file_path: join(dir, "x.ts"), content: "// было так, стало иначе\n" },
    })
    check(
      "pretool-shape-unknown-write-deny: неизвестный инструмент с write-формой [exit 2]",
      shapeWriteDeny.status === 2,
      `exit ${shapeWriteDeny.status}: ${shapeWriteDeny.stderr.slice(0, 300)}`,
    )
    const shapeReadPass = preTool({ tool_name: "strReplaceEditor", tool_input: { file_path: join(dir, "x.ts") } })
    const shapeExecPass = preTool({ tool_name: "runInTerminal", tool_input: { command: "apply_patch <<'EOF'\n*** Begin Patch\n+// было\n" } })
    check(
      "pretool-shape-read-pass: неизвестный инструмент падает громко, exec-имя с patch-текстом молчит [exit 0]",
      shapeReadPass.status === 0 && shapeReadPass.stderr.includes("cannot be evaluated") && shapeExecPass.status === 0 && shapeExecPass.stderr === "",
      `read: exit ${shapeReadPass.status}: ${shapeReadPass.stderr}; exec: exit ${shapeExecPass.status}: ${shapeExecPass.stderr}`,
    )
    const regressWrite = preTool({
      tool_name: "Write",
      tool_input: { file_path: join(dir, "slop-write.ts"), content: "// стало иначе\n// было по-другому\nconst x = 1\n" },
    })
    const regressEdit = preTool({
      tool_name: "Edit",
      tool_input: { file_path: join(dir, "edit-target.ts"), old_string: "const a = 1\n", new_string: "const a = 1\nconst b = 2\n" },
    })
    const regressRead = preTool({ tool_name: "Read", tool_input: { file_path: join(dir, "clean.ts") } })
    check(
      "pretool-regression-claude: Write deny + Edit allow + Read pass без изменений",
      regressWrite.status === 2 && regressEdit.status === 0 && regressEdit.stderr === "" && regressRead.status === 0 && regressRead.stderr === "",
      `write: exit ${regressWrite.status}; edit: exit ${regressEdit.status}: ${regressEdit.stderr}; read: exit ${regressRead.status}: ${regressRead.stderr}`,
    )
    const copilotSlop = "// было так, стало иначе\n"
    const copilotDeny = preTool({
      sessionId: "s1",
      timestamp: 1,
      cwd: dir,
      toolName: "create",
      toolArgs: { filePath: join(dir, "copilot-write.ts"), content: copilotSlop },
    })
    let copilotDecision = null
    try { copilotDecision = JSON.parse(copilotDeny.stdout.trim()) } catch {}
    check(
      "pretool-copilot-camelcase-deny: Copilot toolName/toolArgs со слопом [exit 2 + stdout deny JSON]",
      copilotDeny.status === 2 &&
        copilotDeny.stderr.includes("changelog-marker") &&
        copilotDecision?.permissionDecision === "deny" &&
        typeof copilotDecision?.permissionDecisionReason === "string" &&
        copilotDecision.permissionDecisionReason.includes("changelog-marker"),
      `exit ${copilotDeny.status}: stderr ${copilotDeny.stderr.slice(0, 200)} stdout ${copilotDeny.stdout.slice(0, 200)}`,
    )
    const copilotStringArgs = preTool({
      sessionId: "s1",
      timestamp: 1,
      cwd: dir,
      toolName: "create",
      toolArgs: JSON.stringify({ filePath: join(dir, "copilot-write.ts"), content: copilotSlop }),
    })
    check(
      "pretool-copilot-stringargs-deny: toolArgs как JSON-строка парсится [exit 2]",
      copilotStringArgs.status === 2 && copilotStringArgs.stderr.includes("changelog-marker"),
      `exit ${copilotStringArgs.status}: ${copilotStringArgs.stderr.slice(0, 200)}`,
    )
    const copilotClean = preTool({
      sessionId: "s1",
      timestamp: 1,
      cwd: dir,
      toolName: "create",
      toolArgs: { filePath: join(dir, "copilot-clean.ts"), content: "const x = 1\n" },
    })
    check(
      "pretool-copilot-clean: чистый camelCase Write [exit 0, без stdout]",
      copilotClean.status === 0 && copilotClean.stderr === "" && copilotClean.stdout.trim() === "",
      `exit ${copilotClean.status}: ${copilotClean.stderr} ${copilotClean.stdout}`,
    )
    const snakeStringInput = preTool({
      tool_name: "Write",
      tool_input: JSON.stringify({ file_path: join(dir, "snake-string.ts"), content: copilotSlop }),
    })
    check(
      "pretool-snake-stringinput-deny: snake_case tool_input как JSON-строка [exit 2, без stdout JSON]",
      snakeStringInput.status === 2 && snakeStringInput.stderr.includes("changelog-marker") && snakeStringInput.stdout.trim() === "",
      `exit ${snakeStringInput.status}: ${snakeStringInput.stderr.slice(0, 200)}`,
    )
    const pascalCopilot = preTool({
      hook_event_name: "PreToolUse",
      session_id: "s1",
      timestamp: "2025-01-01T00:00:00Z",
      cwd: dir,
      tool_name: "Write",
      tool_input: { file_path: join(dir, "copilot-write.ts"), content: copilotSlop },
    })
    check(
      "pretool-copilot-pascalcase-deny: PascalCase-обёртка Copilot (snake_case) [exit 2]",
      pascalCopilot.status === 2 && pascalCopilot.stderr.includes("changelog-marker"),
      `exit ${pascalCopilot.status}: ${pascalCopilot.stderr.slice(0, 200)}`,
    )
    const cwdDir = mkdtempSync(join(tmpdir(), "slop-gate-payload-cwd-"))
    try {
      writeFileSync(join(cwdDir, ".stop-ai-slop.yaml"), "rules:\n  changelog-marker: off\n")
      const cwdPayload = { tool_name: "Write", tool_input: { file_path: join(cwdDir, "cwd-target.ts"), content: copilotSlop } }
      const cwdRooted = preTool({ ...cwdPayload, cwd: cwdDir })
      const cwdControl = preTool(cwdPayload)
      check(
        "pretool-payload-cwd: конфиг читается от payload cwd (rule off → pass), без cwd — блок",
        cwdRooted.status === 0 && cwdControl.status === 2,
        `rooted exit ${cwdRooted.status}: ${cwdRooted.stderr.slice(0, 150)}; control exit ${cwdControl.status}`,
      )
    } finally {
      rmSync(cwdDir, { recursive: true, force: true })
    }
    const benchUp = benchDelta({ "a/b": { "r/one": 1 } }, { "a/b": { "r/one": 3 } })
    check(
      "bench-delta: рост счётчика — одна запись с was/now",
      benchUp.length === 1 && benchUp[0].repo === "a/b" && benchUp[0].rule === "r/one" && benchUp[0].was === 1 && benchUp[0].now === 3,
      JSON.stringify(benchUp),
    )
    check("bench-delta: падение счётчика игнорируется", benchDelta({ "a/b": { "r/one": 3 } }, { "a/b": { "r/one": 1 } }).length === 0, "")
    check("bench-delta: равные счётчики игнорируются", benchDelta({ "a/b": { "r/one": 2 } }, { "a/b": { "r/one": 2 } }).length === 0, "")
    const benchEmpty = benchDelta({}, { "a/b": { "r/one": 1 } })
    check("bench-delta: пустая история — рост от нуля", benchEmpty.length === 1 && benchEmpty[0].was === 0, JSON.stringify(benchEmpty))
    check("bench-flags: --bench и --bench-write известны", KNOWN_FLAGS.has("--bench") && KNOWN_FLAGS.has("--bench-write"), "")
    const benchHelp = runCli(["--help"], dir)
    check(
      "bench-usage: --help упоминает --bench",
      benchHelp.status === 0 && benchHelp.out.includes("--bench") && benchHelp.out.includes("--bench-write"),
      benchHelp.out.slice(0, 200),
    )
    const selfRoot = resolve(dirname(selfPath), "../..")
    const pluginJson = join(selfRoot, ".claude-plugin", "plugin.json")
    let releaseOk = false
    let releaseDetail = ""
    try {
      if (!existsSync(pluginJson)) throw new Error(`plugin metadata missing: ${pluginJson}`)
      const pkgVer = JSON.parse(readFileSync(join(selfRoot, "package.json"), "utf8")).version
      const pluginVer = JSON.parse(readFileSync(pluginJson, "utf8")).version
      releaseOk = pkgVer === pluginVer
      releaseDetail = `${pkgVer} vs ${pluginVer}`
    } catch (error) {
      releaseDetail = String(error?.message ?? error)
    }
    check("release-sync: package.json == plugin.json (missing/unreadable = FAIL)", releaseOk, releaseDetail)
    let schema = null
    let schemaError = null
    try {
      schema = JSON.parse(readFileSync(join(selfRoot, "schema", "stop-ai-slop.schema.json"), "utf8"))
    } catch (error) {
      schemaError = error
    }
    check(
      "schema-parse: schema/stop-ai-slop.schema.json — валидный JSON draft-07",
      schema !== null &&
        schema.$schema === "http://json-schema.org/draft-07/schema#" &&
        typeof schema.$id === "string" &&
        schema.$id.includes("schema/stop-ai-slop.schema.json"),
      schemaError !== null ? String(schemaError.message ?? schemaError) : `${schema.$schema} / ${schema.$id}`,
    )
    const sameKeys = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
    let configOk = false
    let configDetail = "schema missing"
    if (schema !== null && schema.properties !== null && typeof schema.properties === "object") {
      const schemaKeys = Object.keys(schema.properties).sort()
      const loadConfigSrc = readFileSync(join(dirname(selfPath), "src", "runtime", "config.mjs"), "utf8")
      const missingInSrc = CONFIG_KEYS.filter((k) => !new RegExp("\\b" + k + "\\b").test(loadConfigSrc))
      configOk = sameKeys(schemaKeys, CONFIG_KEYS.slice().sort()) && missingInSrc.length === 0
      configDetail = `schema: ${schemaKeys.join(",")}; CONFIG_KEYS: ${CONFIG_KEYS.join(",")}; loadConfig не упоминает: ${missingInSrc.join(",") || "—"}`
    }
    check("schema-parity-config: properties == ключи конфига loadConfig", configOk, configDetail)
    const rulesSchema = schema !== null && schema.properties ? schema.properties.rules : null
    const patterns = rulesSchema && rulesSchema.patternProperties ? Object.keys(rulesSchema.patternProperties) : []
    let patternOk = false
    let patternDetail = "schema missing"
    if (patterns.length === 1) {
      try {
        const pattern = patterns[0]
        const re = new RegExp(pattern)
        const isAnchored = pattern.startsWith("^") && pattern.endsWith("$")
        const allMatch = RULES.every((r) => re.test(r.id))
        const rejects = !re.test("bogus-rule") && !re.test("multi-line-commentX")
        patternOk = isAnchored && allMatch && rejects
        patternDetail = `anchored: ${isAnchored}; allMatch: ${allMatch}; rejects: ${rejects}`
      } catch (error) {
        patternDetail = `bad regex: ${String(error && error.message ? error.message : error)}`
      }
    } else if (patterns.length > 0) {
      patternDetail = `patternProperties keys: ${patterns.length}`
    }
    check("schema-parity-rules: patternProperties покрывает все RULES и только их", patternOk, patternDetail)
    let shippedOk = false
    let shippedDetail = ""
    try {
      const pkgFiles = JSON.parse(readFileSync(join(selfRoot, "package.json"), "utf8")).files
      shippedOk = Array.isArray(pkgFiles) && pkgFiles.includes("schema/")
      shippedDetail = JSON.stringify(pkgFiles)
    } catch (error) {
      shippedDetail = String(error && error.message ? error.message : error)
    }
    check("schema-npm-shipped: package.json files[] содержит schema/", shippedOk, shippedDetail)
    const nodeMajor = Number(process.versions.node.split(".")[0])
    const nodeMinor = Number(process.versions.node.split(".")[1])
    if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 6)) {
      skip("plugin-v2-shape: dual export + v2 tool hook gate", "node < 22.6 — нет type stripping для .ts-импорта")
    } else {
      const v2Fixture = join(dir, "plugin-v2-check.mjs")
      const pluginUrl = pathToFileURL(join(selfRoot, "plugin", "comment-gate.ts")).href
      writeFileSync(
        v2Fixture,
        `import { writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
const done = (payload) => {
  writeFileSync(1, JSON.stringify(payload) + "\\n")
  process.exit(0)
}
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg)
}
let mod
try {
  mod = await import(${JSON.stringify(pluginUrl)})
} catch (error) {
  done({ ok: false, error: "import: " + String(error && error.message ? error.message : error) })
}
try {
  assert(mod.default !== null && typeof mod.default === "object", "default export missing")
  assert(mod.default.id === "stop-ai-slop", "default.id: " + String(mod.default.id))
  assert(typeof mod.default.server === "function", "default.server is not a function")
  assert(typeof mod.default.setup === "function", "default.setup is not a function")
  assert(typeof mod.CommentGate === "function", "named CommentGate is not a function")
  assert(typeof mod.detectCommentSlop === "function", "named detectCommentSlop is not a function")
  let captured = null
  await mod.default.setup({
    tool: {
      hook: async (name, cb) => {
        captured = { name, cb }
        return { dispose: async () => {} }
      },
    },
  })
  assert(captured !== null, "setup did not register a tool hook")
  assert(captured.name === "execute.before", "hook name: " + String(captured.name))
  assert(typeof captured.cb === "function", "hook callback is not a function")
  const slopPath = join(tmpdir(), "slop-v2-check.ts")
  const slopContent = "const a = 1\\n// slop line one\\n// slop line two\\n"
  const cleanContent = "const a = 1\\n"
  let thrown = null
  try {
    await captured.cb({ tool: "write", input: { filePath: slopPath, content: slopContent } })
  } catch (error) {
    thrown = error
  }
  assert(thrown !== null, "v2 slop write did not throw")
  assert(String(thrown.message).startsWith("comment-gate:"), "v2 error prefix: " + String(thrown.message).slice(0, 80))
  await captured.cb({ tool: "write", input: { filePath: slopPath, content: cleanContent } })
  await captured.cb({ tool: "read", input: { filePath: slopPath } })
  const hooks = await mod.default.server({})
  assert(typeof hooks["tool.execute.before"] === "function", "v1 tool.execute.before missing")
  thrown = null
  try {
    await hooks["tool.execute.before"]({ tool: "write" }, { args: { filePath: slopPath, content: slopContent } })
  } catch (error) {
    thrown = error
  }
  assert(thrown !== null, "v1 slop write did not throw")
  assert(String(thrown.message).startsWith("comment-gate:"), "v1 error prefix: " + String(thrown.message).slice(0, 80))
  await hooks["tool.execute.before"]({ tool: "write" }, { args: { filePath: slopPath, content: cleanContent } })
  done({ ok: true })
} catch (error) {
  done({ ok: false, error: String(error && error.message ? error.message : error) })
}
`,
      )
      const v2Audit = join(dir, "audit.jsonl")
      const v2Run = spawnSync(process.execPath, ["--experimental-strip-types", v2Fixture], {
        encoding: "utf8",
        env: { ...process.env, STOP_AI_SLOP_LOG: v2Audit },
      })
      let v2Result = null
      try {
        v2Result = JSON.parse((v2Run.stdout ?? "").trim().split(/\r?\n/).pop() ?? "")
      } catch {
        v2Result = null
      }
      const v2AuditOk = existsSync(v2Audit) && readFileSync(v2Audit, "utf8").includes('"event":"loaded"')
      check(
        "plugin-v2-shape: dual export + v2 tool hook gate",
        v2Run.status === 0 && v2Result !== null && v2Result.ok === true && v2AuditOk,
        v2Result && v2Result.error ? v2Result.error : `exit ${v2Run.status}: ${(v2Run.stderr ?? "").slice(0, 300)}`,
      )
    }
}
