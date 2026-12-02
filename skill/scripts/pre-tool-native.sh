#!/bin/sh
# Delegate failed native invocations to Node without losing stdin.
set -u
case "$#:${1-}" in
  0:) node_mode=--pre-tool; native_mode=--pre-tool-native; probe=--native-hook-protocol; expected=stop-ai-slop-pre-tool-v1 ;;
  1:--prompt-guard) node_mode=--prompt-guard; native_mode=--prompt-guard-native; probe=--native-prompt-protocol; expected=stop-ai-slop-prompt-guard-v1 ;;
  1:--stop-check) node_mode=--stop-check; native_mode=--stop-check-native; probe=--native-stop-protocol; expected=stop-ai-slop-stop-guard-v1 ;;
  *) printf '%s\n' 'slop-gate: unsupported launcher mode' >&2; exit 2 ;;
esac
script_dir=$(CDPATH= cd -P "$(dirname "$0")" && pwd) || exit 2
scanner="$script_dir/scan.mjs"
run_node() {
  if ! command -v node >/dev/null 2>&1; then
    printf '%s\n' 'slop-gate: Node fallback unavailable' >&2
    exit 2
  fi
  node "$scanner" "$node_mode"
  status=$?
  case "$status:$node_mode" in 0:*|2:*|1:--stop-check) exit "$status" ;; *) printf '%s\n' 'slop-gate: Node fallback failed' >&2; exit 2 ;; esac
}
native=${STOP_AI_SLOP_NATIVE_BIN:-}
if [ -z "$native" ] || [ ! -x "$native" ] || [ -d "$native" ]; then run_node; fi
# Never treat an arbitrary executable returning 0 as a successful gate decision.
protocol=$("$native" "$probe" 2>/dev/null) || run_node
if [ "$protocol" != "$expected" ]; then run_node; fi
umask 077
payload=$(mktemp "${TMPDIR:-/tmp}/stop-ai-slop-hook.XXXXXXXXXX") || exit 2
trap 'rm -f "$payload"' 0
trap 'exit 2' HUP INT TERM
if ! cat > "$payload"; then exit 2; fi
"$native" "$native_mode" < "$payload"
status=$?
case "$status:$node_mode" in
  0:*|2:*|1:--stop-check) exit "$status" ;;
  *) run_node < "$payload" ;;
esac
