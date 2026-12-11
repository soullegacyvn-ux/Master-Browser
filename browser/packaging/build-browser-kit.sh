#!/usr/bin/env bash
set -euo pipefail

source_dir="$(cd -- "$1" && pwd)"
destination="$2"
mkdir -p "$destination"
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT

mkdir "$stage/app"
cp -a "$source_dir"/{*.cjs,controller.py,assets,index.html,ui.js,context-menu.html,context-menu.js,style.css,LICENSE,package.json,package-lock.json} "$stage/app/"
mkdir "$stage/app/filter-lists"
cp -a "$source_dir/filter-lists/"{easylist.txt,NOTICE.md} "$stage/app/filter-lists/"
install -m 0755 "$source_dir/youtube-node.sh" "$stage/app/"
cp "$source_dir/packaging/"{install.sh,INSTALL.txt} "$stage/"
node -p 'require(process.argv[1]).version' "$stage/app/package.json" > "$stage/VERSION"
npm ci --prefix "$stage/app" --omit=dev --ignore-scripts --no-audit --no-fund
node "$stage/app/adblock.cjs" --compile
mv "$stage/app/node_modules" "$stage/app/runtime-dependencies"
(
  cd "$stage"
  find app install.sh -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d ' ' -f 1
) > "$stage/BUNDLE_SHA256"
cp -a "$stage/." "$destination/"
