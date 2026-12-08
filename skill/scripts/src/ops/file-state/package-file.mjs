import { modeOf, readStableFile, writeStableFile } from "./stable-file.mjs"

export function readPackageFile(path) {
  return readStableFile(path, "package.json")
}

export function replacePackageFile(path, original, text) {
  writeStableFile(path, original, text, "package.json", modeOf(original))
}
