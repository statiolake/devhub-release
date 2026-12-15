package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
)

// The pane a `devhub` runs in is found by its controlling terminal: run under
// a terminal of its own (python's pty.spawn makes one and makes it the
// child's controlling terminal), with every stream of its own redirected
// away from it, it still names that terminal.
func TestControllingTerminalNamesThePty(t *testing.T) {
	if os.Getenv("DEVHUB_CTTY_CHILD") == "1" {
		tty, _ := os.Readlink("/proc/self/fd/0")
		fmt.Printf("stdin=%s ctty=%s\n", tty, controllingTerminal())
		return
	}
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("python3 makes the terminal here; none on PATH")
	}
	child := os.Args[0] + " -test.run=^TestControllingTerminalNamesThePty$ </dev/null 2>/dev/null"
	cmd := exec.Command(python, "-c", "import pty,sys; pty.spawn(['/bin/sh','-c',sys.argv[1]])", child)
	cmd.Env = append(os.Environ(), "DEVHUB_CTTY_CHILD=1")
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	line := ""
	for _, one := range strings.Split(strings.ReplaceAll(string(out), "\r", ""), "\n") {
		if strings.HasPrefix(one, "stdin=") {
			line = one
		}
	}
	// stdin is /dev/null; the controlling terminal is the pty's slave.
	if !strings.HasPrefix(line, "stdin=/dev/null ctty=/dev/pts/") {
		t.Fatalf("got %q", line)
	}
}

func TestNoControllingTerminalIsEmpty(t *testing.T) {
	if os.Getenv("DEVHUB_CTTY_CHILD") == "2" {
		fmt.Printf("ctty=%s\n", controllingTerminal())
		return
	}
	cmd := exec.Command("setsid", os.Args[0], "-test.run=^TestNoControllingTerminalIsEmpty$")
	cmd.Env = append(os.Environ(), "DEVHUB_CTTY_CHILD=2")
	out, err := cmd.Output()
	if err != nil {
		t.Skipf("setsid: %v", err)
	}
	if !strings.Contains(string(out), "ctty=\n") {
		t.Fatalf("got %q", out)
	}
}
