#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export GITHUB_OUTPUT="$tmp/out" GITHUB_SERVER_URL=https://github.com GITHUB_REPOSITORY=jiziwen/drama-plus
export REGISTRY_IMAGE=registry.example/test
export parent=a3daf4387fc68bd9f7fa292344fe272d930e18eb
export key=35344c6e77f22d3ed04e905d8659ce72d0afc612d8245a87d72271f58c41a292
export digest="sha256:$(printf '%064d' 1)"
# Stub registry and the git input hash, never contact the real registry.
crane() {
  case "$1" in
    ls) [[ "$tags" != unavailable ]] && echo "$tags" ;;
    digest) [[ "$2" == "$REGISTRY_IMAGE:$expected" ]] && echo "$digest" ;;
    config)
      [[ "$2" == "$REGISTRY_IMAGE@$digest" ]] || return 1
      jq -n --arg key "$key" --arg rev "$rev" --arg source "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" \
        '{os:"linux",architecture:"amd64",config:{Labels:{"io.fabu.runtime-inputs":$key,"org.opencontainers.image.source":$source,"org.opencontainers.image.revision":$rev}}}'
      ;;
    *) return 1 ;;
  esac
}
sha256sum() { cat >/dev/null; echo "$key  -"; }
export -f crane sha256sum
check() {
  : > "$GITHUB_OUTPUT"
  tags="$1" expected="$2" rev="$3" bash scripts/deploy/resolve-runtime.sh
}
check "$parent" "$parent" "$parent"
grep -Fxq "base=$REGISTRY_IMAGE@$digest" "$GITHUB_OUTPUT"
check "$(printf '%s\nruntime-%s' "$parent" "$key")" "runtime-$key" other
grep -Fxq "base=$REGISTRY_IMAGE@$digest" "$GITHUB_OUTPUT"
check unrelated '' ''
grep -Fxq 'base=' "$GITHUB_OUTPUT"
if check unavailable '' ''; then exit 1; fi
if check "$parent" "$parent" wrong-revision; then exit 1; fi
echo 'Runtime resolution checks passed'
