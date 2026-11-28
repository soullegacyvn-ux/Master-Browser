#!/usr/bin/env bash
set -euo pipefail
umask 077
kit="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
root="${DECK_BROWSER_INSTALL_DIR:-$HOME/Applications/DeckBrowser}"
version="$(<"$kit/VERSION")"
electron_version=45.5.0
electron_sha=36b44cd0c3d355ee74557bea2353e4539f96e1a09733a52a052bd093134a6142

if [[ "$(id -u)" -eq 0 || "$(uname -s)" != Linux || "$(uname -m)" != x86_64 ]]; then
  printf '%s\n' 'Run this installer on x86-64 Linux as your normal user.' >&2
  exit 1
fi
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && -r "$kit/app/main.cjs" ]]
mkdir -p "$root"
exec 9>"$root/.install.lock"
flock 9
stage="$(mktemp -d "$root/.install.XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT

runtime="$root/electron-$electron_version"
if [[ -x "$root/electron/electron" && -f "$root/electron/version" ]] &&
    [[ "$(<"$root/electron/version")" == "$electron_version" ]]; then
  runtime="$root/electron"
fi
if [[ ! -x "$runtime/electron" ]]; then
  asset="electron-v$electron_version-linux-x64.zip"
  curl --fail --location --silent --show-error --proto '=https' --proto-redir '=https' \
    --max-time 300 --output "$stage/electron.zip" \
    "https://github.com/electron/electron/releases/download/v$electron_version/$asset"
  printf '%s  %s\n' "$electron_sha" "$stage/electron.zip" | sha256sum --check --status
  unzip -q "$stage/electron.zip" -d "$stage/electron"
  test "$(<"$stage/electron/version")" = "$electron_version"
  mv -T -- "$stage/electron" "$runtime"
fi

app="$root/app-$version"
if [[ ! -e "$app" ]]; then
  cp -a "$kit/app" "$stage/app"
  if [[ -d "$stage/app/runtime-dependencies" ]]; then
    mv -T -- "$stage/app/runtime-dependencies" "$stage/app/node_modules"
  fi
  printf '%s\n' "$electron_version" > "$stage/app/electron-version"
  mv -T -- "$stage/app" "$app"
fi
test -r "$app/main.cjs"
test "$(<"$app/electron-version")" = "$electron_version"

cat > "$stage/deck-browser" <<'LAUNCHER'
#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
version="$(<"$root/current-version")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
app="$root/app-$version"
runtime_version="$(<"$app/electron-version")"
runtime="$root/electron-$runtime_version"
if [[ -x "$root/electron/electron" && -f "$root/electron/version" ]] &&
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
mv -T -- "$stage/current-version" "$root/current-version"
mv -T -- "$stage/deck-browser" "$root/deck-browser"
printf 'Master Browser %s installed in %s\n' "$version" "$root"
