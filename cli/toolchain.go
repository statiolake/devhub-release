package main

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
)

// parseToolchain reads `toolchain -- <cmd> [args...]`. The words after `--`
// are the command's argv, verbatim: nothing is joined into a shell string
// here or in the app.
func parseToolchain(rest []string) Command {
	if len(rest) == 0 || rest[0] != "--" {
		return invalid("toolchain はワークスペースのツールチェーンでコマンドを実行します。`--` のあとにコマンドを付けてください。例: devhub toolchain -- cargo test")
	}
	if len(rest) == 1 || rest[1] == "" {
		return invalid("`--` のあとにコマンドを付けてください。例: devhub toolchain -- cargo test")
	}
	return Command{Kind: KindToolchain, Args: append([]string{}, rest[1:]...)}
}

// toolchainFrame is one line the app sends back on a toolchain connection:
// output bytes (base64), then one answer, `ok` with the exit status or not
// with the sentence to print. Before them all, `held` while DevHub is still
// starting. `stdin` asks for this command's stdin.
type toolchainFrame struct {
	Held    bool    `json:"held"`
	Stdin   bool    `json:"stdin"`
	Stdout  *string `json:"stdout"`
	Stderr  *string `json:"stderr"`
	OK      *bool   `json:"ok"`
	Code    int     `json:"code"`
	Message string  `json:"message"`
}

// toolchainInput is one line this command sends once it was asked for its
// stdin: bytes (base64), or that they have ended.
type toolchainInput struct {
	Stdin    string `json:"stdin,omitempty"`
	StdinEnd bool   `json:"stdinEnd,omitempty"`
}

// runToolchain is `devhub toolchain -- <cmd>`: the request goes out, then
// this command is the program's terminal — its stdin forwarded until EOF once
// the app asks for it, its stdout and stderr written to this one's, its exit
// status this one's. When this process is interrupted the connection closes,
// which ends the program in DevHub.
func runToolchain(command Command, socketPath string, launcher Launcher, caller Caller, waiting func(), io_ IO) int {
	request, _ := RequestFor(command, io_.Cwd, io_.Home, "", caller)
	var session *Session
	_, err := SendOrLaunch(func() (Response, error) {
		opened, err := Dial(socketPath)
		if err != nil {
			return Response{}, err
		}
		line, err := encodeLine(request)
		if err == nil {
			_, err = opened.connection.Write(line)
		}
		if err != nil {
			opened.Close()
			return Response{}, err
		}
		session = opened
		return Response{OK: true}, nil
	}, launcher)
	if err != nil {
		fmt.Fprintf(io_.Stderr, "devhub: %s\n", err)
		return 1
	}
	defer session.Close()

	interrupted := make(chan os.Signal, 1)
	signal.Notify(interrupted, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(interrupted)

	type outcome struct {
		code int
	}
	done := make(chan outcome, 1)
	go func() { done <- outcome{readFrames(session, waiting, io_)} }()
	select {
	case result := <-done:
		return result.code
	case received := <-interrupted:
		// Closing the connection is what ends it over there.
		session.Close()
		if number, ok := received.(syscall.Signal); ok {
			return 128 + int(number)
		}
		return 1
	}
}

// forwardStdin copies stdin to the app as it is read, then says it ended.
// A write that fails means the connection is gone, which the frame reader
// reports.
func forwardStdin(stdin io.Reader, session *Session) {
	buffer := make([]byte, 32*1024)
	for {
		count, err := stdin.Read(buffer)
		if count > 0 {
			line, _ := encodeLine(toolchainInput{Stdin: base64.StdEncoding.EncodeToString(buffer[:count])})
			if _, werr := session.connection.Write(line); werr != nil {
				return
			}
		}
		if err != nil {
			// EOF, or a stdin that cannot be read (a closed one): the program
			// gets the end of its input either way.
			line, _ := encodeLine(toolchainInput{StdinEnd: true})
			_, _ = session.connection.Write(line)
			return
		}
	}
}

func readFrames(session *Session, waiting func(), io_ IO) int {
	reader := bufio.NewReaderSize(session.connection, 1<<16)
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) == 0 && err != nil {
			if errors.Is(err, io.EOF) {
				fmt.Fprintln(io_.Stderr, "devhub: コマンドが終わる前に DevHub が接続を閉じました。")
			} else {
				fmt.Fprintf(io_.Stderr, "devhub: %s\n", err)
			}
			return 1
		}
		var frame toolchainFrame
		if err := json.Unmarshal(line, &frame); err != nil {
			fmt.Fprintf(io_.Stderr, "devhub: DevHub answered something that is not a toolchain frame: %s\n", err)
			return 1
		}
		switch {
		case frame.Held:
			waiting()
		case frame.Stdin:
			go forwardStdin(io_.Stdin, session)
		case frame.Stdout != nil:
			if code := writeBytes(*frame.Stdout, io_.Stdout, io_); code != 0 {
				return code
			}
		case frame.Stderr != nil:
			if code := writeBytes(*frame.Stderr, io_.Stderr, io_); code != 0 {
				return code
			}
		case frame.OK != nil && *frame.OK:
			return frame.Code
		case frame.OK != nil:
			fmt.Fprintln(io_.Stderr, frame.Message)
			return 1
		default:
			fmt.Fprintln(io_.Stderr, "devhub: DevHub answered a toolchain frame with nothing in it.")
			return 1
		}
	}
}

// writeBytes decodes one output frame onto its stream. A closed pipe on the
// reading end is how `devhub toolchain -- yes | head` ends: stop, as any
// program does (the connection closes with this process).
func writeBytes(encoded string, to io.Writer, io_ IO) int {
	bytes, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		fmt.Fprintf(io_.Stderr, "devhub: DevHub sent output that is not base64: %s\n", err)
		return 1
	}
	if _, err := to.Write(bytes); err != nil {
		if errors.Is(err, syscall.EPIPE) {
			return 141
		}
		fmt.Fprintf(io_.Stderr, "devhub: %s\n", err)
		return 1
	}
	return 0
}
