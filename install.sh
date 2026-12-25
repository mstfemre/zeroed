#!/bin/bash
# Links the launcher into ~/.local/bin and adds a menu entry. Run it again after moving the folder.
set -euo pipefail
dir="$(dirname "$(readlink -f "$0")")"
apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$HOME/.local/bin" "$apps"
ln -sf "$dir/bin/sensbul" "$HOME/.local/bin/sensbul"
cat > "$apps/sensbul.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=SensBul
Comment=Find your best CS2 mouse sensitivity
Exec="$dir/bin/sensbul"
Icon=$dir/icon.svg
Categories=Game;
EOF
echo "Installed. Start SensBul from the app menu or run: sensbul"
