#!/bin/bash
# Super Kanban — remove the plugin from a DSH profile (default: desktop).
#
#   ./uninstall.sh          # interactive
#   ./uninstall.sh -y       # non-interactive
#   DSH_HOME=/tmp/x ./uninstall.sh -y
#
# Removal is a targeted edit: only the `dsh-super-kanban` dependency and bundle
# entry are removed from the profile manifest — every other dependency, bundle
# and profile setting is preserved — and the package link is deleted.
#
# super-kanban-profile-backup.json (written by install.sh on the FIRST install
# only) is a pre-install snapshot. It is intentionally NOT restored: a full-file
# restore would silently drop any plugin/config changes made to the profile after
# the install. The file is kept for manual recovery.
#
# The board data under $DSH_HOME/storages/super-kanban/ is kept; delete it
# yourself if you want a clean slate.
set -euo pipefail

PLUGIN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
PROFILE="${DSH_PROFILE:-desktop}"
PROFILE_DIR="$DSH_HOME/profiles/$PROFILE"
BACKUP="$PROFILE_DIR/super-kanban-profile-backup.json"
MODULE="$PROFILE_DIR/node_modules/dsh-super-kanban"
YES=0
usage() { echo "Usage: ./uninstall.sh [-y | --yes | --help]. To check without changing the profile: ./install.sh --check"; }
if [ "$#" -gt 1 ]; then usage >&2; exit 2; fi
case "${1:-}" in
  "") ;;
  -y|--yes) YES=1 ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: Python 3 is required to manage a source profile. No profile changes made." >&2
  exit 1
fi

echo "Super Kanban uninstaller — profile: $PROFILE_DIR"
if [ -e "$MODULE" ] && [ ! -L "$MODULE" ]; then
  echo "ERROR: this is a package directory; uninstall it from the DSH plugin page." >&2
  exit 1
fi
if [ "$YES" -ne 1 ]; then
  printf "Remove the plugin from this profile? [y/N] "
  read -r answer
  case "$answer" in y|Y|yes|YES) ;; *) echo "aborted"; exit 0 ;; esac
fi

python3 "$PLUGIN_DIR/scripts/manage-source-profile.py" uninstall "$PROFILE_DIR" "$PLUGIN_DIR"

if [ -f "$BACKUP" ]; then
  echo "  backup  : kept at $BACKUP (pre-install snapshot, NOT auto-restored)"
fi
echo
echo "Removed. Reload the DSH window (Cmd+R) or restart the app."
echo "Board data (kept): $DSH_HOME/storages/super-kanban/"
