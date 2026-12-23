package main

import "syscall"

// peerPid is the pid of the process that connected to the Unix socket at
// `fd`, as the kernel recorded it at connect(): SO_PEERCRED's ucred.pid.
func peerPid(fd int) (int, error) {
	credentials, err := syscall.GetsockoptUcred(fd, syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	if err != nil {
		return 0, err
	}
	return int(credentials.Pid), nil
}
