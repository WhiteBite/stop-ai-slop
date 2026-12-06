import { readStableFile, writeStableFile } from "./stable-file.mjs"

export function readPackageFile(path) {
  return readStableFile(path, "package.json")
}

export function replacePackageFile(path, original, text) {
  writeStableFile(path, original, text, "package.json", Number(original.info.mode & 0o7777n))
}
