#!/bin/sh
# PC CONTROL agent for Linux (Ubuntu, Zorin, Mint, Debian, Fedora…): downloads the latest agent and runs its setup,
# which installs the systemd service and shows the pairing QR/code.
#   curl -fsSL https://github.com/EKAITZGS/pc-control/releases/latest/download/install-linux.sh | sudo sh
set -e
[ "$(id -u)" = 0 ] || { echo "Ejecútalo con sudo." >&2; exit 1; }
[ "$(uname -m)" = x86_64 ] || { echo "Solo hay agente para PCs de 64 bits (x86_64)." >&2; exit 1; }
f=$(mktemp /tmp/PCControl.Agent.XXXXXX)
trap 'rm -f "$f"' EXIT
curl -fL --progress-bar -o "$f" https://github.com/EKAITZGS/pc-control/releases/latest/download/PCControl.Agent-linux-x64
chmod 755 "$f"
"$f" setup "$@" < /dev/tty # stdin is this script when piped: read the code from the terminal
