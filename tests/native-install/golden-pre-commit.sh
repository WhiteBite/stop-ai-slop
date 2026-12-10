#!/bin/sh
# >>> slop-gate >>>
{{CMD}} --staged
status=$?
if [ "$status" -ne 0 ]; then
  exit "$status"
fi
exit 0
# <<< slop-gate <<<
