import { detectCommentSlop, profileFor } from "../../scan.mjs"
import { checkArch } from "../../src/arch/checks.mjs"
import { checkClones } from "../../src/clone/checks.mjs"

export default async function ({ check, selfRoot }) {
  const userScriptClean = detectCommentSlop(
    [
      "// ==UserScript==",
      "// @name         Demo Capture",
      "// @namespace    https://example.invalid/ns",
      "// @version      1.0.0",
      "// @match        https://example.invalid/*",
      "// ==/UserScript==",
      "export const run = () => 1",
    ],
    profileFor("demo.user.js"),
  )
  const userScriptWithSlop = detectCommentSlop(
    [
      "// ==UserScript==",
      "// @name         Demo Capture",
      "// ==/UserScript==",
      "// line one of real slop",
      "// line two of real slop",
      "export const run = () => 1",
    ],
    profileFor("demo.user.js"),
  )
  check(
    "v31-userscript-exempt: ==UserScript== метаблок эксемптится, слоп после него ловится",
    userScriptClean.length === 0 && userScriptWithSlop.some((f) => f.rule === "multi-line-comment"),
    JSON.stringify({ clean: userScriptClean.length, withSlop: userScriptWithSlop.length }),
  )

  const quotedClean = detectCommentSlop(
    [
      '// never write "we used to" in comments',
      "const a = 1",
      "// the policy forbids 'before this change' in headers",
      "const b = 2",
    ],
    profileFor("policy.ts"),
  )
  const unquotedReal = detectCommentSlop(["// we used to cache this in memory", "const a = 1"], profileFor("policy.ts"))
  check(
    "v31-blankout-quotes: цитаты в кавычках не флагаются changelog-marker, живая наррация ловится",
    quotedClean.length === 0 && unquotedReal.some((f) => f.rule === "changelog-marker"),
    JSON.stringify({ quotedClean: quotedClean.length, unquotedReal: unquotedReal.length }),
  )

  const archSrc = checkArch(["skill/scripts/src"], selfRoot, {})
  const clonesSrc = checkClones(["skill/scripts/src"], selfRoot, {})
  const archSelfTest = checkArch(["skill/scripts/selftest.mjs"], selfRoot, {})
  check(
    "v31-dogfood-clean: skill/scripts/src имеет 0 arch и 0 clone находок; selftest.mjs < 1000 SLOC",
    archSrc.length === 0 && clonesSrc.length === 0 && archSelfTest.length === 0,
    JSON.stringify({ archSrc, clonesSrc, archSelfTest }),
  )
}
