#!/usr/bin/env bash
# Run a command on an Xvfb display of its own (Linux), and take the display
# down however the run ends: the command's exit, its failure, a signal to
# this script, or this script killed outright.
#
#   scripts/with-xvfb.sh [--screen WxHxD] [--] command [args...]
#
# What `xvfb-run -a -s "-screen 0 …"` was used for, without what it leaked.
# xvfb-run (a `/bin/sh` script) kills its Xvfb from an EXIT trap, which a
# SIGTERM or SIGKILL to it never runs, and hands the Xvfb every descriptor
# it was given. An Xvfb left behind by a killed run then held the caller's
# `flock` descriptor for good, and every run waiting on that lock waited
# forever. Here:
# - no descriptor but stdin, stdout and stderr reaches Xvfb or the command
#   (a lock held by whoever started this stays theirs);
# - Xvfb is started with PR_SET_PDEATHSIG (`setpriv --pdeathsig KILL`), so
#   the kernel kills it when this script goes, even by SIGKILL;
# - SIGTERM, SIGINT and SIGHUP are passed on to the command, and Xvfb is
#   killed and waited for before this script exits, with the command's
#   status.
# Xvfb picks a free display itself (`-displayfd`, under its own lock files),
# so runs side by side do not race for one.
set -uo pipefail

screen="1280x1024x24"
while [ $# -gt 0 ]; do
	case "$1" in
		--screen) screen="$2"; shift 2 ;;
		--) shift; break ;;
		*) break ;;
	esac
done
[ $# -gt 0 ] || { echo "usage: with-xvfb.sh [--screen WxHxD] [--] command [args...]" >&2; exit 2; }

# Every descriptor this script inherited beyond 0-2 is closed before anything
# is started (255 is bash's own, close-on-exec, for reading this script).
for fd in /dev/fd/*; do
	fd="${fd##*/}"
	case "$fd" in 0 | 1 | 2 | 255) continue ;; esac
	eval "exec $fd>&-" 2>/dev/null
done

scratch="$(mktemp -d "${TMPDIR:-/tmp}/with-xvfb-XXXXXX")"
xvfb=""
child=""
finish() {
	if [ -n "$xvfb" ]; then
		kill -TERM "$xvfb" 2>/dev/null
		wait "$xvfb" 2>/dev/null
	fi
	rm -rf "$scratch"
}
trap finish EXIT

setpriv --pdeathsig KILL -- Xvfb -displayfd 3 -screen 0 "$screen" -nolisten tcp \
	3>"$scratch/display" </dev/null >"$scratch/xvfb.log" 2>&1 &
xvfb=$!

# -displayfd writes the display's number once the server takes connections.
display=""
for _ in $(seq 1 600); do
	read -r display <"$scratch/display" 2>/dev/null
	[ -n "$display" ] && break
	kill -0 "$xvfb" 2>/dev/null || break
	sleep 0.05
done
if [ -z "$display" ]; then
	echo "with-xvfb.sh: Xvfb did not start:" >&2
	cat "$scratch/xvfb.log" >&2
	exit 1
fi

DISPLAY=":$display" "$@" &
child=$!
forward() {
	trap - TERM INT HUP
	kill "-$1" "$child" 2>/dev/null
}
trap 'forward TERM' TERM
trap 'forward INT' INT
trap 'forward HUP' HUP
# `wait` returns early when a trapped signal arrives; wait again for the
# command itself.
while :; do
	wait "$child"
	status=$?
	kill -0 "$child" 2>/dev/null || break
done
exit "$status"
