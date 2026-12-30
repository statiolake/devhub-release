package main

import "syscall"

// SOL_LOCAL and LOCAL_PEERPID (<sys/un.h>): the pid of the process that
// connected a Unix socket, as the kernel recorded it at connect(). The
// standard library names neither.
const (
	solLocal     = 0
	localPeerPid = 0x002
)

func peerPid(fd int) (int, error) {
	return syscall.GetsockoptInt(fd, solLocal, localPeerPid)
}
