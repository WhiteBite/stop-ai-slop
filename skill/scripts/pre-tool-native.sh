#!/bin/sh
# The Node supervisor bounds input and child output before replaying a native fallback.
set -u
case "$#:${1-}" in
  0:|1:--prompt-guard|1:--stop-check) ;;
  *) printf '%s\n' 'slop-gate: unsupported launcher mode' >&2; exit 2 ;;
esac
case "$0" in */*) script_parent=${0%/*}; [ -n "$script_parent" ] || script_parent=/ ;; *) script_parent=. ;; esac
script_dir=$(CDPATH= cd -P "$script_parent" && pwd) || exit 2
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'slop-gate: Node fallback unavailable' >&2
  exit 2
fi
exec node "$script_dir/pre-tool-supervisor.mjs" "$@"
