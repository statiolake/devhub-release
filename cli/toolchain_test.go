package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net"
	"strings"
	"testing"
	"time"
)

// fakeToolchain answers a toolchain request as the app does: the frames of
// `before`, then the command's stdin asked for and read to its end, then the
// frames of `reply`. With no `reply` the stdin is never asked for, and nothing
// of it may come.
func fakeToolchain(t *testing.T, socket string, before []string, reply func(stdin string) []string) (request func() map[string]any) {
	t.Helper()
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	seen := make(chan map[string]any, 1)
	go func() {
		connection, err := listener.Accept()
		if err != nil {
			return
		}
		defer connection.Close()
		reader := bufio.NewReader(connection)
		line, _ := reader.ReadBytes('\n')
		var asked map[string]any
		_ = json.Unmarshal(line, &asked)
		seen <- asked
		say := func(frames ...string) {
			for _, frame := range frames {
				connection.Write([]byte(frame + "\n"))
			}
		}
		say(before...)
		// Long enough for a command that sends its stdin unasked to have.
		connection.SetReadDeadline(time.Now().Add(100 * time.Millisecond))
		if line, _ := reader.ReadBytes('\n'); len(line) > 0 {
			t.Errorf("%s was sent before it was asked for", line)
		}
		connection.SetReadDeadline(time.Time{})
		if reply == nil {
			return
		}
		say(`{"stdin":true}`)
		var stdin bytes.Buffer
		for {
			line, err := reader.ReadBytes('\n')
			if err != nil {
				return
			}
			var input map[string]any
			_ = json.Unmarshal(line, &input)
			if input["stdinEnd"] == true {
				break
			}
			decoded, _ := base64.StdEncoding.DecodeString(input["stdin"].(string))
			stdin.Write(decoded)
		}
		say(reply(stdin.String())...)
	}()
	return func() map[string]any { return <-seen }
}

func b64(text string) string { return base64.StdEncoding.EncodeToString([]byte(text)) }

func TestToolchainKeepsStreamsApartAndPassesStatusAndStdin(t *testing.T) {
	socket := shortSocket(t)
	asked := fakeToolchain(t, socket, nil, func(stdin string) []string {
		return []string{
			`{"stdout":"` + b64("out:"+stdin) + `"}`,
			`{"stderr":"` + b64("err\n") + `"}`,
			`{"stdout":"` + b64("\x00more") + `"}`,
			`{"ok":true,"code":7}`,
		}
	})
	env := localEnv(socket)
	env["DEVHUB_ORIGIN"] = "local\tws1\tnone"
	code, stdout, stderr := run(t, []string{"toolchain", "--", "sh", "-c", "a && b", ";"}, env, "piped", false)
	if code != 7 || stdout != "out:piped\x00more" || stderr != "err\n" {
		t.Fatalf("code %d stdout %q stderr %q", code, stdout, stderr)
	}
	want := map[string]any{"kind": "toolchain", "argv": []any{"sh", "-c", "a && b", ";"}, "cwd": "/work/repo", "origin": "local\tws1\tnone"}
	if got := asked(); !jsonEqual(got, want) {
		t.Errorf("sent %v, want %v", got, want)
	}
}

func TestToolchainHeldWhileDevhubStartsIsSaidOnStderr(t *testing.T) {
	socket := shortSocket(t)
	fakeToolchain(t, socket, []string{`{"held":true}`}, func(stdin string) []string {
		return []string{`{"stdout":"` + b64("out:"+stdin) + `"}`, `{"ok":true,"code":0}`}
	})
	code, stdout, stderr := run(t, []string{"toolchain", "--", "ls"}, localEnv(socket), "piped", false)
	if code != 0 || stdout != "out:piped" || !strings.Contains(stderr, "起動を待っています") {
		t.Fatalf("code %d stdout %q stderr %q", code, stdout, stderr)
	}
}

func TestToolchainRefusalIsPrintedAndExits1(t *testing.T) {
	socket := shortSocket(t)
	fakeToolchain(t, socket, []string{`{"ok":false,"message":"/work/repo is not inside any open DevHub workspace"}`}, nil)
	code, stdout, stderr := run(t, []string{"toolchain", "--", "ls"}, localEnv(socket), "piped", false)
	if code != 1 || stdout != "" || !strings.Contains(stderr, "not inside any open DevHub workspace") {
		t.Fatalf("code %d stdout %q stderr %q", code, stdout, stderr)
	}
}

func TestToolchainConnectionLostBeforeTheEndIsAFailure(t *testing.T) {
	socket := shortSocket(t)
	fakeToolchain(t, socket, []string{`{"stdout":"` + b64("partial") + `"}`}, nil)
	code, stdout, stderr := run(t, []string{"toolchain", "--", "ls"}, localEnv(socket), "", false)
	if code != 1 || stdout != "partial" || !strings.Contains(stderr, "コマンドが終わる前に DevHub が接続を閉じました") {
		t.Fatalf("code %d stdout %q stderr %q", code, stdout, stderr)
	}
}

func TestToolchainWithoutACommandIsRefusedAsUsage(t *testing.T) {
	code, _, stderr := run(t, []string{"toolchain"}, map[string]string{}, "", false)
	if code != 2 || !strings.Contains(stderr, "ツールチェーンでコマンドを実行します") {
		t.Fatalf("code %d stderr %q", code, stderr)
	}
}
