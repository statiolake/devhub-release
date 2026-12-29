package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"reflect"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The protocol is declared by the app (src/main/cli/protocol.ts), and testdata
// is what each side writes of it: requests.jsonl and input.jsonl are written
// here and read by the app's suite (src/main/cli/protocol.fixture.test.ts), and
// trace.txt by scripts/bench_cli_test.py;
// answers.jsonl, frames.jsonl, paths.jsonl, help.jsonl and known.json are written there and read here.
// DEVHUB_UPDATE_FIXTURE=1 makes either suite write its own.

// written holds the lines this command sends to the file of them.
func written(t *testing.T, name string, lines [][]byte) {
	t.Helper()
	path := "testdata/" + name
	got := bytes.Join(lines, nil)
	if os.Getenv("DEVHUB_UPDATE_FIXTURE") == "1" {
		if err := os.WriteFile(path, got, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Errorf("what the command sends changed; if on purpose, rerun with DEVHUB_UPDATE_FIXTURE=1 and update the app's side too.\ngot:\n%s\nwant:\n%s", got, want)
	}
}

// readAs reads every line of a file the app wrote as a T: no field of it is
// unknown here, and none of T's is one the app never writes.
func readAs[T any](t *testing.T, name string) []T {
	t.Helper()
	file, err := os.Open("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	var values []T
	seen := map[string]bool{}
	for lines := bufio.NewScanner(file); lines.Scan(); {
		var value T
		if err := strictly(lines.Bytes(), &value); err != nil {
			t.Errorf("%s: %s: %v", name, lines.Text(), err)
		}
		values = append(values, value)
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(lines.Bytes(), &fields); err != nil {
			t.Fatal(err)
		}
		for field := range fields {
			seen[field] = true
		}
	}
	shape := reflect.TypeFor[T]()
	for index := range shape.NumField() {
		field, _, _ := strings.Cut(shape.Field(index).Tag.Get("json"), ",")
		if !seen[field] {
			t.Errorf("%s: the app never writes %q, which %s has", name, field, shape.Name())
		}
	}
	return values
}

func strictly(text []byte, value any) error {
	decoder := json.NewDecoder(bytes.NewReader(text))
	decoder.DisallowUnknownFields()
	return decoder.Decode(value)
}

func TestAnswerFixture(t *testing.T) {
	readAs[Response](t, "answers.jsonl")
	readAs[toolchainFrame](t, "frames.jsonl")
}

// What both sides know without saying it to each other.
func TestKnownFixture(t *testing.T) {
	type frames struct {
		Start, Stdin, StdinEnd, Kill, Hello, Stdout, Stderr, Exit, Failed, Taken byte
	}
	type hub struct {
		Command, Protocol string
		Frames            frames
		Starts            []hubStart
		Exits             []hubExit
		Signals           []string
	}
	type variables struct {
		ControlSocket, Machine, Origin, LaunchCommand string
	}
	type size struct {
		Bytes int64
		Said  string
	}
	type known struct {
		Sizes                                             []size
		Variables                                         variables
		InstallHint                                       string
		ClipboardBytes, AttachmentBytes, AttachmentsBytes int
		ClipboardTools                                    []string
		Hub                                               hub
		ThisMachine                                       string
		PeerCommand                                       string
	}
	text, err := os.ReadFile("testdata/known.json")
	if err != nil {
		t.Fatal(err)
	}
	var app known
	if err := strictly(text, &app); err != nil {
		t.Fatal(err)
	}
	code := 3
	signal := func(sig syscall.Signal) *string {
		name := signalName(sig)
		return &name
	}
	command := known{
		Variables: variables{
			ControlSocket: ControlSocketVariable, Machine: MachineVariable, Origin: OriginVariable,
			LaunchCommand: LaunchCommandVariable,
		},
		InstallHint:    InstallCommandHint,
		ClipboardBytes: MaxClipboardBytes, AttachmentBytes: MaxAttachment, AttachmentsBytes: MaxAttachmentTotal,
		ClipboardTools: ClipboardTools,
		Hub: hub{Command: HubCommand, Protocol: HubProtocol, Frames: frames{
			Start: frameStart, Stdin: frameStdin, StdinEnd: frameStdinEnd, Kill: frameKill,
			Hello: frameHello, Stdout: frameStdout, Stderr: frameStderr, Exit: frameExit, Failed: frameFailed, Taken: frameTaken,
		}, Starts: []hubStart{{"exit 3", stdinPipe}, {"exit 3", stdinNone}}, Exits: []hubExit{
			{Code: &code}, {Signal: signal(syscall.SIGTERM)}, {Signal: signal(syscall.SIGKILL)},
		}},
		ThisMachine: ThisMachine,
		PeerCommand: PeerCommand,
	}
	for _, name := range app.Hub.Signals {
		command.Hub.Signals = append(command.Hub.Signals, signalName(signalNamed(name)))
	}
	for _, one := range app.Sizes {
		command.Sizes = append(command.Sizes, size{one.Bytes, megabytes(one.Bytes)})
	}
	slices.Sort(app.ClipboardTools)
	command.ClipboardTools = slices.Sorted(slices.Values(command.ClipboardTools))
	if !reflect.DeepEqual(app, command) {
		t.Errorf("the app and the command know different things.\napp:     %+v\ncommand: %+v", app, command)
	}
}

// The command's stdin, as the app is sent it.
func TestInputFixture(t *testing.T) {
	var lines [][]byte
	for _, input := range []toolchainInput{
		{Stdin: base64.StdEncoding.EncodeToString([]byte("typed\n"))},
		{StdinEnd: true},
	} {
		line, err := encodeLine(input)
		if err != nil {
			t.Fatal(err)
		}
		lines = append(lines, line)
	}
	written(t, "input.jsonl", lines)
}

// A path typed to the command is the one the app makes of the same words
// (resolve.ts), which expands those after --tell.
func TestPathFixture(t *testing.T) {
	type expansion struct {
		Raw  string `json:"raw"`
		Cwd  string `json:"cwd"`
		Home string `json:"home"`
		Path string `json:"path"`
	}
	for _, one := range readAs[expansion](t, "paths.jsonl") {
		if got := ExpandPath(one.Raw, one.Cwd, one.Home); got != one.Path {
			t.Errorf("ExpandPath(%q, %q, %q) = %q, the app's is %q", one.Raw, one.Cwd, one.Home, got, one.Path)
		}
	}
}

// Words ask for help here where they do after --tell (argumentWords.ts).
func TestHelpFixture(t *testing.T) {
	type asked struct {
		Words []string `json:"words"`
		Help  bool     `json:"help"`
	}
	for _, one := range readAs[asked](t, "help.jsonl") {
		if got := AsksForHelp(one.Words); got != one.Help {
			t.Errorf("AsksForHelp(%q) = %t, the app's is %t", one.Words, got, one.Help)
		}
	}
}

// The line scripts/bench_cli.py reads (scripts/bench_cli_test.py).
func TestTraceFixture(t *testing.T) {
	written(t, "trace.txt", [][]byte{[]byte(traceLine([]traceMark{
		{"connected", 100 * time.Microsecond}, {"written", 120 * time.Microsecond}, {"answered", 2500 * time.Microsecond},
		{"written#2", 2600 * time.Microsecond}, {"answered#2", 5600 * time.Microsecond}, {"exit", 6 * time.Millisecond},
	}))})
}

// Every shape of every request this command sends, exactly as it sends it.
func TestRequestFixture(t *testing.T) {
	position := &Position{Line: 3, Column: 7}
	piped := "text\n"
	caller := Caller{Origin: "ssh:box\tw1\tA1"}
	inPane := caller
	inPane.Tty = func() string { return "/dev/pts/7" }
	var lines [][]byte
	add := func(request Request) {
		line, err := encodeLine(request)
		if err != nil {
			t.Fatal(err)
		}
		lines = append(lines, line)
	}
	for _, command := range []Command{
		{Kind: KindActivate},
		{Kind: KindOpen, Path: "src/a.ts", Position: position},
		{Kind: KindAddAgent, Profile: "claude", Args: []string{"--model", "x"}},
		{Kind: KindAddAgent, Profile: "claude"},
		{Kind: KindVersion},
		{Kind: KindMetrics},
		{Kind: KindTell, Args: []string{"--json", "agent", "list"}},
	} {
		request, ok := RequestFor(command, "/work", "/home/u", "", Caller{})
		if !ok {
			t.Fatalf("no request for %+v", command)
		}
		add(request)
	}
	open, _ := RequestFor(Command{Kind: KindOpen, Path: "~/notes.md"}, "/work", "/home/u", MarkerPath("/tmp", "0a"), caller)
	add(open)
	waited, _ := RequestFor(Command{Kind: KindOpen, Path: "/work/a.ts", Wait: true}, "/work", "/home/u", MarkerPath("/tmp", "0c"), inPane)
	add(waited)
	tell, _ := RequestFor(Command{Kind: KindTell, Args: []string{"agent", "send", "A1", "--text", "-"}}, "/srv/app", "/home/u", "", caller)
	tell.Stdin = &piped
	add(tell)
	trouble, _ := RequestFor(Command{Kind: KindTell, Args: []string{"trouble", "new", "--title", "Wrong pane", "--body", "-", "--no-task"}}, "/srv/app", "/home/u", "", caller)
	report := "what I saw\n"
	trouble.Stdin = &report
	add(trouble)
	attach, _ := RequestFor(Command{Kind: KindTell, Args: []string{"escalation", "new", "--task", "1", "--title", "t", "--body", "b", "--attach", "shot.png"}}, "/srv/app", "/home/u", "", caller)
	attach.Files = map[string]string{"/srv/app/shot.png": "iVBORw0KGgo="}
	add(attach)
	resume, _ := RequestFor(Command{Kind: KindTell, Args: []string{"agent", "resume", "%T", "--profile", "claude-fast"}}, "/srv/app", "/home/u", "", caller)
	add(resume)
	ask, _ := RequestFor(Command{Kind: KindTell, Args: []string{"group", "ask", "codex-b", "claude-a"}}, "/srv/app", "/home/u", "", caller)
	add(ask)
	capture, _ := RequestFor(Command{Kind: KindTell, Args: []string{"term", "capture", "self"}}, "/srv/app", "/home/u", "", inPane)
	add(capture)
	empty, _ := RequestFor(Command{Kind: KindActivate}, "/srv/app", "/home/u", MarkerPath("/tmp", "0b"), inPane)
	add(empty)
	add(Request{Kind: RequestWaitEnded, WaitMarkerPath: MarkerPath("/tmp", "0a")})
	add(Request{Kind: RequestPing})
	copied := "yanked\n"
	add(Request{Kind: RequestClipboardCopy, Text: &copied})
	add(Request{Kind: RequestClipboardPaste})
	toolchain, _ := RequestFor(Command{Kind: KindToolchain, Args: []string{"cargo", "test", "--", "-q"}}, "/srv/app", "/home/u", "", caller)
	add(toolchain)
	inAgent, _ := RequestFor(Command{Kind: KindAddAgent, Profile: "claude"}, "/srv/app", "/home/u", "", inPane)
	add(inAgent)
	written(t, "requests.jsonl", lines)
}
