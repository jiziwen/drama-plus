#!/usr/bin/env bash
# Replay exactly the same content-addressed upload once on transport failures.
# crane checks existing blob digests again, so completed layers are reused.
set -euo pipefail
log=$1
shift
for attempt in 1 2; do
  started=$SECONDS
  # Allow a slow link to finish on the second attempt, within the job timeout.
  limit=240
  if (( attempt == 2 )); then limit=1200; fi
  if timeout --kill-after=10s "${limit}s" crane mutate "$@" 2>&1 | tee "$log.$attempt"; then
    cat "$log.$attempt" >> "$log"
    echo "Image push attempt $attempt completed in $((SECONDS - started))s"
    exit 0
  else
    rc=$?
  fi
  cat "$log.$attempt" >> "$log"
  if (( attempt == 2 )) || grep -Eiq 'unauthorized|denied|forbidden|quota|invalid manifest' "$log.$attempt"; then
    exit "$rc"
  fi
  if (( rc != 124 && rc != 137 )) && ! grep -Eiq 'timeout|unexpected EOF|connection reset|broken pipe|TLS handshake|temporary failure|[[:space:]](502|503|504)\b' "$log.$attempt"; then
    exit "$rc"
  fi
  echo "::warning::Registry transfer interrupted after $((SECONDS - started))s. Retrying with completed layers."
  sleep 3
done
