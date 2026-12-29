package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"syscall"
	"time"
)

// What the command and the app say to each other is declared by the app
// (main/cli/protocol.ts). The types here are the command's half, held to it by
// the lines each side writes (testdata, fixture_test.go).

// The kinds of a request.
const (
	RequestPing           = "ping"
	RequestActivate       = "activate"
	RequestOpen           = "open"
	RequestWaitEnded      = "wait-ended"
	RequestVersion        = "version"
	RequestMetrics        = "metrics"
	RequestTell           = "tell"
	RequestClipboardCopy  = "clipboard-copy"
	RequestClipboardPaste = "clipboard-paste"
	RequestToolchain      = "toolchain"
	RequestAddAgent       = "add-agent"
)

// Request is one control request, of any kind. The app validates every field.
type Request struct {
	Kind           string    `json:"kind"`
	Path           string    `json:"path,omitempty"`
	Cwd            string    `json:"cwd,omitempty"`
	Home           string    `json:"home,omitempty"`
	Origin         string    `json:"origin,omitempty"`
	Tty            string    `json:"tty,omitempty"` // tell, open, activate: the controlling terminal (Caller.Tty)
	Position       *Position `json:"position,omitempty"`
	WaitMarkerPath string    `json:"waitMarkerPath,omitempty"`
	// open without --wait, and activate, from a terminal: the marker this
	// command waits on when the app answers that the editor opened over
	// that terminal.
	TerminalMarkerPath string `json:"terminalMarkerPath,omitempty"`
	ProfileID          string `json:"profileId,omitempty"`
	// add-agent: always sent, empty included; the app requires the array.
	Args  *[]string `json:"args,omitempty"`
	Argv  []string  `json:"argv,omitempty"`
	Stdin *string   `json:"stdin,omitempty"`
	// tell only: the files the app asked for (an answer's `files`), read
	// on this machine, each by the absolute path it named, base64.
	Files map[string]string `json:"files,omitempty"`
	// clipboard-copy only.
	Text *string `json:"text,omitempty"`
}

// Response is protocol.ts's ControlResponse.
type Response struct {
	OK      bool            `json:"ok"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
	// tell only: --json was given; the refusal is one of the command line
	// (exit 2); a `-` in the words is text, so send what is piped in.
	JSON  bool `json:"json,omitempty"`
	Usage bool `json:"usage,omitempty"`
	Stdin bool `json:"stdin,omitempty"`
	// tell only: the words name files (`--attach`) to be read here, where
	// the command runs, and sent with the request again.
	Files []string `json:"files,omitempty"`
	// open only: the file opened over this command's own terminal, so the
	// command waits for it to be closed (its marker to go) as --wait does.
	Waiting bool `json:"waiting,omitempty"`
	// Set on a line that comes before the answer (protocol.ts's ControlHeld):
	// the request waits for what Message says, or, with none, for DevHub to
	// start.
	Held bool `json:"held,omitempty"`
	// ping only: DevHub is there, but still starting.
	Starting bool `json:"starting,omitempty"`
}

// ErrNotRunning is a socket with nobody behind it.
var ErrNotRunning = errors.New("DevHub が動いていません。")

// say writes `value` as one line of the wire.
func say(to io.Writer, value any) error {
	line, err := encodeLine(value)
	if err != nil {
		return err
	}
	_, err = to.Write(line)
	return err
}

// encodeLine is JSON.stringify's spelling: no HTML escaping, one line.
func encodeLine(value any) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

// Ask sends one request on a connection of its own and reads the one line
// that answers it.
func Ask(socketPath string, request Request) (Response, error) {
	session, err := Dial(socketPath)
	if err != nil {
		return Response{}, err
	}
	defer session.Close()
	return session.Ask(request)
}

// Session is one connection to the control socket. The app answers a request
// and closes, except when the answer asks for what only the command can read
// (`--tell`'s piped text or attached files): then it keeps the connection
// open for the request again, so the second asking costs no new connection —
// over a host's forwarded socket, a new channel on the ssh connection and so
// a network round trip (docs/devhub-cli.md, "Protocol").
type Session struct {
	socketPath string
	connection net.Conn
	reader     *bufio.Reader
	// Held is called when the request waits, with what for: "" is DevHub's
	// start. Nil waits without a word: a program reads what a
	// clipboard tool says, on either stream, and nobody the end of a --wait.
	Held func(why string)
}

// Dial connects to the control socket.
func Dial(socketPath string) (*Session, error) {
	traceAsk()
	connection, err := net.Dial("unix", socketPath)
	traceStage("connected")
	if err != nil {
		if errors.Is(err, syscall.ENOENT) || errors.Is(err, syscall.ECONNREFUSED) {
			return nil, ErrNotRunning
		}
		return nil, err
	}
	return &Session{socketPath: socketPath, connection: connection}, nil
}

// Close lets the connection go.
func (s *Session) Close() {
	if s.connection != nil {
		s.connection.Close()
		s.connection = nil
	}
}

// Ask sends one request on this connection and reads the line that answers
// it: the first that does not say the request is held (Session.Held).
func (s *Session) Ask(request Request) (Response, error) {
	if err := say(s.connection, request); err != nil {
		return Response{}, err
	}
	traceStage("written")
	if s.reader == nil {
		s.reader = bufio.NewReaderSize(s.connection, 1<<16)
	}
	for {
		answer, err := s.reader.ReadBytes('\n')
		traceStage("answered")
		if len(bytes.TrimRight(answer, "\n")) == 0 {
			if err != nil && !errors.Is(err, net.ErrClosed) && err.Error() != "EOF" {
				return Response{}, err
			}
			return Response{}, errClosedUnanswered
		}
		var response Response
		if err := json.Unmarshal(answer, &response); err != nil {
			return Response{}, unread(err)
		}
		if !response.Held {
			return response, nil
		}
		if s.Held != nil {
			s.Held(response.Message)
		}
	}
}

// errClosedUnanswered: the connection ended before the app answered on it.
// unread is an answer of DevHub's that this command cannot read, and why:
// the two are of different builds.
func unread(why error) error {
	return fmt.Errorf("DevHub の答えを読めませんでした (%w)。この devhub と動いている DevHub の版が違うのかもしれません。DevHub を開き直してから、もう一度実行してください。", why)
}

var errClosedUnanswered = errors.New("DevHub が答えずに接続を閉じました。もう一度やり直してください。")

// AskAgain sends a request once more after an answer that asked for
// something, on this connection, which the app kept open for it. Never on a
// new one if this one failed: the app may have read the request and acted on
// it before the answer was lost, and `agent send` twice is two messages.
func (s *Session) AskAgain(request Request) (Response, error) {
	if s.connection == nil {
		return Response{}, errClosedUnanswered
	}
	traceAsk()
	return s.Ask(request)
}

// LivenessTimeout bounds a ping: an app that does not answer one in this long
// is Silent.
const LivenessTimeout = 2 * time.Second

// Presence is what a ping finds behind the socket.
type Presence int

const (
	// Nobody is a connection that is not taken.
	Nobody Presence = iota
	// Silent is one that is taken and not answered: the host's sshd with
	// DevHub gone, or a DevHub that cannot answer just now.
	Silent
	// Starting is a DevHub that takes requests and holds them until it has
	// started. No file is open in it for a --wait begun before.
	Starting
	Running
)

// Ping asks whether a DevHub answers on the socket. A connection alone proves
// nothing: a socket reverse-forwarded with ssh -R belongs to the host's sshd,
// which accepts long after DevHub has quit.
func Ping(socketPath string, timeout time.Duration) Presence {
	connection, err := net.DialTimeout("unix", socketPath, timeout)
	if err != nil {
		return Nobody
	}
	defer connection.Close()
	_ = connection.SetDeadline(time.Now().Add(timeout))
	if err := say(connection, Request{Kind: RequestPing}); err != nil {
		return Silent
	}
	line, err := bufio.NewReader(connection).ReadBytes('\n')
	if err != nil {
		return Silent
	}
	var answer Response
	if json.Unmarshal(line, &answer) == nil && answer.Starting {
		return Starting
	}
	return Running
}
