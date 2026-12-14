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
#
# Bash reaps what it starts as soon as it ends, and a pid it held may be
# another process's by the time a signal is due. So Xvfb and the command
# each write their own pid before they begin, and are signalled only while
# that is still the process (`ownedProcess.testKit.ts`); whether one is still
# running is bash's own record of its jobs, not a probe of the pid.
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

kit="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/apps/desktop/src/main/ownedProcess.testKit.ts"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/with-xvfb-XXXXXX")"
xvfb=""
child=""

# Whether the job of pid $1 is still running, by bash's record of it.
running() {
	jobs -rp | grep -qx "$1"
}

# Signal $1 to the job of pid $2, which wrote its pid to $3 as it began: once
# it has, and while it is still that process; whether it was sent. One not
# sent is said, and never waited for.
signal() {
	while [ ! -s "$3" ] && running "$2"; do sleep 0.01; done
	[ -s "$3" ] || return 1
	node "$kit" signal "$1" "$(node "$kit" identify-from "$3")" && return 0
	running "$2" &&
		echo "with-xvfb.sh: SIG$1 not passed on to pid $2: it is not the process that wrote $3" >&2
	return 1
}

finish() {
	if [ -n "$xvfb" ]; then
		# Waited for once told to end; else its PR_SET_PDEATHSIG ends it as
		# this script exits.
		signal TERM "$xvfb" "$scratch/xvfb.pid" && wait "$xvfb" 2>/dev/null
	fi
	rm -rf "$scratch"
}
trap finish EXIT

# shellcheck disable=SC2016 # expanded by that sh
sh -c 'echo "$$" >"$0"; exec "$@"' "$scratch/xvfb.pid" \
	setpriv --pdeathsig KILL -- Xvfb -displayfd 3 -screen 0 "$screen" -nolisten tcp \
	3>"$scratch/display" </dev/null >"$scratch/xvfb.log" 2>&1 &
xvfb=$!

# -displayfd writes the display's number once the server takes connections.
display=""
for _ in $(seq 1 600); do
	read -r display <"$scratch/display" 2>/dev/null
	[ -n "$display" ] && break
	running "$xvfb" || break
	sleep 0.05
done
if [ -z "$display" ]; then
	echo "with-xvfb.sh: Xvfb did not start:" >&2
	cat "$scratch/xvfb.log" >&2
	exit 1
fi

# shellcheck disable=SC2016 # expanded by that sh
DISPLAY=":$display" sh -c 'echo "$$" >"$0"; exec "$@"' "$scratch/child.pid" "$@" &
child=$!
forwarded=""
forward() {
	trap - TERM INT HUP
	forwarded=yes
	signal "$1" "$child" "$scratch/child.pid"
}
trap 'forward TERM' TERM
trap 'forward INT' INT
trap 'forward HUP' HUP
# `wait` returns early when a trapped signal arrives; wait again for the
# command itself (bash keeps its status once it has ended).
while :; do
	forwarded=""
	wait "$child"
	status=$?
	[ -n "$forwarded" ] || break
done
exit "$status"
