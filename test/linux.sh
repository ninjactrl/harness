# Everything GitHub's Linux machine tests. Each part gets a desktop session of its own: first one without a usable keyring, then one with.
# Usage: bash test/linux.sh
set -euo pipefail
export XDG_CURRENT_DESKTOP=GNOME KEYRING=1 REAL_TUNNEL=1
app='/opt/NinjaCtrl Harness/ninjactrl-harness'
if [ -z "${1:-}" ]; then
  dbus-run-session -- bash "$0" without
  sleep 2
  exec dbus-run-session -- bash "$0" with
fi
screen() { xvfb-run -a -s '-screen 0 1280x900x24' "$@"; }

if [ "$1" = without ]; then
echo '--- Without a keyring, keys are refused'
KEYRING='' screen node test/no-keyring.mjs "$app"

echo '--- It starts by itself, with its sandbox on'
# Playwright turns the sandbox off, so this start is without it.
HARNESS_DATA=$(mktemp -d) screen bash -c '"$0" & sleep 10; pgrep -af "type=renderer" | grep ninjactrl-harness | grep -v -e --no-sandbox -e grep; kill %1; wait || true' "$app"

exit 0
fi

echo test | gnome-keyring-daemon --unlock --components=secrets > /dev/null
echo '--- Tests'
npm test
echo '--- The installed app'
mkdir -p shots/phone
SHOTS=shots screen node test/window.mjs "$app"
echo '--- Phones'
SHOTS=shots/phone screen node test/window.mjs
echo '--- Updates'
SHOTS=shots screen timeout -k 10 600 node test/update-linux.mjs
