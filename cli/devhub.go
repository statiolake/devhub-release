package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

// ExpandPath is resolve.ts's expandPath (testdata/paths.jsonl): ~ and ~/
// against home, a relative path against cwd, as strings (the path may be on
// another machine's disk).
func ExpandPath(raw, cwd, home string) string {
	expanded := raw
	if raw == "~" {
		expanded = stripSlashes(home)
	} else if strings.HasPrefix(raw, "~/") {
		expanded = joinPath(home, raw[2:])
	}
	if strings.HasPrefix(expanded, "/") {
		return expanded
	}
	return joinPath(cwd, expanded)
}

// folderUnread is why raw cannot be made absolute here, or "" when it can:
// the folder it is written from could not be read (one deleted under the
// shell, no HOME), and another path is never opened for it.
func folderUnread(raw, cwd, home string) string {
	switch {
	case strings.HasPrefix(raw, "/"):
		return ""
	case raw == "~" || strings.HasPrefix(raw, "~/"):
		if home == "" {
			return "ホームフォルダが分からないため (HOME がありません)、" + raw + " を開けません。/ から始まるパスで指定してください。"
		}
	case cwd == "":
		return "いまのフォルダを読めないため (消えたかもしれません)、" + raw + " を開けません。/ から始まるパスで指定するか、別のフォルダに移ってから試してください。"
	}
	return ""
}

// joinPath is the path of name in folder, a slash at the folder's end aside.
func joinPath(folder, name string) string {
	return strings.TrimRight(folder, "/") + "/" + name
}

// stripSlashes is a folder without the slashes at its end; the root is itself.
func stripSlashes(folder string) string {
	if folder == "" {
		return ""
	}
	return folder[:1] + strings.TrimRight(folder[1:], "/")
}

// The variables this command reads. A script of DevHub's sets them
// (src/main/cli/devhubLine.ts, by the same names: testdata/known.json).
const (
	ControlSocketVariable = "DEVHUB_CONTROL_SOCKET"
	MachineVariable       = "DEVHUB_MACHINE"
	OriginVariable        = "DEVHUB_ORIGIN"
	LaunchCommandVariable = "DEVHUB_LAUNCH_COMMAND"
)

// ThisMachine is MachineVariable's value where DevHub itself runs (testdata/known.json).
const ThisMachine = "local"

// Caller is what DevHub stated about the pane this runs in.
type Caller struct {
	Origin string // DEVHUB_ORIGIN
	// Machine is DEVHUB_MACHINE: which way DevHub is reached from here, and so
	// what to say when it is not. Never sent: DevHub knows a request's machine
	// by the socket it came to.
	Machine string
	// Tty is this process's controlling terminal (`/dev/pts/3`): the app
	// finds the pane whose terminal it is, which `pane …` and `term …` read
	// `self` as; an open from a pane's terminal goes over that pane. Asked
	// for --tell and for an open.
	Tty func() string
}

func (caller Caller) tty() string {
	if caller.Tty == nil {
		return ""
	}
	return caller.Tty()
}

// RequestFor is the control request for a parsed command.
func RequestFor(command Command, cwd, home, marker string, caller Caller) (Request, bool) {
	switch command.Kind {
	case KindActivate:
		// Typed in one of DevHub's terminals, an empty Editor over it, as
		// `devhub <file>` opens a file there: the terminal and its marker
		// are the open's. Anywhere else the app only comes to the front.
		return Request{
			Kind: RequestActivate,
			Tty:  caller.tty(), TerminalMarkerPath: marker,
		}, true
	case KindOpen:
		request := Request{
			Kind: RequestOpen, Path: ExpandPath(command.Path, cwd, home), Cwd: cwd,
			Origin:   caller.Origin,
			Position: command.Position, Tty: caller.tty(),
		}
		// --wait waits wherever the file opens; without it the marker is
		// only for a file that opens over this command's own terminal.
		if command.Wait {
			request.WaitMarkerPath = marker
		} else {
			request.TerminalMarkerPath = marker
		}
		return request, true
	case KindAddAgent:
		args := command.Args
		if args == nil {
			args = []string{}
		}
		return Request{
			Kind: RequestAddAgent, ProfileID: command.Profile, Args: &args, Cwd: cwd,
			Origin: caller.Origin,
		}, true
	case KindVersion:
		return Request{Kind: RequestVersion}, true
	case KindMetrics:
		return Request{Kind: RequestMetrics}, true
	case KindToolchain:
		return Request{
			Kind: RequestToolchain, Argv: command.Args, Cwd: cwd,
			Origin: caller.Origin,
		}, true
	case KindTell:
		// The app parses the words: one parser, beside the code that runs them.
		return Request{
			Kind: RequestTell, Argv: command.Args, Cwd: cwd, Home: home,
			Origin: caller.Origin,
			Tty:    caller.tty(),
		}, true
	}
	return Request{}, false
}

// isTerminal is isatty(3), as Node's isTTY is: /dev/null is a character
// device and not a terminal, so `devhub --tell … - < /dev/null` sends empty
// text rather than refusing.
func isTerminal(file *os.File) bool {
	var state syscall.Termios
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, file.Fd(), ioctlGetTermios, uintptr(unsafe.Pointer(&state)))
	return errno == 0
}

// IO is where devhubMain reads and writes, so tests can drive it.
type IO struct {
	Stdin         io.Reader
	StdinTerminal bool
	Stdout        io.Writer
	Stderr        io.Writer
	Cwd           string
	Home          string
	TempDir       string
	// Tty reads the controlling terminal (controllingTerminal).
	Tty func() string
}

func devhubMain(argv []string, env map[string]string, start time.Time) int {
	startTrace(env, start)
	cwd, _ := os.Getwd()
	home, _ := os.UserHomeDir()
	code := Run(argv, env, IO{
		Stdin: os.Stdin, StdinTerminal: isTerminal(os.Stdin),
		Stdout: os.Stdout, Stderr: os.Stderr,
		Cwd: cwd, Home: home, TempDir: os.TempDir(),
		Tty: controllingTerminal,
	}, os.Environ())
	writeTrace(os.Stderr)
	return code
}

// Run is the whole `devhub` command.
func Run(argv []string, env map[string]string, io_ IO, processEnv []string) int {
	if isClipboardCommand(argv) {
		return RunClipboard(argv[1:], env, io_)
	}
	command := ParseArguments(argv)
	switch command.Kind {
	case KindUsage:
		fmt.Fprintln(io_.Stdout, Usage)
		return 0
	case KindInvalid:
		fmt.Fprintf(io_.Stderr, "devhub: %s\n%s\n", command.Message, Hint)
		return 2
	}
	if command.Kind == KindOpenStdin {
		if io_.StdinTerminal {
			fmt.Fprintf(io_.Stderr, "devhub: 'devhub -' はパイプで渡されたものを開きますが、何も渡されていません。例: echo hello | devhub -\n%s\n", Hint)
			return 2
		}
		spool, err := SpoolStdin(io_.Stdin, io_.TempDir)
		if err != nil {
			fmt.Fprintf(io_.Stderr, "devhub: %s\n", err)
			return 1
		}
		command = Command{Kind: KindOpen, Path: spool, Wait: command.Wait}
	}
	if command.Kind == KindOpen {
		if why := folderUnread(command.Path, io_.Cwd, io_.Home); why != "" {
			fmt.Fprintf(io_.Stderr, "devhub: %s\n", why)
			return 1
		}
	}
	socketPath := env[ControlSocketVariable]
	if socketPath == "" {
		fmt.Fprintln(io_.Stderr, noSocketNamed())
		return 1
	}
	waiting := sayWaiting(io_.Stderr)
	caller := Caller{Origin: env[OriginVariable], Machine: env[MachineVariable], Tty: io_.Tty}
	var launcher Launcher
	if caller.Machine == "" || caller.Machine == ThisMachine {
		if launch, err := ParseLaunchCommand(env[LaunchCommandVariable]); err != nil {
			launcher = NoLauncher(socketPath, err)
		} else {
			launcher = CommandLauncher(socketPath, launch, processEnv)
			launcher.Waiting = waiting
		}
	} else {
		launcher = ForwardedSocketLauncher(socketPath, caller.Machine)
	}
	if command.Kind == KindToolchain {
		return runToolchain(command, socketPath, launcher, caller, waiting, io_)
	}
	marker := ""
	// A marker for --wait, and for any open typed in a terminal — a bare
	// `devhub` too, which is an empty Editor there: DevHub opens what is
	// asked for from one of its own terminals over that terminal, and this
	// command waits there until it is closed, as an editor run in a
	// terminal does (EDITOR=devhub).
	opens := command.Kind == KindOpen || command.Kind == KindActivate
	if opens && (command.Wait || caller.tty() != "") {
		made, err := CreateMarker(io_.TempDir)
		if err != nil {
			fmt.Fprintf(io_.Stderr, "devhub: %s\n", err)
			return 1
		}
		marker = made
		defer RemoveMarker(marker)
	}
	code, err := send(command, socketPath, launcher, caller, marker, waiting, io_)
	if err != nil {
		fmt.Fprintf(io_.Stderr, "devhub: %s\n", err)
		return 1
	}
	return code
}

// sayWaiting says that the command waits for DevHub to start: once, whether
// it is this command that starts it or DevHub that says so (Session.Held).
func sayWaiting(to io.Writer) func() {
	return sync.OnceFunc(func() {
		fmt.Fprintln(to, "devhub: DevHub の起動を待っています… (Ctrl-C で取りやめます)")
	})
}

func send(command Command, socketPath string, launcher Launcher, caller Caller, marker string, waiting func(), io_ IO) (int, error) {
	request, ok := RequestFor(command, io_.Cwd, io_.Home, marker, caller)
	if !ok {
		return 2, nil
	}
	// One connection for the request and, if the answer asks for the piped
	// text or files, for the request again (the app keeps it open for that).
	var session *Session
	defer func() {
		if session != nil {
			session.Close()
		}
	}()
	response, err := SendOrLaunch(func() (Response, error) {
		opened, err := Dial(socketPath)
		if err != nil {
			return Response{}, err
		}
		if session != nil {
			session.Close()
		}
		session = opened
		session.Held = func(why string) {
			if why == "" {
				waiting()
			} else {
				fmt.Fprintf(io_.Stderr, "devhub: %s\n", why)
			}
		}
		return session.Ask(request)
	}, launcher)
	if err != nil {
		return 1, err
	}
	// The app read the words. A `-` in them is text, or they name files
	// (`--attach`): what is piped in, and those files, are read now, here —
	// on the host, for a command run on one — and only now, and the request
	// goes again with them. Each is asked for at most once.
	for asks := command.Kind == KindTell; asks && !response.OK; {
		switch {
		case response.Stdin && request.Stdin == nil:
			if io_.StdinTerminal {
				fmt.Fprintln(io_.Stderr, "devhub: これはパイプで渡されたテキストを読みますが、何も渡されていません。パイプで渡してください。")
				return 2, nil
			}
			text, err := io.ReadAll(io_.Stdin)
			if err != nil {
				return 1, err
			}
			piped := string(text)
			request.Stdin = &piped
		case len(response.Files) > 0 && request.Files == nil:
			files, err := ReadAttachments(response.Files)
			if err != nil {
				fmt.Fprintf(io_.Stderr, "devhub: %s\n", err)
				return 1, nil
			}
			request.Files = files
		default:
			asks = false
			continue
		}
		if response, err = session.AskAgain(request); err != nil {
			return 1, err
		}
	}
	if command.Kind == KindTell {
		return printTell(response, io_), nil
	}
	if !response.OK {
		fmt.Fprintln(io_.Stderr, response.Message)
		return 1, nil
	}
	if marker == "" || !(command.Wait || response.Waiting) {
		fmt.Fprintln(io_.Stdout, response.Message)
		return 0, nil
	}
	session.Close()
	// Nothing is printed for a --wait: this is somebody's EDITOR. The
	// report is the exit status, and the file.
	if err := WaitForClose(MarkerWorld(marker, socketPath)); err != nil {
		return 1, err
	}
	ended, err := Ask(socketPath, Request{Kind: RequestWaitEnded, WaitMarkerPath: marker})
	if err != nil {
		// The edit happened; `git commit` reads this status. Say it, on the
		// stream nobody parses, and succeed.
		fmt.Fprintf(io_.Stderr, "devhub: %s\n", err)
	} else if !ended.OK {
		fmt.Fprintln(io_.Stderr, ended.Message)
	}
	return 0, nil
}

// printTell prints a tell answer: with
// --json, `{"ok": true, ...data}` indented by two (or `{"ok":false,
// "error":…}` on stdout and the sentence on stderr); otherwise the sentence.
func printTell(response Response, io_ IO) int {
	if !response.OK {
		if response.Usage {
			fmt.Fprintf(io_.Stderr, "devhub: --tell: %s\n%s\n", response.Message, Hint)
			return 2
		}
		if response.JSON {
			line, _ := encodeLine(struct {
				OK    bool   `json:"ok"`
				Error string `json:"error"`
			}{false, response.Message})
			io_.Stdout.Write(line)
		}
		fmt.Fprintln(io_.Stderr, response.Message)
		return 1
	}
	if !response.JSON {
		fmt.Fprintln(io_.Stdout, response.Message)
		return 0
	}
	fmt.Fprintln(io_.Stdout, okWith(response.Data))
	return 0
}

// okWith puts "ok": true in front of the data's own keys, in their order,
// as JSON.stringify({ ok: true, ...data }, null, 2) does; data that is not
// an object is { ok: true, data }.
func okWith(data json.RawMessage) string {
	trimmed := bytes.TrimSpace(data)
	var joined []byte
	switch {
	case len(trimmed) > 0 && trimmed[0] == '{':
		inner := bytes.TrimSpace(trimmed[1 : len(trimmed)-1])
		joined = []byte(`{"ok":true`)
		if len(inner) > 0 {
			joined = append(append(joined, ','), inner...)
		}
		joined = append(joined, '}')
	case len(trimmed) == 0:
		joined = []byte(`{"ok":true}`)
	default:
		joined = append(append([]byte(`{"ok":true,"data":`), trimmed...), '}')
	}
	var out bytes.Buffer
	if err := json.Indent(&out, joined, "", "  "); err != nil {
		return string(joined)
	}
	return out.String()
}
