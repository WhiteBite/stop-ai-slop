import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { checkTestFile, analyzeTestFiles } from "../../src/layers/test/checks.mjs"
import { blankJsCommentsStrings, detectJsBlankerDesync, extractTestBlocks, isTestFilePath } from "../../src/layers/test/extract.mjs"
import { HARNESS_RULE_MAP } from "../../src/runtime/harness-rules.mjs"

const FIXTURE_RULES = [
  ["tautology", "test/tautology"],
  ["focused-test", "test/focused-test"],
  ["no-assertion", "test/no-assertion"],
  ["bare-expect", "test/bare-expect"],
  ["mocked-subject", "test/mocked-subject"],
  ["snapshot-only", "test/snapshot-only"],
  ["sole-weak-assertion", "test/sole-weak-assertion"],
  ["swallowed-assertion", "test/swallowed-assertion"],
  ["unawaited-assertion", "test/unawaited-assertion"],
  ["fixed-sleep", "test/fixed-sleep"],
]

export default async function ({ check, runCli, selfRoot, dir }) {
  for (const [fixtureName, ruleId] of FIXTURE_RULES) {
    const path = join(selfRoot, "tests", "fixtures", "testlayer", `${fixtureName}.json`)
    const cases = JSON.parse(readFileSync(path, "utf8"))
    const positives = cases.filter((c) => c.positive)
    const negatives = cases.filter((c) => !c.positive)
    check(`testlayer/${fixtureName}: fixture contract >=3 positive, >=5 negative`, positives.length >= 3 && negatives.length >= 5, `pos=${positives.length} neg=${negatives.length}`)
    for (const c of cases) {
      const inScope = isTestFilePath(c.rel)
      const findings = inScope ? checkTestFile(c.rel, c.text) : []
      const hits = findings.filter((f) => f.rule === ruleId)
      if (c.positive) {
        check(`testlayer/${fixtureName}/${c.name}: positive case fires`, hits.length >= 1, JSON.stringify(findings.map((f) => f.rule)))
      } else {
        check(`testlayer/${fixtureName}/${c.name}: negative case stays clean`, hits.length === 0, JSON.stringify(hits))
      }
    }
  }

  {
    const ids = ["test/tautology", "test/focused-test", "test/no-assertion", "test/bare-expect", "test/mocked-subject", "test/snapshot-only", "test/sole-weak-assertion", "test/swallowed-assertion", "test/unawaited-assertion", "test/fixed-sleep"]
    const rules = ids.map((id) => HARNESS_RULE_MAP.get(id))
    check(
      "testlayer/metadata: all rules registered experimental+warning with full harness fields",
      rules.every((r) => r?.experimental === true && r?.severity === "warning") &&
        rules.every((r) => ["message", "why", "instead", "write", "ignoreWhen", "doNot", "ifBlocked"].every((k) => typeof r[k] === "string")),
      JSON.stringify(rules.map((r) => [r?.id, r?.experimental, r?.severity])),
    )
  }

  {
    const adversarial = [
      {
        name: "expect.assertions try-pattern",
        rel: "a.test.js",
        rule: "test/no-assertion",
        text: 'it("x", async () => {\n  expect.assertions(1)\n  try {\n    await boom()\n  } catch (e) {\n    expect(e.message).toBe("x")\n  }\n})\n',
      },
      {
        name: "invoked assert_called_once_with stays silent",
        rel: "test_a.py",
        rule: "test/bare-expect",
        text: "def test_x():\n    run()\n    m.assert_called_once_with(1)\n",
      },
      {
        name: "await expect(p).rejects modifier tail",
        rel: "a.test.js",
        rule: "test/bare-expect",
        text: 'it("x", async () => {\n  await expect(p).rejects\n})\n',
      },
      {
        name: "bare package mock same-named as subject stays silent",
        rel: "cart.test.ts",
        rule: "test/mocked-subject",
        text: 'vi.mock("cart")\nit("t", () => {\n  expect(cart.total()).toBe(1)\n})\n',
      },
      {
        name: "weak existence assertion beside behavioral assertion",
        rel: "a.test.js",
        rule: "test/sole-weak-assertion",
        text: 'it("x", () => {\n  expect(make()).toBeDefined()\n  expect(total()).toBe(42)\n})\n',
      },
      {
        name: "assertion-count jest try pattern",
        rel: "a.test.js",
        rule: "test/swallowed-assertion",
        text: 'it("x", async () => {\n  expect.assertions(2)\n  try {\n    const result = await parse()\n    expect(result.ok).toBe(true)\n  } catch (e) {\n    fail("unexpected")\n    expect(e.code).toBe("E_PARSE")\n  }\n})\n',
      },
      {
        name: "stored rejection promise awaited later",
        rel: "a.test.js",
        rule: "test/unawaited-assertion",
        text: 'it("x", async () => {\n  const p = expect(boom()).rejects\n  await p\n})\n',
      },
      {
        name: "polling waitFor helper is not fixed sleep",
        rel: "a.test.js",
        rule: "test/fixed-sleep",
        text: 'it("x", async () => {\n  await waitFor(() => expect(status()).toBe("ready"), { timeout: 1000 })\n})\n',
      },
      {
        name: "isinstance sole assertion is a boolean contract",
        rel: "test_a.py",
        rule: "test/sole-weak-assertion",
        text: "def test_x():\n    result = build()\n    assert isinstance(result, User)\n",
      },
      {
        name: "attribute truthiness is a boolean contract",
        rel: "test_a.py",
        rule: "test/sole-weak-assertion",
        text: "def test_x():\n    response = fetch()\n    assert response.ok\n",
      },
      {
        name: "patch-where-looked-up idiom stays silent",
        rel: "test_cart.py",
        rule: "test/mocked-subject",
        text: "from unittest.mock import patch\n\n@patch(\"cart.db\")\ndef test_x(m):\n    assert cart.total() == 1\n",
      },
      {
        name: "patching one subject attribute stays silent",
        rel: "test_cart.py",
        rule: "test/mocked-subject",
        text: "from unittest.mock import patch\n\n@patch(\"cart.total\")\ndef test_x(m):\n    assert cart.total() == 1\n",
      },
      {
        name: "chai property matcher chain is invoked",
        rel: "a.test.js",
        rule: "test/bare-expect",
        text: 'it("x", () => {\n  expect(flag).to.be.true\n})\n',
      },
      {
        name: "sinon-chai calledOnce property chain is invoked",
        rel: "a.test.js",
        rule: "test/bare-expect",
        text: 'it("x", () => {\n  expect(spy).to.have.been.calledOnce\n})\n',
      },
      {
        name: "empty catch beside real assertions is cleanup",
        rel: "a.test.js",
        rule: "test/swallowed-assertion",
        text: 'it("x", () => {\n  try {\n    fs.unlinkSync(f)\n  } catch {}\n  expect(cart.total()).toBe(42)\n})\n',
      },
      {
        name: "expression-body arrow returns the promise assertion",
        rel: "a.test.js",
        rule: "test/unawaited-assertion",
        text: 'it("x", () => expect(boom()).rejects.toThrow("boom"))\n',
      },
      {
        name: "expect inside awaited promise timer is held",
        rel: "a.test.js",
        rule: "test/unawaited-assertion",
        text: 'it("x", async () => {\n  await new Promise((resolve) => setTimeout(() => {\n    expect(status()).toBe("ready")\n    resolve()\n  }, 100))\n})\n',
      },
      {
        name: "pytest.warns context manager counts as assertion",
        rel: "test_a.py",
        rule: "test/no-assertion",
        text: "import pytest\n\ndef test_x():\n    with pytest.warns(DeprecationWarning):\n        legacy()\n",
      },
      {
        name: "throwing RTL query counts as assertion evidence",
        rel: "a.test.jsx",
        rule: "test/no-assertion",
        text: 'it("x", () => {\n  renderCart()\n  screen.getByRole("button")\n})\n',
      },
    ]
    for (const c of adversarial) {
      const hits = checkTestFile(c.rel, c.text).filter((f) => f.rule === c.rule)
      check(`testlayer/adversarial/${c.name}: ${c.rule} stays silent`, hits.length === 0, JSON.stringify(hits))
    }
    const firing = checkTestFile("cart.test.ts", 'vi.mock("./cart")\nit("t", () => {\n  expect(cart.total())\n})\n')
    check(
      "testlayer/adversarial: subject mock + bare expect both fire in one file",
      firing.some((f) => f.rule === "test/mocked-subject") && firing.some((f) => f.rule === "test/bare-expect") && firing.some((f) => f.rule === "test/no-assertion") === false,
      JSON.stringify(firing.map((f) => f.rule)),
    )
    const p43Text = 'it("weak", () => {\n  expect(make()).toBeDefined()\n})\n' +
      'it("swallowed", async () => {\n  try {\n    await boom()\n  } catch (e) {\n    expect(e.message).toBe("boom")\n  }\n})\n' +
      'it("unawaited", async () => {\n  expect(boom()).rejects.toThrow("boom")\n})\n' +
      'it("sleep", async () => {\n  await new Promise((resolve) => setTimeout(resolve, 100))\n  expect(status()).toBe("ready")\n})\n'
    const p43 = checkTestFile("p43.test.js", p43Text)
    const p43ids = new Set(p43.map((f) => f.rule))
    check(
      "testlayer/p43-positive-composite: all four final-wave rules fire",
      ["test/sole-weak-assertion", "test/swallowed-assertion", "test/unawaited-assertion", "test/fixed-sleep"].every((id) => p43ids.has(id)),
      JSON.stringify([...p43ids]),
    )
    const firingCases = [
      ["test/swallowed-assertion", "v.test.js", 'it("x", () => {\n  try {\n    loadCart()\n  } catch {}\n})\n', "vacuous empty catch with no assertions"],
      ["test/fixed-sleep", "v.spec.js", 'it("x", () => {\n  cy.wait(500)\n  expect(x).toBe(1)\n})\n', "cy.wait literal"],
      ["test/fixed-sleep", "v.test.js", 'it("x", async () => {\n  await delay(200)\n  expect(x).toBe(1)\n})\n', "named delay literal"],
      ["test/bare-expect", "v.test.js", 'it("x", () => {\n  expect(cart.total()).not\n})\n', ".not terminal chain"],
      ["test/mocked-subject", "test_cart.py", "from unittest.mock import patch\n\n@patch(\"cart\")\ndef test_x(m):\n    assert cart.total() == 1\n", "wholesale module patch"],
      ["test/snapshot-only", "v.test.js", 'it("x", () => {\n  expect(render()).toMatchImageSnapshot()\n})\n', "image snapshot matcher"],
    ]
    for (const [rule, rel, text, label] of firingCases) {
      const hits = checkTestFile(rel, text).filter((f) => f.rule === rule)
      check(`testlayer/adversarial-positive/${label}: ${rule} fires`, hits.length >= 1, JSON.stringify(hits))
    }
  }

  {
    const text = 'describe("outer", () => {\n  describe("inner", () => {\n    it("deep", function () {\n      expect(true).toBe(true)\n    })\n  })\n})\n'
    const ext = extractTestBlocks(text, "x.test.js")
    const kinds = ext.blocks.map((b) => `${b.callee}:${b.kind}`)
    check(
      "testlayer/extract: nested describes and function bodies extract",
      ext.blocks.length === 3 && kinds.includes("describe:suite") && ext.failed === 0,
      JSON.stringify(kinds),
    )
    const broken = extractTestBlocks('it("open", () => {\n  expect(true).toBe(true)\n', "x.test.js")
    check("testlayer/extract: unbalanced braces fail soft without throwing", broken.failed >= 1 && broken.blocks.length === 0, JSON.stringify({ failed: broken.failed, blocks: broken.blocks.length }))
  }

  {
    const py = 'def test_payload():\n    payload = """\n{\n  "a": 1\n}\nzero = 0\n"""\n    assert "a" in payload\n\ndef test_next():\n    assert True\n'
    const pyExt = extractTestBlocks(py, "test_payload.py")
    check(
      "testlayer/extract-tf2: python triple-string dedents do not truncate the body",
      pyExt.blocks.length === 2 && pyExt.blocks[0].bodyLines.some((line) => line.scan.includes("assert")) && pyExt.failed === 0,
      JSON.stringify(pyExt.blocks.map((b) => [b.name, b.endLine, b.bodyLines.length])),
    )
    const js = 'it("x", () => {\n  const a = /[{(]/\n  const b = /[/*]/\n  const c = /[//]/\n  const d = left++ / right / divisor\n  expect(a.test(x)).toBe(true)\n})\n'
    const jsExt = extractTestBlocks(js, "x.test.js")
    const jsScan = blankJsCommentsStrings(js)
    check(
      "testlayer/extract-tf2: regex literals blank while division stays structural",
      jsExt.failed === 0 && jsExt.blocks.length === 1 && !jsScan.includes("[{(]") && jsScan.includes("right") && checkTestFile("x.test.js", js).every((f) => f.rule !== "test/no-assertion"),
      JSON.stringify({ failed: jsExt.failed, blocks: jsExt.blocks.length }),
    )
    const unextractedText = 'it.todo("x")\nit("y")\nit("z", namedFn)\nit("factory", makeTest(() => {\n  expect(true).toBe(true)\n}))\n'
    const unextracted = extractTestBlocks(unextractedText, "x.test.js")
    const unextractedFindings = checkTestFile("x.test.js", unextractedText).filter((f) => f.rule === "test/no-assertion" || f.rule === "test/snapshot-only")
    check(
      "testlayer/extract-tf2: body-less forms split pending declarations from executable unresolved callbacks",
      unextracted.blocks.length === 4 && unextracted.blocks.every((b) => b.extracted === false) &&
        unextracted.blocks.slice(0, 2).every((b) => b.pending === true && b.unresolved === false) &&
        unextracted.blocks.slice(2).every((b) => b.pending === false && b.unresolved === true) && unextractedFindings.length === 0,
      JSON.stringify({ states: unextracted.blocks.map((b) => [b.pending, b.unresolved]), findings: unextractedFindings.map((f) => f.rule) }),
    )
    const suiteRef = extractTestBlocks('describe("suite", namedSuite)\n', "x.test.js")
    check(
      "testlayer/extract-tr4: named suite callbacks are executable unresolved blocks",
      suiteRef.blocks.length === 1 && suiteRef.blocks[0].kind === "suite" && suiteRef.blocks[0].unresolved === true,
      JSON.stringify(suiteRef.blocks.map((b) => [b.kind, b.unresolved])),
    )
    const conditional = extractTestBlocks('test.skipIf(cond)\n  ("x", () => {\n    expect(x).toBe(1)\n  })\n', "x.test.js")
    check(
      "testlayer/extract-tf2: conditional wrappers read the second paren group",
      conditional.failed === 0 && conditional.blocks.length === 1 && conditional.blocks[0].extracted === true && conditional.blocks[0].bodyLines.length > 0,
      JSON.stringify({ failed: conditional.failed, blocks: conditional.blocks.length }),
    )
    const pyClass = extractTestBlocks('import unittest\nclass CartTests(\n    unittest.TestCase\n):\n    def test_total(self):\n        cart.total()\n', "test_cart.py")
    check(
      "testlayer/extract-tf2: unittest inheritance and Tests-suffix classes extract",
      pyClass.blocks.length === 1 && pyClass.failed === 0,
      JSON.stringify({ blocks: pyClass.blocks.length, failed: pyClass.failed }),
    )
    const pyContinuation = extractTestBlocks('def test_x():\n    value = make(\n1,\n)\n    assert value == 1\n\ndef test_next():\n    assert other == 2\n', "test_x.py")
    check(
      "testlayer/extract-tr4: python bracket continuations cannot truncate bodies at low indent",
      pyContinuation.blocks.length === 2 && pyContinuation.blocks[0].bodyLines.some((line) => line.scan.includes("assert value")) && pyContinuation.failed === 0,
      JSON.stringify(pyContinuation.blocks.map((b) => [b.name, b.endLine, b.bodyLines.length])),
    )
    const pyBackslash = extractTestBlocks('def test_x():\n    value = \\\n1\n    assert value == 1\n', "test_x.py")
    check(
      "testlayer/extract-tr4: python backslash continuations cannot truncate bodies at low indent",
      pyBackslash.blocks.length === 1 && pyBackslash.blocks[0].bodyLines.some((line) => line.scan.includes("assert value")) && pyBackslash.failed === 0,
      JSON.stringify(pyBackslash.blocks.map((b) => [b.name, b.endLine, b.bodyLines.length])),
    )
    const pyIndirect = extractTestBlocks('import unittest\nclass Base(unittest.TestCase):\n    pass\nclass Child(Base):\n    def test_x(self):\n        cart.total()\nclass Grandchild(Child):\n    def test_y(self):\n        cart.total()\n', "test_x.py")
    check(
      "testlayer/extract-tr4: unittest subclass detection covers exactly one indirect hop",
      pyIndirect.blocks.length === 1 && pyIndirect.blocks[0].name === "test_x",
      JSON.stringify(pyIndirect.blocks.map((b) => b.name)),
    )
    const nestedTemplate = 'it("x", () => {\n  const html = `outer ${`inner ${value}`} done`\n  expect(html).toBe(expected)\n})\n'
    const nestedExt = extractTestBlocks(nestedTemplate, "x.test.js")
    check(
      "testlayer/extract-tf2: nested template literals stay synchronized",
      nestedExt.failed === 0 && nestedExt.blocks.length === 1 && checkTestFile("x.test.js", nestedTemplate).every((f) => f.rule !== "test/no-assertion"),
      JSON.stringify({ failed: nestedExt.failed, blocks: nestedExt.blocks.length }),
    )
    const singleArg = extractTestBlocks('test(actual)\ntest("name")\ntest("opts", { timeout: 5 })\n', "x.test.js")
    check(
      "testlayer/extract-tr5: single-argument callback references are executable unresolved while bodyless forms stay pending",
      singleArg.blocks.length === 3 && singleArg.blocks[0].pending === false && singleArg.blocks[0].unresolved === true &&
        singleArg.blocks[1].pending === true && singleArg.blocks[2].pending === true,
      JSON.stringify(singleArg.blocks.map((b) => [b.pending, b.unresolved])),
    )
    const computed = extractTestBlocks('it["only"]("x", () => {\n  expect(true).toBe(true)\n})\nit["skip"]("y", () => {\n  expect(true).toBe(true)\n})\nit["bogus"]("z", () => {\n  expect(true).toBe(true)\n})\n', "x.test.js")
    check(
      "testlayer/extract-tr5: computed modifier access surfaces focus/skip while unknown computed access stays invisible",
      computed.failed === 0 && computed.blocks.length === 2 && computed.blocks[0].focused === true &&
        computed.blocks[0].extracted === true && computed.blocks[1].modifiers.includes("skip"),
      JSON.stringify(computed.blocks.map((b) => [b.focused, b.modifiers, b.extracted])),
    )
    const focusedHits = checkTestFile("x.test.js", 'it["only"]("x", () => {\n  expect(true).toBe(true)\n})\n').filter((f) => f.rule === "test/focused-test")
    check("testlayer/extract-tr5: computed only fires test/focused-test", focusedHits.length === 1, JSON.stringify(focusedHits))
    const pep701 = extractTestBlocks('def test_x():\n    value = f"{foo(1,\n2)}"\n    assert value == 1\n\ndef test_next():\n    assert other == 2\n', "test_x.py")
    check(
      "testlayer/extract-tr5: PEP 701 multiline f-string expressions do not truncate the body",
      pep701.blocks.length === 2 && pep701.blocks[0].bodyLines.some((line) => line.scan.includes("assert value")) && pep701.failed === 0,
      JSON.stringify(pep701.blocks.map((b) => [b.name, b.endLine])),
    )
    const tripleSuffix = extractTestBlocks('def test_x():\n    data = [\n"""\nstuff\n"""]\n    assert data\n\ndef test_next():\n    assert other == 2\n', "test_x.py")
    check(
      "testlayer/extract-tr5: triple-close line suffix brackets reach bracket counting",
      tripleSuffix.blocks.length === 2 && tripleSuffix.blocks[0].bodyLines.some((line) => line.scan.includes("assert data")) &&
        !tripleSuffix.blocks[0].bodyLines.some((line) => line.scan.includes("assert other")) && tripleSuffix.failed === 0,
      JSON.stringify(tripleSuffix.blocks.map((b) => [b.name, b.endLine, b.bodyLines.length])),
    )
  }

  {
    const text = 'it("real", () => {\n  // stop-ai-slop-ignore-next-line test/tautology -- legacy fixture migration in progress\n  expect(true).toBe(true)\n})\n'
    const hits = checkTestFile("x.test.js", text).filter((f) => f.rule === "test/tautology")
    check("testlayer/suppression: valid ignore-next-line suppresses test/tautology", hits.length === 0, JSON.stringify(hits))
  }

  {
    // TR6 round-4 vectors: composite callbacks degrade as unresolved instead of going silent as pending
    const composite = extractTestBlocks('it("a", [fn][0])\nit("b", {fn}.fn)\nit("c", null ?? fn)\nit("d", cond ? fn : null)\nit("e", { timeout: 5, retries: 3 })\nit("f", "name only")\n', "x.test.js")
    check(
      "testlayer/tr6: composite executable callbacks are unresolved while data-only literals stay pending",
      composite.blocks.filter((b) => ["a", "b", "c", "d"].includes(b.name)).every((b) => b.unresolved === true && b.pending === false) &&
        composite.blocks.find((b) => b.name === "e")?.pending === true && composite.blocks.find((b) => b.name === "f")?.pending === true,
      JSON.stringify(composite.blocks.map((b) => [b.name, b.pending, b.unresolved])),
    )
    // computed modifier constants: parenthesized and concatenated forms surface, dynamic stays invisible
    const constMods = extractTestBlocks('it[("only")]("x", () => {\n  expect(true).toBe(true)\n})\nit["sk" + "ip"]("y", () => {\n  expect(true).toBe(true)\n})\nit[mod]("z", () => {\n  expect(true).toBe(true)\n})\n', "x.test.js")
    check(
      "testlayer/tr6: constant computed modifiers evaluate while dynamic stays residual",
      constMods.blocks.length === 2 && constMods.blocks[0].focused === true && constMods.blocks[1].modifiers.includes("skip") && constMods.failed === 0,
      JSON.stringify(constMods.blocks.map((b) => [b.focused, b.modifiers])),
    )
    const constFocusHits = checkTestFile("x.test.js", 'it[("only")]("x", () => {\n  expect(true).toBe(true)\n})\n').filter((f) => f.rule === "test/focused-test")
    check("testlayer/tr6: parenthesized computed only fires test/focused-test", constFocusHits.length === 1, JSON.stringify(constFocusHits))
    // globalThis runner bindings extract and count as signals, including optional and computed forms
    const gt = extractTestBlocks('globalThis.it("a", () => {\n  expect(true).toBe(true)\n})\nglobalThis?.test?.("b", () => {\n  expect(true).toBe(true)\n})\nit?.("c", () => {\n  expect(true).toBe(true)\n})\nglobalThis["describe"]("d", () => {\n  expect(true).toBe(true)\n})\n', "x.test.js")
    check(
      "testlayer/tr6: globalThis and optional-call runner forms extract",
      gt.blocks.length === 4 && gt.blocks.every((b) => b.extracted === true) && gt.failed === 0,
      JSON.stringify(gt.blocks.map((b) => [b.callee, b.extracted])),
    )
    const gtAssert = checkTestFile("x.test.js", 'globalThis.it("a", () => {\n  globalThis.expect(cart.total()).toBe(42)\n})\n')
    check(
      "testlayer/tr6: globalThis.expect assertions count as evidence",
      gtAssert.length === 0,
      JSON.stringify(gtAssert.map((f) => f.rule)),
    )
    const gtComputedAssert = checkTestFile("x.test.js", 'it("a", () => {\n  globalThis["expect"](cart.total()).toBe(42)\n})\n')
    check(
      "testlayer/tr6: computed globalThis expect assertions count as evidence",
      gtComputedAssert.length === 0,
      JSON.stringify(gtComputedAssert.map((f) => f.rule)),
    )
    const gtBare = checkTestFile("x.test.js", 'it("a", () => {\n  globalThis["expect"](cart.total())\n})\n').filter((f) => f.rule === "test/bare-expect")
    check("testlayer/tr6: computed globalThis expect chains still audit bare", gtBare.length === 1, JSON.stringify(gtBare))
    // pseudo-regex censorship through string literals: strict scan rejects and extraction survives
    const pseudoRegex = 'it("real", () => {\n  expect(real()).toBe(1)\n})\n/ x / it("hidden", () => { expect(true).toBe(true) }) /\n'
    const pseudoExt = extractTestBlocks(pseudoRegex, "x.test.js")
    check(
      "testlayer/tr6: pseudo-regex closing inside string literals no longer censors test code",
      pseudoExt.blocks.length === 2 && pseudoExt.failed === 0 && detectJsBlankerDesync(pseudoRegex) === null,
      JSON.stringify({ blocks: pseudoExt.blocks.length, failed: pseudoExt.failed }),
    )
    const semiRegex = 'it("real", () => {\n  expect(real()).toBe(1)\n})\n/ x / it("hidden", () => { expect(true).toBe(true) });\n'
    check(
      "testlayer/tr6: semicolon inside pseudo-regex body rejects the regex reading",
      extractTestBlocks(semiRegex, "x.test.js").blocks.length === 2,
      JSON.stringify(extractTestBlocks(semiRegex, "x.test.js").blocks.length),
    )
    // TR7 modifier forms: optional-computed access and escaped constant strings surface, dynamic stays invisible
    const tr7mods = extractTestBlocks('it?.["only"]("a", () => {\n  expect(true).toBe(true)\n})\nit["\\x6fnly"]("b", () => {\n  expect(true).toBe(true)\n})\nit["nly"]("c", () => {\n  expect(true).toBe(true)\n})\n', "x.test.js")
    check(
      "testlayer/tr7: optional-computed and hex-escaped modifier names surface while unknown stays invisible",
      tr7mods.failed === 0 && tr7mods.blocks.length === 2 && tr7mods.blocks.every((b) => b.focused === true),
      JSON.stringify(tr7mods.blocks.map((b) => [b.name, b.focused, b.modifiers])),
    )
    const todoCb = extractTestBlocks('test.todo("x", () => {\n  expect(true).toBe(true)\n})\nit.skip("y", namedFn)\nit.todo("z")\nxit("w")\n', "x.test.js")
    check(
      "testlayer/tr7: callback-bearing todo/skip registrations are executable while bodyless forms stay pending",
      todoCb.blocks[0].pending === false && todoCb.blocks[0].extracted === true && todoCb.blocks[1].unresolved === true &&
        todoCb.blocks[2].pending === true && todoCb.blocks[3].pending === true,
      JSON.stringify(todoCb.blocks.map((b) => [b.name, b.pending, b.unresolved, b.extracted])),
    )
    // PEP 701 format spec: # is literal, fill chars are not structural, nested fields recurse
    const specHash = extractTestBlocks('def test_x():\n    value = f"{x:#>10}"\n    assert value == 1\n\ndef test_next():\n    assert other == 2\n', "test_x.py")
    const specNested = extractTestBlocks('def test_x():\n    value = f"{x:{width}.{precision}}"\n    assert value == 1\n\ndef test_next():\n    assert other == 2\n', "test_x.py")
    const specFill = extractTestBlocks('def test_x():\n    value = f"{x:(<10}"\n    assert value == 1\n\ndef test_next():\n    assert other == 2\n', "test_x.py")
    check(
      "testlayer/tr6: PEP 701 format-spec lexing keeps bodies intact through # fills and nested fields",
      [specHash, specNested, specFill].every((ext) => ext.blocks.length === 2 && ext.failed === 0 && ext.blocks[0].bodyLines.some((line) => line.scan.includes("assert value"))),
      JSON.stringify([specHash, specNested, specFill].map((ext) => [ext.blocks.length, ext.failed])),
    )
    // parenthesized aggregation is held: await (Promise.all([...]))
    const parenHeld = checkTestFile("x.test.js", 'it("x", async () => {\n  await (Promise.all([\n    expect(boom()).rejects.toThrow("x"),\n  ]))\n})\n').filter((f) => f.rule === "test/unawaited-assertion")
    check("testlayer/tr6: parenthesized awaited Promise.all aggregation is held", parenHeld.length === 0, JSON.stringify(parenHeld))
    // aliased runner binding: extraction stays blind (documented residual) but naming degrades coverage
    const aliasText = 'const spec = it\nspec("x", () => {\n  expect(true).toBe(true)\n})\n'
    const aliasExt = extractTestBlocks(aliasText, "x.test.js")
    check(
      "testlayer/tr6: aliased runner bindings extract no blocks (documented evasion class)",
      aliasExt.blocks.length === 0,
      JSON.stringify(aliasExt.blocks.length),
    )
  }

  {
    const repo = join(dir, "testlayer-tr6-e2e")
    mkdirSync(repo, { recursive: true })
    execFileSync("git", ["init", "-q"], { cwd: repo })
    writeFileSync(join(repo, "censored.test.js"), '/*unterminated\nit("hidden", () => {\n  expect(true).toBe(true)\n})\n')
    writeFileSync(join(repo, "alias.test.js"), 'const spec = it\nspec("x", () => {\n  expect(true).toBe(true)\n})\n')
    writeFileSync(join(repo, "composite.test.js"), 'it("a", [fn][0])\nit("b", null ?? fn)\n')
    writeFileSync(join(repo, "gthis.test.js"), 'globalThis.it("x", () => {\n  expect(true).toBe(true)\n})\n')
    writeFileSync(join(repo, "fmt_test.py"), 'def test_x():\n    value = f"{x:#>{width}}"\n    assert value == 1\n')
    const scan = runCli([".", "--lang", "en"], repo)
    check(
      "testlayer/tr6-e2e: content-censored test file degrades coverage through naming alone",
      scan.out.includes("test-unextracted") && scan.out.includes("censored.test.js"),
      scan.out.slice(0, 600),
    )
    check(
      "testlayer/tr6-e2e: alias-evasion file degrades coverage through naming",
      scan.out.includes("alias.test.js"),
      scan.out.slice(0, 600),
    )
    check(
      "testlayer/tr6-e2e: composite callbacks surface as unresolved coverage",
      scan.out.includes("test-unresolved-blocks") && scan.out.includes("composite.test.js"),
      scan.out.slice(0, 600),
    )
    check(
      "testlayer/tr6-e2e: globalThis binding file extracts and fires tautology",
      scan.out.split("\n").some((line) => line.includes("gthis.test.js") && line.includes("test/tautology")) && !scan.out.includes("gthis.test.js:0"),
      scan.out.slice(0, 800),
    )
    check(
      "testlayer/tr6-e2e: format-spec hash-fill file produces no extraction degradation",
      !scan.out.includes("fmt_test.py"),
      scan.out.slice(0, 600),
    )
  }

  {
    const repo = join(dir, "testlayer-tr7-e2e")
    mkdirSync(repo, { recursive: true })
    execFileSync("git", ["init", "-q"], { cwd: repo })
    writeFileSync(join(repo, "divcont.test.js"), 'it("x", () => {\n  const total = compute(items)\n    / count\n  expect(total).toBe(4)\n})\n')
    writeFileSync(join(repo, "regexes.test.js"), 'it("x", () => {\n  const a = /[{(]/\n  const b = /[/*]/\n  if (setup) {\n    init()\n  }\n  /[//]/.test(input)\n  expect(a.test(input) && b.test(input)).toBe(true)\n})\n')
    writeFileSync(join(repo, "todocb.test.js"), 'test.todo("x", () => {\n  expect(true).toBe(true)\n})\n')
    writeFileSync(join(repo, "test.js"), 'it("node-default-exact-name", () => {\n  expect(true).toBe(true)\n})\n')
    writeFileSync(join(repo, "foo-test.js"), 'it("node-affix", () => {\n  expect(true).toBe(true)\n})\n')
    writeFileSync(join(repo, "pytest-style.test.py"), 'def test_x():\n    assert True\n')
    const scan = runCli([".", "--lang", "en"], repo)
    check(
      "testlayer/tr7-e2e: division continuation censorship is dead through the CLI",
      !scan.out.includes("divcont.test.js"),
      scan.out.slice(0, 800),
    )
    check(
      "testlayer/tr7-e2e: valid regex forms produce no extraction degradation or false findings",
      !scan.out.includes("regexes.test.js"),
      scan.out.slice(0, 800),
    )
    check(
      "testlayer/tr7-e2e: node todo callback executes so its tautology surfaces",
      scan.out.split("\n").some((line) => line.includes("todocb.test.js") && line.includes("test/tautology")),
      scan.out.slice(0, 800),
    )
    const tautLines = scan.out.split("\n").filter((line) => line.includes("test/tautology"))
    check(
      "testlayer/tr7-e2e: node-default exact and affix naming forms are scanned as test files",
      tautLines.length === 3 && tautLines.some((line) => line.includes("foo-test.js")) && tautLines.some((line) => /(?:^|[\s/\\])test\.js/.test(line)),
      JSON.stringify(tautLines).slice(0, 600),
    )
    check(
      "testlayer/tr7-e2e: pytest-non-collected foo.test.py stays out of layer scope",
      !scan.out.includes("pytest-style.test.py"),
      scan.out.slice(0, 800),
    )
  }


  {
    const repo = join(dir, "testlayer-tr8-e2e")
    mkdirSync(repo, { recursive: true })
    execFileSync("git", ["init", "-q"], { cwd: repo })
    writeFileSync(join(repo, "routine.test.js"), 'it("x",()=>{\n const value=function(){return 4}/2\n expect(value).toBe(2)\n})\n')
    writeFileSync(join(repo, "class.test.js"), 'it("x",()=>{\n const value=class{valueOf(){return 4}}/2\n expect(value).toBe(2)\n})\n')
    writeFileSync(join(repo, "label.test.js"), 'it("x",()=>{\nouter:{\n run()\n}\n/}/.test(s)\nexpect(real()).toBe(1)\n})\n')
    writeFileSync(join(repo, "ui.test.tsx"), 'it("x",()=>{\n render(<div><span/></div>)\n expect(real()).toBe(1)\n})\n')
    writeFileSync(join(repo, "invalidregex.test.js"), 'it("x",()=>{expect(real()).toBe(1)});\n/unterminated\nafter()\n')
    writeFileSync(join(repo, "unicode.test.js"), 'it("x", () => {\n  const π = /a{2}/\n  const café = 10 / 2\n  expect(π.test("aa") && café === 5).toBe(true)\n})\n')
    writeFileSync(join(repo, "interpolation.test.js"), 'it("x", () => {\n  const text = `${{valueOf(){ return 2 }}/2}`\n  expect(text).toBe("1")\n})\n')
    writeFileSync(join(repo, "arrow.test.js"), 'it("x", () => {\n  const value = (() => { return 4 })() / 2\n  expect(value).toBe(2)\n})\n')
    writeFileSync(join(repo, "arrowclose.test.js"), 'it("x", () => {\n  const f = () => {}\n  /}/.test(s)\n  expect(real()).toBe(1)\n})\n')
    writeFileSync(join(repo, "heritage.test.js"), 'it("x", () => {\n  const c = class extends { valueOf() { return 4 } } {}\n  /}/.test(s)\n  expect(real()).toBe(1)\n})\n')
    writeFileSync(join(repo, "uescape.test.js"), 'it("x", () => {\n\\u0061bc: {\n  run()\n}\n/}/.test(s)\nexpect(real()).toBe(1)\n})\n')
    const scan = runCli([".", "--lang", "en"], repo)
    const degraded = ["routine.test.js", "class.test.js", "invalidregex.test.js", "arrowclose.test.js", "heritage.test.js"]
    const json = runCli([".", "--format", "json", "--lang", "en"], repo)
    let parsed = null
    try { parsed = JSON.parse(json.out) } catch {}
    const desynced = new Set((parsed?.coverage?.test?.desyncedFiles ?? []).map((file) => file.rel))
    check(
      "testlayer/tr8-e2e: every adversarial uncertain or invalid lexical form degrades visibly",
      scan.out.includes("test-blanker-desync") && degraded.every((file) => desynced.has(file)),
      JSON.stringify({ text: scan.out.slice(0, 300), desynced: [...desynced] }),
    )
    check(
      "testlayer/tr10-e2e: tractable unicode interpolation arrow label and ordinary tsx forms extract without degradation",
      !scan.out.includes("unicode.test.js") && !scan.out.includes("interpolation.test.js") && !scan.out.includes("arrow.test.js") && !scan.out.includes("ui.test.tsx") &&
        !scan.out.includes("label.test.js") && !scan.out.includes("uescape.test.js"),
      scan.out.slice(0, 1000),
    )
  }

  {
    const repo = join(dir, "testlayer-tr10-e2e")
    mkdirSync(repo, { recursive: true })
    execFileSync("git", ["init", "-q"], { cwd: repo })
    const repro = (prefix) => `${prefix}\n/[/*]/\nit("hidden", () => {\n  expect(true).toBe(true)\n})\n// */\nit("visible", () => {\n  expect(real()).toBe(1)\n})\n`
    writeFileSync(join(repo, "fixedend.test.js"), repro("var x"))
    writeFileSync(join(repo, "annotated.test.ts"), repro("let x: Foo"))
    writeFileSync(join(repo, "labelled.test.js"), 'it("visible", () => {\n  setup(); outer: { run() }\n  /[/*]/\n  expect(true).toBe(true)\n})\n')
    writeFileSync(join(repo, "contextual.test.js"), 'it("x", () => {\n  const of = 6\n  of / x\n  expect(true).toBe(true)\n})\n')
    writeFileSync(join(repo, "postfix.test.ts"), 'it("x", () => {\n  const value = make()!\n  value! / x\n  expect(true).toBe(true)\n})\n')
    writeFileSync(join(repo, "hashhtml.test.cjs"), repro("#!/usr/bin/env node\n<!-- prelude\nvar x"))
    const scan = runCli([".", "--lang", "en"], repo)
    const json = runCli([".", "--format", "json", "--lang", "en"], repo)
    let parsed = null
    try { parsed = JSON.parse(json.out) } catch {}
    const desynced = parsed?.coverage?.test?.desyncedFiles ?? []
    const lines = scan.out.split("\n")
    check(
      "testlayer/tr10-censor-e2e: fixed-end and typescript censor repros extract hidden tautologies through the CLI",
      ["fixedend.test.js", "annotated.test.ts"].every((file) => lines.some((line) => line.includes(file) && line.includes("test/tautology"))) && desynced.length === 0,
      JSON.stringify({ out: scan.out.slice(0, 800), desynced }),
    )
    check(
      "testlayer/tr10-censor-e2e: label contextual postfix hashbang and html vectors produce no silent extraction degradation",
      ["labelled.test.js", "contextual.test.js", "postfix.test.ts", "hashhtml.test.cjs"].every((file) => lines.some((line) => line.includes(file) && line.includes("test/tautology"))) &&
        !scan.out.includes("test-unextracted") && !scan.out.includes("test-blanker-desync"),
      scan.out.slice(0, 1000),
    )
  }

  {
    const attack = 'it("real", () => {\n  expect(real()).toBe(1)\n})\n/*unterminated'
    const statementRegex = 'it("real", () => {\n  expect(real()).toBe(1)\n})\n/[/*]/\nit("hidden", () => {\n  expect(true).toBe(true)\n})\n'
    const terminated = 'it("real", () => {\n  expect(real()).toBe(1)\n});\n/[/*]/\nit("next", () => {\n  expect(next()).toBe(1)\n})\n'
    const templateEof = 'it("real", () => {\n  expect(real()).toBe(1)\n})\n`unterminated'
    const regexEof = 'it("real", () => {\n  expect(real()).toBe(1)\n});\n/unterminated'
    const statementExt = extractTestBlocks(statementRegex, "x.test.js")
    check(
      "testlayer/blanker-desync: EOF-unterminated lexical forms are detected without false-positive on terminated regex",
      detectJsBlankerDesync(attack)?.kind === "block-comment" && detectJsBlankerDesync(terminated) === null &&
        detectJsBlankerDesync(templateEof)?.kind === "template" && detectJsBlankerDesync(regexEof)?.kind === "regex",
      JSON.stringify([detectJsBlankerDesync(attack), detectJsBlankerDesync(terminated), detectJsBlankerDesync(templateEof), detectJsBlankerDesync(regexEof)]),
    )
    // TR7: `/` after call-close is division per ASI, so `/[/*]/` there is syntax-error input, desync honest
    check(
      "testlayer/blanker-tr7: pseudo-regex division position degrades as desync instead of censoring silently",
      detectJsBlankerDesync(statementRegex)?.kind === "block-comment" && statementExt.blocks.length === 1,
      JSON.stringify({ desync: detectJsBlankerDesync(statementRegex), failed: statementExt.failed, blocks: statementExt.blocks.length }),
    )
    const innerBlockRegex = 'it("x", () => {\n  if (a) {\n    run()\n  }\n  /[/*]/.test(s)\n  expect(1).toBe(1)\n})\n'
    const innerBlockExt = extractTestBlocks(innerBlockRegex, "x.test.js")
    check(
      "testlayer/blanker-tr7: statement-position regex after inner block-close neither desyncs nor censors",
      detectJsBlankerDesync(innerBlockRegex) === null && innerBlockExt.failed === 0 && innerBlockExt.blocks.length === 1 &&
        checkTestFile("x.test.js", innerBlockRegex).every((f) => f.rule !== "test/no-assertion"),
      JSON.stringify({ desync: detectJsBlankerDesync(innerBlockRegex), failed: innerBlockExt.failed, blocks: innerBlockExt.blocks.length }),
    )
    const divisionLines = 'it("x", () => {\n  const total = compute(items)\n  expect(total / count / divisor).toBe(4)\n})\n'
    const divisionExt = extractTestBlocks(divisionLines, "x.test.js")
    check(
      "testlayer/blanker-tr5: in-expression division chains keep extraction structural",
      divisionExt.failed === 0 && divisionExt.blocks.length === 1 && checkTestFile("x.test.js", divisionLines).every((f) => f.rule !== "test/no-assertion"),
      JSON.stringify({ failed: divisionExt.failed, blocks: divisionExt.blocks.length }),
    )
    // TR7 canonical: division continuation lines inside successfully extracted bodies must never be blanked
    const divisionContinuation = 'it("x", () => {\n  const total = compute(items)\n    / count\n    / divisor\n  expect(total).toBe(4)\n})\n'
    const divContScan = blankJsCommentsStrings(divisionContinuation)
    const divContExt = extractTestBlocks(divisionContinuation, "x.test.js")
    check(
      "testlayer/blanker-tr7: division continuation lines inside bodies are never censored",
      divContScan.includes("/ count") && divContScan.includes("/ divisor") && divContScan.includes("expect(total)") &&
        divContExt.failed === 0 && divContExt.blocks.length === 1 && divContExt.blocks[0].extracted === true &&
        checkTestFile("x.test.js", divisionContinuation).length === 0,
      JSON.stringify({ scan: divContScan.slice(0, 200), failed: divContExt.failed, blocks: divContExt.blocks.length }),
    )
    const keywordRegex = 'it("x", () => {\n  const f = () => /ab/.test(s)\n  const g = typeof /cd/\n  switch (x) {\n    case /ef/.test(y):\n      expect(1).toBe(1)\n  }\n})\n'
    const keywordExt = extractTestBlocks(keywordRegex, "x.test.js")
    check(
      "testlayer/blanker-tr7: regexes after return-position keywords and case blank without breaking extraction",
      detectJsBlankerDesync(keywordRegex) === null && keywordExt.failed === 0 && keywordExt.blocks.length === 1 &&
        !blankJsCommentsStrings(keywordRegex).includes("ab") && !blankJsCommentsStrings(keywordRegex).includes("cd"),
      JSON.stringify({ desync: detectJsBlankerDesync(keywordRegex), failed: keywordExt.failed }),
    )
    const mixed = 'it("x", () => {\n  const re = /[{(]/\n  const ratio = width / height / scale\n  expect(re.test(s) && ratio > 0).toBe(true)\n})\n'
    const mixedExt = extractTestBlocks(mixed, "x.test.js")
    check(
      "testlayer/blanker-tr7: regex and division mixing in one body keeps extraction intact",
      mixedExt.failed === 0 && mixedExt.blocks.length === 1 && detectJsBlankerDesync(mixed) === null &&
        checkTestFile("x.test.js", mixed).length === 0,
      JSON.stringify({ failed: mixedExt.failed, blocks: mixedExt.blocks.length }),
    )
    const unicodeLex = 'it("x", () => {\n  const π = /a{2}/\n  const café = 10 / 2\n  expect(π.test("aa") && café === 5).toBe(true)\n})\n'
    const unicodeExt = extractTestBlocks(unicodeLex, "x.test.js")
    check(
      "testlayer/blanker-tr8: unicode identifiers keep regex and division goals correct",
      unicodeExt.failed === 0 && unicodeExt.blocks.length === 1 && detectJsBlankerDesync(unicodeLex) === null && checkTestFile("x.test.js", unicodeLex).length === 0,
      JSON.stringify({ desync: detectJsBlankerDesync(unicodeLex), failed: unicodeExt.failed, blocks: unicodeExt.blocks.length }),
    )
    const interpolationObject = 'it("x", () => {\n  const text = `${{valueOf(){ return 2 }}/2}`\n  expect(text).toBe("1")\n})\n'
    const interpolationExt = extractTestBlocks(interpolationObject, "x.test.js")
    check(
      "testlayer/blanker-tr8: template interpolation starts in expression position",
      interpolationExt.failed === 0 && interpolationExt.blocks.length === 1 && detectJsBlankerDesync(interpolationObject) === null &&
        checkTestFile("x.test.js", interpolationObject).every((f) => f.rule !== "test/no-assertion"),
      JSON.stringify({ desync: detectJsBlankerDesync(interpolationObject), failed: interpolationExt.failed, blocks: interpolationExt.blocks.length }),
    )
    const interpolationRoutine = 'it("x", () => {\n  const text = `${function(){ return 4 }/2}`\n  expect(text).toBe("2")\n})\n'
    const interpolationRoutineScan = blankJsCommentsStrings(interpolationRoutine)
    check(
      "testlayer/blanker-tr8: interpolation-propagated uncertainty keeps the host template unblanked",
      detectJsBlankerDesync(interpolationRoutine)?.kind === "uncertain-routine-close-slash" && interpolationRoutineScan.includes("}/2}") &&
        extractTestBlocks(interpolationRoutine, "x.test.js").failed === 0,
      JSON.stringify({ desync: detectJsBlankerDesync(interpolationRoutine), scan: interpolationRoutineScan }),
    )
    const interpolationBadRegex = 'it("x", () => {\n  const text = `${/unterminated\nafter()}`\n  expect(text).toBe("x")\n})\n'
    check(
      "testlayer/blanker-tr8: interpolation regex failure propagates instead of dying inside the template scan",
      detectJsBlankerDesync(interpolationBadRegex)?.kind === "regex",
      JSON.stringify(detectJsBlankerDesync(interpolationBadRegex)),
    )
    const restrictedLabel = 'it("x", () => {\n  while (outer) {\n    break outer\n    /ab/.test(s)\n  }\n  expect(real()).toBe(1)\n})\n'
    const restrictedScan = blankJsCommentsStrings(restrictedLabel)
    check(
      "testlayer/blanker-tr8: break labels use restricted-production newline semantics",
      restrictedScan.includes("/   .test") && detectJsBlankerDesync(restrictedLabel) === null && extractTestBlocks(restrictedLabel, "x.test.js").failed === 0,
      JSON.stringify({ scan: restrictedScan, desync: detectJsBlankerDesync(restrictedLabel) }),
    )
    const regexFailNewline = 'it("x", () => {\n  expect(real()).toBe(1)\n});\n/unterminated\nafter()\n'
    check(
      "testlayer/blanker-tr8: invalid regex degrades visibly even with trailing lines",
      detectJsBlankerDesync(regexFailNewline)?.kind === "regex",
      JSON.stringify(detectJsBlankerDesync(regexFailNewline)),
    )
    const routineSlash = 'it("x", () => {\n  const value = function(){ return 4 }/2\n  expect(value).toBe(2)\n})\n'
    const routineScan = blankJsCommentsStrings(routineSlash)
    check(
      "testlayer/blanker-tr8: routine-close slash stays unblanked and visibly uncertain",
      detectJsBlankerDesync(routineSlash)?.kind === "uncertain-routine-close-slash" && routineScan.includes("}/2") &&
        extractTestBlocks(routineSlash, "x.test.js").failed === 0,
      JSON.stringify({ desync: detectJsBlankerDesync(routineSlash), scan: routineScan }),
    )
    const labeledSlash = 'it("x", () => {\nouter: {\n  run()\n}\n/ab/.test(s)\nexpect(real()).toBe(1)\n})\n'
    const labeledScan = blankJsCommentsStrings(labeledSlash)
    check(
      "testlayer/blanker-tr10: confident labeled-block slash scans as a regex",
      detectJsBlankerDesync(labeledSlash) === null && !labeledScan.includes("/ab/") &&
        extractTestBlocks(labeledSlash, "x.test.js").failed === 0,
      JSON.stringify({ desync: detectJsBlankerDesync(labeledSlash), scan: labeledScan }),
    )
    const tsxSlash = 'it("x", () => {\n  render(<div data-x={value}></div>)\n  expect(screen.getByRole("button")).toHaveTextContent("save")\n})\n'
    const tsxExt = extractTestBlocks(tsxSlash, "x.test.tsx")
    check(
      "testlayer/blanker-tr9: ordinary jsx tags attributes text and expressions scan without degradation",
      tsxExt.failed === 0 && tsxExt.blocks.length === 1 && detectJsBlankerDesync(tsxSlash, { rel: "x.test.tsx" }) === null &&
        checkTestFile("x.test.tsx", tsxSlash).every((f) => f.rule !== "test/no-assertion"),
      JSON.stringify({ desync: detectJsBlankerDesync(tsxSlash, { rel: "x.test.tsx" }), failed: tsxExt.failed, blocks: tsxExt.blocks.length }),
    )
    const arrowDivision = 'it("x", () => {\n  const value = (() => { return 4 })() / 2\n  expect(value).toBe(2)\n})\n'
    check(
      "testlayer/blanker-tr8: arrow-body close is an operand so division extracts cleanly",
      detectJsBlankerDesync(arrowDivision) === null && extractTestBlocks(arrowDivision, "x.test.js").failed === 0 && checkTestFile("x.test.js", arrowDivision).length === 0,
      JSON.stringify(detectJsBlankerDesync(arrowDivision)),
    )
    const arrowSlash = 'it("x", () => {\n  const f = () => {}\n  /}/.test(s)\n  expect(real()).toBe(1)\n})\n'
    const arrowSlashScan = blankJsCommentsStrings(arrowSlash)
    check(
      "testlayer/blanker-tr9: arrow-close newline slash is uncertain and never blanked",
      detectJsBlankerDesync(arrowSlash)?.kind === "uncertain-arrow-close-slash" && arrowSlashScan.includes("/}/.test") && extractTestBlocks(arrowSlash, "x.test.js").failed === 0,
      JSON.stringify({ desync: detectJsBlankerDesync(arrowSlash), scan: arrowSlashScan }),
    )
    const heritageSlash = 'it("x", () => {\n  const c = class extends { valueOf() { return 4 } } {}\n  /}/.test(s)\n  expect(real()).toBe(1)\n})\n'
    const heritageScan = blankJsCommentsStrings(heritageSlash)
    const nestedHeritageSlash = 'it("x", () => {\n  const c = class extends class extends {} {} {}\n  /}/.test(s)\n  expect(real()).toBe(1)\n})\n'
    check(
      "testlayer/blanker-tr9: heritage object literals do not steal class-body uncertainty",
      detectJsBlankerDesync(heritageSlash)?.kind === "uncertain-routine-close-slash" && heritageScan.includes("/}/.test") && extractTestBlocks(heritageSlash, "x.test.js").failed === 0 &&
        detectJsBlankerDesync(nestedHeritageSlash)?.kind === "uncertain-routine-close-slash",
      JSON.stringify({ desync: detectJsBlankerDesync(heritageSlash), nested: detectJsBlankerDesync(nestedHeritageSlash), scan: heritageScan }),
    )
    const escapedLabel = String.raw`it("x", () => {
\u0061bc: {
  run()
}
/}/.test(s)
expect(real()).toBe(1)
})
`
    const escapedBraceLabel = String.raw`it("x", () => {
\u{62}bc: {
  run()
}
/}/.test(s)
expect(real()).toBe(1)
})
`
    check(
      "testlayer/blanker-tr10: unicode-escape labels feed backward label analysis",
      detectJsBlankerDesync(escapedLabel) === null && detectJsBlankerDesync(escapedBraceLabel) === null,
      JSON.stringify([detectJsBlankerDesync(escapedLabel), detectJsBlankerDesync(escapedBraceLabel)]),
    )
    const badEscape = String.raw`it("x", () => {
\u00zz: {
  run()
}
expect(real()).toBe(1)
})
`
    check(
      "testlayer/blanker-tr9: malformed unicode escapes degrade instead of becoming punctuation",
      detectJsBlankerDesync(badEscape)?.kind === "uncertain-unicode-escape",
      JSON.stringify(detectJsBlankerDesync(badEscape)),
    )
    const richJsx = 'it("x", () => {\n  render(<><div data-testid="x" hidden key={k} onClick={() => fire("save")}>don\'t / slash<b>bold</b>{value}</div><span /></>)\n  expect(screen.getByTestId("x")).toBeInTheDocument()\n})\n'
    const richScan = blankJsCommentsStrings(richJsx, { rel: "x.test.tsx" })
    const inferredScan = blankJsCommentsStrings(richJsx, { rel: "x.test.js" })
    check(
      "testlayer/blanker-tr9: realistic jsx attributes apostrophes slashes and nested expressions stay synchronized",
      detectJsBlankerDesync(richJsx, { rel: "x.test.tsx" }) === null && extractTestBlocks(richJsx, "x.test.tsx").failed === 0 &&
        richScan.includes("expect(screen.getByTestId") && !richScan.includes("don't") && !richScan.includes("save") &&
        detectJsBlankerDesync(richJsx, { rel: "x.test.js" }) === null && !inferredScan.includes("don't") && inferredScan.includes("<b>"),
      JSON.stringify({ desync: detectJsBlankerDesync(richJsx, { rel: "x.test.tsx" }), scan: richScan, inferredScan }),
    )
    const fragmentInference = [
      'it("x",()=>{ render(<>don\'t</>) })\n',
      'it("x",()=>{ render(<Foo.Bar>don\'t</Foo.Bar>) })\n',
    ]
    check(
      "testlayer/blanker-tr9: fragment and member-tag jsx inference survives raw-text apostrophes",
      fragmentInference.every((source) => detectJsBlankerDesync(source, { rel: "x.test.js" }) === null && !blankJsCommentsStrings(source, { rel: "x.test.js" }).includes("don't") && extractTestBlocks(source, "x.test.js").failed === 0),
      JSON.stringify(fragmentInference.map((source) => [detectJsBlankerDesync(source, { rel: "x.test.js" }), blankJsCommentsStrings(source, { rel: "x.test.js" })])),
    )
    const tsxFalsePositives = [
      'it("x",()=>{ const r=/<\\//; expect(r.test(s)).toBe(true) })\n',
      'it("x",()=>{ const r="</"; expect(r).toBe(s) })\n',
      'it("x",()=>{ // </\n expect(x).toBe(1) })\n',
    ]
    check(
      "testlayer/blanker-tr9: tsx inference ignores strings regexes and comments",
      tsxFalsePositives.every((source) => detectJsBlankerDesync(source, { rel: "x.test.js" }) === null),
      JSON.stringify(tsxFalsePositives.map((source) => detectJsBlankerDesync(source, { rel: "x.test.js" }))),
    )
    const brokenJsx = 'it("x",()=>{ render(<div><span></div>) })\n'
    check(
      "testlayer/blanker-tr9: malformed jsx nesting degrades visibly",
      detectJsBlankerDesync(brokenJsx, { rel: "x.test.tsx" })?.kind === "uncertain-tsx-angle",
      JSON.stringify(detectJsBlankerDesync(brokenJsx, { rel: "x.test.tsx" })),
    )
    const tsAssertion = 'it("x",()=>{ const value = <Type>make()\n  expect(value).toBe(expected) })\n'
    const tsJsxLike = 'it("x",()=>{ render(<div></div>) })\n'
    check(
      "testlayer/blanker-tr9: ts angle assertions stay quiet while inferred jsx-in-ts ambiguity degrades",
      detectJsBlankerDesync(tsAssertion, { rel: "x.test.ts" }) === null && detectJsBlankerDesync(tsJsxLike, { rel: "x.test.ts" })?.kind === "uncertain-tsx-angle",
      JSON.stringify([detectJsBlankerDesync(tsAssertion, { rel: "x.test.ts" }), detectJsBlankerDesync(tsJsxLike, { rel: "x.test.ts" })]),
    )
    const genericJsx = 'it("x",()=>{ render(<Foo<Map<string, number>> x={1} />) })\n'
    check(
      "testlayer/blanker-tr9: jsx type arguments scan as tag syntax",
      detectJsBlankerDesync(genericJsx, { rel: "x.test.tsx" }) === null && extractTestBlocks(genericJsx, "x.test.tsx").failed === 0,
      JSON.stringify(detectJsBlankerDesync(genericJsx, { rel: "x.test.tsx" })),
    )
    const commaGenericArrow = 'it("x",()=>{ const pick = <T, /* type noise */>(value: T) => value\n  expect(pick(real())).toBe(1) })\n'
    const commaGenericScan = blankJsCommentsStrings(commaGenericArrow, { rel: "x.test.tsx" })
    check(
      "testlayer/blanker-tr9: comma-disambiguated generic arrows scan as typescript syntax",
      detectJsBlankerDesync(commaGenericArrow, { rel: "x.test.tsx" }) === null && extractTestBlocks(commaGenericArrow, "x.test.tsx").failed === 0 && !commaGenericScan.includes("type noise"),
      JSON.stringify({ desync: detectJsBlankerDesync(commaGenericArrow, { rel: "x.test.tsx" }), scan: commaGenericScan }),
    )
    const constrainedGenericForms = [
      'const pick = <T extends object>(value: T) => value',
      'const pick = <T extends object, U>(value: T, other: U) => value',
      'const pick = <T extends Foo<Bar>>(value: T) => value',
      'const pick = <T extends keyof U & object, U = string>(value: T, other: U) => value',
      'const pick = function<T extends object>(value: T) { return value }',
    ]
    check(
      "testlayer/blanker-tr11: constraint and multi-param generic tsx forms stay synchronized",
      constrainedGenericForms.every((form) => {
        const source = `it("x",()=>{ ${form}\n  expect(pick(real())).toBe(1) })\n`
        return detectJsBlankerDesync(source, { rel: "x.test.tsx" }) === null && extractTestBlocks(source, "x.test.tsx").failed === 0
      }),
      JSON.stringify(constrainedGenericForms.map((form) => detectJsBlankerDesync(`it("x",()=>{ ${form}\n  expect(pick(real())).toBe(1) })\n`, { rel: "x.test.tsx" }))),
    )
    const typeArgTrivia = 'it("x",()=>{ render(<Foo<"a>b" /* type noise */> />) })\n'
    const typeArgScan = blankJsCommentsStrings(typeArgTrivia, { rel: "x.test.tsx" })
    check(
      "testlayer/blanker-tr9: jsx type argument strings and comments stay blanked",
      detectJsBlankerDesync(typeArgTrivia, { rel: "x.test.tsx" }) === null && !typeArgScan.includes("a>b") && !typeArgScan.includes("type noise"),
      JSON.stringify({ desync: detectJsBlankerDesync(typeArgTrivia, { rel: "x.test.tsx" }), scan: typeArgScan }),
    )
  }

  {
    const hiddenRepro = (prefix) => `${prefix}\n/[/*]/\nit("hidden", () => {\n  expect(true).toBe(true)\n})\n// */\nit("visible", () => {\n  expect(real()).toBe(1)\n})\n`
    const fixedEndCases = [
      ["var-declaration", "var x", "x.test.js"],
      ["debugger-statement", "debugger", "x.test.js"],
      ["side-effect-import", 'import "mod"', "x.test.js"],
      ["export-specifiers", "export {x}", "x.test.js"],
      ["export-from", 'export {x} from "mod"', "x.test.js"],
      ["ts-type-alias", "type X = {a: number}", "x.test.ts"],
      ["ts-annotated-declaration", "let x: Foo", "x.test.ts"],
      ["ts-import-entity", "import x = M.N", "x.test.ts"],
      ["ts-import-require", 'import x = require("mod")', "x.test.ts"],
      ["ts-export-import-entity", "export import x = M.N", "x.test.ts"],
      ["ts-import-type-require", 'import type x = require("mod")', "x.test.ts"],
      ["ts-ambient-function", "declare function f(): Foo[]", "x.test.ts"],
      ["ts-ambient-function-no-return", "declare function f()", "x.test.ts"],
      ["ts-export-ambient-function", "export declare function f(): Foo", "x.test.ts"],
    ]
    for (const [name, prefix, rel] of fixedEndCases) {
      const text = hiddenRepro(prefix)
      const ext = extractTestBlocks(text, rel)
      const hits = checkTestFile(rel, text).filter((f) => f.rule === "test/tautology")
      check(
        `testlayer/tr10-fixed-end/${name}: newline slash is regex and the hidden block is visible`,
        detectJsBlankerDesync(text, { rel }) === null && ext.failed === 0 && ext.blocks.map((b) => b.name).join(",") === "hidden,visible" && hits.length === 1,
        JSON.stringify({ desync: detectJsBlankerDesync(text, { rel }), blocks: ext.blocks.map((b) => b.name), hits }),
      )
    }
    const newlineBody = 'function f(): Foo\n{\n return x\n}\nit("x",()=>{expect(real()).toBe(1)})\n'
    const overloadPair = 'function f(): Foo\nfunction f() {\n return x\n}\nit("x",()=>{expect(real()).toBe(1)})\n'
    check(
      "testlayer/tr11-signatures: newline bodies and overload pairs do not split routine structure",
      [newlineBody, overloadPair].every((text) => detectJsBlankerDesync(text, { rel: "x.test.ts" }) === null && extractTestBlocks(text, "x.test.ts").blocks.length === 1 && extractTestBlocks(text, "x.test.ts").failed === 0),
      JSON.stringify([detectJsBlankerDesync(newlineBody, { rel: "x.test.ts" }), detectJsBlankerDesync(overloadPair, { rel: "x.test.ts" })]),
    )
    const triviaBoundary = 'var x\n/* gap */\n/abc/.test(s)\n'
    const exportStarBoundary = 'export * as ns from "mod"\n/abc/.test(s)\n'
    const leadingUnionBoundary = 'type X = Foo\n| Bar\n/abc/.test(s)\n'
    check(
      "testlayer/tr10-fixed-end: comments star re-exports and leading unions do not consume statement boundaries",
      blankJsCommentsStrings(triviaBoundary).includes("/    .test") && blankJsCommentsStrings(exportStarBoundary).includes("/    .test") &&
        blankJsCommentsStrings(leadingUnionBoundary, { rel: "x.test.ts" }).includes("/    .test") &&
        detectJsBlankerDesync(triviaBoundary) === null && detectJsBlankerDesync(exportStarBoundary) === null && detectJsBlankerDesync(leadingUnionBoundary, { rel: "x.test.ts" }) === null,
      JSON.stringify({ trivia: blankJsCommentsStrings(triviaBoundary), star: blankJsCommentsStrings(exportStarBoundary), union: blankJsCommentsStrings(leadingUnionBoundary, { rel: "x.test.ts" }) }),
    )
    const labelAttack = 'it("visible", () => {\n  setup(); outer: { run() }\n  /[/*]/\n  expect(true).toBe(true)\n})\n'
    const controlLabelAttack = 'it("visible", () => {\n  if (armed) outer: { run() }\n  /[/*]/\n  expect(true).toBe(true)\n})\n'
    const labelScan = blankJsCommentsStrings(labelAttack)
    const labelHits = checkTestFile("x.test.js", labelAttack).filter((f) => f.rule === "test/tautology")
    check(
      "testlayer/tr10-label: same-line and control-substatement label blocks end before regex while tautology stays visible",
      detectJsBlankerDesync(labelAttack) === null && detectJsBlankerDesync(controlLabelAttack) === null && !labelScan.includes("[/*]") &&
        !blankJsCommentsStrings(controlLabelAttack).includes("[/*]") && extractTestBlocks(labelAttack, "x.test.js").blocks.length === 1 && labelHits.length === 1,
      JSON.stringify({ desync: detectJsBlankerDesync(labelAttack), controlDesync: detectJsBlankerDesync(controlLabelAttack), scan: labelScan, hits: labelHits }),
    )
    const contextualDivision = 'it("x", () => {\n  const of = 6\n  const await = 7\n  const yield = 8\n  of / x\n  await / x\n  yield / x\n  let / x\n  expect(true).toBe(true)\n})\n'
    const contextualHits = checkTestFile("x.test.js", contextualDivision).filter((f) => f.rule === "test/tautology")
    check(
      "testlayer/tr10-contextual: contextual keyword identifiers preserve division and fire the control tautology",
      detectJsBlankerDesync(contextualDivision) === null && blankJsCommentsStrings(contextualDivision).includes("of / x") &&
        blankJsCommentsStrings(contextualDivision).includes("await / x") && blankJsCommentsStrings(contextualDivision).includes("yield / x") && contextualHits.length === 1,
      JSON.stringify({ desync: detectJsBlankerDesync(contextualDivision), scan: blankJsCommentsStrings(contextualDivision), hits: contextualHits }),
    )
    const forOfRegex = 'it("x", () => {\n  for (const x of /ab/) {\n    expect(x.test(s)).toBe(true)\n  }\n})\n'
    const forAwaitRegex = 'it("x", async () => {\n  for await (x of /cd/) {\n    expect(x.test(s)).toBe(true)\n  }\n})\n'
    check(
      "testlayer/tr10-contextual: for-of and for-await still classify of as an operator",
      detectJsBlankerDesync(forOfRegex) === null && detectJsBlankerDesync(forAwaitRegex) === null && !blankJsCommentsStrings(forOfRegex).includes("ab") &&
        !blankJsCommentsStrings(forAwaitRegex).includes("cd") && extractTestBlocks(forOfRegex, "x.test.js").failed === 0,
      JSON.stringify({ desync: detectJsBlankerDesync(forOfRegex), awaitDesync: detectJsBlankerDesync(forAwaitRegex), scan: blankJsCommentsStrings(forOfRegex) }),
    )
    const contextCombinations = 'const of = 1\nfor (const x of /ab/) {}\nconst await = 1\nconst run = async () => {\n  await /cd/.test(s)\n}\nconst yield = 1\nfunction *make() {\n  yield /ef/.test(s)\n}\n'
    const contextCombinationScan = blankJsCommentsStrings(contextCombinations)
    check(
      "testlayer/tr10-contextual: bindings do not shadow syntactic for-of async or generator contexts",
      detectJsBlankerDesync(contextCombinations) === null && !contextCombinationScan.includes("ab") && !contextCombinationScan.includes("cd") && !contextCombinationScan.includes("ef"),
      JSON.stringify({ desync: detectJsBlankerDesync(contextCombinations), scan: contextCombinationScan }),
    )
    const tsContextuals = 'const declare = 1;\ndeclare / x\nconst type = 2;\ntype / x\nconst as = 3;\nas / x\nconst static = 4;\nstatic / x\n'
    check(
      "testlayer/tr10-contextual: typescript contextual identifiers preserve division",
      detectJsBlankerDesync(tsContextuals, { rel: "x.test.ts" }) === null && ["declare / x", "type / x", "as / x", "static / x"].every((form) => blankJsCommentsStrings(tsContextuals, { rel: "x.test.ts" }).includes(form)),
      JSON.stringify({ desync: detectJsBlankerDesync(tsContextuals, { rel: "x.test.ts" }), scan: blankJsCommentsStrings(tsContextuals, { rel: "x.test.ts" }) }),
    )
    const postfixBang = 'it("x", () => {\n  const value = make()!\n  value! / x\n  expect(true).toBe(true)\n})\n'
    const postfixHits = checkTestFile("x.test.ts", postfixBang).filter((f) => f.rule === "test/tautology")
    check(
      "testlayer/tr10-ts-postfix: postfix non-null assertion preserves division and fires the control tautology",
      detectJsBlankerDesync(postfixBang, { rel: "x.test.ts" }) === null && blankJsCommentsStrings(postfixBang, { rel: "x.test.ts" }).includes("value! / x") && postfixHits.length === 1,
      JSON.stringify({ desync: detectJsBlankerDesync(postfixBang, { rel: "x.test.ts" }), scan: blankJsCommentsStrings(postfixBang, { rel: "x.test.ts" }), hits: postfixHits }),
    )
    const bangControls = 'it("x", () => {\n  const negated = !make()\n  if (a != b && c !== d) expect(negated).toBe(false)\n})\n'
    check(
      "testlayer/tr10-ts-postfix: prefix and inequality bang forms keep expression positions",
      detectJsBlankerDesync(bangControls, { rel: "x.test.ts" }) === null && extractTestBlocks(bangControls, "x.test.ts").failed === 0,
      JSON.stringify(detectJsBlankerDesync(bangControls, { rel: "x.test.ts" })),
    )
    const newlineBang = 'x\n!/[/*]/.test(s)\nit("hidden", () => {\n  expect(true).toBe(true)\n})\n// */\nit("visible", () => {\n  expect(real()).toBe(1)\n})\n'
    const newlineBangHits = checkTestFile("x.test.ts", newlineBang).filter((f) => f.rule === "test/tautology")
    check(
      "testlayer/tr11-ts-postfix: line-start bang is prefix so the regex boundary exposes the hidden block",
      detectJsBlankerDesync(newlineBang, { rel: "x.test.ts" }) === null && extractTestBlocks(newlineBang, "x.test.ts").blocks.map((b) => b.name).join(",") === "hidden,visible" && newlineBangHits.length === 1,
      JSON.stringify({ desync: detectJsBlankerDesync(newlineBang, { rel: "x.test.ts" }), blocks: extractTestBlocks(newlineBang, "x.test.ts").blocks.map((b) => b.name), scan: blankJsCommentsStrings(newlineBang, { rel: "x.test.ts" }) }),
    )
    const hashbangRepro = hiddenRepro("var x").replace("var x", "#!/usr/bin/env node\nvar x")
    const hashExt = extractTestBlocks(hashbangRepro, "x.test.cjs")
    check(
      "testlayer/tr10-hashbang: line-one hashbang is trivia and cannot poison statement boundaries",
      detectJsBlankerDesync(hashbangRepro, { rel: "x.test.cjs" }) === null && hashExt.blocks.map((b) => b.name).join(",") === "hidden,visible" &&
        !blankJsCommentsStrings(hashbangRepro, { rel: "x.test.cjs" }).includes("/usr/bin/env"),
      JSON.stringify({ desync: detectJsBlankerDesync(hashbangRepro, { rel: "x.test.cjs" }), scan: blankJsCommentsStrings(hashbangRepro, { rel: "x.test.cjs" }) }),
    )
    const htmlRepro = hiddenRepro("var x").replace("var x", "<!-- prelude\nvar x") + "--> trailing\n"
    const htmlScan = blankJsCommentsStrings(htmlRepro, { rel: "x.test.cjs" })
    const htmlExt = extractTestBlocks(htmlRepro, "x.test.cjs")
    check(
      "testlayer/tr10-html-comments: script-goal html comment trivia cannot poison statement boundaries",
      detectJsBlankerDesync(htmlRepro, { rel: "x.test.cjs" }) === null && htmlExt.blocks.map((b) => b.name).join(",") === "hidden,visible" &&
        !htmlScan.includes("prelude") && !htmlScan.includes("trailing"),
      JSON.stringify({ desync: detectJsBlankerDesync(htmlRepro, { rel: "x.test.cjs" }), scan: htmlScan }),
    )
  }

  {
    const repo = join(dir, "testlayer-e2e")
    mkdirSync(repo, { recursive: true })
    execFileSync("git", ["init", "-q"], { cwd: repo })
    writeFileSync(join(repo, "x.test.js"), 'it.only("a", () => {\n  expect(true).toBe(true)\n})\n')
    writeFileSync(join(repo, "p43.test.js"), 'it("weak", () => {\n  expect(make()).toBeDefined()\n})\n' +
      'it("swallowed", async () => {\n  try {\n    await boom()\n  } catch (e) {\n    expect(e.message).toBe("boom")\n  }\n})\n' +
      'it("unawaited", async () => {\n  expect(boom()).rejects.toThrow("boom")\n})\n' +
      'it("sleep", async () => {\n  await new Promise((resolve) => setTimeout(resolve, 100))\n  expect(status()).toBe("ready")\n})\n')
    writeFileSync(join(repo, "clean.test.js"), 'it("real", () => {\n  expect(cart.total()).toBe(42)\n})\n')
    writeFileSync(join(repo, "tf2-clean.test.js"), 'it("regex forms", () => {\n  const brace = /[{(]/\n  const starComment = /[/*]/\n  const slashComment = /[//]/\n  expect(brace.test(input) && starComment.test(input) && slashComment.test(input)).toBe(true)\n})\n' +
      'test.skipIf(offline)("conditional", () => {\n  expect.soft(cart.total()).toBe(42)\n})\n' +
      'it("poll and assert forms", async () => {\n  await expect.poll(() => cart.total()).toBe(42)\n  assert.notStrictEqual(cart.total(), 0)\n})\n' +
      'it("chain forms", () => {\n  expect(cart.total())?.toBe(42)\n  if (impossible) expect.unreachable()\n})\n' +
      'it.todo("pending")\nit("bare pending")\n')
    writeFileSync(join(repo, "tf2-positive.test.js"), 'it("regex bare", () => {\n  const brace = /[{(]/\n  expect(brace.test(input))\n})\n' +
      'test.runIf(offline)("conditional empty", () => {\n  cart.total()\n})\n' +
      'it("template bare", () => {\n  const html = `outer ${`inner ${value}`} done`\n  expect(html)\n})\n')
    writeFileSync(join(repo, "tf2_clean_test.py"), 'import unittest\nfrom pytest import raises, warns\nfrom hypothesis import given\n\nclass CartBehavior(unittest.TestCase):\n    def test_total(self):\n        self.assertEqual(cart.total(), 42)\n\n' +
      'def test_payload():\n    payload = """\n{\n  "a": 1\n}\nzero = 0\n"""\n    assert "a" in payload\n\n' +
      'def test_raises():\n    with raises(ValueError):\n        boom()\n\n' +
      'def test_warns():\n    with warns(DeprecationWarning):\n        legacy()\n\n' +
      '@given(x=integers())\ndef test_hypothesis(x):\n    consume(x)\n')
    writeFileSync(join(repo, "tf2_positive_test.py"), 'import unittest\n\nclass CartTests(unittest.TestCase):\n    def test_total(self):\n        cart.total()\n\n' +
      'def test_payload():\n    payload = """\n{\n  "assert": true\n}\nzero = 0\n"""\n    render(payload)\n')
    writeFileSync(join(repo, "cart-positive.test.ts"), '// vi.mock("./cart-positive") stop-ai-slop-ignore-line vend/obvious-comment -- extraction fixture\nvi.mock("./cart-positive")\nit("total", () => {\n  expect(cartPositive.total()).toBe(42)\n})\n')
    writeFileSync(join(repo, "test_cart.py"), '# patch("cart") stop-ai-slop-ignore-line vend/obvious-comment -- extraction fixture\nfrom unittest.mock import patch\n\n@patch("cart")\ndef test_total(mock_cart):\n    assert cart.total() == 42\n')
    const scan = runCli([".", "--lang", "en"], repo)
    const out = scan.out
    check(
      "testlayer/e2e-scan: full scan reports both rules at advisory level, exit 0",
      scan.status === 0 && out.includes("test/tautology") && out.includes("test/focused-test") && out.includes("[advisory]"),
      `exit ${scan.status}: ${out.slice(0, 300)}`,
    )
    const p43ids = ["test/sole-weak-assertion", "test/swallowed-assertion", "test/unawaited-assertion", "test/fixed-sleep"]
    check(
      "testlayer/e2e-scan-p43: full scan reports all final-wave rules",
      p43ids.every((id) => out.includes(id)),
      out.slice(0, 500),
    )
    check("testlayer/e2e-scan: legitimate test file produces no findings", !out.includes("clean.test.js"), out.slice(0, 300))
    const tf2PositiveLines = out.split("\n").filter((line) => line.includes("tf2-positive.test.js") || line.includes("tf2_positive_test.py"))
    check(
      "testlayer/e2e-tf2-positive: extraction-correct positives fire through the CLI",
      tf2PositiveLines.filter((line) => line.includes("test/bare-expect")).length === 2 && tf2PositiveLines.filter((line) => line.includes("test/no-assertion")).length === 3,
      JSON.stringify(tf2PositiveLines),
    )
    check(
      "testlayer/e2e-tf2-clean: extraction-correct negatives stay silent through the CLI",
      !out.includes("tf2-clean.test.js") && !out.includes("tf2_clean_test.py"),
      out.slice(0, 500),
    )
    const mockLines = out.split("\n").filter((line) => line.includes("test/mocked-subject"))
    check(
      "testlayer/e2e-tf2-mocks: active mocks fire once and commented mocks stay silent",
      mockLines.length === 2 && mockLines.filter((line) => line.includes("cart-positive.test.ts")).length === 1 && mockLines.filter((line) => line.includes("test_cart.py")).length === 1,
      JSON.stringify(mockLines),
    )
    execFileSync("git", ["add", "."], { cwd: repo })
    const staged = runCli(["--staged", "--lang", "en"], repo)
    check(
      "testlayer/e2e-staged: --staged reports P4.1 and final-wave rules at advisory level",
      staged.status === 0 && staged.out.includes("test/tautology") && staged.out.includes("test/focused-test") && p43ids.every((id) => staged.out.includes(id)),
      `exit ${staged.status}: ${staged.out.slice(0, 300)}`,
    )
    const strict = runCli([".", "--strict", "--lang", "en"], repo)
    check("testlayer/e2e-strict: advisory findings never fail the gate even in strict", strict.status === 0, `exit ${strict.status}: ${strict.out.slice(0, 200)}`)
    const json = runCli([".", "--format", "json", "--lang", "en"], repo)
    let parsed = null
    try { parsed = JSON.parse(json.out) } catch {}
    check(
      "testlayer/e2e-json: rdjson output carries first-wave rule ids",
      parsed !== null && parsed.diagnostics.some((d) => d.ruleId === "test/tautology") && parsed.diagnostics.some((d) => d.ruleId === "test/focused-test") && p43ids.every((id) => parsed.diagnostics.some((d) => d.ruleId === id)),
      json.out.slice(0, 200),
    )
  }

  {
    const repo = join(dir, "testlayer-coverage")
    mkdirSync(repo, { recursive: true })
    execFileSync("git", ["init", "-q"], { cwd: repo })
    writeFileSync(join(repo, "broken.test.js"), 'it("open", () => {\n  expect(true).toBe(true)\n')
    writeFileSync(join(repo, "emptyish.test.js"), 'export const helper = 1\n')
    writeFileSync(join(repo, "selfcensor.test.js"), 'it("real", () => {\n  expect(real()).toBe(1)\n})\n/[/*]/\nit("hidden", () => {\n  expect(true).toBe(true)\n})\n')
    writeFileSync(join(repo, "censorfirst.test.js"), 'if (setup) {}\n`unterminated\nit("hidden", () => {\n  expect(true).toBe(true)\n})\n')
    writeFileSync(join(repo, "named.test.js"), 'it("named", namedFn)\nit("factory", makeTest())\nit.todo("pending")\n')
    writeFileSync(join(repo, "pendingonly.test.js"), 'it.todo("a")\nit("b")\nxit("c")\n')
    mkdirSync(join(repo, "tests"), { recursive: true })
    writeFileSync(join(repo, "tests", "helper.py"), 'def helper():\n    return 1\n')
    const scan = runCli([".", "--lang", "en"], repo)
    check("testlayer/coverage: signal-bearing unextracted file surfaces scan warning", scan.out.includes("test-unextracted"), scan.out.slice(0, 300))
    check("testlayer/coverage: EOF-unterminated template desync surfaces as degradation", scan.out.includes("test-blanker-desync") && scan.out.includes("censorfirst.test.js"), scan.out.slice(0, 500))
    check("testlayer/coverage: syntax-error pseudo-regex in division position degrades visibly as desync", scan.out.includes("test-blanker-desync") && scan.out.includes("selfcensor.test.js"), scan.out.slice(0, 800))
    check("testlayer/coverage: executable named and factory callbacks surface as unresolved coverage", scan.out.includes("test-unresolved-blocks") && scan.out.includes("named.test.js"), scan.out.slice(0, 500))
    check("testlayer/coverage: extraction failures name their files", scan.out.includes("test-extraction-failed") && scan.out.includes("broken.test.js"), scan.out.slice(0, 500))
    check(
      "testlayer/coverage-tr6: strong-named file with zero test blocks degrades by naming even without content signals",
      scan.out.split("\n").some((line) => line.includes("test-unextracted") && line.includes("emptyish.test.js")),
      scan.out.slice(0, 500),
    )
    check(
      "testlayer/coverage-tr6: pending-only strong-named file does not degrade",
      !scan.out.includes("pendingonly.test.js"),
      scan.out.slice(0, 800),
    )
    check(
      "testlayer/coverage-tr6: dir-only-named helper without runner signals does not degrade",
      !scan.out.includes("helper.py"),
      scan.out.slice(0, 500),
    )
    check(
      "testlayer/tr8: python dir membership needs pytest naming or content signals",
      isTestFilePath("tests/helper.py", "") === false && isTestFilePath("tests/helper.py", "def helper():\n    return 1\n") === false &&
        isTestFilePath("tests/helper.py", "def test_helper():\n    return 1\n") === true && isTestFilePath("tests/test_helper.py") === true,
      JSON.stringify([isTestFilePath("tests/helper.py", ""), isTestFilePath("tests/helper.py", "def test_helper():\n    return 1\n")]),
    )
    const covLine = scan.out.split("\n").find((line) => line.startsWith("coverage:")) ?? ""
    check("testlayer/coverage: compact coverage line carries unresolved counter and mirrors desync tracking", covLine.includes("test-unresolved=2") && covLine.includes("test-desync=") === scan.out.includes("test-blanker-desync"), covLine)
    const files = ["broken.test.js", "emptyish.test.js", "selfcensor.test.js", "censorfirst.test.js", "named.test.js", "pendingonly.test.js", join("tests", "helper.py")].map((name) => join(repo, name))
    const stats = analyzeTestFiles(files, repo, {})
    check(
      "testlayer/coverage-stats: extracted blocks exclude pending and unresolved callback forms",
      stats.coverage.testFiles === 6 && stats.coverage.extractedBlocks === 1 && stats.coverage.pendingBlocks === 4 && stats.coverage.unresolvedBlocks === 2,
      JSON.stringify(stats.coverage),
    )
    check(
      "testlayer/coverage-stats: degradation files are individually visible",
      stats.coverage.unextractedFiles.length === 4 && stats.coverage.unextractedFiles.includes("emptyish.test.js") && stats.coverage.unextractedFiles.includes("censorfirst.test.js") && stats.coverage.unextractedFiles.includes("named.test.js") &&
        !stats.coverage.unextractedFiles.includes("pendingonly.test.js") && !stats.coverage.unextractedFiles.includes("tests/helper.py") &&
        stats.coverage.failedBlockFiles.some((f) => f.rel === "broken.test.js" && f.count === 1) &&
        stats.coverage.unresolvedBlockFiles.some((f) => f.rel === "named.test.js" && f.count === 2) &&
        stats.coverage.desyncedFiles.some((f) => f.rel === "censorfirst.test.js" && f.kind === "template") &&
        stats.coverage.desyncedFiles.some((f) => f.rel === "selfcensor.test.js" && f.kind === "block-comment"),
      JSON.stringify(stats.coverage),
    )
    execFileSync("git", ["add", "."], { cwd: repo })
    const stagedScan = runCli(["--staged", "--lang", "en"], repo)
    check(
      "testlayer/coverage-staged: diff path surfaces test coverage warnings",
      stagedScan.out.includes("test-blanker-desync") && stagedScan.out.includes("test-unresolved-blocks") && stagedScan.out.includes("test-unextracted"),
      stagedScan.out.slice(0, 800),
    )
    const stagedJson = runCli(["--staged", "--format", "json", "--lang", "en"], repo)
    let stagedParsed = null
    try { stagedParsed = JSON.parse(stagedJson.out) } catch {}
    check(
      "testlayer/coverage-staged-json: diff path json output carries coverage warnings",
      stagedParsed !== null && Array.isArray(stagedParsed.warnings) && stagedParsed.warnings.some((w) => w.code === "test-blanker-desync"),
      stagedJson.out.slice(0, 300),
    )
    check(
      "testlayer/coverage-staged-json: machine coverage carries full degradation file arrays",
      stagedParsed?.coverage?.test?.unresolvedBlockFiles?.some((f) => f.rel === "named.test.js" && f.count === 2) === true &&
        stagedParsed?.coverage?.test?.failedBlockFiles?.some((f) => f.rel === "broken.test.js" && f.count === 1) === true &&
        stagedParsed?.coverage?.test?.desyncedFiles?.some((f) => f.rel === "censorfirst.test.js" && f.kind === "template") === true,
      JSON.stringify(stagedParsed?.coverage?.test).slice(0, 500),
    )
  }
}
