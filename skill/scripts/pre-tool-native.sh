#!/bin/sh
# Delegate failed native invocations to Node without losing stdin.
set -u
script_dir=$(CDPATH= cd -P "$(dirname "$0")" && pwd) || exit 2
scanner="$script_dir/scan.mjs"
run_node() {
  if ! command -v node >/dev/null 2>&1; then
    printf '%s\n' 'slop-gate: Node fallback unavailable' >&2
    exit 2
  fi
  node "$scanner" --pre-tool
  status=$?
  case "$status" in 0|2) exit "$status" ;; *) printf '%s\n' 'slop-gate: Node fallback failed' >&2; exit 2 ;; esac
}
native=${STOP_AI_SLOP_NATIVE_BIN:-}
if [ -z "$native" ] || [ ! -x "$native" ] || [ -d "$native" ]; then run_node; fi
# Never treat an arbitrary executable returning 0 as a successful gate decision.
protocol=$("$native" --native-hook-protocol 2>/dev/null) || run_node
if [ "$protocol" != 'stop-ai-slop-pre-tool-v1' ]; then run_node; fi
umask 077
payload=$(mktemp "${TMPDIR:-/tmp}/stop-ai-slop-hook.XXXXXXXXXX") || exit 2
trap 'rm -f "$payload"' 0
trap 'exit 2' HUP INT TERM
if ! cat > "$payload"; then exit 2; fi
"$native" --pre-tool-native < "$payload"
status=$?
case "$status" in
  0|2) exit "$status" ;;
  *) run_node < "$payload" ;;
esac
