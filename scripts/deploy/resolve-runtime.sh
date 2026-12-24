#!/usr/bin/env bash
# Use a fixed, verified parent so repeated builds never accumulate app layers.
set -euo pipefail

key=$(git ls-tree -r HEAD -- Dockerfile .dockerignore docker backend/package.json backend/package-lock.json | sha256sum | cut -d' ' -f1)
echo "key=$key" >> "$GITHUB_OUTPUT"
# A registry outage must not be mistaken for a cache miss.
tags=$(crane ls "$REGISTRY_IMAGE")
parent=a3daf4387fc68bd9f7fa292344fe272d930e18eb
parent_key=35344c6e77f22d3ed04e905d8659ce72d0afc612d8245a87d72271f58c41a292
revision=''
if grep -Fxq "runtime-$key" <<< "$tags"; then
  tag="runtime-$key"
elif [[ "$key" == "$parent_key" ]] && grep -Fxq "$parent" <<< "$tags"; then
  tag="$parent"
  revision="$parent"
else
  echo 'No compatible runtime tag found. Building and testing a full image.'
  echo 'base=' >> "$GITHUB_OUTPUT"
  exit 0
fi

digest=$(crane digest "$REGISTRY_IMAGE:$tag")
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
base="$REGISTRY_IMAGE@$digest"
crane config "$base" | jq -e --arg key "$key" --arg revision "$revision" --arg source "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" '
  .os == "linux" and .architecture == "amd64" and
  .config.Labels["io.fabu.runtime-inputs"] == $key and
  .config.Labels["org.opencontainers.image.source"] == $source and
  ($revision == "" or .config.Labels["org.opencontainers.image.revision"] == $revision)
' > /dev/null
echo "Using verified runtime from $tag ($digest)"
echo "base=$base" >> "$GITHUB_OUTPUT"
