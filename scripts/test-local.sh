#!/usr/bin/env bash
# CI, locally: every check `.github/workflows/ci.yml` runs, on this machine,
# Linux included — so a change is iterated on here and CI is only the final
# check after pushing. `pnpm test:local` runs it.
#
#   scripts/test-local.sh                    every stage (provision first: a second
#                                            or two when nothing it does has changed)
#   scripts/test-local.sh --changed [base]   the quick loop: provision, then fmt and
#                                            lint on the files changed since base
#                                            (default: where HEAD left origin/main,
#                                            working tree and untracked files included),
#                                            typecheck, and the vitest files that reach
#                                            those files (scripts/related-tests.mjs);
#                                            scripts and cli when they changed. No
#                                            Electron suites, no app: those are in
#                                            a run of every stage.
#   scripts/test-local.sh vitest pty         just those stages (provisioning is skipped
#                                            unless named; with --changed, on the change)
#   scripts/test-local.sh --no-provision     every stage, assuming a provisioned tree
#   scripts/test-local.sh provision          provision only
#   --stop                                   stop at the first failing stage
#
# Stages, and the CI job each one stands for:
#   provision   system packages (Linux: Xvfb, Electron's libraries), the
#               unprivileged test user (under root), `pnpm install`, npm's
#               Electron (scripts/electron-path.sh) and the desktop build,
#               which builds the tmux, bash and OpenSSH DevHub bundles
#               into out/tmux, out/bash and out/openssh (scripts/build_tools.py:
#               cached by the key of what is run; the other architecture's
#               in Docker) and needs Go, for the devhub command in cli/.
#               Idempotent: a second run is seconds. Not the app bundle:
#               packaging (scripts/build-app.sh) is macOS-only.
#   fmt         pnpm run fmt                                       checks
#   lint        pnpm run lint                                      checks
#   typecheck   pnpm run typecheck (the desktop's main included)   checks
#   vitest      @devhub/desktop vitest                             test-desktop
#   pty         the Electron suites (test:pty: every folder of     test-desktop
#               apps/desktop/test that apps/desktop/test/electron-suites.sh
#               finds) but the latency guard (its own stage, below), side by
#               side. A real tmux is the bundled one (out/tmux,
#               `build:binaries`), never the machine's own.
#   scripts     pnpm run test:scripts                              checks
#   cli         pnpm run test:cli (cli/, Go)                       checks
#   app         the app smoke test (scripts/smoke_packaged_app.py). On macOS
#               against dist/DevHub.app when one is built; on Linux against
#               the packaged layout (package-nightly.py --layout-only) on an
#               Xvfb display, which also loads its node-pty and its wasm.  test-app
#               Then, but against a bundle, a Workspace terminal's scroll
#               frame by frame on the source build, and where the keys go
#               after `devhub FILE` from a focused terminal, typed as X input
#               (Linux only: xdotool), and the window's document crashed with
#               nothing lost, and the keys in an extension page's web frame
#               (test/app/).
#   latency     the last of test:pty, the latency guard (test/latency: a  test-desktop
#               key's way to the screen in a terminal and in Monaco while
#               three conversations stream), after the suites and on its
#               own, as CI runs it (test:pty after vitest, one suite at a
#               time): its bounds are a quiet machine's 4 CPUs, and its pace
#               fell with the load of the suites beside it (115-131 events/s
#               alone, 60-98 beside vitest, pty and app, where every failure
#               was; docs/decisions/window.md, "The latency guard").
#               Then, on Linux (xdotool), a pane key's way to the screen
#               in the whole app (test/app/pane-latency.mjs: a split, a
#               tab, the keyboard moved, a zoom, a close;
#               docs/pane-motion.md, "The card first").
#   quit        quitting the source build while it is busy or still
#               starting: six seeds of test/app/quit-fuzz.mjs (every scenario
#               and every way of quitting), one app at a time on an Xvfb display. Not in
#               CI. Run after the suites, not beside them: its apps take the
#               cores that vitest's clock-timed tests need.
#
# How a run is made short (the heavy suites are run one at a time on this
# machine, under a lock the agents share, so a run uses every core it has):
# - The stages that only read the sources (fmt, lint, typecheck, scripts,
#   cli) run side by side, and then the suites (vitest, pty, app) do, after
#   the build and the binaries they share are made once; quit runs after
#   them, on its own. DEVHUB_TEST_SERIAL=1
#   runs one stage at a time instead.
# - vitest runs as several processes (DEVHUB_TEST_WORKERS, by default one
#   per CPU as far as free memory allows; about 0.9 GB each), each a share of
#   the files balanced by how long each took last time
#   (~/.cache/devhub/vitest-timings.json), each running its share in the
#   projects' shared workers (apps/desktop/vite.config.ts, testFiles()); the
#   files that mostly wait on a real tmux or ssh run in processes of their own
#   (DEVHUB_TEST_WAITING_WORKERS, 2).
# - The Electron suites run side by side, each on an Xvfb display of its own
#   (scripts/with-xvfb.sh: the display goes with the run however it ends).
# - A step whose inputs have not changed since it last succeeded is skipped:
#   the system packages, `pnpm install`, the desktop build (which the app
#   stage reuses; DEVHUB_REBUILD=1 builds anyway) and the devhub command.
# - fmt and lint keep a cache (node_modules/.cache) and look again only at
#   what changed; prettier runs in shares side by side, eslint on its threads.
#   Go keeps its build cache (/var/cache/devhub-test for the test user).
#
# The summary ends with what vitest did not check on this machine: each reason
# a test gave for not running (what is missing, and what brings it), and how
# many tests it kept from it.
#
# Under root, the test stages run as the unprivileged user `devhub-test`
# (created by `provision`): tests that make a directory unwritable and expect a
# write to fail cannot fail for root, so CI's macOS runner (not root) and this
# machine would disagree. Only the scratch directories those tests write are
# handed to that user. DEVHUB_TEST_USER=root keeps everything as root.
#
# Of the environment it is started in, a run keeps what
# apps/desktop/test/harness/passed.mjs names and nothing else; a variable that a
# stage is to read is added there.
#
# Free disk is reported at the end with what the install keeps.
set -uo pipefail

# No descriptor but stdin, stdout and stderr goes on to what this run starts.
# Run under `flock LOCK scripts/test-local.sh`, every child would otherwise
# hold the lock's descriptor, and one that outlives the run (a leaked Xvfb or
# server) would hold the lock for good; flock itself keeps the lock until
# this script exits. 255 is bash's own, close-on-exec.
for fd in /dev/fd/*; do
	fd="${fd##*/}"
	case "$fd" in 0 | 1 | 2 | 255) continue ;; esac
	eval "exec $fd>&-" 2>/dev/null
done

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

# This run starts again as itself with what a test may have of the environment
# (an allowlist, `apps/desktop/test/harness/passed.mjs`) and nothing else: not
# the credentials nor the session of whoever started it. A test that prints or
# keeps its environment would print or keep them, and a CLI that finds its own
# session's variables is not the one CI's tests meet. An `exec` keeps the
# process id, which is how the second start knows itself.
if [ "${DEVHUB_TEST_CLEANED:-}" != "$$" ]; then
	without=()
	while IFS= read -r -d '' name; do
		if [ "$name" = . ]; then named=1; else without+=(-u "$name"); fi
	done < <(node apps/desktop/test/harness/passed.mjs refused)
	[ "${named:-}" = 1 ] || { echo "test-local: which variables a test may have was not told (node apps/desktop/test/harness/passed.mjs refused, above), so nothing was run" >&2; exit 1; }
	exec env ${without[@]+"${without[@]}"} DEVHUB_TEST_CLEANED="$$" "$BASH" "$REPO_ROOT/scripts/test-local.sh" "$@"
fi
unset DEVHUB_TEST_CLEANED
OS="$(uname -s)"
ALL_STAGES=(provision fmt lint typecheck vitest pty scripts cli app latency quit)
DEFAULT_STAGES=("${ALL_STAGES[@]}")

STOP=0
NO_PROVISION=0
CHANGED=0
CHANGED_BASE=""
STAGES=()
is_stage() { case " ${ALL_STAGES[*]} " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
args=("$@")
for ((at = 0; at < ${#args[@]}; at++)); do
	arg="${args[$at]}"
	case "$arg" in
		--stop) STOP=1 ;;
		--no-provision) NO_PROVISION=1 ;;
		--changed) CHANGED=1
			next="${args[$((at + 1))]:-}"
			if [ -n "$next" ] && [ "${next#-}" = "$next" ] && ! is_stage "$next"; then
				CHANGED_BASE="$next"
				at=$((at + 1))
			fi
			;;
		--changed=*) CHANGED=1; CHANGED_BASE="${arg#--changed=}" ;;
		-h | --help) sed -n '2,/^set -uo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
		-*) echo "unknown option $arg" >&2; exit 2 ;;
		*)
			is_stage "$arg" || { echo "unknown stage $arg (stages: ${ALL_STAGES[*]})" >&2; exit 2; }
			STAGES+=("$arg")
			;;
	esac
done

# --changed: what differs from the base (by default where this branch left
# origin/main), in the working tree, plus untracked files git does not ignore.
CHANGED_FILES=()
if [ "$CHANGED" = 1 ]; then
	if [ -z "$CHANGED_BASE" ]; then
		CHANGED_BASE="$(git merge-base HEAD origin/main 2>/dev/null || git rev-parse HEAD)"
	fi
	git rev-parse --verify --quiet "$CHANGED_BASE^{commit}" >/dev/null || { echo "--changed: no commit $CHANGED_BASE" >&2; exit 2; }
	while IFS= read -r file; do
		[ -n "$file" ] && CHANGED_FILES+=("$file")
	done < <({ git diff --name-only --diff-filter=d "$CHANGED_BASE" --; git ls-files -o --exclude-standard; } | sort -u)
fi
changed_under() {
	local prefix file
	for file in ${CHANGED_FILES[@]+"${CHANGED_FILES[@]}"}; do
		for prefix in "$@"; do
			case "$file" in "$prefix"*) return 0 ;; esac
		done
	done
	return 1
}

if [ ${#STAGES[@]} -eq 0 ]; then
	if [ "$CHANGED" = 1 ]; then
		# The quick loop: what a change can break, on what it touched. The
		# Electron suites and the app are left to the full run.
		STAGES=(provision fmt lint typecheck vitest)
		changed_under scripts/ && STAGES+=(scripts)
		changed_under cli/ && STAGES+=(cli)
	else
		STAGES=("${DEFAULT_STAGES[@]}")
	fi
	[ "$NO_PROVISION" = 1 ] && STAGES=("${STAGES[@]:1}")
fi

LOG_DIR="$REPO_ROOT/.spike/test-local"
mkdir -p "$LOG_DIR"
# Every signal the test harnesses send, or withhold from a pid that is
# another process's by then (`ownedProcess.testKit.ts`), with when and who:
# what a test reads when something it started ended and it did not.
export DEVHUB_KILL_LOG="$LOG_DIR/kills.log"
: >"$DEVHUB_KILL_LOG"
chmod 666 "$DEVHUB_KILL_LOG"
export CI="${CI:-true}"

# --- who runs the tests -----------------------------------------------------
TEST_USER="${DEVHUB_TEST_USER:-devhub-test}"
if [ "$(id -u)" != 0 ] || [ "$TEST_USER" = root ]; then
	TEST_USER=""
fi
TEST_HOME=""

# The directories the test stages write inside the checkout. Everything else
# they write is under their own HOME or the system temp directory.
TEST_WRITABLE=(
	.spike
	node_modules/.vitest-cache
	apps/desktop/.test-scratch
	apps/desktop/node_modules/.cache/frame-parts
	apps/desktop/node_modules/.vite
	apps/desktop/node_modules/.vite-temp
	apps/desktop/out/test-terminal
	apps/desktop/out/test-browser
	# The browser suite's script page: its compiled modules take `out` for the
	# app's folder (`main/shell/appRoot.ts`).
	apps/desktop/out/out
	apps/desktop/out/test-editor
	apps/desktop/out/test-settings
	apps/desktop/out/test-title-bar
	apps/desktop/out/test-shell-focus
	apps/desktop/out/test-extension-host
	apps/desktop/out/test-latency
)

prepare_test_user() {
	[ -n "$TEST_USER" ] || return 0
	id "$TEST_USER" >/dev/null 2>&1 || {
		echo "no user $TEST_USER: run 'scripts/test-local.sh provision' (or DEVHUB_TEST_USER=root)" >&2
		return 1
	}
	# Electron's binary is downloaded on first use into node_modules, which
	# the test user cannot write: fetch it now, as root, when it is missing
	# (a run with --no-provision in a fresh checkout).
	apps/desktop/scripts/electron-path.sh >/dev/null || return 1
	local dir
	for dir in "${TEST_WRITABLE[@]}"; do
		mkdir -p "$dir"
		chown -R "$TEST_USER:" "$dir"
	done
	if [ -z "$TEST_HOME" ]; then
		TEST_HOME="$(mktemp -d /tmp/devhub-test-home-XXXXXX)"
		chown "$TEST_USER:" "$TEST_HOME"
		# The checkout is root's; git refuses another user's repository unless told.
		printf '[safe]\n\tdirectory = *\n' >"$TEST_HOME/.gitconfig"
		chown "$TEST_USER:" "$TEST_HOME/.gitconfig"
		trap 'rm -rf "$TEST_HOME"' EXIT
		# A CA bundle the environment names (an HTTPS proxy's, say) may be
		# readable by root alone; the test user gets its own copy.
		local var
		for var in NODE_EXTRA_CA_CERTS SSL_CERT_FILE REQUESTS_CA_BUNDLE CURL_CA_BUNDLE; do
			if [ -n "${!var:-}" ] && [ -f "${!var}" ]; then
				cp "${!var}" "$TEST_HOME/$var.crt"
				chmod 644 "$TEST_HOME/$var.crt"
				export "$var=$TEST_HOME/$var.crt"
			fi
		done
	fi
}

# What every test stage runs with: a UTF-8 locale (tmux renders what it
# cannot encode as `_`; CI's runners have one, a container's POSIX default is
# not one).
if [ "$OS" = Linux ]; then
	case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
		*UTF-8* | *utf8* | *UTF8* | *utf-8*) ;;
		*) export LANG=C.UTF-8 LC_ALL=C.UTF-8 ;;
	esac
fi

# Electron refuses to start as Node with a Node-only flag in NODE_OPTIONS
# (`--use-openssl-ca`, which some proxied environments set); the CA bundle
# itself still reaches Node through NODE_EXTRA_CA_CERTS.
if [ -n "${NODE_OPTIONS:-}" ]; then
	NODE_OPTIONS="$(printf '%s' "$NODE_OPTIONS" | sed 's/--use-openssl-ca//g; s/^ *//; s/ *$//')"
	[ -n "$NODE_OPTIONS" ] && export NODE_OPTIONS || unset NODE_OPTIONS
fi

# Run a command as a subreaper on Linux: orphaned grandchildren are reparented
# to it and reaped at once, as launchd and a real init do. A container's PID 1
# need not reap at all, and the tests that kill a process tree and then ask
# whether a descendant is gone (`kill(pid, 0)`) would see its zombie.
#
# Being every orphan's parent, it also sees what the command left running:
# once the command has ended (by itself, or by a signal passed on to it),
# anything still below it after a few seconds (a watcher's last poll is a
# second) is a leak: named, killed, and the command's run failed. A test
# that starts a process ends it, pass, fail or cut short; an Agent's host or
# a tmux server a run leaves behind gathers by the hundred otherwise.
#
# What it kills it names first by pid and start time, and kills only while
# that is still the process (`ownedProcess.testKit.ts`, its first argument):
# a pid it listed may be another process's by then. Its own child it signals
# only until it has reaped it: until then the pid is held for it.
REAPER='
import ctypes, os, signal, subprocess, sys, time
ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0)  # PR_SET_CHILD_SUBREAPER
kit, command = sys.argv[1], sys.argv[2:]
child = os.fork()
if child == 0:
    os.execvp(command[0], command)
waited = False
def forward(n, _frame):
    if not waited:
        os.kill(child, n)
for sig in (signal.SIGINT, signal.SIGTERM):
    signal.signal(sig, forward)
status = 1
while True:
    try:
        pid, raw = os.wait()
    except ChildProcessError:
        break
    if pid == child:
        waited = True
        status = os.waitstatus_to_exitcode(raw)
        status = 128 - status if status < 0 else status
        break

def below():
    """Every live process under this one, parents first."""
    children = {}
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            stat = open(f"/proc/{entry}/stat").read()
        except OSError:
            continue
        fields = stat[stat.rindex(")") + 2:].split()
        if fields[0] != "Z":
            children.setdefault(int(fields[1]), []).append(int(entry))
    found, todo = [], [os.getpid()]
    while todo:
        for pid in children.get(todo.pop(), []):
            found.append(pid)
            todo.append(pid)
    return found

def reap():
    try:
        while os.waitpid(-1, os.WNOHANG)[0] != 0:
            pass
    except ChildProcessError:
        pass

deadline = time.monotonic() + 5
while below() and time.monotonic() < deadline:
    reap()
    time.sleep(0.1)
left = below()
if left:
    def describe(pid):
        try:
            words = open(f"/proc/{pid}/cmdline", "rb").read().split(b"\0")
            line = " ".join(w.decode(errors="replace") for w in words if w)
            user = os.stat(f"/proc/{pid}").st_uid
        except OSError:
            return f"{pid} (gone)"
        return f"{pid} (uid {user}) {line[:200]}"
    named = subprocess.run(["node", kit, "identify", *map(str, left)], capture_output=True, text=True).stdout.split()
    print(f"test-local: {command!r} ended and left {len(left)} process(es) running; killed:", file=sys.stderr)
    for pid in left:
        print(f"  {describe(pid)}", file=sys.stderr)
    subprocess.run(["node", kit, "signal", "KILL", *named])
    while below():
        reap()
        time.sleep(0.05)
    status = status or 1
sys.exit(status)
'
reaped() {
	if [ "$OS" = Linux ]; then
		python3 -c "$REAPER" "$REPO_ROOT/apps/desktop/src/main/ownedProcess.testKit.ts" "$@"
	else
		"$@"
	fi
}

# Run a command as the test user (or as is, when there is none), reaped. Its
# SHELL is bash, as on CI's runners: root's zsh, started in a fresh HOME with
# no startup files, opens its new-user setup in the tmux panes the tests type into.
as_test_user() {
	if [ -z "$TEST_USER" ]; then
		reaped "$@"
		return
	fi
	reaped setpriv --reuid="$TEST_USER" --regid="$TEST_USER" --init-groups \
		env HOME="$TEST_HOME" USER="$TEST_USER" LOGNAME="$TEST_USER" SHELL=/bin/bash \
		XDG_CONFIG_HOME="$TEST_HOME/.config" XDG_CACHE_HOME="$TEST_HOME/.cache" "$@"
}

# --- stage bookkeeping ------------------------------------------------------
RESULTS=()
FAILED=0
STARTED_ALL=$SECONDS

# The pass/fail/skip counts a stage's log states, in the formats its runners print.
counts() {
	local log="$1"
	python3 - "$log" <<-'EOF'
		import re, sys
		text = open(sys.argv[1], errors="replace").read()
		text = re.sub(r"\x1b\[[0-9;]*m", "", text)
		parts = []
		def total(pattern):
		    return sum(int(m) for m in re.findall(pattern, text, re.M))
		# vitest: "Tests  1234 passed | 3 skipped (1237)", once per process
		lines = re.findall(r"^\s*Tests\s+(.*\(\d+\))\s*$", text, re.M)
		if lines:
		    kinds = {}
		    for line in lines:
		        for n, kind in re.findall(r"(\d+) (\w+)", line):
		            kinds[kind] = kinds.get(kind, 0) + int(n)
		    whole = sum(int(n) for line in lines for n in re.findall(r"\((\d+)\)", line))
		    parts.append("vitest " + " | ".join(f"{n} {k}" for k, n in kinds.items()) + f" ({whole}, {len(lines)} processes)")
		# python unittest: "Ran 302 tests" + "OK (skipped=3)" / "FAILED (failures=1)"
		ran = re.findall(r"^Ran (\d+) tests?", text, re.M)
		if ran:
		    skipped = total(r"skipped=(\d+)")
		    failures = total(r"(?:failures|errors)=(\d+)")
		    parts.append(f"unittest {sum(map(int, ran))} ran, {failures} failed, {skipped} skipped")
		# node --test: "# pass 12" / "# fail 0" / "# skipped 0"
		if re.search(r"^(?:#|ℹ) pass \d+", text, re.M):
		    passed, failed, skipped = (total(r"^(?:#|ℹ) %s (\d+)" % k) for k in ("pass", "fail", "skipped"))
		    parts.append(f"node:test {passed} passed, {failed} failed, {skipped} skipped")
		# mocha: "  123 passing" / "  2 failing" / "  4 pending"
		if re.search(r"^\s+\d+ passing", text, re.M):
		    passed, failed, pending = (total(r"^\s+(\d+) %s" % k) for k in ("passing", "failing", "pending"))
		    parts.append(f"mocha {passed} passed, {failed} failed, {pending} pending")
		print("; ".join(parts))
	EOF
}

run_stage() {
	local name="$1"
	shift
	local log="$LOG_DIR/$name.log" started=$SECONDS status
	printf '\n\033[1m==> %s\033[0m  (log: %s)\n' "$name" "${log#"$REPO_ROOT"/}"
	"$@" 2>&1 | tee "$log"
	status=${PIPESTATUS[0]}
	local took=$((SECONDS - started)) summary
	summary="$(counts "$log")"
	if [ "$status" = 0 ]; then
		RESULTS+=("$(printf '%-10s  ok    %4ds  %s' "$name" "$took" "$summary")")
	else
		RESULTS+=("$(printf '%-10s  FAIL  %4ds  %s (exit %s)' "$name" "$took" "$summary" "$status")")
		FAILED=1
		if [ "$STOP" = 1 ]; then
			summarize
			exit 1
		fi
	fi
}

# --- stamps -----------------------------------------------------------------
# What a step's result depends on, as one hash, so the step is skipped when it
# has nothing new to do: every file git sees (tracked, or untracked and not
# ignored) under the given paths, by content, plus any extra words.
# sha1sum, or macOS's shasum.
sha1() { if command -v sha1sum >/dev/null; then sha1sum "$@"; else shasum -a 1 "$@"; fi; }
tree_stamp() {
	local paths=() extra=()
	while [ $# -gt 0 ] && [ "$1" != -- ]; do paths+=("$1"); shift; done
	[ "${1:-}" = -- ] && shift && extra=("$@")
	{
		git ls-files -z -c -o --exclude-standard -- "${paths[@]}" | xargs -0 sh -c 'if command -v sha1sum >/dev/null; then sha1sum "$@"; else shasum -a 1 "$@"; fi' sha1 2>&1
		printf '%s\n' ${extra[@]+"${extra[@]}"}
	} | sha1 | cut -d' ' -f1
}

# A step's stamp: the hash of its inputs, and when the file it made was last
# written, kept under node_modules/.cache/devhub (outside what the step
# makes, which the packaged layout copies). A clean or a build by hand changes
# that time, so the step runs again.
STAMP_DIR=node_modules/.cache/devhub
mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null; }
stamp_current() { # name hash witness; never current without a hash
	[ -n "$2" ] && [ -f "$3" ] && [ -f "$STAMP_DIR/$1" ] && [ "$(cat "$STAMP_DIR/$1")" = "$2 $(mtime "$3")" ]
}
stamp_write() { # name hash witness
	mkdir -p "$STAMP_DIR" && echo "$2 $(mtime "$3")" >"$STAMP_DIR/$1"
}

# The desktop build, unless the last one was of exactly these inputs: its
# sources, the workspace's lockfile, and the key of its tools.
# DEVHUB_REBUILD=1 builds regardless.
desktop_build() {
	local stamp witness=apps/desktop/out/bundle/main.js
	stamp="$(tree_stamp apps/desktop packages cli pnpm-lock.yaml package.json pnpm-workspace.yaml \
		-- "tools=$(python3 scripts/build_tools.py --print-key)" "os=$OS")"
	if [ "${DEVHUB_REBUILD:-0}" != 1 ] && stamp_current desktop-build "$stamp" "$witness"; then
		echo "desktop build: up to date (DEVHUB_REBUILD=1 builds anyway)"
		return 0
	fi
	pnpm --filter @devhub/desktop build || return 1
	stamp_write desktop-build "$stamp" "$witness"
	stamp_write devhub-cli "$(devhub_cli_hash)" apps/desktop/out/cli/SHA256SUMS
}

# The devhub command (cli/, Go) the tests run, unless out/cli holds a build
# of the same sources.
devhub_cli_hash() { tree_stamp cli apps/desktop/scripts/{build-devhub-cli,devhub-cli-sources,targets}.mjs apps/desktop/src/main/shell/layout.json -- "$(go version 2>/dev/null)"; }
devhub_cli_build() {
	local stamp witness=apps/desktop/out/cli/SHA256SUMS
	stamp="$(devhub_cli_hash)"
	if stamp_current devhub-cli "$stamp" "$witness"; then
		echo "devhub command: up to date"
		return 0
	fi
	(cd apps/desktop && pnpm run build:devhub-cli) || return 1
	stamp_write devhub-cli "$stamp" "$witness"
}

# What the test stages run that the build makes: the devhub command and the
# bundled binaries (out/tmux, out/bash, out/rg, out/host-tools). Done once
# before stages that run side by side, so none rewrites them under another.
PREPARED=0
BUILT=0
prepare_binaries() {
	[ "$PREPARED" = 1 ] && return 0
	devhub_cli_build || return 1
	(cd apps/desktop && pnpm run build:binaries) || return 1
}

# --- provision --------------------------------------------------------------
# Electron's runtime libraries, Xvfb, and what the tests start (ssh, lsof,
# git, and sshd: DevHub's own ssh is tested against a real one,
# `realSshd.test.ts`). Not tmux: the tests and the app run DevHub's own
# (out/tmux).
# fonts-noto-cjk: the UI is in Japanese (docs/ui-glossary.md), and without a
# CJK font Chromium draws its text as boxes.
# xterm: the person's other window, focused over DevHub's
# (test/app/background-drawing.mjs, which minimizes DevHub's through libX11:
# test/app/x-minimize.py).
# musl-tools, patch, libkrb5-dev, bison, pkg-config: this machine's tmux, bash and OpenSSH are
# built here (scripts/build_tools.py, natively; the other architecture's in
# Docker, which is not installed here: docs/bundled-binaries.md).
# Debian/Ubuntu package names; only installed when missing.
LINUX_PACKAGES=(
	xvfb xauth xdotool xterm fonts-dejavu-core fonts-noto-cjk openssh-client openssh-server lsof git curl ca-certificates build-essential python3
	musl-tools patch libkrb5-dev bison pkg-config
	libgtk-3-0t64 libnss3 libasound2t64 libgbm1 libxss1 libxtst6 libxkbfile1 libsecret-1-0
	libdrm2 libxdamage1 libxrandr2 libxcomposite1 libatk-bridge2.0-0t64 libcups2t64 libkrb5-3 libgssapi-krb5-2
)

provision_system() {
	[ "$OS" = Linux ] || return 0
	command -v dpkg-query >/dev/null || { echo "not Debian/Ubuntu: install Xvfb, xauth and Electron's libraries yourself"; return 0; }
	local missing=() package resolved
	for package in "${LINUX_PACKAGES[@]}"; do
		resolved="$package"
		# Ubuntu 24.04 renamed a few libraries for 64-bit time; older releases have the old names.
		if ! apt-cache show "$resolved" >/dev/null 2>&1; then resolved="${package%t64}"; fi
		dpkg-query -W -f='${Status}' "$resolved" 2>/dev/null | grep -q "ok installed" || missing+=("$resolved")
	done
	if [ ${#missing[@]} -eq 0 ]; then
		echo "system packages: all present"
	elif [ "$(id -u)" = 0 ]; then
		echo "system packages: installing ${missing[*]}"
		DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${missing[@]}" \
			|| { apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${missing[@]}"; }
	else
		echo "system packages missing (install them as root): ${missing[*]}" >&2
		return 1
	fi
}

provision_test_user() {
	[ "$(id -u)" = 0 ] && [ "${DEVHUB_TEST_USER:-devhub-test}" != root ] || return 0
	local user="${DEVHUB_TEST_USER:-devhub-test}"
	# A shell and a home of its own: the real-sshd test (`realSshd.test.ts`)
	# logs in as this user to an sshd it starts as this user, and sshd runs
	# the login shell and changes to the home. No password: only the key the
	# test makes lets anyone in, and only to that sshd.
	local home=/var/lib/$user
	if id "$user" >/dev/null 2>&1; then
		if [ "$(getent passwd "$user" | cut -d: -f6,7)" != "$home:/bin/sh" ]; then
			usermod --shell /bin/sh --home "$home" "$user"
			echo "test user: $user given /bin/sh and $home"
		else
			echo "test user: $user exists"
		fi
	else
		useradd --system --user-group --no-create-home --home-dir "$home" --shell /bin/sh "$user"
		echo "test user: created $user"
	fi
	mkdir -p "$home"
	chown "$user:" "$home"
	chmod 700 "$home"
}

# Each step is skipped when what it depends on has not changed since it last
# succeeded: the system packages by their list (a stamp under ~/.cache, as
# they are the machine's), the install by the lockfile and every package.json
# , the build by its inputs (desktop_build).
SYSTEM_STAMP_FILE="${XDG_CACHE_HOME:-$HOME/.cache}/devhub/system-packages.stamp"

provision() {
	set -e
	local stamp
	stamp="$(printf '%s\n' "${LINUX_PACKAGES[@]}" "$(id -u)" | sha1 | cut -d' ' -f1)"
	if [ -n "$stamp" ] && [ -f "$SYSTEM_STAMP_FILE" ] && [ "$(cat "$SYSTEM_STAMP_FILE")" = "$stamp" ]; then
		echo "system packages: present when last looked ($SYSTEM_STAMP_FILE)"
	else
		provision_system
		mkdir -p "$(dirname "$SYSTEM_STAMP_FILE")" && echo "$stamp" >"$SYSTEM_STAMP_FILE"
	fi
	provision_test_user
	stamp="$(tree_stamp pnpm-lock.yaml pnpm-workspace.yaml "*package.json" -- "$(node --version)")"
	if stamp_current pnpm-install "$stamp" node_modules/.modules.yaml; then
		echo "pnpm install: up to date"
	else
		pnpm install --frozen-lockfile
		stamp_write pnpm-install "$stamp" node_modules/.modules.yaml
	fi
	echo "electron: $(apps/desktop/scripts/electron-path.sh)"
	# The build compiles the devhub command (cli/, Go); go.mod states the
	# version, and GOTOOLCHAIN fetches it when the installed Go is older.
	command -v go >/dev/null || { echo "Go is not installed: the build needs it for cli/ (https://go.dev/dl/)" >&2; return 1; }
	echo "go: $(go version)"
	# The quick loop tests the sources, not the build: one there is kept as it
	# is (the vitest stage makes the binaries it runs). The full run rebuilds.
	if [ "$CHANGED" = 1 ] && [ -f apps/desktop/out/bundle/main.js ]; then
		echo "desktop build: kept as it is (--changed; the full run builds it again when its sources changed)"
	else
		desktop_build
	fi
	set +e
}

# --- the stages -------------------------------------------------------------
# How many vitest processes run side by side: the files are shared out
# between them by how long each took last time (apps/desktop/vite.config.ts,
# share()), and each runs its share with the projects' own one-worker layout.
# DEVHUB_TEST_WORKERS overrides the default: one per CPU, as far as the free
# memory allows (about 1.5 GB each at most).
vitest_workers() {
	if [ -n "${DEVHUB_TEST_WORKERS:-}" ]; then
		echo "$DEVHUB_TEST_WORKERS"
		return
	fi
	local cpus memory
	cpus="$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 2)"
	memory="$(awk '/^MemAvailable:/ {print int($2 / 1572864)}' /proc/meminfo 2>/dev/null || echo "$cpus")"
	[ -n "$memory" ] && [ "$memory" -lt "$cpus" ] && cpus="$memory"
	[ "$cpus" -lt 1 ] && cpus=1
	echo "$cpus"
}

# Each file's time in the last run, shared by every checkout of this user (a
# fresh worktree's first run is balanced too). Only balance depends on it.
VITEST_TIMINGS="${XDG_CACHE_HOME:-$HOME/.cache}/devhub/vitest-timings.json"

stage_vitest() {
	prepare_test_user || return 1
	prepare_binaries || return 1
	local workers waiting_workers
	workers="$(vitest_workers)"
	# The files that mostly wait on a real tmux, ssh or git (the `waiting`
	# project) run in processes of their own beside the rest: they sleep more
	# than they compute.
	waiting_workers="${DEVHUB_TEST_WAITING_WORKERS:-2}"
	local only=()
	if [ "$CHANGED" = 1 ]; then
		local list="$LOG_DIR/vitest-related.txt" count waiting_count
		(cd apps/desktop && node scripts/related-tests.mjs ${CHANGED_FILES[@]+"${CHANGED_FILES[@]}"}) >"$list" || return 1
		if [ "$(head -1 "$list")" = ALL ]; then
			echo "vitest: the change reaches every test file"
		else
			count="$(wc -l <"$list" | tr -d ' ')"
			echo "vitest: $count test file(s) reach the change since $CHANGED_BASE ($list)"
			[ "$count" -eq 0 ] && return 0
			waiting_count="$(sed -n '/^const WAITING = \[/,/^\];/p' apps/desktop/vite.config.ts | grep -c -F -f "$list")"
			# About 30 files a process: fewer files are not worth another start.
			[ $(((count + 29) / 30)) -lt "$workers" ] && workers=$(((count + 29) / 30))
			[ "$waiting_count" -lt "$waiting_workers" ] && waiting_workers="$waiting_count"
			only=(DEVHUB_VITEST_ONLY="$list")
		fi
	fi
	# Every process shares the files out from the same copy of the timings.
	local snapshot="$LOG_DIR/vitest-timings.json"
	rm -f "$LOG_DIR"/vitest-*.json "$LOG_DIR"/vitest-*.log
	if [ -f "$VITEST_TIMINGS" ]; then cp "$VITEST_TIMINGS" "$snapshot"; else echo '{}' >"$snapshot"; fi
	echo "vitest: $workers processes for the computing files, $waiting_workers for the waiting ones (DEVHUB_TEST_WORKERS, DEVHUB_TEST_WAITING_WORKERS)"
	# A test's wall-clock budget (vitest's testTimeout, 5 s) is CI's, where
	# vitest has the runner to itself. Here the Electron suites and the app
	# run beside it on the same CPUs, besides one vitest process per CPU, and
	# a test that computes for most of a second alone (an Orchestrator test
	# that passes 21 hours of its 30-second sweep) ran out of the 5 s it was
	# given: the budget grows by 5 s for each suite beside it. It bounds a
	# hang; no test waits on it. DEVHUB_TEST_TIMEOUT_MS sets it.
	local beside=0 timeout_ms
	[ "${DEVHUB_TEST_SERIAL:-0}" = 1 ] || beside="$(in_stages pty app | wc -l | tr -d ' ')"
	timeout_ms="${DEVHUB_TEST_TIMEOUT_MS:-$((5000 * (1 + beside)))}"
	echo "vitest: a test's budget ${timeout_ms} ms ($beside suite(s) beside it; DEVHUB_TEST_TIMEOUT_MS)"
	local vitest=(node_modules/.bin/vitest run --passWithNoTests --reporter=default --reporter=json --testTimeout="$timeout_ms")
	local pids=() names=() i name
	for i in $(seq 1 "$workers"); do
		name="vitest-$i"
		(cd apps/desktop && as_test_user env ${only[@]+"${only[@]}"} DEVHUB_VITEST_SHARD="$i/$workers" DEVHUB_VITEST_TIMINGS="$snapshot" \
			"${vitest[@]}" --project node --project mocked --project page --outputFile.json="$LOG_DIR/$name.json") \
			>"$LOG_DIR/$name.log" 2>&1 &
		pids+=($!)
		names+=("$name")
	done
	for i in $(seq 1 "$waiting_workers"); do
		name="vitest-waiting-$i"
		(cd apps/desktop && as_test_user env ${only[@]+"${only[@]}"} DEVHUB_VITEST_SHARD="$i/$waiting_workers" DEVHUB_VITEST_TIMINGS="$snapshot" \
			"${vitest[@]}" --project waiting --outputFile.json="$LOG_DIR/$name.json") \
			>"$LOG_DIR/$name.log" 2>&1 &
		pids+=($!)
		names+=("$name")
	done
	local failed=0 status
	for i in "${!pids[@]}"; do
		wait "${pids[$i]}"
		status=$?
		name="${names[$i]}"
		if [ "$status" -ne 0 ]; then
			failed=1
			echo "--- $name FAILED (exit $status): $LOG_DIR/$name.log"
			cat "$LOG_DIR/$name.log"
		else
			echo "--- $name ($LOG_DIR/$name.log)"
			sed 's/\x1b\[[0-9;]*m//g' "$LOG_DIR/$name.log" | grep -E '^ *(Test Files|Tests|Duration) '
		fi
	done
	# One report for the whole run (the slowest files: vitest.json), and the
	# timings the next run shares its files out by.
	python3 - "$LOG_DIR" "$VITEST_TIMINGS" <<-'EOF'
		import glob, json, os, sys
		log_dir, timings_path = sys.argv[1], sys.argv[2]
		merged, timings = None, {}
		for path in sorted(glob.glob(os.path.join(log_dir, "vitest-*.json"))):
		    if path.endswith("vitest-timings.json"):
		        continue
		    try:
		        report = json.load(open(path))
		    except (OSError, ValueError):
		        continue
		    if merged is None:
		        merged = report
		    else:
		        for key, value in report.items():
		            if key.startswith("num") and isinstance(value, int):
		                merged[key] = merged.get(key, 0) + value
		        merged["testResults"] += report["testResults"]
		        merged["success"] = merged["success"] and report["success"]
		        merged["startTime"] = min(merged["startTime"], report["startTime"])
		    for result in report["testResults"]:
		        name = os.path.relpath(result["name"], os.path.join(os.path.dirname(os.path.dirname(log_dir)), "apps", "desktop"))
		        timings[name] = round(result["endTime"] - result["startTime"])
		if merged is not None:
		    json.dump(merged, open(os.path.join(log_dir, "vitest.json"), "w"))
		    # What did not run, by why (`meta.notChecked`,
		    # apps/desktop/src/model/needs.testKit.ts): the summary repeats it.
		    skipped = {}
		    for result in merged["testResults"]:
		        for one in result["assertionResults"]:
		            if one["status"] in ("skipped", "pending", "todo"):
		                why = one["meta"].get("notChecked", "It does not say why.")
		                skipped.setdefault(why, []).append(os.path.basename(result["name"]))
		    for why, files in sorted(skipped.items()):
		        named = sorted(set(files))
		        more = f" and {len(named) - 3} more" if len(named) > 3 else ""
		        print(f"not checked: {len(files)} test(s) of {', '.join(named[:3])}{more}. {why}")
		if timings:
		    try:
		        os.makedirs(os.path.dirname(timings_path), exist_ok=True)
		        old = json.load(open(timings_path)) if os.path.exists(timings_path) else {}
		        old.update(timings)
		        json.dump(old, open(timings_path + ".tmp", "w"), indent=0, sort_keys=True)
		        os.replace(timings_path + ".tmp", timings_path)
		    except (OSError, ValueError) as error:
		        print(f"vitest timings not kept: {error}")
	EOF
	[ "$failed" -eq 0 ]
}

# The Electron suites, side by side: each is a process of its own with its
# own scratch and out/test-* directory, and here its own XDG_CONFIG_HOME (so
# no two share Electron's profile) and, on Linux, its own Xvfb display (they
# test which window has the focus, which another suite's windows would take).
# Xvfb picks the free display itself (scripts/with-xvfb.sh), so they do not
# race for one.
# shellcheck disable=SC2207 # folders' names: no blanks in them.
PTY_RUNS=($(apps/desktop/test/electron-suites.sh --list))

pty_runs() {
	local log_dir="$1" pids=() run started=$SECONDS status failed=0 i=0
	shift
	for run in "$@"; do
		local wrap=()
		# The terminal suite needs no display.
		if [ "$run" != terminal ] && [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ]; then
			wrap=(../../scripts/with-xvfb.sh)
		fi
		(
			config="$(mktemp -d "${TMPDIR:-/tmp}/devhub-pty-config-XXXXXX")"
			trap 'rm -rf "$config"' EXIT
			begun=$SECONDS
			XDG_CONFIG_HOME="$config" ${wrap[@]+"${wrap[@]}"} "test/$run/run-under-electron.sh" >"$log_dir/pty-$run.log" 2>&1
			code=$?
			echo "(exit $code after $((SECONDS - begun))s)" >>"$log_dir/pty-$run.log"
			exit "$code"
		) &
		pids+=($!)
	done
	i=0
	for run in "$@"; do
		wait "${pids[$i]}"
		status=$?
		i=$((i + 1))
		echo "--- pty: $run ($log_dir/pty-$run.log)"
		if [ "$status" -ne 0 ]; then
			failed=1
			cat "$log_dir/pty-$run.log"
		else
			grep -E '^ℹ (tests|pass|fail) |^# (pass|fail|tests)|^\(exit ' "$log_dir/pty-$run.log"
		fi
	done
	echo "pty: $((SECONDS - started))s side by side"
	return "$failed"
}

stage_pty() {
	prepare_test_user || return 1
	prepare_binaries || return 1
	(cd apps/desktop && as_test_user bash -c "$(declare -f pty_runs); pty_runs \"\$@\"" pty_runs "$LOG_DIR" "${PTY_RUNS[@]}")
}

# The latency guard, on its own after the suites (the `latency` stage above).
stage_latency() {
	prepare_test_user || return 1
	prepare_binaries || return 1
	(cd apps/desktop && as_test_user bash -c "$(declare -f pty_runs); pty_runs \"\$@\"" pty_runs "$LOG_DIR" latency) || return 1
	# The panes' keys, after it and alone: the whole app, as the `app`
	# stage starts it (X input: Linux only).
	[ "$OS" = Linux ] || return 0
	local panes="$LOG_DIR/latency-panes.log" status=0
	(cd apps/desktop && reaped ../../scripts/with-xvfb.sh node test/app/pane-latency.mjs) >"$panes" 2>&1 || status=$?
	echo "--- latency: panes ($panes)"
	if [ "$status" -ne 0 ]; then cat "$panes"; else grep -E '^(ok|not ok|#) ' "$panes"; fi
	return "$status"
}

# fmt and lint: what the package's `fmt:check` and `lint` check, prettier
# side by side over shares of the files (prettier has no threads of its own),
# eslint on its own threads. Under --changed, on the changed files alone:
# prettier on those inside the paths `fmt:check` names, eslint on those in
# apps/desktop. A change to their configuration checks everything.
fmt_files() { # the files under fmt:check's paths, of those given (or every file)
	node -e '
		const path = require("node:path");
		const { execFileSync } = require("node:child_process");
		const words = require("./apps/desktop/package.json").scripts["fmt:check"].split(/\s+/);
		const roots = words.filter((w) => w !== "prettier" && !w.startsWith("-"))
			.map((w) => path.normalize(path.join("apps/desktop", w)));
		let files = process.argv.slice(1);
		if (process.env.ALL === "1") {
			files = execFileSync("git", ["ls-files", "-z", "-c", "-o", "--exclude-standard", "--", ...roots],
				{ encoding: "utf8", maxBuffer: 1 << 28 }).split("\0").filter(Boolean);
		}
		for (const file of files) {
			if (roots.some((root) => file === root || file.startsWith(root + "/"))) {
				// Its share by its name, so a file keeps its share (and its
				// share keeps its cache) as other files come and go.
				const share = require("node:crypto").createHash("sha1").update(file).digest().readUInt32BE(0) % Number(process.env.SHARES || 1);
				console.log(share + " " + path.relative("apps/desktop", file));
			}
		}
	' "$@"
}

stage_fmt() {
	local all=1 i pids=() failed=0 shares count
	if [ "$CHANGED" = 1 ] && ! changed_under apps/desktop/package.json apps/desktop/.prettierrc.json apps/desktop/.prettierignore pnpm-lock.yaml; then
		all=0
	fi
	shares="$(vitest_workers)"
	rm -f "$LOG_DIR"/fmt-[0-9]*.log
	local list="$LOG_DIR/fmt-files.txt"
	if [ "$all" = 1 ]; then
		ALL=1 SHARES="$shares" fmt_files >"$list"
	else
		SHARES="$shares" fmt_files ${CHANGED_FILES[@]+"${CHANGED_FILES[@]}"} >"$list"
	fi
	count="$(wc -l <"$list" | tr -d ' ')"
	if [ "$all" = 1 ]; then echo "prettier --check: $count files"; else echo "prettier --check: $count changed file(s) (since $CHANGED_BASE)"; fi
	[ "$count" -eq 0 ] && return 0
	for ((i = 0; i < shares; i++)); do
		local mine=() share file
		while read -r share file; do
			# Not a symbolic link: prettier passes over those in a directory.
			[ "$share" = "$i" ] && [ -f "apps/desktop/$file" ] && [ ! -L "apps/desktop/$file" ] && mine+=("$file")
		done <"$list"
		[ ${#mine[@]} -eq 0 ] && continue
		(cd apps/desktop && node_modules/.bin/prettier --check --cache --cache-location "node_modules/.cache/prettier/share-$i" --ignore-unknown "${mine[@]}") >"$LOG_DIR/fmt-$i.log" 2>&1 &
		pids+=($!)
	done
	for i in "${!pids[@]}"; do
		wait "${pids[$i]}" || failed=1
	done
	cat "$LOG_DIR"/fmt-[0-9]*.log | grep -v '^Checking formatting\.\.\.$'
	return "$failed"
}

stage_lint() {
	if [ "$CHANGED" != 1 ] || changed_under apps/desktop/eslint.config.js apps/desktop/package.json pnpm-lock.yaml; then
		pnpm run lint
		return
	fi
	local files=() file
	for file in ${CHANGED_FILES[@]+"${CHANGED_FILES[@]}"}; do
		case "$file" in apps/desktop/*) [ -f "$file" ] && files+=("${file#apps/desktop/}") ;; esac
	done
	echo "eslint on ${#files[@]} changed file(s) (since $CHANGED_BASE)"
	[ ${#files[@]} -eq 0 ] && return 0
	(cd apps/desktop && node_modules/.bin/eslint --cache --cache-location node_modules/.cache/eslint/ --no-warn-ignored --concurrency auto "${files[@]}")
}

# typecheck: every program of the desktop, side by side (its `typecheck`).
stage_typecheck() { pnpm run typecheck; }

# What `pnpm run <name>` runs, for the test user, who has no pnpm.
package_script() { node -p 'require("./package.json").scripts[process.argv[1]]' "$1"; }

stage_scripts() {
	prepare_test_user || return 1
	as_test_user bash -c "$(package_script test:scripts)"
}

# The `devhub` command (cli/, Go), as the test user, with a Go cache of that
# user's own.
stage_cli() {
	prepare_test_user || return 1
	# Go's build cache outlives the run (a fresh one compiles the standard
	# library again, most of this stage); the test user's own, kept apart.
	local cache="${XDG_CACHE_HOME:-$HOME/.cache}/go-build" gopath="${GOPATH:-$HOME/go}"
	if [ -n "$TEST_USER" ]; then
		# Made by root where only root makes things: nobody else can have put a
		# link at the name.
		cache="/var/cache/devhub-test/go-build"
		gopath="/var/cache/devhub-test/go"
		mkdir -p "$cache" "$gopath"
		chown "$TEST_USER:" "$cache" "$gopath"
	fi
	as_test_user env GOCACHE="$cache" GOPATH="$gopath" GOFLAGS="-p=$(vitest_workers)" bash -c "$(package_script test:cli)"
}

stage_app() {
	if [ "$OS" = Darwin ] && [ -d dist/DevHub.app ]; then
		scripts/smoke_packaged_app.py dist/DevHub.app
		return
	fi
	local build="$LOG_DIR/app-build.log" layout="$REPO_ROOT/.spike/test-local/app-layout"
	if [ "$BUILT" != 1 ]; then
		desktop_build >"$build" 2>&1 || { tail -40 "$build"; return 1; }
		head -1 "$build"
	else
		: >"$build"
	fi
	if [ "$OS" = Linux ]; then
		# Two apps side by side, each on a display of its own: on the source
		# build a Workspace terminal's scroll, frame by frame, and then where
		# the keys go after `devhub FILE` (real X input), then the window's
		# document crashed and what it held drawn again, its right areas
		# answering while its pages and frames load, a press at the window
		# reaching the browser's page, the keys and a press in an extension
		# page's web frame, what it draws and keeps doing while
		# minimized, a launch that restores an Agent with a notice to say
		# before its runtimes are up, one whose login shell takes its time, the
		# command line, the one picker
		# (Go to and the Editor's files, one component), the trust question
		# coming up while a message is typed, the terminal's panes
		# through `devhub --tell pane|term` (and a question to the person
		# answered from the CLI), the title bar's Back and Forward pressed
		# for as long as each is enabled, and the smoke test of the packaged
		# app's own tree, run by npm's Electron.
		local scroll="$LOG_DIR/app-scroll.log" focus="$LOG_DIR/app-open-focus.log" crash="$LOG_DIR/app-shell-crash.log" secured="$LOG_DIR/app-shell-security.log" sides="$LOG_DIR/app-side-regions.log" clicks="$LOG_DIR/app-browser-clicks.log" framed="$LOG_DIR/app-extension-frame-keys.log" behind="$LOG_DIR/app-background-drawing.log" restored="$LOG_DIR/app-restored-agents.log" slow="$LOG_DIR/app-slow-login-shell.log" line="$LOG_DIR/app-command-line.log" picked="$LOG_DIR/app-pickers.log" questioned="$LOG_DIR/app-question-by-itself.log" paned="$LOG_DIR/app-pane-cli.log" evened="$LOG_DIR/app-even-panes.log" walked="$LOG_DIR/app-history-back.log" started=$SECONDS
		(
			cd apps/desktop || exit 1
			reaped ../../scripts/with-xvfb.sh node test/app/terminal-scroll.mjs >"$scroll" 2>&1
			scrolled=$?
			reaped ../../scripts/with-xvfb.sh node test/app/cli-open-focus.mjs >"$focus" 2>&1
			focused=$?
			reaped ../../scripts/with-xvfb.sh node test/app/shell-crash.mjs >"$crash" 2>&1
			crashed=$?
			reaped ../../scripts/with-xvfb.sh node test/app/shell-security.mjs >"$secured" 2>&1
			secured_=$?
			reaped ../../scripts/with-xvfb.sh node test/app/side-regions.mjs >"$sides" 2>&1
			sided=$?
			reaped ../../scripts/with-xvfb.sh node test/app/browser-clicks.mjs >"$clicks" 2>&1
			clicked=$?
			reaped ../../scripts/with-xvfb.sh node test/app/extension-frame-keys.mjs >"$framed" 2>&1
			framed_=$?
			reaped ../../scripts/with-xvfb.sh node test/app/background-drawing.mjs >"$behind" 2>&1
			drawn=$?
			reaped ../../scripts/with-xvfb.sh node test/app/restored-agents-start.mjs >"$restored" 2>&1
			restarted=$?
			reaped ../../scripts/with-xvfb.sh node test/app/slow-login-shell.mjs >"$slow" 2>&1
			slow_=$?
			reaped ../../scripts/with-xvfb.sh node test/app/command-line.mjs >"$line" 2>&1
			lined=$?
			reaped ../../scripts/with-xvfb.sh node test/app/pane-cli.mjs >"$paned" 2>&1
			paned_=$?
			reaped ../../scripts/with-xvfb.sh node test/app/even-panes.mjs >"$evened" 2>&1
			evened_=$?
			reaped ../../scripts/with-xvfb.sh node test/app/question-by-itself.mjs >"$questioned" 2>&1
			questioned_=$?
			reaped ../../scripts/with-xvfb.sh node test/app/history-back.mjs >"$walked" 2>&1
			walked_=$?
			../../scripts/with-xvfb.sh node test/app/pickers.mjs >"$picked" 2>&1
			picked_=$?
			[ "$scrolled" = 0 ] && [ "$focused" = 0 ] && [ "$crashed" = 0 ] && [ "$secured_" = 0 ] && [ "$sided" = 0 ] && [ "$clicked" = 0 ] && [ "$framed_" = 0 ] && [ "$drawn" = 0 ] && [ "$restarted" = 0 ] && [ "$slow_" = 0 ] && [ "$lined" = 0 ] && [ "$paned_" = 0 ] && [ "$evened_" = 0 ] && [ "$questioned_" = 0 ] && [ "$walked_" = 0 ] && [ "$picked_" = 0 ]
		) &
		local scrolling=$! smoked=0 scrolled=0
		if scripts/package-nightly.py --layout-only "$layout" >>"$build" 2>&1; then
			local args=()
			# Chromium refuses to run as root with its sandbox on.
			[ "$(id -u)" = 0 ] && args+=(--electron-arg=--no-sandbox)
			reaped scripts/with-xvfb.sh scripts/smoke_packaged_app.py --layout "$layout" "${args[@]}" || smoked=1
			echo "(smoke test: $((SECONDS - started))s)"
		else
			tail -40 "$build"
			smoked=1
		fi
		wait "$scrolling" || scrolled=1
		cat "$scroll" "$focus" "$crash" "$secured" "$sides" "$clicks" "$framed" "$behind" "$restored" "$slow" "$line" "$paned" "$evened" "$questioned" "$walked" "$picked"
		echo "(terminal scroll, the open's keys, the document's crash, what it may frame and be granted, its right areas while pages load, a press reaching a page, the keys in an extension's frame, what it does while minimized, a launch restoring an Agent, a login shell that takes its time, the command line, the terminal's panes from the CLI, a question that comes up while a message is typed, Back and Forward pressed, and the one picker: exit $scrolled)"
		[ "$smoked" = 0 ] && [ "$scrolled" = 0 ]
	else
		scripts/smoke_packaged_app.py --source || return 1
		(cd apps/desktop && node test/app/terminal-scroll.mjs)
	fi
}

# Quitting while busy or starting (test/app/quit-fuzz.mjs): six seeds in a
# row, which are every scenario and every way of quitting.
stage_quit() {
	local build="$LOG_DIR/quit-build.log"
	if [ "$BUILT" != 1 ]; then
		desktop_build >"$build" 2>&1 || { tail -40 "$build"; return 1; }
		head -1 "$build"
	fi
	prepare_binaries >"$LOG_DIR/quit-binaries.log" 2>&1 || { tail -40 "$LOG_DIR/quit-binaries.log"; return 1; }
	if [ "$OS" = Linux ]; then
		(cd apps/desktop && reaped ../../scripts/with-xvfb.sh node test/app/quit-fuzz.mjs --seeds 6)
	else
		(cd apps/desktop && node test/app/quit-fuzz.mjs --seeds 6)
	fi
}

summarize() {
	local total=$((SECONDS - STARTED_ALL)) line
	printf '\n\033[1m==> summary\033[0m  (%dm%02ds; logs in %s)\n' $((total / 60)) $((total % 60)) "${LOG_DIR#"$REPO_ROOT"/}"
	for line in "${RESULTS[@]}"; do echo "  $line"; done
	[[ " ${RESULTS[*]}" != *" vitest "* ]] || sed -n 's/^not checked: /  &/p' "$LOG_DIR/vitest.log"
	echo "  disk: $(df -h "$REPO_ROOT" | awk 'NR==2 {print $4 " free of " $2}'); installed:"
	du -sh node_modules apps/desktop/node_modules "$(dirname "$(dirname "$(apps/desktop/scripts/electron-path.sh 2>/dev/null)")")" 2>/dev/null | sed 's/^/    /'
	keep_failed_logs
}

# A failed run's logs, kept: the next run writes the same names, and an
# intermittent failure's only evidence went with a green rerun. Kept under
# failed/<time>/, the last ten runs.
keep_failed_logs() {
	[ "$FAILED" = 1 ] || return 0
	local kept
	kept="$LOG_DIR/failed/$(date +%Y%m%d-%H%M%S)-$$"
	mkdir -p "$kept" && cp "$LOG_DIR"/*.log "$kept"/ 2>/dev/null
	echo "  this run's logs are kept in ${kept#"$REPO_ROOT"/}"
	# shellcheck disable=SC2012 # names made above: no newlines in them.
	ls -1d "$LOG_DIR"/failed/*/ 2>/dev/null | sort | head -n -10 | xargs -r rm -rf
}

stage_function() {
	case "$1" in
		provision) echo provision ;;
		*) echo "stage_$1" ;;
	esac
}

# Stages side by side: each writes its own log, and the logs are shown in
# order once all are done.
run_together() {
	if [ $# -eq 1 ]; then
		run_stage "$1" "$(stage_function "$1")"
		return
	fi
	local name pids=() i=0 status took summary
	printf '\n\033[1m==> %s, side by side\033[0m  (logs: %s/<stage>.log)\n' "$*" "${LOG_DIR#"$REPO_ROOT"/}"
	for name in "$@"; do
		(
			begun=$SECONDS
			"$(stage_function "$name")" >"$LOG_DIR/$name.log" 2>&1
			code=$?
			echo "$code $((SECONDS - begun))" >"$LOG_DIR/$name.status"
		) &
		pids+=($!)
	done
	for name in "$@"; do
		wait "${pids[$i]}"
		i=$((i + 1))
		read -r status took <"$LOG_DIR/$name.status" || { status=1; took=0; }
		rm -f "$LOG_DIR/$name.status"
		printf '\n\033[1m==> %s\033[0m  (log: %s, %ds)\n' "$name" "${LOG_DIR#"$REPO_ROOT"/}/$name.log" "$took"
		cat "$LOG_DIR/$name.log"
		summary="$(counts "$LOG_DIR/$name.log")"
		if [ "$status" = 0 ]; then
			RESULTS+=("$(printf '%-10s  ok    %4ds  %s' "$name" "$took" "$summary")")
		else
			RESULTS+=("$(printf '%-10s  FAIL  %4ds  %s (exit %s)' "$name" "$took" "$summary" "$status")")
			FAILED=1
		fi
	done
	if [ "$FAILED" = 1 ] && [ "$STOP" = 1 ]; then
		summarize
		exit 1
	fi
}

# The stages run in three steps: provision; the checks that read the sources
# (fmt, lint, typecheck, scripts, cli) side by side; then the suites (vitest,
# the Electron suites, the app) side by side, after what they all run (the
# build, the binaries, the test user) is made once. DEVHUB_TEST_SERIAL=1 runs
# every stage on its own, one after another.
in_stages() {
	local stage wanted
	for wanted in "$@"; do
		for stage in "${STAGES[@]}"; do [ "$stage" = "$wanted" ] && echo "$stage"; done
	done
}
if [ "${DEVHUB_TEST_SERIAL:-0}" = 1 ]; then
	for stage in "${STAGES[@]}"; do run_stage "$stage" "$(stage_function "$stage")"; done
else
	checks=() suites=()
	while read -r stage; do [ -n "$stage" ] && checks+=("$stage"); done < <(in_stages fmt lint typecheck scripts cli)
	while read -r stage; do [ -n "$stage" ] && suites+=("$stage"); done < <(in_stages vitest pty app)
	[ -n "$(in_stages provision)" ] && run_stage provision provision
	# The test user's home is made once, not by each stage beside the others.
	if [ -n "$(in_stages scripts cli vitest pty latency)" ]; then prepare_test_user >"$LOG_DIR/prepare-user.log" 2>&1 || cat "$LOG_DIR/prepare-user.log"; fi
	[ ${#checks[@]} -gt 0 ] && run_together "${checks[@]}"
	if [ ${#suites[@]} -gt 1 ]; then
		printf '\n\033[1m==> before the suites\033[0m  (log: %s)\n' "${LOG_DIR#"$REPO_ROOT"/}/prepare.log"
		{
			prepare_test_user &&
				{ [ -z "$(in_stages app quit)" ] || [ "$OS" != Linux ] || { desktop_build && BUILT=1; }; } &&
				prepare_binaries && PREPARED=1
		} >"$LOG_DIR/prepare.log" 2>&1
		if [ "$PREPARED" = 1 ]; then
			grep -E 'up to date|as they were' "$LOG_DIR/prepare.log"
			run_together "${suites[@]}"
		else
			cat "$LOG_DIR/prepare.log"
			RESULTS+=("$(printf '%-10s  FAIL  %4ds  %s' prepare 0 "the build or the binaries the suites run")")
			FAILED=1
		fi
	elif [ ${#suites[@]} -eq 1 ]; then
		run_stage "${suites[0]}" "$(stage_function "${suites[0]}")"
	fi
	# On their own, after the suites: what each times is the machine's.
	[ -n "$(in_stages latency)" ] && run_stage latency stage_latency
	[ -n "$(in_stages quit)" ] && run_stage quit stage_quit
fi
summarize
exit $FAILED
