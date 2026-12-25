#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export PATH="$tmp:$PATH"
cat > "$tmp/timeout" <<'MOCK'
#!/usr/bin/env bash
[[ "$*" == "--kill-after=10s 240s crane mutate base --tag same" ]] || {
  [[ "$*" == "--kill-after=10s 1200s crane mutate base --tag same" ]] || exit 22
  echo 'existing blob: sha256:abc'
  exit 0
}
echo 'pushed blob: sha256:abc'
echo "$REASON"
exit 1
MOCK
printf '#!/bin/sh\nexit 0\n' > "$tmp/sleep"
chmod +x "$tmp/timeout" "$tmp/sleep"
script=$(dirname "$0")/push-application.sh
REASON='connection reset' bash "$script" "$tmp/transient" base --tag same
grep -q 'existing blob' "$tmp/transient"
grep -q 'pushed blob' "$tmp/transient"
if REASON='DENIED' bash "$script" "$tmp/blocked" base --tag same; then exit 1; fi
test ! -f "$tmp/blocked.2"
