#!/bin/bash
# Super Kanban — install into a DSH profile (default: the desktop profile).
#
#   ./install.sh            # interactive (shows target, asks confirmation)
#   ./install.sh -y         # non-interactive
#   ./install.sh --check    # read only; never installs, repairs, builds or reloads
#   DSH_HOME=/tmp/x ./install.sh -y        # install into an isolated DSH home
#
# The plugin stays in this repository and is linked into the profile, so future
# edits are picked up on the next profile recomposition (or app restart).
#
# super-kanban-profile-backup.json is written once, only on the first install:
# it is a pre-install snapshot for manual recovery. The uninstaller does NOT
# auto-restore it (a full-file restore would overwrite profile/plugin changes
# made after the install); it removes only this plugin's manifest entries.
set -euo pipefail

PLUGIN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
PROFILE="${DSH_PROFILE:-desktop}"
PROFILE_DIR="$DSH_HOME/profiles/$PROFILE"
PKG="$PROFILE_DIR/package.json"
MODULE="$PROFILE_DIR/node_modules/dsh-super-kanban"
YES=0
ACTION=install
usage() { echo "Usage: ./install.sh [-y | --yes | --check | --help]"; }
# Refuse ambiguous read/write intent rather than silently ignoring extra flags.
if [ "$#" -gt 1 ]; then usage >&2; exit 2; fi
case "${1:-}" in
  "") ;;
  -y|--yes) YES=1 ;;
  --check) ACTION=check ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: Python 3 is required to manage a source profile. No profile changes made." >&2
  exit 1
fi

echo "Super Kanban source profile ($ACTION)"
echo "  plugin : $PLUGIN_DIR"
echo "  profile: $PROFILE_DIR"
if [ -f "$PLUGIN_DIR/.github/unreleased-dsh.json" ]; then
  echo "  source : unreleased DSH compatibility. The published package with the same version has a different host range."
fi
echo

if [ ! -f "$PLUGIN_DIR/package.json" ] || [ ! -f "$PLUGIN_DIR/client.js" ] || [ ! -f "$PLUGIN_DIR/index.mjs" ]; then
  echo "ERROR: plugin package incomplete at $PLUGIN_DIR" >&2
  exit 1
fi
if [ "$ACTION" = check ]; then
  python3 "$PLUGIN_DIR/scripts/manage-source-profile.py" check "$PROFILE_DIR" "$PLUGIN_DIR"
elif [ ! -f "$PKG" ]; then
  echo "ERROR: profile not found: $PKG (is DSH installed and has it been opened once?)" >&2
  exit 1
fi
if [ -e "$MODULE" ] && [ ! -L "$MODULE" ]; then
  echo "ERROR: a package directory already exists; uninstall it from DSH before linking the source checkout." >&2
  exit 1
fi

if [ "$ACTION" = install ] && [ "$YES" -ne 1 ]; then
  printf "Install the plugin into this profile? [y/N] "
  read -r answer
  case "$answer" in y|Y|yes|YES) ;; *) echo "aborted"; exit 0 ;; esac
fi

# Linking the directory does not compile client/. Verify without writing a file
# DSH may be watching. Keep a tagged checkout installable on a desktop with
# no suitable node on PATH; do not claim its UI is verified in that case.
if command -v node >/dev/null 2>&1 && node -e 'const [n,m] = process.versions.node.split(".").map(Number); process.exit(n > 22 || (n === 22 && m >= 19) ? 0 : 1)' >/dev/null 2>&1; then
  if ! node "$PLUGIN_DIR/scripts/build-client.mjs" --check; then
    echo "ERROR: cannot verify client.js against the checkout. Stop DSH, run npm run build:client in this checkout, then retry. No profile changes made." >&2
    exit 1
  fi
else
  echo "Note: browser build not verified (Node.js >=22.19 is not on PATH). Use a trusted release checkout, or run npm run check:client on the edited checkout first." >&2
  if [ "$ACTION" = check ]; then exit 2; fi
fi

if [ "$ACTION" = check ]; then
  echo "Verified on disk: source link, enabled bundle and browser build match this checkout. This does not verify the running DSH instance or check for remote updates."
  exit 0
fi
python3 "$PLUGIN_DIR/scripts/manage-source-profile.py" install "$PROFILE_DIR" "$PLUGIN_DIR"

echo
echo "Data lives in $DSH_HOME/storages/super-kanban/."
