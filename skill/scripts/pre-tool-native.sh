#!/bin/sh
# Delegate failed native invocations to Node without losing stdin.
set -u
case "$#:${1-}" in
  0:) node_mode=--pre-tool; native_mode=--pre-tool-native-framed; expected=stop-ai-slop-pre-tool-frame-v1 ;;
  1:--prompt-guard) node_mode=--prompt-guard; native_mode=--prompt-guard-native-framed; expected=stop-ai-slop-prompt-guard-frame-v1 ;;
  1:--stop-check) node_mode=--stop-check; native_mode=--stop-check-native-framed; expected=stop-ai-slop-stop-guard-frame-v1 ;;
  *) printf '%s\n' 'slop-gate: unsupported launcher mode' >&2; exit 2 ;;
esac
case "$0" in */*) script_parent=${0%/*}; [ -n "$script_parent" ] || script_parent=/ ;; *) script_parent=. ;; esac
script_dir=$(CDPATH= cd -P "$script_parent" && pwd) || exit 2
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
umask 077
work=$(mktemp -d "${TMPDIR:-/tmp}/stop-ai-slop-hook.XXXXXXXXXX") || exit 2
trap 'rm -rf "$work"' 0
trap 'exit 2' HUP INT TERM
if ! cat > "$work/input"; then exit 2; fi
# Buffer the whole response so an unsupported or crashed native run cannot leak output.
"$native" "$native_mode" < "$work/input" > "$work/output" 2> "$work/error"
status=$?
exec 3< "$work/output"
protocol=
IFS= read -r protocol <&3 || protocol=
case "$status:$node_mode:$protocol" in
  "0:$node_mode:$expected"|"2:$node_mode:$expected"|"1:--stop-check:$expected")
    # Pre-tool v1 never emits stdout; reject unexpected output rather than hiding it.
    if [ "$node_mode" = --pre-tool ]; then
      excess=
      if IFS= read -r excess <&3 || [ -n "$excess" ]; then exec 3<&-; run_node < "$work/input"; fi
    else
      cat <&3 || exit 2
    fi
    if [ -s "$work/error" ]; then cat "$work/error" >&2 || exit 2; fi
    exit "$status" ;;
  *) exec 3<&-; run_node < "$work/input" ;;
esac
