package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// serve gives each connection to a control socket at socketPath to answer, until
// the test is over.
func serve(t *testing.T, socketPath string, answer func(net.Conn)) {
	t.Helper()
	listener, err := net.Listen("unix", socketPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	go func() {
		for {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer connection.Close()
				answer(connection)
			}()
		}
	}()
}

// fakeDevhub answers the control socket the way the app does. answer sees every
// request but pings.
func fakeDevhub(t *testing.T, socketPath string, answer func(map[string]any) map[string]any) (requests func() []map[string]any) {
	t.Helper()
	seen := make(chan map[string]any, 64)
	serve(t, socketPath, func(connection net.Conn) {
		reader := bufio.NewReader(connection)
		for {
			line, err := reader.ReadBytes('\n')
			if err != nil {
				return
			}
			var request map[string]any
			_ = json.Unmarshal(line, &request)
			if request["kind"] == "ping" {
				connection.Write([]byte("{\"ok\":true,\"message\":\"pong\"}\n"))
				return
			}
			seen <- request
			replied := answer(request)
			reply, _ := json.Marshal(replied)
			connection.Write(append(reply, '\n'))
			// Open for the request again only when the answer asks for the
			// piped text or the files.
			if replied["stdin"] != true && replied["files"] == nil {
				return
			}
		}
	})
	return func() []map[string]any {
		var all []map[string]any
		for {
			select {
			case request := <-seen:
				all = append(all, request)
			default:
				return all
			}
		}
	}
}

func shortSocket(t *testing.T) string {
	// sun_path is short on macOS; t.TempDir() can be too long for it.
	directory, err := os.MkdirTemp("", "dh")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(directory) })
	return filepath.Join(directory, "control.sock")
}

func run(t *testing.T, argv []string, env map[string]string, stdin string, terminal bool) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := Run(argv, env, IO{
		Stdin: strings.NewReader(stdin), StdinTerminal: terminal,
		Stdout: &stdout, Stderr: &stderr,
		Cwd: "/work/repo", Home: "/home/u", TempDir: t.TempDir(),
	}, nil)
	return code, stdout.String(), stderr.String()
}

func localEnv(socket string) map[string]string {
	return map[string]string{ControlSocketVariable: socket, LaunchCommandVariable: `["/bin/false"]`}
}

func TestOpenCarriesThePane(t *testing.T) {
	socket := shortSocket(t)
	requests := fakeDevhub(t, socket, func(map[string]any) map[string]any {
		return map[string]any{"ok": true, "message": "Opened a.txt."}
	})
	env := localEnv(socket)
	env[OriginVariable] = "local\tws1\tnone"
	code, stdout, _ := run(t, []string{"-g", "a.txt:3"}, env, "", true)
	if code != 0 || stdout != "Opened a.txt.\n" {
		t.Fatalf("code %d stdout %q", code, stdout)
	}
	got := requests()[0]
	want := map[string]any{"kind": "open", "path": "/work/repo/a.txt", "cwd": "/work/repo", "origin": "local\tws1\tnone", "position": map[string]any{"line": 3.0, "column": 1.0}}
	if !jsonEqual(got, want) {
		t.Errorf("sent %v, want %v", got, want)
	}
}

func TestWaitReturnsOnceTheMarkerGoes(t *testing.T) {
	socket := shortSocket(t)
	requests := fakeDevhub(t, socket, func(request map[string]any) map[string]any {
		if marker, ok := request["waitMarkerPath"].(string); ok && request["kind"] == "open" {
			go func() { time.Sleep(300 * time.Millisecond); os.Remove(marker) }()
		}
		return map[string]any{"ok": true, "message": "ignored"}
	})
	code, stdout, stderr := run(t, []string{"--wait", "/w/COMMIT_EDITMSG"}, localEnv(socket), "", true)
	if code != 0 || stdout != "" {
		t.Fatalf("code %d stdout %q stderr %q", code, stdout, stderr)
	}
	sent := requests()
	if len(sent) != 2 || sent[1]["kind"] != "wait-ended" || sent[1]["waitMarkerPath"] != sent[0]["waitMarkerPath"] {
		t.Errorf("sent %v", sent)
	}
	if _, err := os.Stat(filepath.Dir(sent[0]["waitMarkerPath"].(string))); !os.IsNotExist(err) {
		t.Errorf("the marker's directory is still there")
	}
}

func TestWaitFailsWhenDevhubGoes(t *testing.T) {
	socket := shortSocket(t)
	var listener net.Listener
	listener, _ = net.Listen("unix", socket)
	go func() {
		connection, _ := listener.Accept()
		bufio.NewReader(connection).ReadBytes('\n')
		connection.Write([]byte("{\"ok\":true,\"message\":\"\"}\n"))
		connection.Close()
		listener.Close() // DevHub quits with the file still open
	}()
	code, _, stderr := run(t, []string{"-w", "/w/x"}, localEnv(socket), "", true)
	if code != 1 || !strings.Contains(stderr, "ファイルが開いたまま止まった") {
		t.Errorf("code %d stderr %q", code, stderr)
	}
}

func TestStdinIsSpooledAndOpened(t *testing.T) {
	socket := shortSocket(t)
	var spooled string
	fakeDevhub(t, socket, func(request map[string]any) map[string]any {
		text, _ := os.ReadFile(request["path"].(string))
		spooled = string(text)
		return map[string]any{"ok": true, "message": "ok"}
	})
	if code, _, _ := run(t, []string{"-"}, localEnv(socket), "hello\n", false); code != 0 || spooled != "hello\n" {
		t.Errorf("code %d spooled %q", code, spooled)
	}
	if code, _, stderr := run(t, []string{"-"}, localEnv(socket), "", true); code != 2 || !strings.Contains(stderr, "何も渡されていません") {
		t.Errorf("code %d stderr %q", code, stderr)
	}
}

func TestTellSendsTheWordsAndPrintsJSON(t *testing.T) {
	socket := shortSocket(t)
	requests := fakeDevhub(t, socket, func(request map[string]any) map[string]any {
		if _, piped := request["stdin"]; !piped {
			return map[string]any{"ok": false, "stdin": true, "message": "send stdin"}
		}
		return map[string]any{"ok": true, "message": "Sent.", "json": true, "data": map[string]any{"agent": "a1"}}
	})
	env := localEnv(socket)
	env[MachineVariable] = "ssh:box"
	code, stdout, _ := run(t, []string{"--tell", "--json", "agent", "send", "a1", "--text", "-"}, env, "long text\n", false)
	if code != 0 || stdout != "{\n  \"ok\": true,\n  \"agent\": \"a1\"\n}\n" {
		t.Fatalf("code %d stdout %q", code, stdout)
	}
	words := []any{"--json", "agent", "send", "a1", "--text", "-"}
	sent := requests()
	first := map[string]any{"kind": "tell", "argv": words, "cwd": "/work/repo", "home": "/home/u"}
	second := map[string]any{"kind": "tell", "argv": words, "cwd": "/work/repo", "home": "/home/u", "stdin": "long text\n"}
	if len(sent) != 2 || !jsonEqual(sent[0], first) || !jsonEqual(sent[1], second) {
		t.Errorf("sent %v", sent)
	}
}

// Its stdin is a pipe nobody closes.
func TestTellReadsNoStdinUnlessAsked(t *testing.T) {
	socket := shortSocket(t)
	requests := fakeDevhub(t, socket, func(map[string]any) map[string]any {
		return map[string]any{"ok": true, "message": "2 agents", "json": false}
	})
	blocking, _ := io.Pipe()
	var stdout bytes.Buffer
	code := Run([]string{"--tell", "agent", "list"}, localEnv(socket), IO{
		Stdin: blocking, Stdout: &stdout, Stderr: io.Discard,
		Cwd: "/w", Home: "/h", TempDir: t.TempDir(),
	}, nil)
	if code != 0 || stdout.String() != "2 agents\n" || len(requests()) != 1 {
		t.Errorf("code %d stdout %q", code, stdout.String())
	}
}

func TestTellRefusals(t *testing.T) {
	socket := shortSocket(t)
	fakeDevhub(t, socket, func(request map[string]any) map[string]any {
		switch request["argv"].([]any)[0] {
		case "nope":
			return map[string]any{"ok": false, "usage": true, "message": "unknown subcommand nope."}
		case "agent":
			return map[string]any{"ok": false, "stdin": true, "message": "send stdin"}
		}
		return map[string]any{"ok": false, "json": true, "message": "no such agent."}
	})
	code, _, stderr := run(t, []string{"--tell", "nope"}, localEnv(socket), "", true)
	if code != 2 || stderr != "devhub: --tell: unknown subcommand nope.\n"+Hint+"\n" {
		t.Errorf("code %d stderr %q", code, stderr)
	}
	code, stdout, stderr := run(t, []string{"--tell", "--json", "read", "x"}, localEnv(socket), "", true)
	if code != 1 || stdout != "{\"ok\":false,\"error\":\"no such agent.\"}\n" || stderr != "no such agent.\n" {
		t.Errorf("code %d stdout %q stderr %q", code, stdout, stderr)
	}
	code, _, stderr = run(t, []string{"--tell", "agent", "send", "a", "--text", "-"}, localEnv(socket), "", true)
	if code != 2 || !strings.Contains(stderr, "何も渡されていません") {
		t.Errorf("code %d stderr %q", code, stderr)
	}
}

func TestLaunchesDevhubWhenNothingAnswers(t *testing.T) {
	socket := shortSocket(t)
	started := false
	launcher := systemLauncher(socket)
	launcher.Description = "test"
	said := 0
	launcher.Waiting = func() { said++ }
	launcher.CannotStart = func(reason string) string { return reason }
	launcher.Open = func() error {
		started = true
		fakeDevhub(t, socket, func(map[string]any) map[string]any { return map[string]any{"ok": true, "message": "up"} })
		return nil
	}
	launcher.Pause = func(time.Duration, <-chan error) error { time.Sleep(10 * time.Millisecond); return nil }
	response, err := SendOrLaunch(func() (Response, error) { return Ask(socket, Request{Kind: "activate"}) }, launcher)
	if err != nil || !started || said != 1 || response.Message != "up" {
		t.Errorf("started %v said %d response %+v err %v", started, said, response, err)
	}
}

// startingDevhub is a DevHub still starting: it says it holds a request, then
// answers it once started is closed. A ping says that it is starting.
func startingDevhub(t *testing.T, socketPath string, started <-chan struct{}) {
	t.Helper()
	serve(t, socketPath, func(connection net.Conn) {
		line, err := bufio.NewReader(connection).ReadBytes('\n')
		if err != nil {
			return
		}
		if bytes.Contains(line, []byte(`"ping"`)) {
			connection.Write([]byte("{\"ok\":true,\"message\":\"DevHub is starting.\",\"starting\":true}\n"))
			return
		}
		connection.Write([]byte("{\"held\":true}\n"))
		<-started
		connection.Write([]byte("{\"ok\":true,\"message\":\"up\",\"data\":{\"text\":\"copied\"}}\n"))
	})
}

func TestARequestHeldWhileDevhubStartsIsSaidOnceAndAnswered(t *testing.T) {
	socket := shortSocket(t)
	started := make(chan struct{})
	startingDevhub(t, socket, started)
	time.AfterFunc(100*time.Millisecond, func() { close(started) })
	code, stdout, stderr := run(t, []string{"--tell", "agent", "list"}, localEnv(socket), "", true)
	if code != 0 || stdout != "up\n" || strings.Count(stderr, "起動を待っています") != 1 {
		t.Errorf("code %d stdout %q stderr %q", code, stdout, stderr)
	}
}

func TestWhatARequestWaitsForIsSaidInDevhubsWords(t *testing.T) {
	socket := shortSocket(t)
	serve(t, socket, func(connection net.Conn) {
		if _, err := bufio.NewReader(connection).ReadBytes('\n'); err != nil {
			return
		}
		connection.Write([]byte("{\"held\":true,\"message\":\"答えを待っています。\"}\n{\"ok\":true,\"message\":\"opened\"}\n"))
	})
	code, stdout, stderr := run(t, []string{"a.txt"}, localEnv(socket), "", true)
	if code != 0 || stdout != "opened\n" || stderr != "devhub: 答えを待っています。\n" {
		t.Errorf("code %d stdout %q stderr %q", code, stdout, stderr)
	}
}

func TestAHeldClipboardRequestSaysNothing(t *testing.T) {
	socket := shortSocket(t)
	started := make(chan struct{})
	startingDevhub(t, socket, started)
	close(started)
	code, stdout, stderr := run(t, []string{"clipboard", "paste"}, localEnv(socket), "", true)
	if code != 0 || stdout != "copied" || stderr != "" {
		t.Errorf("code %d stdout %q stderr %q", code, stdout, stderr)
	}
}

func TestAStartingDevhubIsThereButHoldsNoFileOpen(t *testing.T) {
	socket := shortSocket(t)
	startingDevhub(t, socket, nil)
	if found := Ping(socket, time.Second); found != Starting {
		t.Errorf("found %v", found)
	}
	if !systemLauncher(socket).Answers() {
		t.Error("a request is not sent to a DevHub that is starting")
	}
	if MarkerWorld("/nowhere", socket).Devhub() != Starting {
		t.Error("a --wait goes on waiting for a file of a DevHub that is gone")
	}
}

func TestAHostCannotStartDevhub(t *testing.T) {
	socket := shortSocket(t)
	code, _, stderr := run(t, []string{"."}, hostEnv(socket), "", true)
	if code != 1 || !strings.Contains(stderr, "ここからは起動できません") {
		t.Errorf("code %d stderr %q", code, stderr)
	}
}

func TestALauncherWithoutALaunchCommand(t *testing.T) {
	code, _, stderr := run(t, []string{"."}, map[string]string{ControlSocketVariable: "/nowhere"}, "", true)
	if code != 1 || !strings.Contains(stderr, LaunchCommandVariable+" が設定されていない") {
		t.Errorf("code %d stderr %q", code, stderr)
	}
}

// The programs DevHub writes for an ssh to run (its askpass) name the socket
// alone: they are asked while DevHub runs, and start none.
func TestARunningDevhubNeedsNoLaunchCommand(t *testing.T) {
	socket := shortSocket(t)
	fakeDevhub(t, socket, func(map[string]any) map[string]any {
		return map[string]any{"ok": true, "message": "the answer"}
	})
	code, stdout, stderr := run(t, []string{"--tell", "secrets", "askpass", "--", "password: "}, map[string]string{ControlSocketVariable: socket}, "", true)
	if code != 0 || stdout != "the answer\n" {
		t.Errorf("code %d stdout %q stderr %q", code, stdout, stderr)
	}
}

func jsonEqual(a, b any) bool {
	left, _ := json.Marshal(a)
	right, _ := json.Marshal(b)
	return bytes.Equal(left, right)
}

func TestDevNullIsNotATerminal(t *testing.T) {
	null, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	defer null.Close()
	if isTerminal(null) {
		t.Error("/dev/null was taken for a terminal")
	}
}

func TestTellSendsTheFilesItIsAskedFor(t *testing.T) {
	socket := shortSocket(t)
	shot := filepath.Join(t.TempDir(), "shot.png")
	if err := os.WriteFile(shot, []byte("\x89PNG\r\n\x1a\nbytes"), 0o600); err != nil {
		t.Fatal(err)
	}
	requests := fakeDevhub(t, socket, func(request map[string]any) map[string]any {
		if _, piped := request["stdin"]; !piped {
			return map[string]any{"ok": false, "stdin": true, "message": "send stdin"}
		}
		if _, sent := request["files"]; !sent {
			return map[string]any{"ok": false, "files": []string{shot}, "message": "send the files"}
		}
		return map[string]any{"ok": true, "message": "Raised #1."}
	})
	env := localEnv(socket)
	env[MachineVariable] = "ssh:box"
	words := []string{"--tell", "escalation", "new", "--task", "1", "--title", "t", "--body", "-", "--attach", shot}
	code, stdout, stderr := run(t, words, env, "body\n", false)
	if code != 0 || stdout != "Raised #1.\n" {
		t.Fatalf("code %d stdout %q stderr %q", code, stdout, stderr)
	}
	sent := requests()
	if len(sent) != 3 {
		t.Fatalf("sent %d requests: %v", len(sent), sent)
	}
	files, _ := sent[2]["files"].(map[string]any)
	if sent[2]["stdin"] != "body\n" || files[shot] != "iVBORw0KGgpieXRlcw==" {
		t.Errorf("last request %v", sent[2])
	}
}

func TestTellRefusesFilesItCannotSend(t *testing.T) {
	socket := shortSocket(t)
	directory := t.TempDir()
	big := filepath.Join(directory, "big.png")
	if err := os.WriteFile(big, make([]byte, MaxAttachment+1), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct{ path, says string }{
		{filepath.Join(directory, "gone.png"), "がありません"},
		{directory, "はファイルではありません"},
		{big, "1 ファイル 10 MB まで"},
	} {
		requests := fakeDevhub(t, socket, func(map[string]any) map[string]any {
			return map[string]any{"ok": false, "files": []string{c.path}, "message": "send the files"}
		})
		code, _, stderr := run(t, []string{"--tell", "escalation", "new", "--attach", c.path}, localEnv(socket), "", true)
		if code != 1 || !strings.Contains(stderr, "devhub: ") || !strings.Contains(stderr, c.says) {
			t.Errorf("%s: code %d stderr %q", c.path, code, stderr)
		}
		if sent := requests(); len(sent) != 1 {
			t.Errorf("%s: sent %v", c.path, sent)
		}
		os.Remove(socket)
	}
}

func TestFilesPastTheTotalAreNotSent(t *testing.T) {
	directory := t.TempDir()
	var paths []string
	for _, name := range []string{"a", "b", "c"} {
		path := filepath.Join(directory, name)
		if err := os.WriteFile(path, make([]byte, MaxAttachment), 0o600); err != nil {
			t.Fatal(err)
		}
		paths = append(paths, path)
	}
	if _, err := ReadAttachments(paths[:2]); err != nil {
		t.Error(err)
	}
	if _, err := ReadAttachments(paths); err == nil || !strings.Contains(err.Error(), "合計が 25 MB を超えています") {
		t.Errorf("all three: %v", err)
	}
}

// The app may have acted on what it read before the connection was lost.
func TestALostConnectionIsNotAskedOnAnew(t *testing.T) {
	socket := shortSocket(t)
	asked := make(chan struct{}, 8)
	serve(t, socket, func(connection net.Conn) {
		if _, err := bufio.NewReader(connection).ReadBytes('\n'); err == nil {
			asked <- struct{}{}
			connection.Write([]byte("{\"ok\":false,\"stdin\":true,\"message\":\"send stdin\"}\n"))
		}
	})
	code, _, stderr := run(t, []string{"--tell", "agent", "send", "a", "--text", "-"}, localEnv(socket), "hi", false)
	if code != 1 || stderr == "" {
		t.Errorf("code %d stderr %q", code, stderr)
	}
	if len(asked) != 1 {
		t.Errorf("asked %d times", len(asked))
	}
}

func TestWhatIsMadeForAnOpenIsThePersonsAlone(t *testing.T) {
	directory := t.TempDir()
	marker, err := CreateMarker(directory)
	if err != nil {
		t.Fatal(err)
	}
	spooled, err := SpoolStdin(strings.NewReader("draft"), directory)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{filepath.Dir(marker), marker, spooled} {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if others := info.Mode().Perm() & 0o077; others != 0 {
			t.Errorf("%s: %v", path, info.Mode())
		}
	}
}

func TestOpenFromATerminalWaitsWhenTheAppSaysSo(t *testing.T) {
	for _, waiting := range []bool{true, false} {
		socket := shortSocket(t)
		requests := fakeDevhub(t, socket, func(request map[string]any) map[string]any {
			if request["kind"] != "open" {
				return map[string]any{"ok": true, "message": "over"}
			}
			if _, explicit := request["waitMarkerPath"]; explicit {
				t.Errorf("an open without --wait sent waitMarkerPath")
			}
			marker, _ := request["terminalMarkerPath"].(string)
			if marker == "" || request["tty"] != "/dev/pts/7" {
				t.Errorf("sent %v", request)
			}
			if waiting {
				go func() { time.Sleep(300 * time.Millisecond); os.Remove(marker) }()
				return map[string]any{"ok": true, "message": "ignored", "waiting": true}
			}
			return map[string]any{"ok": true, "message": "Opened a.txt."}
		})
		var stdout, stderr bytes.Buffer
		code := Run([]string{"a.txt"}, localEnv(socket), IO{
			Stdin: strings.NewReader(""), StdinTerminal: true,
			Stdout: &stdout, Stderr: &stderr,
			Cwd: "/work/repo", Home: "/home/u", TempDir: t.TempDir(),
			Tty: func() string { return "/dev/pts/7" },
		}, nil)
		sent := requests()
		if waiting {
			if code != 0 || stdout.String() != "" || len(sent) != 2 || sent[1]["kind"] != "wait-ended" {
				t.Errorf("waiting: code %d stdout %q stderr %q sent %v", code, stdout.String(), stderr.String(), sent)
			}
		} else if code != 0 || stdout.String() != "Opened a.txt.\n" || len(sent) != 1 {
			t.Errorf("not waiting: code %d stdout %q stderr %q sent %v", code, stdout.String(), stderr.String(), sent)
		}
	}
}
