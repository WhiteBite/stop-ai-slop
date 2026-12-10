#!/bin/sh
# The Node supervisor bounds input and child output before replaying a native fallback.
set -u
case "$#:${1-}" in
  0:|1:--stop-check) ;;
  *) printf '%s\n' 'slop-gate: unsupported launcher mode' >&2; exit 2 ;;
esac
# Node passes win32 paths with backslashes when the harness spawns sh on Windows.
script_name=$0
case "$script_name" in
  *\\*) script_name=$(printf '%s' "$script_name" | tr '\\' '/') || exit 2 ;;
esac
case "$script_name" in */*) script_parent=${script_name%/*}; [ -n "$script_parent" ] || script_parent=/ ;; *) script_parent=. ;; esac
# pwd -W prints the win32 form under MSYS/Cygwin; plain pwd stays POSIX elsewhere.
script_dir=$(CDPATH= cd -P "$script_parent" && { pwd -W 2>/dev/null || pwd; }) || exit 2
if ! command -v node >/dev/null 2>&1; then
  # Direct native execution blocks loudly on anything it cannot evaluate; a missing Node fallback never becomes a silent pass.
  native=${STOP_AI_SLOP_NATIVE_BIN-}
  case "$native" in
    *\\*) native=$(printf '%s' "$native" | tr '\\' '/') || exit 2 ;;
  esac
  if [ -n "$native" ] && [ -f "$native" ] && [ -x "$native" ]; then
    case "${1-}" in
      --stop-check) exec "$native" --stop-check-native ;;
      *) exec "$native" --pre-tool-native ;;
    esac
  fi
  printf '%s\n' 'slop-gate: neither Node nor a native binary is available; blocking because the edit cannot be evaluated' >&2
  exit 2
fi
exec node "$script_dir/pre-tool-supervisor.mjs" "$@"
