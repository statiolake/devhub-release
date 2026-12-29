# Sourced: every descriptor the script was given beyond stdin, stdout and
# stderr is closed, so that none goes on to what it starts. Run under
# `flock LOCK <script>`, every child would otherwise hold the lock's
# descriptor, and one that outlives the run (a leaked Xvfb or server) would
# hold the lock for good; flock itself keeps the lock until the script exits.
# 255 is bash's own, close-on-exec, for reading the script.
# shellcheck shell=bash
for fd in /dev/fd/*; do
	fd="${fd##*/}"
	case "$fd" in 0 | 1 | 2 | 255) continue ;; esac
	eval "exec $fd>&-" 2>/dev/null
done
unset fd
