#!/bin/sh
# >>> slop-gate >>>
{{CMD}} --prose --commit-msg --input "$1"
status=$?
if [ "$status" -ne 0 ]; then
  exit "$status"
fi
exit 0
# <<< slop-gate <<<
