package main

import (
	"os"
	"syscall"
	"testing"
)

// The peer of one end of a socket pair this process made is this process.
func TestPeerPidIsTheProcessThatConnected(t *testing.T) {
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer syscall.Close(fds[0])
	defer syscall.Close(fds[1])
	pid, err := peerPid(fds[0])
	if err != nil {
		t.Fatal(err)
	}
	if pid != os.Getpid() {
		t.Fatalf("peer pid %d, want %d", pid, os.Getpid())
	}
}

// A descriptor that is no socket is said, not taken for a peer.
func TestPeerPidRefusesWhatIsNoSocket(t *testing.T) {
	file, err := os.CreateTemp(t.TempDir(), "peer")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if _, err := peerPid(int(file.Fd())); err == nil {
		t.Fatal("a file was read as a socket's peer")
	}
}
