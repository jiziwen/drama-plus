#!/usr/bin/env bash
# 仅在临时目录演练发布保护，不调用真实 Docker、挂载或站点。
set -euo pipefail
cd "$(dirname "$0")"
root=$(mktemp -d /tmp/drama-start-test.XXXXXXXX)
[[ "$root" == /tmp/drama-start-test.???????? && ! -L "$root" ]]
trap 'cd / && rm -rf -- "$root"' EXIT
cd "$root"
mkdir -p scripts/deploy deploy/tencent-private site media/bin media/live-view/videos
touch deploy/tencent-private/compose.yaml media/bound media/bin/compose.override.yaml
sed -e "s|/opt/drama-plus|$root/site|g" -e "s|/var/lib/drama-plus-cos-20261213|$root/media|g" \
  "$OLDPWD/start-private.sh" >scripts/deploy/start-private.sh
export DRAMA_DEPLOY_DIR="$root/site" trace="$root/trace"
docker() {
  printf '%s\n' "$*" >>"$trace"
  case "$*" in
    *"exec -T app stat"*) echo "${inside_device:-42}" ;;
  esac
}
mountpoint() { [[ ${mounted:-0} == 1 ]]; }
stat() { if [[ "$1" == -f ]]; then echo 65735546; else echo 42; fi; }
curl() { return 0; }
export -f docker mountpoint stat curl
reject() {
  : >"$trace"
  if bash scripts/deploy/start-private.sh test >result 2>&1; then
    echo "意外允许发布 $1" >&2
    exit 1
  fi
  if [[ "$2" == before ]] && grep -qE '(build |up -d)' "$trace"; then
    echo "未在构建前拦截 $1" >&2
    exit 1
  fi
}
reject 缺少覆盖文件 before
echo changed >site/compose.override.yaml
reject 覆盖文件不符 before
cp media/bin/compose.override.yaml site/compose.override.yaml
reject 未挂载 before
export mounted=1 inside_device=43
reject 容器挂载不符 after
export inside_device=42
bash scripts/deploy/start-private.sh test >/dev/null
grep -q 'compose -f compose.yaml -f compose.override.yaml up -d' "$trace"
export DRAMA_DEPLOY_DIR="$root/other"
bash scripts/deploy/start-private.sh test >/dev/null
grep -q '^compose up -d$' "$trace"
echo '私有部署保护检查通过'
