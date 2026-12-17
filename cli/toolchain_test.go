package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net"
	"strings"
	"testing"
)

// fakeToolchain answers a toolchain request as the app does: frames, in order,
// after reading the request and the command's stdin to its end.
func fakeToolchain(t *testing.T, socket string, reply func(request map[string]any, stdin string) []string) (request func() map[string]any) {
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
		for _, frame := range reply(asked, stdin.String()) {
			connection.Write([]byte(frame + "\n"))
		}
	}()
	return func() map[string]any { return <-seen }
}

func b64(text string) string { return base64.StdEncoding.EncodeToString([]byte(text)) }

func TestToolchainKeepsStreamsApartAndPassesStatusAndStdin(t *testing.T) {
	socket := shortSocket(t)
	asked := fakeToolchain(t, socket, func(_ map[string]any, stdin string) []string {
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

func TestToolchainRefusalIsPrintedAndExits1(t *testing.T) {
	socket := shortSocket(t)
	fakeToolchain(t, socket, func(map[string]any, string) []string {
		return []string{`{"ok":false,"message":"/work/repo is not inside any open DevHub workspace"}`}
	})
	code, stdout, stderr := run(t, []string{"toolchain", "--", "ls"}, localEnv(socket), "", false)
	if code != 1 || stdout != "" || !strings.Contains(stderr, "not inside any open DevHub workspace") {
		t.Fatalf("code %d stdout %q stderr %q", code, stdout, stderr)
	}
}

func TestToolchainConnectionLostBeforeTheEndIsAFailure(t *testing.T) {
	socket := shortSocket(t)
	fakeToolchain(t, socket, func(map[string]any, string) []string {
		return []string{`{"stdout":"` + b64("partial") + `"}`}
	})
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
