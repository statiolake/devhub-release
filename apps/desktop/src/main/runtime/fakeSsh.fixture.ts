/**
 * The fake `ssh` the remote runtime's tests run against (`ssh.test.ts`), and
 * the container toolchain's over a host (`container.test.ts`). Not a test
 * file: vitest does not collect it; a fixture (script text), so the scan of
 * the programs DevHub runs (`bundledBinaries.test.ts`) skips it.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../model/temp.testKit.js";

/**
 * The OpenSSH version every fake ssh here says it is, and what a runtime over
 * one is told to expect (`SshRuntimeOptions.sshVersion`): `-V` is asked once
 * per client before anything else (`sshClient.ts`), and answered before the
 * argv log, so a test's log holds what it held before DevHub carried its own
 * ssh.
 */
export const FAKE_SSH_VERSION = "0.0p0-fake";

/** The `-V` answer, as the first line of a fake ssh's script. */
export const FAKE_SSH_VERSION_LINE = `[ "$*" != -V ] || { echo 'OpenSSH_${FAKE_SSH_VERSION}, LibreSSL 0.0.0' >&2; exit 0; }`;

/**
 * One command over a master's connection: `<link> <marker> <command>`, its
 * bytes carried both ways while the connection lives.
 */
const FAKE_LINK = `import os, signal, subprocess, sys, threading, time
link, marker, command = sys.argv[1:4]
def master():
    try:
        said = os.stat(marker)
        return (said.st_ino, said.st_mtime_ns)
    except OSError:
        return None
mine = master()
child = None
def gone():
    if child is not None:
        try: os.killpg(child.pid, signal.SIGKILL)
        except OSError: pass
    os._exit(255)
def held():
    while os.path.exists(os.path.join(link, "dead")):
        if master() != mine: gone()
        time.sleep(0.02)
    if master() != mine: gone()
try: time.sleep(float(open(os.path.join(link, "slow")).read()))
except OSError: pass
held()
child = subprocess.Popen(["/bin/sh", "-c", command], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
def carry(source, sink):
    while True:
        chunk = os.read(source, 65536)
        held()
        if not chunk: break
        try:
            while chunk: chunk = chunk[os.write(sink, chunk):]
        except OSError: break
    os.close(sink)
threading.Thread(target=carry, args=(0, child.stdin.fileno()), daemon=True).start()
back = [threading.Thread(target=carry, args=each, daemon=True) for each in ((child.stdout.fileno(), 1), (child.stderr.fileno(), 2))]
for each in back: each.start()
while any(each.is_alive() for each in back) or child.poll() is None:
    if master() != mine: gone()
    time.sleep(0.02)
held()
os._exit(child.returncode if child.returncode >= 0 else 255)
`;

/**
 * An `ssh` that never leaves this machine.
 *
 * It reads the argv DevHub composes — the `-o` pairs, the host, the `--`, and
 * the one word that is the remote command line — and runs that word with
 * `/bin/sh -c`, which is exactly what a real sshd's login shell does with it.
 * `-tt` is accepted and ignored, because there is no tty to force here.
 * `-O check` and `-O exit` touch and remove a file named after the control
 * path, so the master's lifecycle is observable without a master. With
 * `DEVHUB_FAKE_EXIT_AFTER`, the master goes that many seconds after it said
 * it would, as OpenSSH's goes some time after; `never`: it says so and stays;
 * `mute`: it does not answer.
 *
 * `-G` prints the control path as OpenSSH does, expanded: here, the marker —
 * or `DEVHUB_FAKE_CONTROLPATH`, a path the connection never makes (an ssh
 * whose `-G` left `%C` unexpanded).
 *
 * With `DEVHUB_FAKE_TAILSCALE` naming a directory, a connection that would
 * authenticate — no master yet, or a connection of its own — is held as
 * Tailscale SSH's check mode holds it (`ssh/tailssh/tailssh.go`, `clientAuth`:
 * the control plane's message as an auth banner, `# `-prefixed lines, then a
 * long poll): the banner on stderr (and one line per prompt in
 * `<dir>/prompts`: `open` or `hold`, and its pid in `<dir>/pids`), then
 * nothing until `<dir>/approved`
 * exists — it goes on, and every later connection is let through, as a check
 * period lets it — or `<dir>/denied` does: Tailscale's own refusal, exit 255.
 * A held connection with keepalives on gives up as OpenSSH does, after
 * `DEVHUB_FAKE_READ_TIMEOUT` seconds (45 by default).
 *
 * The rest are the ways it goes otherwise. `<dir>/always`: the rule checks
 * every connection, so an approval is one connection's — `<dir>/approve` is
 * taken by the connection it lets through. `<dir>/reissue`: the waiting
 * connection is sent a second check, with a new link. `<dir>/drop`: the
 * waiting connection is lost under it, as a network goes, with nothing from
 * Tailscale. `<dir>/reject`: a rule's reject, its own message unprefixed
 * (`errDenied`). `<dir>/vanish`: the server closes the connection without a
 * word (`errUnexpected`). `<dir>/chatty`: the waiting connection says its
 * check again, with a new link, as fast as it can write.
 * `<dir>/lost-after`: the check is passed, and then the server closes the connection.
 * `<dir>/stall-after`: the check is passed, and then the connection goes quiet.
 * `<dir>/passed-stall`: a check and its accept in one write, and then nothing.
 * `<dir>/hold-open`: an ssh that authenticates says so in `<dir>/open-waiting`
 *   and waits for `<dir>/open-released` first.
 * `<dir>/noise`: it prints some 20 KiB that is not a banner, once — more
 * than ssh's own stderr is kept to. `DEVHUB_FAKE_BANNER`: a host's own sshd `Banner`, printed
 * on every connection that authenticates — the words a check could be
 * mistaken for. `<dir>/crowded`: the master refuses a session to a command
 * that contains what it says, as sshd's `MaxSessions` does. `<dir>/down`:
 * the host does not answer at all.
 *
 * With `DEVHUB_FAKE_LINK` naming a directory, what goes over the master goes
 * over a connection that can fail as one does (`FAKE_LINK`): `<dir>/dead`,
 * nothing passes in either direction, and nobody is told; it is that
 * connection's, so it goes with its master (`-O exit`). `<dir>/slow`: each
 * command is that many seconds on its way. A command whose master goes ends
 * with 255 and no word, as OpenSSH's does. `<dir>/unreachable`: a new
 * connection finds no host. `<dir>/password`: a new connection is refused
 * for want of a password.
 */
export const FAKE_SSH = `#!/bin/sh
${FAKE_SSH_VERSION_LINE}
[ -z "$DEVHUB_FAKE_SSH_LOG" ] || printf '%s\\n' "$*" >> "$DEVHUB_FAKE_SSH_LOG"
control=''
operation=''
forward=''
direction=''
host=''
hold=''
while [ $# -gt 0 ]; do
  case "$1" in
    -o) case "$2" in ControlPath=*) control="\${2#ControlPath=}"; control="\${control#\\"}"; control="\${control%\\"}";; ServerAliveInterval=0) hold=1;; esac; shift 2;;
    -O) operation="$2"; shift 2;;
    -G) operation=G; shift;;
    -R) forward="$2"; direction=-R; shift 2;;
    -L) forward="$2"; direction=-L; shift 2;;
    -tt|-T|-q) shift;;
    --) shift; break;;
    *) host="$1"; shift;;
  esac
done
marker="\${control%/*}/fake-master"
link="\${DEVHUB_FAKE_LINK:-}"
case "$operation" in
  G) echo "controlpath \${DEVHUB_FAKE_CONTROLPATH:-$marker}"; exit 0;;
  check) [ -f "$marker" ] || { echo 'No ControlPath specified' >&2; exit 255; }
         echo "Master running (pid=$(cat "$marker"))"; exit 0;;
  exit)  case "\${DEVHUB_FAKE_EXIT_AFTER:-}" in
           '') rm -f "$marker";;
           never) ;;
           mute) exec sleep 30;;
           *) (sleep "$DEVHUB_FAKE_EXIT_AFTER"; rm -f "$marker") </dev/null >/dev/null 2>&1 &;;
         esac
         [ -z "$link" ] || rm -f "$link/dead"
         echo 'Exit request sent.'; exit 0;;
  # The sweep of an earlier ssh's masters (\`sshClient.ts\`): the marker is
  # a file, never a socket, so this is asked only of a test's own socket.
  stop)  rm -f "$control"; echo 'Stop listening request sent.'; exit 0;;
  forward)
    if [ "$direction" = "-L" ]; then
      # localhost:<port>:<remote>. A real listener on the port, because the
      # runtime checks its own forward by connecting to it -- which is the
      # whole point of that check and would be untested against a stub.
      port="\${forward#localhost:}"; port="\${port%%:*}"
      case "\${DEVHUB_FAKE_FORWARD:-bind}" in
        refuse) echo 'channel_setup_fwd_listener_tcpip: cannot listen to port' >&2; exit 255;;
        # -O forward reporting success and binding nothing is a real
        # OpenSSH behaviour and the reason the check exists.
        silent) exit 0;;
        *) [ ! -f "\${control%/*}/L$port" ] || exit 0
           : > "\${control%/*}/L$port"
           nohup python3 -c 'import socket,sys,time
sock = socket.socket()
sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
sock.bind(("127.0.0.1", int(sys.argv[1])))
sock.listen(8)
time.sleep(600)' "$port" >/dev/null 2>&1 &
           echo $! > "\${control%/*}/L$port.pid"
           # Bound before this returns, so the runtime's check is not a race.
           n=0
           while ! python3 -c 'import socket,sys
s = socket.socket()
s.settimeout(0.2)
sys.exit(0 if s.connect_ex(("127.0.0.1", int(sys.argv[1]))) == 0 else 1)' "$port" 2>/dev/null; do
             n=$((n+1)); [ "$n" -gt 100 ] && exit 255
             sleep 0.05
           done
           exit 0;;
      esac
    fi
    case "\${DEVHUB_FAKE_FORWARD:-bind}" in
      refuse) echo 'unix_listener: cannot bind: Address already in use' >&2; exit 255;;
      silent) exit 0;;
      # A master that already forwards this path answers the second request
      # with success and binds nothing, which is what OpenSSH does and what a
      # DevHub restarting onto a live master used to run into.
      *) remote="\${forward%%:*}"
         [ ! -f "$remote.fwd" ] || exit 0
         : > "$remote.fwd"
         exec python3 -c 'import socket,sys
sock = socket.socket(socket.AF_UNIX)
sock.bind(sys.argv[1].split(":", 1)[0])
sock.listen(1)' "$forward";;
    esac;;
  cancel)
    if [ "$direction" = "-L" ]; then
      port="\${forward#localhost:}"; port="\${port%%:*}"
      [ -f "\${control%/*}/L$port.pid" ] || { echo 'Cancel forwarding request failed.' >&2; exit 255; }
      kill "$(cat "\${control%/*}/L$port.pid")" 2>/dev/null || :
      rm -f "\${control%/*}/L$port" "\${control%/*}/L$port.pid"
      echo 'Cancel forwarding request accepted.'; exit 0
    fi
    remote="\${forward%%:*}"
    [ -f "$remote.fwd" ] || { echo 'Cancel forwarding request failed.' >&2; exit 255; }
    rm -f "$remote.fwd" "$remote"; echo 'Cancel forwarding request accepted.'; exit 0;;
esac
[ -n "$host" ] || { echo 'fake ssh: no host' >&2; exit 255; }
ts="\${DEVHUB_FAKE_TAILSCALE:-}"
# A host that is down: <dir>/down.
if [ -n "$ts" ] && [ -f "$ts/down" ]; then echo "ssh: connect to host $host port 22: Connection refused" >&2; exit 255; fi
# A master with no room for one more session, for a command that says what
# <dir>/crowded says.
if [ -n "$ts" ] && [ -f "$ts/crowded" ] && [ "$control" != none ] && [ -f "$marker" ]; then
  case "$1" in *"$(cat "$ts/crowded")"*) echo 'mux_client_request_session: session request failed: Session open refused by peer' >&2; exit 255;; esac
fi
if [ -n "$link" ] && { [ "$control" = none ] || [ ! -f "$marker" ]; }; then
  if [ -f "$link/unreachable" ]; then echo "ssh: connect to host $host port 22: Operation timed out" >&2; exit 255; fi
  if [ -f "$link/password" ]; then echo "alice@$host: Permission denied (publickey,password)." >&2; exit 255; fi
fi
authenticates=''
{ [ "$control" = none ] || [ ! -f "$marker" ]; } && authenticates=1
[ -z "$authenticates" ] || [ -z "\${DEVHUB_FAKE_BANNER:-}" ] || printf '%s\\n' "$DEVHUB_FAKE_BANNER" >&2
# <dir>/hold-open: an ssh that authenticates waits for <dir>/open-released,
# giving up (exit 255) after 10 s or once <dir> is gone, so a failed test
# leaves no loop.
if [ -n "$ts" ] && [ -n "$authenticates" ] && [ -f "$ts/hold-open" ]; then
  : > "$ts/open-waiting"
  held=0
  while [ ! -f "$ts/open-released" ] && [ -d "$ts" ] && [ "$held" -lt 500 ]; do held=$((held + 1)); sleep 0.02; done
  # Given up, not released: fail as a connection that never came up.
  [ -f "$ts/open-released" ] || { echo "fake ssh: the opening was never released" >&2; exit 255; }
fi
# <dir>/passed-stall: a check and its accept in one write, then silence.
if [ -n "$ts" ] && [ -n "$authenticates" ] && [ -f "$ts/passed-stall" ]; then
  printf '# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/passed\n# Authentication checked with Tailscale SSH.\n' >&2
  sleep 30
fi
if [ -n "$ts" ] && [ -n "$authenticates" ] && { [ -f "$ts/always" ] || [ ! -f "$ts/approved" ]; }; then
  n=$( (cat "$ts/prompts" 2>/dev/null || :) | wc -l | tr -d ' ')
  if [ -n "$hold" ]; then echo hold >> "$ts/prompts"; else echo open >> "$ts/prompts"; fi
  echo $$ >> "$ts/pids"
  printf '# Tailscale SSH requires an additional check.\\n# To authenticate, visit: https://login.tailscale.com/a/fake%s\\n' "$n" >&2
  waited=0
  limit=$(( \${DEVHUB_FAKE_READ_TIMEOUT:-45} * 20 ))
  while :; do
    if [ -f "$ts/always" ]; then
      if [ -f "$ts/approve" ] && rm "$ts/approve" 2>/dev/null; then break; fi
    elif [ -f "$ts/approved" ]; then break
    fi
    if [ -f "$ts/denied" ]; then echo 'tailscale: failed to fetch next SSH action' >&2; exit 255; fi
    if [ -f "$ts/drop" ]; then echo "Connection to $host port 22: Broken pipe" >&2; exit 255; fi
    if [ -f "$ts/reject" ]; then printf '# This machine is for the on-call rotation only.\\n' >&2; echo "Connection closed by 100.64.0.7 port 22" >&2; exit 255; fi
    if [ -f "$ts/vanish" ]; then echo "Connection closed by 100.64.0.7 port 22" >&2; exit 255; fi
    if [ -f "$ts/chatty" ]; then
      i=0
      while [ "$i" -lt 200 ]; do
        printf '# Tailscale SSH requires an additional check.\\n# To authenticate, visit: https://login.tailscale.com/a/fake%s-chatty%s-%s\\n' "$n" "$waited" "$i" >&2
        i=$((i+1))
      done
    fi
    if [ -f "$ts/noise" ] && rm "$ts/noise" 2>/dev/null; then
      i=0
      while [ "$i" -lt 300 ]; do
        echo "debug1: channel $i: chatter that is not a banner, padded to fill a line" >&2
        i=$((i+1))
      done
    fi
    if [ -f "$ts/reissue" ] && rm "$ts/reissue" 2>/dev/null; then
      printf '# Tailscale SSH requires an additional check.\\n# To authenticate, visit: https://login.tailscale.com/a/fake%s-again\\n' "$n" >&2
    fi
    if [ -z "$hold" ] && [ "$waited" -ge "$limit" ]; then echo "Connection to $host port 22 timed out" >&2; exit 255; fi
    [ -f "$ts/chatty" ] || sleep 0.05
    waited=$((waited+1))
  done
  echo '# Authentication checked with Tailscale SSH.' >&2
  # The approval was heard before the connection goes on: a person who
  # signs in reads the change while ssh is still finishing.
  [ -z "\${DEVHUB_FAKE_AFTER_APPROVAL:-}" ] || sleep "$DEVHUB_FAKE_AFTER_APPROVAL"
  # <dir>/lost-after: signed in, and then the server closes the connection.
  if [ -f "$ts/lost-after" ]; then echo "Connection closed by 100.64.0.7 port 22" >&2; exit 255; fi
  # <dir>/stall-after: signed in, and then nothing more is heard.
  if [ -f "$ts/stall-after" ]; then sleep 30; fi
elif [ -n "$ts" ] && [ -n "$authenticates" ]; then
  # Within the check period: told so, and let straight through.
  printf '# Authentication checked with Tailscale SSH.\\n# Time since last authentication: 1s\\n' >&2
fi
[ "$control" = none ] || { mkdir -p "\${control%/*}" && { [ -f "$marker" ] || echo 4242 > "$marker"; }; }
if [ -n "\${DEVHUB_FAKE_NO_ENV:-}" ]; then
  case "$1" in *env*) echo 'sh: env: not found' >&2; exit 127;; esac
fi
[ -z "$link" ] || [ "$control" = none ] || exec python3 -c '${FAKE_LINK}' "$link" "$marker" "$1"
exec /bin/sh -c "$1"
`;

/** A folder with the fake ssh in it, for a runtime's `sshPath` or a PATH: removed when the test file ends. */
export function fakeSshFolder(): string {
	const folder = makeTempDir("devhub-fake-ssh-");
	writeFileSync(join(folder, "ssh"), FAKE_SSH, { mode: 0o700 });
	return folder;
}
