package main

// The peer of a socket of DevHub's (its SSH agent's, or the control socket, to
// tell which Agent asks): `devhub __peer`, started by DevHub with the
// connection it accepted as file descriptor 3, prints the pid of the process
// that connected (one line, the number) and exits 0. Node has no call for the
// peer's credentials of a Unix socket
// (apps/desktop/src/main/secrets/ssh/sshPeer.ts, docs/decisions/secrets.md
// record 11).
//
// Nothing is read from or written to the socket, and its flags are left as
// they are: the connection goes on in DevHub. A descriptor that is no Unix
// socket, or a kernel that does not say, is exit 1 with the reason on stderr.

import (
	"fmt"
	"io"
	"strconv"
)

// PeerCommand: testdata/known.json holds the app to it.
const PeerCommand = "__peer"

// The first descriptor after stdio.
const peerDescriptor = 3

func peerMain(stdout io.Writer, stderr io.Writer) int {
	pid, err := peerPid(peerDescriptor)
	if err != nil {
		fmt.Fprintf(stderr, "devhub __peer: the process that connected to descriptor %d cannot be read: %v\n", peerDescriptor, err)
		return 1
	}
	if pid <= 0 {
		fmt.Fprintf(stderr, "devhub __peer: the kernel named no process for descriptor %d (pid %d)\n", peerDescriptor, pid)
		return 1
	}
	fmt.Fprintln(stdout, strconv.Itoa(pid))
	return 0
}
