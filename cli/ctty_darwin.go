package main

import (
	"os"
	"os/exec"
	"strconv"
	"strings"
)

// controllingTerminal is the path of this process's controlling terminal
// (`/dev/ttys005`), as tmux names a pane's (`#{pane_tty}`); "" when it has
// none. macOS has no /proc: ps reads the kernel's (kinfo_proc e_tdev).
func controllingTerminal() string {
	out, err := exec.Command("/bin/ps", "-o", "tty=", "-p", strconv.Itoa(os.Getpid())).Output()
	if err != nil {
		return ""
	}
	name := strings.TrimSpace(string(out))
	if name == "" || strings.HasPrefix(name, "?") {
		return ""
	}
	return "/dev/" + name
}
