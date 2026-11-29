#!/usr/bin/env bash
set -euo pipefail

source_dir="$(cd -- "$1" && pwd)"
destination="$2"
mkdir -p "$destination"
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT

mkdir "$stage/app"
cp -a "$source_dir"/{*.cjs,controller.py,assets,filter-lists,index.html,ui.js,style.css,LICENSE,package.json,package-lock.json} "$stage/app/"
install -m 0755 "$source_dir/youtube-node.sh" "$stage/app/"
cp "$source_dir/packaging/"{install.sh,INSTALL.txt} "$stage/"
node -p 'require(process.argv[1]).version' "$stage/app/package.json" > "$stage/VERSION"
npm ci --prefix "$stage/app" --omit=dev --ignore-scripts --no-audit --no-fund
mv "$stage/app/node_modules" "$stage/app/runtime-dependencies"
cp -a "$stage/." "$destination/"
