import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { checkDrift } from "../../src/drift/checks.mjs"

function writeTree(base, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(base, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
}

export default async function ({ check, dir }) {
  const jsDir = join(dir, "drift-split-case")
  writeTree(jsDir, {
    "package.json": '{"name":"app","dependencies":{"declared":"1.0.0"}}\n',
    "node_modules/hoisted/index.js": "module.exports = 1\n",
    "src/ok.mjs": 'import d from "declared"\nexport const x = d\n',
    "src/uses.mjs": [
      'import hoisted from "hoisted"',
      'import phantom from "phantom-absent-pkg"',
      'import ghost from "./ghost-file.mjs"',
      "export const u = [hoisted, phantom, ghost]",
      "",
    ].join("\n"),
  })
  const found = checkDrift(["."], jsDir, {}).filter((f) => f.rule === "drift/unresolved-import")
  const hoisted = found.find((f) => f.lines[0] === "hoisted")
  const phantom = found.find((f) => f.lines[0] === "phantom-absent-pkg")
  const ghost = found.find((f) => String(f.lines[0]).includes("ghost-file"))
  check(
    "drift-split-js: undeclared-but-in-node_modules is warning-class, undeclared-and-absent and phantom relative are error-class, declared is clean",
    found.length === 3 &&
      !found.some((f) => f.rel === "src/ok.mjs") &&
      hoisted?.severity === "warning" &&
      String(hoisted?.reason).includes("present in node_modules") &&
      phantom?.severity === "error" &&
      String(phantom?.reason).includes("cannot be resolved") &&
      ghost?.severity === "error",
    JSON.stringify(found.map((f) => ({ line: f.lines[0], severity: f.severity }))),
  )
  rmSync(jsDir, { recursive: true, force: true })

  const pyNorm = join(dir, "drift-py-normalization-case")
  writeTree(pyNorm, {
    "requirements.txt": "# comment line\nscikit-learn>=1.0\nPillow==10.0\nopencv_python\n",
    "mod.py": "import sklearn\nimport PIL\nimport cv2\nimport undeclared_pkg_xyz\n",
  })
  const pyFound = checkDrift(["."], pyNorm, {}).filter((f) => f.rule === "drift/unresolved-import")
  check(
    "drift-py-normalization: dash/underscore/case variants of declared distributions satisfy divergent import names",
    pyFound.length === 1 && String(pyFound[0].reason).includes("undeclared_pkg_xyz"),
    JSON.stringify(pyFound.map((f) => f.reason)),
  )
  rmSync(pyNorm, { recursive: true, force: true })

  const pyDash = join(dir, "drift-py-dash-case")
  writeTree(pyDash, {
    "pyproject.toml": '[project]\ndependencies = ["python-dateutil", "beautifulsoup4", "opencv-python-headless"]\n',
    "mod.py": "import dateutil\nimport bs4\nimport cv2\nimport yaml\n",
  })
  const pyDashFound = checkDrift(["."], pyDash, {}).filter((f) => f.rule === "drift/unresolved-import")
  check(
    "drift-py-pyproject-dashes: PEP 503 dashed names in pyproject satisfy underscore-form divergence table, undeclared yaml flagged",
    pyDashFound.length === 1 && String(pyDashFound[0].reason).includes('"yaml"'),
    JSON.stringify(pyDashFound.map((f) => f.reason)),
  )
  rmSync(pyDash, { recursive: true, force: true })
}
