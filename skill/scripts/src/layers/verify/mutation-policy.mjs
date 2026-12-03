const MUTATABLE_EXT_RE = /\.(?:[cm]?[jt]sx?|py)$/i
const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__|selftest)\/|\.(?:test|spec)\.[^.]+$|_test\.[^.]+$/i

export function isMutationSource(rel) {
  return MUTATABLE_EXT_RE.test(rel) && !TEST_FILE_RE.test(rel)
}
