package main

import (
	"os"
	"strconv"
	"strings"
	"syscall"
)

// controllingTerminal is the path of this process's controlling terminal
// (`/dev/pts/3`), as tmux names a pane's (`#{pane_tty}`); "" when it has
// none. Read from the kernel (`/proc/self/stat`, tty_nr), not from stdio,
// so a `devhub` with every stream redirected still knows its pane.
func controllingTerminal() string {
	stat, err := os.ReadFile("/proc/self/stat")
	if err != nil {
		return ""
	}
	// The command name may hold spaces and parentheses: the fields that
	// follow start after the last ')'. state ppid pgrp session tty_nr.
	text := string(stat)
	end := strings.LastIndexByte(text, ')')
	if end < 0 {
		return ""
	}
	fields := strings.Fields(text[end+1:])
	if len(fields) < 5 {
		return ""
	}
	device, err := strconv.ParseUint(fields[4], 10, 64)
	if err != nil || device == 0 {
		return ""
	}
	return deviceNamed(device, "/dev/pts")
}

// deviceNamed is the entry of dir whose device number is device.
func deviceNamed(device uint64, dir string) string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	for _, entry := range entries {
		path := dir + "/" + entry.Name()
		var info syscall.Stat_t
		if syscall.Stat(path, &info) == nil && uint64(info.Rdev) == device {
			return path
		}
	}
	return ""
}
