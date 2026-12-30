# Everything GitHub's Linux machine tests, inside a desktop session of its own with a keyring.
# Usage: dbus-run-session -- bash test/linux.sh
set -euo pipefail
export XDG_CURRENT_DESKTOP=GNOME KEYRING=1 REAL_TUNNEL=1
app='/opt/NinjaCtrl Harness/ninjactrl-harness'
screen() { xvfb-run -a -s '-screen 0 1280x900x24' "$@"; }

echo '--- Without a keyring, keys are refused'
KEYRING='' screen node test/no-keyring.mjs "$app"

echo '--- It starts by itself, with its sandbox on'
# Playwright turns the sandbox off, so this start is without it.
HARNESS_DATA=$(mktemp -d) screen bash -c '"$0" & sleep 10; pgrep -af "type=renderer" | grep ninjactrl-harness | grep -v -e --no-sandbox -e grep; kill %1; wait || true' "$app"

echo test | gnome-keyring-daemon --unlock --components=secrets > /dev/null
echo '--- Tests'
npm test
echo '--- The installed app'
mkdir -p shots/phone
SHOTS=shots screen node test/window.mjs "$app"
echo '--- Phones'
SHOTS=shots/phone screen node test/window.mjs
echo '--- Updates'
SHOTS=shots screen node test/update-linux.mjs
