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

const toolchainUsage = "`--` のあとにコマンドを付けてください。例: devhub toolchain -- cargo test"

func parseToolchain(rest []string) Command {
	if len(rest) == 0 || rest[0] != "--" {
		return invalid("toolchain はワークスペースのツールチェーンでコマンドを実行します。" + toolchainUsage)
	}
	if len(rest) == 1 || rest[1] == "" {
		return invalid(toolchainUsage)
	}
	return Command{Kind: KindToolchain, Args: append([]string{}, rest[1:]...)}
}

// toolchainFrame is protocol.ts's ToolchainFrame.
type toolchainFrame struct {
	Held    bool    `json:"held"`
	Stdin   bool    `json:"stdin"`
	Stdout  *string `json:"stdout"`
	Stderr  *string `json:"stderr"`
	OK      *bool   `json:"ok"`
	Code    int     `json:"code"`
	Message string  `json:"message"`
}

// toolchainInput is protocol.ts's ToolchainInput.
type toolchainInput struct {
	Stdin    string `json:"stdin,omitempty"`
	StdinEnd bool   `json:"stdinEnd,omitempty"`
}

// runToolchain is `devhub toolchain -- <cmd>` (docs/devhub-cli.md, "Streaming:
// `devhub toolchain`").
func runToolchain(command Command, socketPath string, launcher Launcher, caller Caller, waiting func(), io_ IO) int {
	request, _ := RequestFor(command, io_.Cwd, io_.Home, "", caller)
	var session *Session
	_, err := SendOrLaunch(func() (Response, error) {
		opened, err := Dial(socketPath)
		if err != nil {
			return Response{}, err
		}
		if err := say(opened.connection, request); err != nil {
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
			if say(session.connection, toolchainInput{Stdin: base64.StdEncoding.EncodeToString(buffer[:count])}) != nil {
				return
			}
		}
		if err != nil {
			// EOF, or a stdin that cannot be read (a closed one): the program
			// gets the end of its input either way.
			_ = say(session.connection, toolchainInput{StdinEnd: true})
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
			fmt.Fprintf(io_.Stderr, "devhub: %s\n", unread(err))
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
			fmt.Fprintf(io_.Stderr, "devhub: %s\n", unread(errors.New("an empty frame")))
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
		fmt.Fprintf(io_.Stderr, "devhub: %s\n", unread(err))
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
