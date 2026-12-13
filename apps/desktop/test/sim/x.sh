#!/bin/sh
# Real X input and screenshots on the isolated app's display (scripts/with-xvfb.sh).
#   x.sh <root> key ctrl+shift+p      any xdotool command, on the app's display
#   x.sh <root> --shot name           whole X screen to <root>/name.png
# The display is read from the app's own environment, so this never touches
# the person's display.
set -e
root=$1; shift
pid=$(sed -n 's/.*"pid":\([0-9]*\).*/\1/p' "$root/state.json")
eval "$(tr '\0' '\n' < "/proc/$pid/environ" | grep -E '^(DISPLAY|XAUTHORITY)=' | sed 's/^/export /')"
if [ "$1" = "--shot" ]; then
  import -window root "$root/$2.png" && echo "$root/$2.png"
else
  exec xdotool "$@"
fi
