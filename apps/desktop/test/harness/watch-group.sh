#!/bin/sh
# Kills the process group $2 if its owner, the process $1, ends before it does.
#
# A host or an Electron a test starts is its own process group, so a hang-up
# reaches everything under it the way tmux's does. Nothing else ends that
# group: when the run is cut short (a timeout, a crash, a killed worker) the
# teardown that would have killed it never runs, and the group lives on with
# no parent. Hundreds gathered this way. This runs beside the group, outside
# the owner, so it is still there when the owner is not.
#
# Usage: watch-group.sh OWNER_PID GROUP_PID
while kill -0 "$1" 2>/dev/null && kill -0 -- "-$2" 2>/dev/null; do
  sleep 1
done
kill -KILL -- "-$2" 2>/dev/null
exit 0
