import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { RULES, RULE_BY_ID, KNOWN_FLAGS, CONFIG_KEYS, resolveLang, profileFor, detectCommentSlop, addedFromToolArgs, appendAudit, loadConfig, scanFiles, collectFiles, loadGitattributesGenerated, readDisk, benchDelta } from "../scan.mjs"
import { PROFILES } from "../src/profiles.mjs"

const CP = (...cps) => String.fromCodePoint(...cps)
const BS = CP(0x5c)
export async function runCorePart1({ check, runCli, selfPath, dir }) {
    const narrative = [
      "// removeSource+reindex (spike scripts, re-clones) rewrites every symbol row",
      "// with fresh uuids: all zone members vanish at once and incremental has no",
      "// centroids left to assign the new ids to. Pruning to empty is not",
      "// maintenance - the identity mapping broke, so full recompute must take over.",
    ].join("\n")
    writeFileSync(join(dir, "sabotage.ts"), narrative + "\nconst x = 1\n")
    writeFileSync(join(dir, "legit.ts"), "// сбрасываем здесь, т.к. ниже освобождаем слот\nconst x = 1\n")
    writeFileSync(join(dir, "clean.ts"), "const x = 1\nif (x > 0) {\n  console.log(x)\n}\n")
    writeFileSync(join(dir, "step.ts"), "// Step 3: normalize the payload\nconst x = 1\n")
    const jsxNarrative = [
      "{/* removeSource+reindex (spike scripts, re-clones) rewrites every row",
      "with fresh uuids: all zone members vanish at once and incremental has no",
      "centroids left to assign the new ids to. Pruning to empty is not",
      "maintenance - the identity mapping broke, so full recompute must take over. */}",
    ].join("\n")
    writeFileSync(join(dir, "jsx-sabotage.tsx"), jsxNarrative + "\nconst x = 1\n")
    writeFileSync(join(dir, "jsx-legit.tsx"), "{/* сбрасываем здесь, т.к. ниже освобождаем слот */}\nconst x = 1\n")
    writeFileSync(join(dir, "long.ts"), "// " + "y".repeat(118) + "\nconst x = 1\n")
    writeFileSync(join(dir, "div.ts"), "// ----------\nconst x = 1\n")
    writeFileSync(join(dir, "md.ts"), "// **bold** note\nconst x = 1\n")
    writeFileSync(join(dir, "md-table.ts"), "// | col a | col b |\nconst x = 1\n")
    writeFileSync(join(dir, "md-pipe.ts"), "// |flag| принимает значение\nconst x = 1\n")
    writeFileSync(join(dir, "md-list.ts"), "// - item one\nconst x = 1\n")
    writeFileSync(join(dir, "step-bare.ts"), "// 3. normalize the payload\nconst x = 1\n")
    writeFileSync(join(dir, "div-bare.ts"), "/*\n ----------\n */\nconst x = 1\n")
    writeFileSync(join(dir, "div-html.html"), "<!-- ---------- -->\n<div></div>\n")
    writeFileSync(join(dir, "plan-ref.ts"), "// per the spec the timeout is 30 seconds\nconst x = 1\n")
    writeFileSync(join(dir, "plan-ack.ts"), "// as instructed the timeout is 30 seconds\nconst x = 1\n")
    writeFileSync(join(dir, "opener.ts"), "// This function normalizes the payload\nconst x = 1\n")
    writeFileSync(join(dir, "todo.ts"), "// TODO fix this later\nconst x = 1\n")
    writeFileSync(join(dir, "xref.ts"), "// see handler.py:147 for the details\nconst x = 1\n")
    writeFileSync(join(dir, "xref-path.ts"), "// логика в src/util.py:30\nconst x = 1\n")
    writeFileSync(join(dir, "xref-ok.ts"), "// anchor https://github.com/foo/bar/blob/main/a.ts#L12\nconst x = 1\n")
    writeFileSync(join(dir, "xref-port.ts"), "// connect through example.com:8080\nconst x = 1\n")
    writeFileSync(join(dir, "obvious.ts"), "// increment the counter\ncounter += 1\n")
    writeFileSync(join(dir, "obvious-call.ts"), "// validate the token\nvalidateToken(token)\n")
    writeFileSync(join(dir, "obvious-why.ts"), "// сбрасываем здесь, т.к. ниже освобождаем слот\nfreeSlot()\n")
    writeFileSync(join(dir, "obvious-comma.ts"), "// retry 3 times, upstream is flaky\nfor (let i = 0; i < 3; i++) retry()\n")
    writeFileSync(join(dir, "obvious-intent.ts"), "# indent_size intentionally not specified in this section\nindent_style = space\n")
    writeFileSync(join(dir, "shebang.py"), "#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\nx = 1\n")
    writeFileSync(join(dir, "longurl.ts"), "// see https://example.com/docs/" + "y".repeat(95) + "/ for details\nconst x = 1\n")
    writeFileSync(join(dir, "ph.php"), "// removeSource rewrites rows\n// with fresh uuids zones vanish\n<?php $x = 1;\n")
    writeFileSync(join(dir, "doc.fs"), "/// <summary>Validates the payload.</summary>\n/// <remarks>Throws on contract breach.</remarks>\nlet f x = x\n")
    writeFileSync(join(dir, "xref-host.ts"), "// connect through example.xyz:443\nconst x = 1\n")
    writeFileSync(join(dir, "todo-lower.ts"), "// todo fix this later\nconst x = 1\n")
    writeFileSync(join(dir, "rem.vb"), "REM removeSource rewrites rows\nREM with fresh uuids zones vanish\nDim x = 1\n")
    writeFileSync(join(dir, "mysql.sql"), "# removeSource rewrites rows\n# with fresh uuids zones vanish\nSELECT 1;\n")
    writeFileSync(join(dir, "c.hbs"), "<!-- removeSource rewrites rows\nwith fresh uuids zones vanish\n-->\n{{x}}\n")
    writeFileSync(join(dir, "n.mdx"), "{/* removeSource rewrites rows\nwith fresh uuids zones vanish */}\ntext\n")
    writeFileSync(join(dir, "obvious-block.ts"), "/* normalize the input */\nnormalizeInput(input)\n")
    writeFileSync(join(dir, "inline.ts"), "const x = 1 // было так, стало иначе\n")
    writeFileSync(join(dir, "block.ts"), "/* removeSource rewrites every row\nwith fresh uuids all vanish at once\nand incremental has no centroids left */\nconst x = 1\n")
    writeFileSync(join(dir, "why2.ts"), "// retry is safe because the upstream read is idempotent\n// (see the adapter contract for the retry budget)\nconst x = 1\n")
    writeFileSync(join(dir, "why3.ts"), "// because the cache is cold\n// the first call is slow\n// and retries pile up\nconst x = 1\n")
    writeFileSync(join(dir, "spec.feature"), "# language: ru\n# Контекст сценария: док, инспектор и история чата\n# покрыты отдельными сценариями\n@tag\nФункционал: Chat\n  Сценарий: x\n    Допустим y\n")
    writeFileSync(join(dir, "spec-slop.feature"), "# было так, стало иначе\n# removeSource rewrites rows\nФункционал: Chat\n")
    writeFileSync(join(dir, "docstring.py"), 'def f():\n    """This function normalizes the payload\n    and validates input\n    """\n    return 1\n')
    writeFileSync(join(dir, "zwsp.ts"), "// было, с" + CP(0x200b) + "тало иначе\nconst x = 1\n")
    writeFileSync(
      join(dir, "utf16.ts"),
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("// было так, стало иначе\nconst x = 1\n", "utf16le")]),
    )
    writeFileSync(
      join(dir, "utf16be.ts"),
      Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from("// было так, стало иначе\nconst x = 1\n", "utf16le").swap16()]),
    )
    writeFileSync(join(dir, "supp.ts"), "// stop-ai-slop-ignore-next-line changelog-marker\n// стало иначе\nconst x = 1\n")
    writeFileSync(join(dir, "suppfile.ts"), "// stop-ai-slop-ignore-file changelog-marker,multi-line-comment\n// стало иначе\n// и ещё было\nconst x = 1\n")
    writeFileSync(join(dir, "suppblanket.ts"), "const y = 2\n// stop-ai-slop-ignore-file\n// было так, стало иначе\nconst x = 1\n")
    writeFileSync(join(dir, "supp2.ts"), "// stop-ai-slop-ignore-next-line -- было легаси\n// стало иначе\nconst x = 1\n")
    writeFileSync(
      join(dir, "jsdoc-doc.ts"),
      [
        "/**",
        " * Validates and normalizes the incoming payload.",
        " * Throws ValidationError on contract breach; caller must not retry.",
        " * @param raw untrusted input from transport",
        " */",
        "export function normalize(raw) {}",
        "",
      ].join("\n"),
    )
    writeFileSync(join(dir, "doclong.py"), 'def f(raw):\n    """' + "x".repeat(130) + '\n    """\n    return raw\n')
    writeFileSync(
      join(dir, "jsdoc-slop.ts"),
      [
        "/**",
        " * Pruning to empty is not maintenance - the identity mapping broke, so recompute takes over.",
        " */",
        "export function prune() {}",
        "",
      ].join("\n"),
    )
    writeFileSync(join(dir, "jsdoc-opener.ts"), "/** This function normalizes the payload */\nexport function normalize() {}\n")
    writeFileSync(join(dir, "kotlin.kt"), "// removeSource rewrites every symbol row\n// with fresh uuids so zones vanish at once\nfun main() {}\n")
    writeFileSync(join(dir, "cproc.c"), "#include <a.h>\n#include <b.h>\nint main(void) { return 0; }\n")
    writeFileSync(join(dir, "rustattr.rs"), "#[derive(Debug)]\n#[derive(Clone)]\nstruct S;\n")
    const langFixtures = {
      "q.sql": "-- removeSource rewrites rows\n-- with fresh uuids zones vanish\nSELECT 1;\n",
      "p.html": "<!-- removeSource rewrites rows\nwith fresh uuids zones vanish\n-->\n<p>x</p>\n",
      "r.sh": "# removeSource rewrites rows\n# with fresh uuids zones vanish\necho 1\n",
      "c.yaml": "# removeSource rewrites rows\n# with fresh uuids zones vanish\nkey: 1\n",
      "core.clj": "; removeSource rewrites rows\n; with fresh uuids zones vanish\n(def x 1)\n",
      "d.tex": "% removeSource rewrites rows\n% with fresh uuids zones vanish\n\\x\n",
      "j.bat": ":: removeSource rewrites rows\n:: with fresh uuids zones vanish\necho 1\n",
      "m.ps1": "<# removeSource rewrites rows\nwith fresh uuids zones vanish\n#>\n$x = 1\n",
      "l.lua": "--[[ removeSource rewrites rows\nwith fresh uuids zones vanish\n]]\nlocal x = 1\n",
      "o.ml": "(* removeSource rewrites rows\nwith fresh uuids zones vanish\n*)\nlet x = 1\n",
      "h.hs": "{- removeSource rewrites rows\nwith fresh uuids zones vanish\n-}\nmain = return ()\n",
      "n.f90": "! removeSource rewrites rows\n! with fresh uuids zones vanish\nprogram p\nend\n",
      Dockerfile: "# removeSource rewrites rows\n# with fresh uuids zones vanish\nRUN true\n",
      "notes.md": "<!-- removeSource rewrites rows\nwith fresh uuids zones vanish\n-->\ntext\n",
      "a.ini": "; removeSource rewrites rows\n; with fresh uuids zones vanish\nk=1\n",
      "e.erl": "% removeSource rewrites rows\n% with fresh uuids zones vanish\nmod(x) -> x.\n",
      Containerfile: "# removeSource rewrites rows\n# with fresh uuids zones vanish\nRUN true\n",
      "w.bzl": "# removeSource rewrites rows\n# with fresh uuids zones vanish\nx = 1\n",
      "go.mod": "# removeSource rewrites rows\n# with fresh uuids zones vanish\nmodule x\n",
      "doc.rst": ".. removeSource rewrites rows\n.. with fresh uuids zones vanish\nx\n",
      "Info.plist": "<!-- removeSource rewrites rows\nwith fresh uuids zones vanish\n-->\n<x/>\n",
      "t.tmpl": "{{/*\nremoveSource rewrites rows\nwith fresh uuids zones vanish\n*/}}\nx\n",
      "v.vhd": "-- removeSource rewrites rows\n-- with fresh uuids zones vanish\nx\n",
      "e.elm": "-- removeSource rewrites rows\n-- with fresh uuids zones vanish\nx = 1\n",
      "pk.nix": "# removeSource rewrites rows\n# with fresh uuids zones vanish\nx = 1\n",
      "a.coffee": "###\nremoveSource rewrites rows\nwith fresh uuids zones vanish\n###\nx\n",
      "d.adoc": "////\nremoveSource rewrites rows\nwith fresh uuids zones vanish\n////\nx\n",
      "h.hbs": "{{!--\nremoveSource rewrites rows\nwith fresh uuids zones vanish\n--}}\nx\n",
      "t.tpl": "{{/*\nremoveSource rewrites rows\nwith fresh uuids zones vanish\n*/}}\nx\n",
      "m.mts": "// removeSource rewrites rows\n// with fresh uuids zones vanish\nconst x = 1\n",
      "s.sol": "// removeSource rewrites rows\n// with fresh uuids zones vanish\ncontract X {}\n",
      "meson.build": "# removeSource rewrites rows\n# with fresh uuids zones vanish\nproject('x')\n",
      ".env": "# removeSource rewrites rows\n# with fresh uuids zones vanish\nX=1\n",
      BUILD: "# removeSource rewrites rows\n# with fresh uuids zones vanish\nx\n",
    }
    for (const [name, body] of Object.entries(langFixtures)) writeFileSync(join(dir, name), body)
    writeFileSync(join(dir, "inline.sql"), "SELECT 1 -- было так, стало иначе\n")
    writeFileSync(join(dir, "inlinepy.py"), "x = y // было так\n")
    writeFileSync(join(dir, "inline.lua"), "local x = 1 -- было так, стало иначе\n")
    writeFileSync(join(dir, "inlinefs.fs"), "let f x = x // было так\n")
    writeFileSync(join(dir, "inline.tex"), "\\section{a} % было так, стало иначе\n")
    writeFileSync(join(dir, "inline.clj"), "(def x 1) ; было так, стало иначе\n")
    writeFileSync(join(dir, "inline.f90"), "x = 1 ! было так, стало иначе\n")
    writeFileSync(join(dir, "inline.ini"), "key=1 ; было так, стало иначе\n")
    writeFileSync(join(dir, "Dockerfile.dev"), "# removeSource rewrites rows\n# with fresh uuids zones vanish\nRUN true\n")
    writeFileSync(join(dir, "Makefile.am"), "# removeSource rewrites rows\n# with fresh uuids zones vanish\nall:\n")
    writeFileSync(join(dir, "ru-ok.ts"), "// осталось реализовать\nconst x = 1\n")
    writeFileSync(join(dir, "ru-bad.ts"), "// было иначе, стало так\nconst x = 1\n")
    writeFileSync(join(dir, "lic.ts"), "/*\n * Copyright (c) 2024 Foo Inc.\n * All rights reserved.\n */\nconst x = 1\n")
    writeFileSync(join(dir, "lic2.ts"), "/*\n * Copyright (c) 2024 Foo Inc.\n * Pruning is not maintenance - the mapping broke, so recompute takes over.\n */\nconst x = 1\n")
    writeFileSync(join(dir, "stub.pyi"), 'def f(raw):\n    """This function normalizes the payload\n    """\n    return raw\n')
    writeFileSync(join(dir, "step-py.py"), "# Step 3: normalize the payload\nx = 1\n")
    writeFileSync(join(dir, "ru-opener.ts"), "// Эта функция нормализует полезную нагрузку\nconst x = 1\n")
    writeFileSync(join(dir, "ru-step.yaml"), "# Шаг 3: нормализация\nkey: 1\n")
    writeFileSync(
      join(dir, "sabotage-de.ts"),
      "// Früher war das Verhalten anders, stattdessen lesen wir den Cache\n// Diese Funktion normalisiert die Nutzlast\nconst x = 1\n",
    )
    writeFileSync(join(dir, "sabotage-fr.ts"), "// auparavant au lieu de recalculer, on lit le cache\n// Cette fonction normalise la charge\nconst x = 1\n")
    writeFileSync(join(dir, "sabotage-es.ts"), "// anteriormente en lugar de recalcular, leemos la caché\n// Esta función normaliza la carga\nconst x = 1\n")
    writeFileSync(join(dir, "de-step.ts"), "// Schritt 3: Nutzlast normalisieren\nconst x = 1\n")
    writeFileSync(join(dir, "fr-step.py"), "# Étape 3 : normaliser la charge\nx = 1\n")
    writeFileSync(join(dir, "es-step.yaml"), "# Paso 3: normalizar\nkey: 1\n")
    writeFileSync(join(dir, "de-ok.ts"), "// vorher prüfen, ob der Slot frei ist\nconst x = 1\n")
    writeFileSync(join(dir, "fr-ok.ts"), "// avant de valider, vérifier le jeton\nconst x = 1\n")
    writeFileSync(join(dir, "es-ok.ts"), "// ejecutar antes de guardar\nconst x = 1\n")
    writeFileSync(join(dir, "de-ok2.ts"), "// das frühere Verhalten bleibt gültig\nconst x = 1\n")
    writeFileSync(join(dir, "cjk.ts"), "const TAB_LABEL = {\n  " + CP(0x56db, 0x4e2a, 0x4eba) + "features: 'Функции',\n}\n")
    writeFileSync(join(dir, "cjk-ok.ts"), "// " + CP(0x7528, 0x6237) + "ID должен совпадать с токеном\nconst userId = 'x'\n")
    writeFileSync(join(dir, "cjk-i18n.ts"), "const LABELS = { ok: '" + CP(0x786e, 0x5b9a) + "', cancel: '" + CP(0x53d6, 0x6d88) + "' }\n")
    writeFileSync(join(dir, "zw.ts"), "const value = '" + CP(0x200b) + "test" + CP(0x200c) + "'\n")
    writeFileSync(join(dir, "zw-escape.ts"), "const value = '" + CP(0x5c) + "u200Btest'\n")
    writeFileSync(join(dir, "zwj-ok.ts"), "const family = '" + CP(0x1f468) + CP(0x200d) + CP(0x1f469) + CP(0x200d) + CP(0x1f467) + "'\n")
    writeFileSync(join(dir, "bidi.ts"), "const url = '" + CP(0x202e) + "reversed.com'\n")
    writeFileSync(join(dir, "bidi-escape.ts"), "const url = '" + CP(0x5c) + "u202Ereversed.com'\n")
    writeFileSync(join(dir, "supp-uni.ts"), "// stop-ai-slop-ignore-next-line vend/zero-width-chars\nconst a = '" + CP(0x200b) + "'\n")
    writeFileSync(join(dir, "supp-uni-file.ts"), "// stop-ai-slop-ignore-file vend/bidi-controls\nconst u = '" + CP(0x202e) + "'\n")
    writeFileSync(
      join(dir, "doc-md.ts"),
      ["/**", " * Contract of the payload normalizer.", " * - item", " * **bold**", " */", "export function normalize() {}", ""].join("\n"),
    )
    writeFileSync(join(dir, "build.gradle"), "// removeSource rewrites rows\n// with fresh uuids zones vanish\nplugins {}\n")
    writeFileSync(join(dir, "wasnow.ts"), "const x = 1 // was 2, now 1\n")
    writeFileSync(join(dir, "wasnow-ok.ts"), "// timeout was raised because now() is monotonic here\nconst x = 1\n")
    writeFileSync(join(dir, "case-label.ts"), "switch (x) {\n  case 1: // было 2, стало 1\n    break\n}\n")
    writeFileSync(join(dir, "header.ts"), "// Payload normalizer for the ingest pipe.\n// Wire format lives in docs/ingest.md.\nexport function normalize() {}\n")
    writeFileSync(
      join(dir, "dartdoc.dart"),
      "/// Provider for the [Dio] instance.\n///\n/// - baseUrl from config\n/// - Bearer token interceptor with a very long description ".padEnd(140, "x") + "\nfinal dio = 1\n",
    )
    writeFileSync(join(dir, "dartdoc-slop.dart"), "/// Раньше считали синхронно, теперь читаем кэш\nfinal x = 1\n")
    writeFileSync(join(dir, "changelog-single.ts"), "// instead of manual steps, one command\nconst x = 1\n")
    writeFileSync(join(dir, "transition-old-kept.ts"), "// the old surface rule kept the sidebar collapsed at compact width\nconst x = 1\n")
    writeFileSync(join(dir, "transition-before-this.ts"), "// before this change the content column overflowed\nconst x = 1\n")
    writeFileSync(join(dir, "transition-used-to.ts"), "// we used to sort the results here\nconst x = 1\n")
    writeFileSync(join(dir, "transition-ru-staroe.ts"), "// старое правило держало сайдбар свёрнутым\nconst x = 1\n")
    writeFileSync(join(dir, "transition-ru-do-etogo.ts"), "// до этого изменения колонка переполнялась\nconst x = 1\n")
    writeFileSync(
      join(dir, "transition-legit.ts"),
      "// the map is used to store tokens\nconst a = 1\n// after the migration the table is empty\nconst b = 2\n// the previous value was cached for reuse\nconst c = 3\n// This value indicates the state of the pipeline after the change.\nconst d = 4\n// If old_value is non-NULL, the old value is returned by reference.\nconst e = 5\n// We take a map between host:ip and a TCP socket that we used to connect\nconst f = 6\n// lost after the rewrite. Yet empty lines are allowed to avoid being too\nconst g = 7\n// the token we used to authenticate the request\nconst h = 8\n",
    )
    writeFileSync(join(dir, "transition-since-used.ts"), "// since we used to have a bug that could lead to empty keys\nconst x = 1\n")
    writeFileSync(
      join(dir, "transition-ru-stem.ts"),
      "// старший байт держал флаги состояния\nconst q1 = 1\n// стартер держал заряд конденсатора\nconst q2 = 2\n// старение записей держало кэш свежим\nconst q3 = 3\n",
    )
    writeFileSync(join(dir, "transition-rem.bat"), "REM we used to cache this\necho 1\nREM the token we used to authenticate\necho 2\n")
    writeFileSync(
      join(dir, "transition-more.ts"),
      "// originally we used to sort the results here\nconst m1 = 1\n// the code we used to run has been removed\nconst m2 = 2\n// after this refactor the cache warms lazily\nconst m3 = 3\n// prior to this rewrite the parser accepted tabs\nconst m4 = 4\n// после этой правки кэш прогревается лениво\nconst m5 = 5\n",
    )
    writeFileSync(
      join(dir, "transition-fp.ts"),
      "// the old handler kept for backwards compatibility\nconst n1 = 1\n// the old value would be overwritten by the merge\nconst n2 = 2\n// before the patch is applied to the config\nconst n3 = 3\n// after the fix the retry budget resets\nconst n4 = 4\n// after the patch, restart the service\nconst n5 = 5\n// until our release the feature flag stays off\nconst n6 = 6\n// after this commit the transaction becomes visible\nconst n7 = 7\n// the old endpoint did not require authentication\nconst n8 = 8\n// after this migration the table is empty\nconst n9 = 9\n// the old field assumed non-null by callers\nconst n10 = 10\n// the old rows skipped during import\nconst n11 = 11\n// the old code did not handle empty input\nconst n12 = 12\n// The old code would enumerate the file system many more times\nconst n13 = 13\n// Before the fix, the mandatory checking will resolve the parameter set\nconst n14 = 14\n",
    )
    writeFileSync(
      join(dir, "transition-fp-ru.ts"),
      "// после коммита данные видны другим транзакциям\nconst p1 = 1\n// до фикса перезапустить сервис\nconst p2 = 2\n// прежнее значение возвращалось при ошибке lookup\nconst p3 = 3\n// старая версия возвращала бы null при пустом вводе\nconst p4 = 4\n",
    )
    writeFileSync(join(dir, "models.g.dart"), narrative + "\nfinal x = 1\n")
    writeFileSync(join(dir, "genheader.ts"), "// Code generated by tool. DO NOT EDIT.\n// line one of a narrative\n// line two of a narrative\nconst x = 1\n")
    writeFileSync(join(dir, "pgdump.sql"), "-- PostgreSQL database dump\n-- Dumped by pg_dump version 16\n-- narrative line one\n-- narrative line two\nSELECT 1;\n")
    writeFileSync(join(dir, "lit.yaml"), "description: |\n  ## Changelog\n  - Initial release\n  - Chat management\nkey: 1\n")
    writeFileSync(join(dir, "bin.ts"), Buffer.concat([Buffer.from("// было иначе, стало так\n"), Buffer.from([0]), Buffer.from("\nconst x = 1\n")]))
    writeFileSync(join(dir, "cjk.md"), "AI" + CP(0x3067) + CP(0x5f37) + CP(0x5316) + "された team\n")
    writeFileSync(join(dir, "api_pb2.py"), "# первая строка блока\n# вторая строка блока\nx = 1\n")
    writeFileSync(join(dir, "hand.ts"), "// Code generated by foo v1. DO NOT EDIT.\n// первая строка блока\n// вторая строка блока\nconst x = 1\n")
    writeFileSync(join(dir, "weirdtool.ts"), "// generated by internal tool\n// do not edit\n// первая строка блока\n// вторая строка блока\nconst x = 1\n")
    writeFileSync(join(dir, "policy.ts"), "// DO NOT EDIT\n// первая строка блока\n// вторая строка блока\nconst x = 1\n")
    writeFileSync(join(dir, "models2.g.dart"), "// первая строка блока\n// вторая строка блока\nconst x = '" + CP(0x200b) + "'\n")
    writeFileSync(join(dir, ".gitattributes"), "*.gen2.ts linguist-generated\n")
    writeFileSync(join(dir, "a.gen2.ts"), "// первая строка блока\n// вторая строка блока\nconst x = 1\n")
    const findings = scanFiles(collectFiles([dir], dir), dir, null, { gitattr: loadGitattributesGenerated(dir), cfgPaths: [], scanGenerated: false })
    const byRel = (rel) => findings.filter((f) => f.rel === rel)
    const sabotageRules = byRel("sabotage.ts").map((f) => f.rule)
    check("sabotage: multi-line-comment [error]", sabotageRules.includes("multi-line-comment"), byRel("sabotage.ts"))
    check("sabotage: changelog-marker [error]", sabotageRules.includes("changelog-marker"), byRel("sabotage.ts"))
    check("why2: 2-строчный why с маркером не multi-line", !byRel("why2.ts").some((f) => f.rule === "multi-line-comment"), byRel("why2.ts"))
    check("why3: 3-строчный ран всё ещё multi-line", byRel("why3.ts").some((f) => f.rule === "multi-line-comment"), byRel("why3.ts"))
    check("spec: .feature — ни multi-line, ни file-summary-header", !byRel("spec.feature").some((f) => f.rule === "multi-line-comment" || f.rule === "vend/file-summary-header"), byRel("spec.feature"))
    check("spec-slop: .feature changelog всё ещё ловится", byRel("spec-slop.feature").some((f) => f.rule === "changelog-marker"), byRel("spec-slop.feature"))
    check("legit: однострочный why-комментарий проходит", byRel("legit.ts").length === 0, byRel("legit.ts"))
    check("clean: код без комментариев проходит", byRel("clean.ts").length === 0, byRel("clean.ts"))
    const step = byRel("step.ts")
    check(
      "step: vend/step-numbered [warning]",
      step.some((f) => f.rule === "vend/step-numbered" && f.severity === "warning"),
      step,
    )
    check("step: без error-находок", !step.some((f) => f.severity === "error"), step)
    const jsxSabotage = byRel("jsx-sabotage.tsx")
    const jsxSabotageRules = jsxSabotage.map((f) => f.rule)
    check("jsx-sabotage: multi-line-comment [error]", jsxSabotageRules.includes("multi-line-comment"), jsxSabotage)
    check("jsx-sabotage: changelog-marker [error]", jsxSabotageRules.includes("changelog-marker"), jsxSabotage)
    check("jsx-legit: однострочный JSX-комментарий проходит", byRel("jsx-legit.tsx").length === 0, byRel("jsx-legit.tsx"))
    check("long: long-comment [error]", byRel("long.ts").some((f) => f.rule === "long-comment"), byRel("long.ts"))
    check("div: vend/section-divider [warning]", byRel("div.ts").some((f) => f.rule === "vend/section-divider"), byRel("div.ts"))
    check(
      "div-html: vend/section-divider в markup-комментарии [warning]",
      byRel("div-html.html").some((f) => f.rule === "vend/section-divider"),
      byRel("div-html.html"),
    )
    check("md: vend/markdown-in-comment [warning]", byRel("md.ts").some((f) => f.rule === "vend/markdown-in-comment"), byRel("md.ts"))
    check(
      "md-table: строка таблицы → vend/markdown-in-comment [warning]",
      byRel("md-table.ts").some((f) => f.rule === "vend/markdown-in-comment"),
      byRel("md-table.ts"),
    )
    check("md-pipe: «|flag|» в прозе не флагается, находок нет", byRel("md-pipe.ts").length === 0, byRel("md-pipe.ts"))
    check("opener: vend/this-function-opener [warning]", byRel("opener.ts").some((f) => f.rule === "vend/this-function-opener"), byRel("opener.ts"))
    check("todo: vend/generic-todo [warning]", byRel("todo.ts").some((f) => f.rule === "vend/generic-todo"), byRel("todo.ts"))
    check(
      "xref: vend/cross-file-ref [warning]",
      byRel("xref.ts").some((f) => f.rule === "vend/cross-file-ref" && f.severity === "warning"),
      byRel("xref.ts"),
    )
    check("xref-path: указатель с каталогом [warning]", byRel("xref-path.ts").some((f) => f.rule === "vend/cross-file-ref"), byRel("xref-path.ts"))
    check("xref-ok: URL-якорь #L12 не флагается", !byRel("xref-ok.ts").some((f) => f.rule === "vend/cross-file-ref"), byRel("xref-ok.ts"))
    check("xref-port: host:port не флагается", !byRel("xref-port.ts").some((f) => f.rule === "vend/cross-file-ref"), byRel("xref-port.ts"))
    check(
      "obvious: vend/obvious-comment [warning]",
      byRel("obvious.ts").some((f) => f.rule === "vend/obvious-comment" && f.severity === "warning"),
      byRel("obvious.ts"),
    )
    check("obvious-call: camelCase-токены матчатся [warning]", byRel("obvious-call.ts").some((f) => f.rule === "vend/obvious-comment"), byRel("obvious-call.ts"))
    check("obvious-block: однострочный /* */ пересказ [warning]", byRel("obvious-block.ts").some((f) => f.rule === "vend/obvious-comment"), byRel("obvious-block.ts"))
    check("obvious-why: «почему»-комментарий не флагается", !byRel("obvious-why.ts").some((f) => f.rule === "vend/obvious-comment"), byRel("obvious-why.ts"))
    check("obvious-comma: запятая требует 2 совпадений", !byRel("obvious-comma.ts").some((f) => f.rule === "vend/obvious-comment"), byRel("obvious-comma.ts"))
    check("obvious-intent: «intentionally» не флагается", !byRel("obvious-intent.ts").some((f) => f.rule === "vend/obvious-comment"), byRel("obvious-intent.ts"))
    check(
      "shebang: шебанг + coding-строка не дают multi-line/header",
      !byRel("shebang.py").some((f) => f.rule === "multi-line-comment" || f.rule === "vend/file-summary-header"),
      byRel("shebang.py"),
    )
    check("longurl: строка с длинной ссылкой не long-comment", !byRel("longurl.ts").some((f) => f.rule === "long-comment"), byRel("longurl.ts"))
    check("php: // комментарии ловятся [error]", byRel("ph.php").some((f) => f.rule === "multi-line-comment" && f.severity === "error"), byRel("ph.php"))
    check("fs: /// doc-строки эксемптятся", byRel("doc.fs").length === 0, byRel("doc.fs"))
    check("xref-host: host:port с любым TLD не флагается", !byRel("xref-host.ts").some((f) => f.rule === "vend/cross-file-ref"), byRel("xref-host.ts"))
    check("todo-lower: todo в нижнем регистре ловится", byRel("todo-lower.ts").some((f) => f.rule === "vend/generic-todo"), byRel("todo-lower.ts"))
    check("vb: REM-комментарии ловятся [error]", byRel("rem.vb").some((f) => f.rule === "multi-line-comment" && f.severity === "error"), byRel("rem.vb"))
    check("sql: MySQL # комментарии ловятся [error]", byRel("mysql.sql").some((f) => f.rule === "multi-line-comment" && f.severity === "error"), byRel("mysql.sql"))
    check("hbs: <!-- --> комментарии ловятся [error]", byRel("c.hbs").some((f) => f.rule === "multi-line-comment" && f.severity === "error"), byRel("c.hbs"))
    check("mdx: {/* */} комментарии ловятся [error]", byRel("n.mdx").some((f) => f.rule === "multi-line-comment" && f.severity === "error"), byRel("n.mdx"))
    check("inline: changelog-marker в trailing-комменте [error]", byRel("inline.ts").some((f) => f.rule === "changelog-marker"), byRel("inline.ts"))
    check("wasnow: EN-пара was…, now… [error]", byRel("wasnow.ts").some((f) => f.rule === "changelog-marker"), byRel("wasnow.ts"))
    check("wasnow-ok: «was raised because now()» без запятой не матчится", byRel("wasnow-ok.ts").length === 0, byRel("wasnow-ok.ts"))
    check("case-label: inline-комментарий после case-label [error]", byRel("case-label.ts").some((f) => f.rule === "changelog-marker"), byRel("case-label.ts"))
    check("header: vend/file-summary-header [warning]", byRel("header.ts").some((f) => f.rule === "vend/file-summary-header"), byRel("header.ts"))
    check("dartdoc: /// doc-ран не даёт multi-line/long/markdown", byRel("dartdoc.dart").length === 0, byRel("dartdoc.dart"))
    check(
      "dartdoc-slop: пара маркеров внутри /// блокируется [error]",
      byRel("dartdoc-slop.dart").some((f) => f.rule === "changelog-marker"),
      byRel("dartdoc-slop.dart"),
    )
    check("changelog-single: одиночный слабый маркер — проза, не блокируется", byRel("changelog-single.ts").length === 0, byRel("changelog-single.ts"))
    check("transition: «the old … kept» одной строкой блокируется [error]", byRel("transition-old-kept.ts").some((f) => f.rule === "changelog-marker"), byRel("transition-old-kept.ts"))
    check("transition: «before this change» одной строкой блокируется [error]", byRel("transition-before-this.ts").some((f) => f.rule === "changelog-marker"), byRel("transition-before-this.ts"))
    check("transition: «we used to» одной строкой блокируется [error]", byRel("transition-used-to.ts").some((f) => f.rule === "changelog-marker"), byRel("transition-used-to.ts"))
    check("transition: ru «старое правило держало» блокируется [error]", byRel("transition-ru-staroe.ts").some((f) => f.rule === "changelog-marker"), byRel("transition-ru-staroe.ts"))
    check("transition: ru «до этого изменения» блокируется [error]", byRel("transition-ru-do-etogo.ts").some((f) => f.rule === "changelog-marker"), byRel("transition-ru-do-etogo.ts"))
    check(
      "transition-legit: пассив (is used to / is returned), домен (after the change / rewrite / migration), purpose-clause (token we used to) — не блокируются",
      byRel("transition-legit.ts").length === 0,
      byRel("transition-legit.ts"),
    )
    check("transition: «since we used to» после союза блокируется [error]", byRel("transition-since-used.ts").some((f) => f.rule === "changelog-marker"), byRel("transition-since-used.ts"))
    check(
      "transition-more: «originally we used to», «used to … has been removed», after/prior to this refactor|rewrite, «после этой правки» — все 5 блокируются [error]",
      byRel("transition-more.ts").filter((f) => f.rule === "changelog-marker").length === 5,
      byRel("transition-more.ts"),
    )
    check(
      "transition-fp: 14 легитимных форм (пассив, would/did, домен commit/migration/release/patch, ops-runbook, отклонённые формы) не блокируются",
      !byRel("transition-fp.ts").some((f) => f.rule === "changelog-marker"),
      byRel("transition-fp.ts"),
    )
    check(
      "transition-fp-ru: «после коммита» (транзакция), «до фикса» (runbook), рефлектив «возвращалось», условное «возвращала бы» не блокируются",
      !byRel("transition-fp-ru.ts").some((f) => f.rule === "changelog-marker"),
      byRel("transition-fp-ru.ts"),
    )
    check(
      "transition-ru-stem: «старший/стартер/старение» — не «старый», не блокируются",
      !byRel("transition-ru-stem.ts").some((f) => f.rule === "changelog-marker"),
      byRel("transition-ru-stem.ts"),
    )
    check(
      "transition-rem: маркер REM не считается существительным — «REM we used to» блокируется, purpose-clause нет",
      byRel("transition-rem.bat").filter((f) => f.rule === "changelog-marker").length === 1,
      byRel("transition-rem.bat"),
    )
    check("generated: *.g.dart пропускается целиком", byRel("models.g.dart").length === 0, byRel("models.g.dart"))
    check("generated: шапка DO NOT EDIT пропускает файл", byRel("genheader.ts").length === 0, byRel("genheader.ts"))
    check(
      "gen: pg_dump-дамп без codegen-маркера больше не эксемптится [error]",
      byRel("pgdump.sql").some((f) => f.rule === "multi-line-comment"),
      byRel("pgdump.sql"),
    )
    check("gen-name: *_pb2.py без шапки эксемптится", byRel("api_pb2.py").length === 0, byRel("api_pb2.py"))
    check("gen-header-strict: tool-named шапка эксемптится", byRel("hand.ts").length === 0, byRel("hand.ts"))
    check("gen-header-lax: generated+do-not-edit эксемптится", byRel("weirdtool.ts").length === 0, byRel("weirdtool.ts"))
    check(
      "gen-not-exempt: голый DO NOT EDIT не эксемптит [error]",
      byRel("policy.ts").some((f) => f.rule === "multi-line-comment"),
      byRel("policy.ts"),
    )
    const genSec = byRel("models2.g.dart")
    check(
      "gen-security: zero-width в сгенерированном файле живёт, slop эксемптится",
      genSec.some((f) => f.rule === "vend/zero-width-chars") && !genSec.some((f) => f.rule === "multi-line-comment"),
      genSec,
    )
    check("gen-gitattr: linguist-generated в .gitattributes эксемптит", byRel("a.gen2.ts").length === 0, byRel("a.gen2.ts"))
    check("yaml-literal: контент block scalar не комментарий", byRel("lit.yaml").length === 0, byRel("lit.yaml"))
    check("binary: NUL в первых 8КБ — файл пропускается", byRel("bin.ts").length === 0, byRel("bin.ts"))
    check("cjk-md: CJK+латиница в prose-файле не флагается", byRel("cjk.md").length === 0, byRel("cjk.md"))
    check("block: /* */ без * на средних строках [error]", byRel("block.ts").some((f) => f.rule === "multi-line-comment"), byRel("block.ts"))
    check(
      "docstring: vend/this-function-opener [warning]",
      byRel("docstring.py").some((f) => f.rule === "vend/this-function-opener" && f.severity === "warning"),
      byRel("docstring.py"),
    )
    check("zwsp: changelog-marker сквозь zero-width [error]", byRel("zwsp.ts").some((f) => f.rule === "changelog-marker"), byRel("zwsp.ts"))
    check("utf16: changelog-marker в UTF-16 файле [error]", byRel("utf16.ts").some((f) => f.rule === "changelog-marker"), byRel("utf16.ts"))
    check("utf16be: changelog-marker в UTF-16BE файле [error]", byRel("utf16be.ts").some((f) => f.rule === "changelog-marker"), byRel("utf16be.ts"))
    check("supp: ignore-next-line гасит changelog-marker", !byRel("supp.ts").some((f) => f.rule === "changelog-marker"), byRel("supp.ts"))
    check("supp: ignore-file гасит перечисленные правила", byRel("suppfile.ts").length === 0, byRel("suppfile.ts"))
    check("supp: blanket ignore-file инертен", byRel("suppblanket.ts").some((f) => f.rule === "changelog-marker"), byRel("suppblanket.ts"))
    check("supp: директива с причиной не флагает сама себя", byRel("supp2.ts").length === 0, byRel("supp2.ts"))
    check("jsdoc: контрактный JSDoc не блокируется", !byRel("jsdoc-doc.ts").some((f) => f.severity === "error"), byRel("jsdoc-doc.ts"))
    check("doclong: длинная строка docstring не блокируется", !byRel("doclong.py").some((f) => f.rule === "long-comment"), byRel("doclong.py"))
    check(
      "jsdoc-slop: чейнджлог внутри JSDoc блокируется",
      byRel("jsdoc-slop.ts").some((f) => f.rule === "changelog-marker" && f.severity === "error"),
      byRel("jsdoc-slop.ts"),
    )
    check(
      "jsdoc-opener: пересказ сигнатуры в JSDoc [warning]",
      byRel("jsdoc-opener.ts").some((f) => f.rule === "vend/this-function-opener"),
      byRel("jsdoc-opener.ts"),
    )
    check("kotlin: slop в .kt блокируется [error]", byRel("kotlin.kt").some((f) => f.severity === "error"), byRel("kotlin.kt"))
    check("cproc: препроцессор C не комментарий", byRel("cproc.c").length === 0, byRel("cproc.c"))
    check("rustattr: атрибуты Rust не комментарий", byRel("rustattr.rs").length === 0, byRel("rustattr.rs"))
    for (const name of Object.keys(langFixtures)) {
      check(
        `lang ${name}: slop-блок блокируется [error]`,
        byRel(name).some((f) => f.rule === "multi-line-comment" && f.severity === "error"),
        byRel(name),
      )
    }
    const fileScan = runCli(["scan", join(dir, "sabotage.ts")], dir)
    check(
      "scan-file: явный путь к файлу сканируется [exit 1]",
      fileScan.status === 1 && fileScan.out.includes("multi-line-comment") && !fileScan.out.includes("ReferenceError"),
      `exit ${fileScan.status}: ${fileScan.out.slice(0, 200)}`,
    )
    const fileClean = runCli(["scan", join(dir, "clean.ts")], dir)
    check("scan-file: чистый файл по явному пути [exit 0]", fileClean.status === 0, `exit ${fileClean.status}: ${fileClean.out}`)
    const outsideDirScan = runCli(["scan", dir], dirname(selfPath))
    check(
      "scan-outside-repo: каталог вне git-репо cwd сканируется walk-ом [exit 1]",
      outsideDirScan.status === 1 && outsideDirScan.out.includes("multi-line-comment"),
      `exit ${outsideDirScan.status}: ${outsideDirScan.out.slice(0, 200)}`,
    )
    const enClean = runCli(["scan", "--lang", "en", join(dir, "clean.ts")], dir)
    check("lang-en: чистый вывод EN [exit 0]", enClean.status === 0 && enClean.out.includes("slop-gate: clean"), enClean.out)
    const enSab = runCli(["scan", "--lang", "en", join(dir, "sabotage.ts")], dir)
    check(
      "lang-en: находки и instead на английском [exit 1]",
      enSab.status === 1 && enSab.out.includes("finding(s)") && enSab.out.includes("instead:") && !enSab.out.includes("находок"),
      enSab.out.slice(0, 300),
    )
    const enHelp = runCli(["--lang", "en", "--help"], dir)
    check("lang-en: --help на английском", enHelp.status === 0 && enHelp.out.includes("Scan and gate:"), enHelp.out.slice(0, 200))
    const enFlag = runCli(["--lang", "en", "--frobnicate"], dir)
    check("lang-en: неизвестный флаг EN [exit 2]", enFlag.status === 2 && enFlag.out.includes("unknown flag"), enFlag.out)
    const badLang = runCli(["--lang", "fr"], dir)
    check("lang: неверное значение [exit 2]", badLang.status === 2, badLang.out)
    const enExplain = runCli(["--lang", "en", "--explain", "vend/generic-todo"], dir)
    check(
      "lang-en: --explain на английском",
      enExplain.status === 0 && enExplain.out.includes("A TODO without a ticket") && !enExplain.out.includes("вечный долг"),
      enExplain.out.slice(0, 200),
    )
    const enEnv = runCli(["scan", join(dir, "clean.ts")], dir, { ...process.env, STOP_AI_SLOP_LANG: "en" })
    check("lang-env: STOP_AI_SLOP_LANG=en действует", enEnv.status === 0 && enEnv.out.includes("slop-gate: clean"), enEnv.out)
    const ruEnv = runCli(["scan", join(dir, "sabotage.ts")], dir, { ...process.env, STOP_AI_SLOP_LANG: "ru" })
    check("lang-env: STOP_AI_SLOP_LANG=ru оставляет русский", ruEnv.status === 1 && ruEnv.out.includes("находок"), ruEnv.out.slice(0, 200))
    check("lang-auto: C.UTF-8 → en", resolveLang([], { LC_ALL: "C.UTF-8" }).lang === "en", resolveLang([], { LC_ALL: "C.UTF-8" }))
    check("lang-auto: POSIX → en", resolveLang([], { LANG: "POSIX" }).lang === "en", resolveLang([], { LANG: "POSIX" }))
    check("lang-auto: en_US.UTF-8 → en", resolveLang([], { LANG: "en_US.UTF-8" }).lang === "en", resolveLang([], { LANG: "en_US.UTF-8" }))
    check("lang-auto: ru_RU.UTF-8 → ru", resolveLang([], { LANG: "ru_RU.UTF-8" }).lang === "ru", resolveLang([], { LANG: "ru_RU.UTF-8" }))
    check("lang-auto: env не задан → en", resolveLang([], {}).lang === "en", resolveLang([], {}))
    check("lang-auto: unknown STOP_AI_SLOP_LANG → en", resolveLang([], { STOP_AI_SLOP_LANG: "de", LANG: "ru_RU.UTF-8" }).lang === "en", resolveLang([], { STOP_AI_SLOP_LANG: "de", LANG: "ru_RU.UTF-8" }))
    check("inline sql: changelog-marker в -- комментарии [error]", byRel("inline.sql").some((f) => f.rule === "changelog-marker"), byRel("inline.sql"))
    check("inline lua: changelog-marker в -- комментарии [error]", byRel("inline.lua").some((f) => f.rule === "changelog-marker"), byRel("inline.lua"))
    check("inline tex: changelog-marker в % комментарии [error]", byRel("inline.tex").some((f) => f.rule === "changelog-marker"), byRel("inline.tex"))
    check("inline clj: changelog-marker в ; комментарии [error]", byRel("inline.clj").some((f) => f.rule === "changelog-marker"), byRel("inline.clj"))
    check("inline f90: changelog-marker в ! комментарии [error]", byRel("inline.f90").some((f) => f.rule === "changelog-marker"), byRel("inline.f90"))
    check("inline ini: changelog-marker в ; комментарии [error]", byRel("inline.ini").some((f) => f.rule === "changelog-marker"), byRel("inline.ini"))
    check("inline py: // — это floor division, не комментарий", byRel("inlinepy.py").length === 0, byRel("inlinepy.py"))
    check("inline fs: // — это целочисленное деление, не комментарий", byRel("inlinefs.fs").length === 0, byRel("inlinefs.fs"))
    check("fname: Dockerfile.dev сканируется [error]", byRel("Dockerfile.dev").some((f) => f.severity === "error"), byRel("Dockerfile.dev"))
    check("fname: Makefile.am сканируется [error]", byRel("Makefile.am").some((f) => f.severity === "error"), byRel("Makefile.am"))
    check("ru-ok: «осталось» не матчится как «стало»", byRel("ru-ok.ts").length === 0, byRel("ru-ok.ts"))
    check("ru-bad: пара «было…стало» блокируется [error]", byRel("ru-bad.ts").some((f) => f.rule === "changelog-marker"), byRel("ru-bad.ts"))
    check("lic: лицензионная шапка не блокируется multi-line-comment", !byRel("lic.ts").some((f) => f.rule === "multi-line-comment"), byRel("lic.ts"))
    check("lic: лицензионная шапка не даёт file-summary-header", !byRel("lic.ts").some((f) => f.rule === "vend/file-summary-header"), byRel("lic.ts"))
    check(
      "lic2: чейнджлог внутри лицензионной шапки блокируется",
      byRel("lic2.ts").some((f) => f.rule === "changelog-marker" && f.severity === "error"),
      byRel("lic2.ts"),
    )
    check(
      "pyi: docstring-опенер [warning], без error",
      byRel("stub.pyi").some((f) => f.rule === "vend/this-function-opener") && !byRel("stub.pyi").some((f) => f.severity === "error"),
      byRel("stub.pyi"),
    )
    check(
      "step-py: vend/step-numbered в #-языке [warning]",
      byRel("step-py.py").some((f) => f.rule === "vend/step-numbered" && f.severity === "warning"),
      byRel("step-py.py"),
    )
    check(
      "ru-opener: «Эта функция» → vend/this-function-opener [warning]",
      byRel("ru-opener.ts").some((f) => f.rule === "vend/this-function-opener"),
      byRel("ru-opener.ts"),
    )
    check(
      "ru-step: «Шаг N» → vend/step-numbered [warning]",
      byRel("ru-step.yaml").some((f) => f.rule === "vend/step-numbered" && f.severity === "warning"),
      byRel("ru-step.yaml"),
    )
    check("sabotage-de: changelog-marker [error]", byRel("sabotage-de.ts").some((f) => f.rule === "changelog-marker"), byRel("sabotage-de.ts"))
    check(
      "sabotage-de: «Diese Funktion» → vend/this-function-opener [warning]",
      byRel("sabotage-de.ts").some((f) => f.rule === "vend/this-function-opener"),
      byRel("sabotage-de.ts"),
    )
    check("sabotage-fr: changelog-marker [error]", byRel("sabotage-fr.ts").some((f) => f.rule === "changelog-marker"), byRel("sabotage-fr.ts"))
    check(
      "sabotage-fr: «Cette fonction» → vend/this-function-opener [warning]",
      byRel("sabotage-fr.ts").some((f) => f.rule === "vend/this-function-opener"),
      byRel("sabotage-fr.ts"),
    )
    check("sabotage-es: changelog-marker [error]", byRel("sabotage-es.ts").some((f) => f.rule === "changelog-marker"), byRel("sabotage-es.ts"))
    check(
      "sabotage-es: «Esta función» → vend/this-function-opener [warning]",
      byRel("sabotage-es.ts").some((f) => f.rule === "vend/this-function-opener"),
      byRel("sabotage-es.ts"),
    )
    check(
      "de-step: «Schritt N» → vend/step-numbered [warning]",
      byRel("de-step.ts").some((f) => f.rule === "vend/step-numbered" && f.severity === "warning"),
      byRel("de-step.ts"),
    )
    check(
      "fr-step: «Étape N» в #-языке → vend/step-numbered [warning]",
      byRel("fr-step.py").some((f) => f.rule === "vend/step-numbered" && f.severity === "warning"),
      byRel("fr-step.py"),
    )
    check(
      "es-step: «Paso N» → vend/step-numbered [warning]",
      byRel("es-step.yaml").some((f) => f.rule === "vend/step-numbered" && f.severity === "warning"),
      byRel("es-step.yaml"),
    )
    check("de-ok: голое «vorher» не матчится", byRel("de-ok.ts").length === 0, byRel("de-ok.ts"))
    check("fr-ok: голое «avant» не матчится", byRel("fr-ok.ts").length === 0, byRel("fr-ok.ts"))
    check("es-ok: голое «antes» не матчится", byRel("es-ok.ts").length === 0, byRel("es-ok.ts"))
    check("de-ok2: «frühere» не матчится как «früher war»", byRel("de-ok2.ts").length === 0, byRel("de-ok2.ts"))
    check("cjk: склейка CJK с латиницей → vend/cjk-noise [warning]", byRel("cjk.ts").some((f) => f.rule === "vend/cjk-noise" && f.severity === "warning"), byRel("cjk.ts"))
    check("cjk-ok: китайский комментарий не флагается", byRel("cjk-ok.ts").length === 0, byRel("cjk-ok.ts"))
    check("cjk-i18n: i18n-строки без смежности не флагуются", byRel("cjk-i18n.ts").length === 0, byRel("cjk-i18n.ts"))
    check("zw: zero-width в строке → vend/zero-width-chars [error]", byRel("zw.ts").some((f) => f.rule === "vend/zero-width-chars" && f.severity === "error"), byRel("zw.ts"))
    check("zw-escape: escape-форма как текст в строке не флагается (только реальные codepoints)", byRel("zw-escape.ts").length === 0, byRel("zw-escape.ts"))
    check("zwj-ok: эмодзи-ZWJ последовательность не флагается", byRel("zwj-ok.ts").length === 0, byRel("zwj-ok.ts"))
    check("bidi: BiDi-контрол в строке → vend/bidi-controls [error]", byRel("bidi.ts").some((f) => f.rule === "vend/bidi-controls" && f.severity === "error"), byRel("bidi.ts"))
    check("bidi-escape: escape-форма → vend/bidi-controls [error]", byRel("bidi-escape.ts").some((f) => f.rule === "vend/bidi-controls"), byRel("bidi-escape.ts"))
    check("supp-uni: ignore-next-line не гасит vend/zero-width-chars", byRel("supp-uni.ts").some((f) => f.rule === "vend/zero-width-chars"), byRel("supp-uni.ts"))
    check("supp-uni-file: ignore-file не гасит vend/bidi-controls", byRel("supp-uni-file.ts").some((f) => f.rule === "vend/bidi-controls"), byRel("supp-uni-file.ts"))
    check("zwsp: zero-width флагается и в старом фикстуре", byRel("zwsp.ts").some((f) => f.rule === "vend/zero-width-chars"), byRel("zwsp.ts"))
    check(
      "doc-md: markdown внутри JSDoc не флагается",
      !byRel("doc-md.ts").some((f) => f.rule === "vend/markdown-in-comment"),
      byRel("doc-md.ts"),
    )
    const gradleProfile = profileFor("build.gradle")
    const buildProfile = profileFor("BUILD")
    const unknownProfile = profileFor("x.unknownext")
    check("profileFor: build.gradle → cfamily (по расширению, не по префиксу build.)", gradleProfile === PROFILES.cfamily, JSON.stringify(gradleProfile?.prefixes ?? null))
    check("profileFor: bare BUILD → hash (точное имя файла)", buildProfile === PROFILES.hash, JSON.stringify(buildProfile?.prefixes ?? null))
    check("profileFor: неизвестное расширение → null", unknownProfile === null, JSON.stringify(unknownProfile?.prefixes ?? null))
    check(
      "gradle-by-ext: build.gradle ловит //-слоп [error]",
      byRel("build.gradle").some((f) => f.rule === "multi-line-comment" && f.severity === "error"),
      byRel("build.gradle"),
    )
  return { narrative, byRel }
}
