#!/usr/bin/env bash
# Puts what is on main onto your own machines, app and command line together, without a release:
# this Mac, and each Windows PC named by its ssh host.
#
#   MAC_IDENTITY="Your Name (TEAMID)" apps/desktop/scripts/install-main.sh [ssh host ...]
#
# The version is the next patch with the time of the build (0.4.11-dev.202612280012): newer than the
# last release, older than the next one, which the app then updates itself to. The Mac app has to be
# signed with the Developer ID the releases have, or macOS refuses that update. It is not notarized,
# as it never leaves this machine by download. Parawatch restarts on every machine.
#
# A PC needs to be signed in, with npm there, and takes the installer in its own desktop session
# (install-on-windows.ps1). One that does not answer is named at the end; the others are done anyway.
#
# REF=<branch or commit> builds something else than origin/main, to try it.
set -euo pipefail

cd "$(dirname "$0")/../../.."
: "${MAC_IDENTITY:?set MAC_IDENTITY to the Developer ID name, e.g. \"Your Name (TEAMID)\"}"
installed=/Applications/Parawatch.app
app_id=io.github.penspanic.parawatch

TMPDIR=${TMPDIR:-/tmp}
work=$(mktemp -d "${TMPDIR%/}/parawatch-main.XXXXXX")
src=$work/src
cleanup() {
  git worktree remove --force "$src" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

[[ -n ${REF:-} ]] || git fetch -q origin main
git worktree add -q --detach "$src" "${REF:-origin/main}"
version=$(node -p 'const [a, b, c] = require(process.argv[1]).version.split("-")[0].split("."); `${a}.${b}.${+c + 1}`' "$src/package.json")-dev.$(date -u +%Y%m%d%H%M)
echo "building $version from $(git -C "$src" log -1 --format='%h %s')"

# Runs its command and keeps what it prints, to show only when it fails.
quietly() {
  local log=$work/$1.log
  shift
  "$@" >"$log" 2>&1 || {
    tail -40 "$log" >&2
    return 1
  }
}

build_cli() {
  cd "$src" && npm run build && npm pkg set version="$version" && npm pack --pack-destination "$work"
}
package() {
  cd "$src/apps/desktop" && npx electron-builder --config builder.json --publish never -c.extraMetadata.version="$version" -c.compression=store -c.directories.output="$work/$1" "${@:2}"
}

(cd "$src" && quietly install npm ci --prefer-offline --no-audit --no-fund)
(cd "$src" && quietly app npm run build -w @parawatch/desktop && quietly icon npm run icon -w @parawatch/desktop)
# zip, not a bare folder: only then does the app get the file that says where its updates come from.
# No timestamp from Apple: it is for apps that travel, and asking for one per file can take minutes.
quietly mac package mac --mac zip "--$(uname -m | sed 's/x86_64/x64/')" -c.mac.identity="$MAC_IDENTITY" -c.mac.timestamp=none &
jobs=($!)
if (($#)); then
  # the install folder is named after the package, as in the release workflow
  quietly win package win --win nsis --x64 -c.extraMetadata.name=parawatch &
  jobs+=($!)
fi
quietly cli build_cli &
jobs+=($!)
for j in "${jobs[@]}"; do wait "$j"; done
tgz=$work/parawatch-$version.tgz
built=$(echo "$work"/mac/mac*/Parawatch.app)
(cd "$src/apps/desktop" && node scripts/check-package.cjs "$built")
codesign --verify --strict "$built"

# The app's own process, not its helpers.
running() { ps -Axo pid=,command= | awk -v exe="$installed/Contents/MacOS/Parawatch" '$2 == exe && !n++ { print $1 }'; }
installing() { pgrep -f "$app_id\.ShipIt" >/dev/null; }

on_this_mac() {
  local pid cli=0
  pid=$(running)
  if [[ -n $pid ]]; then
    kill -TERM "$pid"
    for _ in $(seq 60); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    if kill -0 "$pid" 2>/dev/null; then echo "Parawatch did not quit; the app on this Mac is as it was" >&2; return 1; fi
    # an update it had downloaded is put in place as it quits; swapping the app meanwhile breaks both
    sleep 2
    for _ in $(seq 120); do installing || break; sleep 1; done
    if installing; then echo "an earlier update is still being installed; the app on this Mac is as it was" >&2; return 1; fi
  fi
  if [[ -d $installed ]]; then mv "$installed" "$work/old.app"; fi
  if ! ditto "$built" "$installed"; then
    rm -rf "$installed"
    mv "$work/old.app" "$installed"
    open -g "$installed"
    return 1
  fi
  # before the app starts, which would look for this version on npm if the command line were older
  npm install -g --no-fund --no-audit "$tgz" >"$work/mac-cli.log" 2>&1 || cli=1
  open -g "$installed"
  for _ in $(seq 40); do [[ -n $(running) ]] && break; sleep 0.5; done
  [[ -n $(running) ]] || { echo "Parawatch did not start on this Mac" >&2; return 1; }
  echo "this Mac: app $(defaults read "$installed/Contents/Info" CFBundleShortVersionString), command line $(parawatch --version)"
  if ((cli)); then tail -20 "$work/mac-cli.log" >&2; return 1; fi
}

on_pc() {
  local host=$1 dir=parawatch-install
  ssh -o ConnectTimeout=10 "$host" "powershell -NoProfile -Command \"New-Item -ItemType Directory -Force $dir | Out-Null\"" </dev/null || { echo "$host does not answer; it keeps the version it has" >&2; return 1; }
  scp -q "$work/win/Parawatch-Setup-$version.exe" "$tgz" "$src/apps/desktop/scripts/install-on-windows.ps1" "$host:$dir/"
  ssh "$host" "powershell -NoProfile -ExecutionPolicy Bypass -File $dir/install-on-windows.ps1 -Version $version" </dev/null | tr -d '\r' | sed "s/^/$host: /"
}

failed=0
jobs=()
on_this_mac &
jobs+=($!)
for host in "$@"; do
  on_pc "$host" &
  jobs+=($!)
done
for j in "${jobs[@]}"; do wait "$j" || failed=1; done
exit $failed
