package main

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// fakeClipboard is a DevHub whose clipboard is a string.
func fakeClipboard(t *testing.T, socket string, refusePaste string) (*sync.Mutex, *string, func() []map[string]any) {
	var mu sync.Mutex
	text := "from the Mac"
	requests := fakeDevhub(t, socket, func(request map[string]any) map[string]any {
		mu.Lock()
		defer mu.Unlock()
		switch request["kind"] {
		case RequestClipboardCopy:
			text = request["text"].(string)
			return map[string]any{"ok": true, "message": ""}
		case RequestClipboardPaste:
			if refusePaste != "" {
				return map[string]any{"ok": false, "message": refusePaste}
			}
			return map[string]any{"ok": true, "message": "", "data": map[string]any{"text": text}}
		}
		return map[string]any{"ok": false, "message": "not a clipboard request"}
	})
	return &mu, &text, requests
}

func hostEnv(socket string) map[string]string {
	return map[string]string{"DEVHUB_CONTROL_SOCKET": socket, "DEVHUB_MACHINE": "ssh:box"}
}

func TestClipboardCopyAndPasteRoundTrip(t *testing.T) {
	socket := shortSocket(t)
	_, text, requests := fakeClipboard(t, socket, "")
	code, stdout, stderr := run(t, []string{"clipboard", "copy"}, hostEnv(socket), "yanked\nlines\n", false)
	if code != 0 || stdout != "" || stderr != "" {
		t.Fatalf("copy: %d %q %q", code, stdout, stderr)
	}
	if *text != "yanked\nlines\n" {
		t.Fatalf("the Mac's clipboard is %q", *text)
	}
	code, stdout, stderr = run(t, []string{"clipboard", "paste", "--register", "*"}, hostEnv(socket), "", true)
	if code != 0 || stdout != "yanked\nlines\n" || stderr != "" {
		t.Fatalf("paste: %d %q %q", code, stdout, stderr)
	}
	seen := requests()
	if len(seen) != 2 || seen[0]["machine"] != nil || seen[1]["kind"] != RequestClipboardPaste || seen[1]["text"] != nil {
		t.Fatalf("requests: %v", seen)
	}
}

func TestClipboardMovesSixteenMiBAndRefusesMore(t *testing.T) {
	socket := shortSocket(t)
	_, text, requests := fakeClipboard(t, socket, "")
	big := strings.Repeat("0123456789abcdef", MaxClipboardBytes/16)
	if code, _, stderr := run(t, []string{"clipboard", "copy"}, hostEnv(socket), big, false); code != 0 {
		t.Fatalf("16 MiB: %d %s", code, stderr)
	}
	if len(*text) != MaxClipboardBytes {
		t.Fatalf("got %d bytes", len(*text))
	}
	if code, stdout, _ := run(t, []string{"clipboard", "paste"}, hostEnv(socket), "", true); code != 0 || stdout != big {
		t.Fatalf("16 MiB back: %d, %d bytes", code, len(stdout))
	}
	requests()
	code, _, stderr := run(t, []string{"clipboard", "copy"}, hostEnv(socket), big+"x", false)
	if code != 1 || !strings.Contains(stderr, "16 MB を超えている") {
		t.Fatalf("over: %d %q", code, stderr)
	}
	if seen := requests(); len(seen) != 0 {
		t.Fatalf("an oversized copy was sent: %d requests", len(seen))
	}
}

func TestClipboardSaysWhatDevhubRefused(t *testing.T) {
	socket := shortSocket(t)
	fakeClipboard(t, socket, "pasting from hosts is off")
	code, stdout, stderr := run(t, []string{"clipboard", "--as", "pbpaste"}, hostEnv(socket), "", true)
	if code != 1 || stdout != "" || stderr != "devhub: clipboard: pasting from hosts is off\n" {
		t.Fatalf("%d %q %q", code, stdout, stderr)
	}
}

func TestClipboardStartsNothing(t *testing.T) {
	socket := shortSocket(t)
	env := localEnv(socket)
	env[LaunchCommandVariable] = `["/bin/sh","-c","touch ` + socket + `.launched"]`
	code, _, stderr := run(t, []string{"clipboard", "paste"}, env, "", true)
	if code != 1 || !strings.Contains(stderr, "動いていません") {
		t.Fatalf("%d %q", code, stderr)
	}
	if _, err := os.Stat(socket + ".launched"); err == nil {
		t.Fatal("a clipboard command started DevHub")
	}
	code, _, stderr = run(t, []string{"clipboard", "copy"}, map[string]string{}, "x", false)
	if code != 1 || !strings.Contains(stderr, "DEVHUB_CONTROL_SOCKET") {
		t.Fatalf("%d %q", code, stderr)
	}
}

func TestClipboardRefusesWordsItDoesNotKnow(t *testing.T) {
	code, _, stderr := run(t, []string{"clipboard", "copy", "--fast"}, map[string]string{}, "", false)
	if code != 2 || !strings.Contains(stderr, "'--fast' は付けられません") {
		t.Fatalf("%d %q", code, stderr)
	}
	// `devhub clipboard` alone is still a path to open.
	if isClipboardCommand([]string{"clipboard"}) || isClipboardCommand([]string{"clipboard", "notes.md"}) {
		t.Fatal("a file named clipboard is no longer opened")
	}
}

// The tools' command lines, as an editor's provider, tmux bindings and scripts
// run them.
func TestClipboardToolsAsTheyAreRun(t *testing.T) {
	directory := t.TempDir()
	file := filepath.Join(directory, "f.txt")
	os.WriteFile(file, []byte("file text"), 0o644)
	for _, c := range []struct {
		tool     string
		args     []string
		terminal bool
		want     ClipboardOp
	}{
		{"pbcopy", nil, false, ClipboardOp{Op: "copy"}},
		{"pbpaste", []string{"-Prefer", "txt"}, true, ClipboardOp{Op: "paste"}},
		{"xclip", []string{"-quiet", "-i", "-selection", "clipboard"}, false, ClipboardOp{Op: "copy"}},
		{"xclip", []string{"-o", "-selection", "clipboard"}, true, ClipboardOp{Op: "paste"}},
		{"xclip", []string{"-sel", "c", "-o"}, true, ClipboardOp{Op: "paste"}},
		{"xclip", []string{"-selection", "primary", "-rmlastnl"}, false, ClipboardOp{Op: "copy", TrimNewline: true}},
		{"xclip", []string{"-o", "-t", "TARGETS"}, true, ClipboardOp{Print: textTargets}},
		{"xclip", []string{file}, true, ClipboardOp{Op: "copy", Text: "file text", Given: true}},
		{"xclip", []string{"-selection", "c", "-"}, false, ClipboardOp{Op: "copy"}},
		{"xsel", []string{"-t", "500", "-o"}, true, ClipboardOp{Op: "paste"}},
		{"xsel", []string{"--nodetach", "-i", "-b"}, false, ClipboardOp{Op: "copy"}},
		{"xsel", []string{"-o", "-b"}, true, ClipboardOp{Op: "paste"}},
		{"xsel", []string{"-ob"}, true, ClipboardOp{Op: "paste"}},
		{"xsel", []string{"-b"}, false, ClipboardOp{Op: "copy"}},
		{"xsel", []string{"-b"}, true, ClipboardOp{Op: "paste"}},
		{"xsel", []string{"-ab"}, false, ClipboardOp{Op: "copy", Append: true}},
		{"xsel", []string{"-bc"}, true, ClipboardOp{Op: "copy", Given: true}},
		{"wl-copy", []string{"--foreground", "--type", "text/plain"}, false, ClipboardOp{Op: "copy"}},
		{"wl-copy", []string{"-n", "hello", "world"}, true, ClipboardOp{Op: "copy", TrimNewline: true, Text: "hello world", Given: true}},
		{"wl-copy", []string{"--clear"}, true, ClipboardOp{Op: "copy", Given: true}},
		{"wl-paste", []string{"--no-newline"}, true, ClipboardOp{Op: "paste"}},
		{"wl-paste", nil, true, ClipboardOp{Op: "paste", AddNewline: true}},
		{"wl-paste", []string{"-p", "-t", "text/plain;charset=utf-8"}, true, ClipboardOp{Op: "paste", AddNewline: true}},
	} {
		got, err := ParseClipboard(append([]string{"--as", c.tool, "--"}, c.args...), c.terminal)
		if err != nil || got != c.want {
			t.Errorf("%s %v: %+v, %v; want %+v", c.tool, c.args, got, err, c.want)
		}
	}
	for _, c := range [][]string{
		{"xclip", "-", "a.txt"},
		{"xclip", "-o", "-t", "image/png"},
		{"wl-paste", "-t", "image/png"},
		{"wl-paste", "--watch", "cat"},
		{"xsel", "-i", "-o"},
		{"nope"},
	} {
		if _, err := ParseClipboard(append([]string{"--as"}, c...), true); err == nil {
			t.Errorf("%v was taken", c)
		}
	}
}

func TestClipboardToolsTalkToDevhub(t *testing.T) {
	socket := shortSocket(t)
	_, text, _ := fakeClipboard(t, socket, "")
	env := hostEnv(socket)
	run(t, []string{"clipboard", "--as", "wl-copy", "--", "-n", "one"}, env, "", true)
	if *text != "one" {
		t.Fatalf("wl-copy: %q", *text)
	}
	run(t, []string{"clipboard", "--as", "xsel", "--", "-a"}, env, " two", false)
	if *text != "one two" {
		t.Fatalf("xsel -a: %q", *text)
	}
	if _, stdout, _ := run(t, []string{"clipboard", "--as", "wl-paste"}, env, "", true); stdout != "one two\n" {
		t.Fatalf("wl-paste: %q", stdout)
	}
	if _, stdout, _ := run(t, []string{"clipboard", "--as", "xclip", "--", "-f"}, env, "three\n", false); stdout != "three\n" || *text != "three\n" {
		t.Fatalf("xclip -f: %q %q", stdout, *text)
	}
	run(t, []string{"clipboard", "--as", "xclip", "--", "-rmlastnl"}, env, "four\n", false)
	if *text != "four" {
		t.Fatalf("xclip -rmlastnl: %q", *text)
	}
}
