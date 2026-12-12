#!/usr/bin/env bash
set -euo pipefail
umask 077
kit="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
root="${DECK_BROWSER_INSTALL_DIR:-$HOME/Applications/DeckBrowser}"
version="$(<"$kit/VERSION")"
bundle="$(<"$kit/BUNDLE_SHA256")"
electron_version=45.7.0
electron_sha=12d485d751fd7b301898d7186704f8826e639d9d246be12edc7f3bb0090e768d

if [[ "$(id -u)" -eq 0 || "$(uname -s)" != Linux || "$(uname -m)" != x86_64 ]]; then
  printf '%s\n' 'Run this installer on x86-64 Linux as your normal user.' >&2
  exit 1
fi
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$bundle" =~ ^[0-9a-f]{64}$ && -s "$kit/app/main.cjs" ]]
mkdir -p "$root"
exec 9>"$root/.install.lock"
flock 9
stage="$(mktemp -d "$root/.install.XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT

runtime_healthy() {
  [[ -x "$1/electron" && -s "$1/version" && "$(<"$1/version")" == "$electron_version" &&
     -s "$1/libffmpeg.so" && -s "$1/resources.pak" && -s "$1/icudtl.dat" ]]
}

app_healthy() {
  [[ -s "$1/main.cjs" && -s "$1/index.html" && -s "$1/preload.cjs" && -s "$1/ui.js" && -s "$1/style.css" &&
     -s "$1/context-menu.html" && -s "$1/context-menu.js" && -s "$1/download-access.cjs" &&
     -s "$1/filter-lists/easylist.txt" && -s "$1/filter-lists/easylist.bin" &&
     -s "$1/filter-lists/easylist-popup.bin" &&
     -f "$1/hevc-playback.cjs" && -s "$1/hevc-playback.cjs" &&
     -f "$1/hevc-preload.cjs" && -s "$1/hevc-preload.cjs" &&
     -s "$1/node_modules/@ghostery/adblocker/package.json" && -s "$1/electron-version" &&
     "$(<"$1/electron-version")" == "$electron_version" &&
     -s "$1/bundle-sha256" && "$(<"$1/bundle-sha256")" == "$bundle" ]]
}

replace_directory() {
  local replacement="$1" existing="$2" backup="$stage/previous-${2##*/}"
  if [[ -e "$existing" || -L "$existing" ]]; then
    mv -T -- "$existing" "$backup"
  fi
  if ! mv -T -- "$replacement" "$existing"; then
    if [[ -e "$backup" || -L "$backup" ]]; then mv -T -- "$backup" "$existing"; fi
    return 1
  fi
}

runtime="$root/electron-$electron_version"
if runtime_healthy "$root/electron"; then
  runtime="$root/electron"
fi
if ! runtime_healthy "$runtime"; then
  asset="electron-v$electron_version-linux-x64.zip"
  curl --fail --location --silent --show-error --proto '=https' --proto-redir '=https' \
    --max-time 300 --output "$stage/electron.zip" \
    "https://github.com/electron/electron/releases/download/v$electron_version/$asset"
  printf '%s  %s\n' "$electron_sha" "$stage/electron.zip" | sha256sum --check --status
  unzip -q "$stage/electron.zip" -d "$stage/electron"
  runtime_healthy "$stage/electron"
  replace_directory "$stage/electron" "$runtime"
fi

app="$root/app-$version"
if ! app_healthy "$app"; then
  cp -a "$kit/app" "$stage/app"
  if [[ -d "$stage/app/runtime-dependencies" ]]; then
    mv -T -- "$stage/app/runtime-dependencies" "$stage/app/node_modules"
  fi
  printf '%s\n' "$electron_version" > "$stage/app/electron-version"
  printf '%s\n' "$bundle" > "$stage/app/bundle-sha256"
  app_healthy "$stage/app"
  replace_directory "$stage/app" "$app"
fi

cat > "$stage/deck-browser" <<'LAUNCHER'
#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
version="$(<"$root/current-version")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
app="$root/app-$version"
runtime_version="$(<"$app/electron-version")"
runtime="$root/electron-$runtime_version"
if [[ -x "$root/electron/electron" && -s "$root/electron/version" && -s "$root/electron/libffmpeg.so" &&
      -s "$root/electron/resources.pak" && -s "$root/electron/icudtl.dat" ]] &&
    [[ "$(<"$root/electron/version")" == "$runtime_version" ]]; then
  runtime="$root/electron"
fi
if [[ -x "$app/tools/yt-dlp" ]]; then
  export DECK_BROWSER_YTDLP="${DECK_BROWSER_YTDLP:-$app/tools/yt-dlp}"
fi
if [[ -z "${DECK_BROWSER_NODE:-}" && -x "$HOME/.local/bin/node" ]]; then
  export DECK_BROWSER_NODE="$HOME/.local/bin/node"
fi
exec "$runtime/electron" "$app" "$@"
LAUNCHER
cat > "$stage/launch-gaming.sh" <<'GAMING'
#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec "$root/deck-browser" --gaming "$@"
GAMING
chmod 755 "$stage/deck-browser" "$stage/launch-gaming.sh"
printf '%s\n' "$version" > "$stage/current-version"
if [[ -f "$kit/Master Browser.zip" ]]; then
  install -m 0644 "$kit/Master Browser.zip" "$stage/Master Browser.zip"
  mv -T -- "$stage/Master Browser.zip" "$root/Master Browser.zip"
fi
mv -T -- "$stage/launch-gaming.sh" "$root/launch-gaming.sh"
mv -T -- "$stage/deck-browser" "$root/deck-browser"
mv -T -- "$stage/current-version" "$root/current-version"
printf 'Master Browser %s installed in %s\n' "$version" "$root"
