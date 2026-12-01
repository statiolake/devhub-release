/**
 * The fake `ssh` the remote runtime's tests run against (`ssh.test.ts`), and
 * the container toolchain's over a host (`container.test.ts`). Not a test
 * file: vitest does not collect it; a fixture (script text), so the scan of
 * the programs DevHub runs (`bundledBinaries.test.ts`) skips it.
 */

/**
 * An `ssh` that never leaves this machine.
 *
 * It reads the argv DevHub composes — the `-o` pairs, the host, the `--`, and
 * the one word that is the remote command line — and runs that word with
 * `/bin/sh -c`, which is exactly what a real sshd's login shell does with it.
 * `-tt` is accepted and ignored, because there is no tty to force here.
 * `-O check` and `-O exit` touch and remove a file named after the control
 * path, so the master's lifecycle is observable without a master.
 */
export const FAKE_SSH = `#!/bin/sh
[ -z "$DEVHUB_FAKE_SSH_LOG" ] || printf '%s\\n' "$*" >> "$DEVHUB_FAKE_SSH_LOG"
control=''
operation=''
forward=''
direction=''
host=''
while [ $# -gt 0 ]; do
  case "$1" in
    -o) case "$2" in ControlPath=*) control="\${2#ControlPath=}"; control="\${control#\\"}"; control="\${control%\\"}";; esac; shift 2;;
    -O) operation="$2"; shift 2;;
    -R) forward="$2"; direction=-R; shift 2;;
    -L) forward="$2"; direction=-L; shift 2;;
    -tt|-T|-q) shift;;
    --) shift; break;;
    *) host="$1"; shift;;
  esac
done
marker="\${control%/*}/fake-master"
case "$operation" in
  check) [ -f "$marker" ] || { echo 'No ControlPath specified' >&2; exit 255; }
         echo "Master running (pid=$(cat "$marker"))"; exit 0;;
  exit)  rm -f "$marker"; echo 'Exit request sent.'; exit 0;;
  forward)
    if [ "$direction" = "-L" ]; then
      # <port>:<remote socket>. A real listener on the port, because the
      # runtime checks its own forward by connecting to it -- which is the
      # whole point of that check and would be untested against a stub.
      port="\${forward%%:*}"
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
      port="\${forward%%:*}"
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
mkdir -p "\${control%/*}" && { [ -f "$marker" ] || echo 4242 > "$marker"; }
if [ -n "\${DEVHUB_FAKE_NO_ENV:-}" ]; then
  case "$1" in *env*) echo 'sh: env: not found' >&2; exit 127;; esac
fi
exec /bin/sh -c "$1"
`;
