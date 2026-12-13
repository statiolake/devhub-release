#!/bin/sh
# Ends what a test started — the process group $2, and the tmux server on the
# socket $4 (run with the tmux $3), when given — if its owner, the process
# $1, ends before the group does.
#
# A host or an Electron a test starts is its own process group, so a hang-up
# reaches everything under it the way tmux's does. Nothing else ends that
# group: when the run is cut short (a timeout, a crash, a killed worker) the
# teardown that would have killed it never runs, and the group lives on with
# no parent. Hundreds gathered this way. A DevHub's tmux server leaves its
# group at once (a server is a session of its own), and with it every pane:
# an Agent's host lives on in one by design, so the run that made the
# server's scratch root ends it. This runs beside the group, outside the
# owner, so it is still there when the owner is not.
#
# A process group is named to `kill` as a negative pid, and never after `--`:
# dash, Linux's /bin/sh, takes `--` for a pid ("Illegal number"), and a
# watcher that cannot name the group ends at once and kills nothing.
#
# Usage: watch-group.sh OWNER_PID GROUP_PID [TMUX SOCKET]
while kill -0 "$1" 2>/dev/null && kill -0 "-$2" 2>/dev/null; do
  sleep 1
done
kill -KILL "-$2" 2>/dev/null
if [ $# -ge 4 ] && ! kill -0 "$1" 2>/dev/null; then
  "$3" -S "$4" kill-server 2>/dev/null
fi
exit 0
