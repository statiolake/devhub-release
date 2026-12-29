package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

const (
	InstallCommandHint = "DevHub のコマンドライン (Cmd+Q :) の「'devhub' コマンドを PATH にインストール」"
	// How long the socket of a DevHub this started may take to be there. The
	// socket is the first thing of a start, so this is the time to a process
	// of DevHub's; the start itself, once the socket answers, is DevHub's to
	// give up on (START_LIMIT_MS in devhubStart.ts), and longer.
	LaunchTimeout = 30 * time.Second
	// How often the socket is looked at while DevHub starts. A socket file
	// that is not there yet is a failed connect, which costs nothing, so the
	// look is often: DevHub is answered within this of being up.
	LaunchPoll = 20 * time.Millisecond
)

// Launcher is what to do when nothing answers: start DevHub (this Mac) or
// say why it cannot be started from here (a host).
type Launcher struct {
	SocketPath  string
	Description string
	CannotStart func(reason string) string
	Open        func() error // returns once started, or with why not
	Answers     func() bool
	// Waiting says that the command waits for DevHub to start, once this
	// starts it; nil says nothing.
	Waiting func()
	// Pause waits one poll, or less if the start fails meanwhile (its
	// error, then).
	Pause func(time.Duration, <-chan error) error
	Now   func() time.Time
}

// ParseLaunchCommand reads DEVHUB_LAUNCH_COMMAND, a JSON array of strings.
func ParseLaunchCommand(raw string) ([]string, error) {
	if raw == "" {
		return nil, fmt.Errorf("%s が設定されていないので、このランチャーは DevHub の起動のしかたを知りません。%s を実行して書き直してください。", LaunchCommandVariable, InstallCommandHint)
	}
	var command []string
	if err := json.Unmarshal([]byte(raw), &command); err != nil || len(command) == 0 {
		return nil, fmt.Errorf("%s がコマンドになっていません: %s。%s を実行して書き直してください。", LaunchCommandVariable, raw, InstallCommandHint)
	}
	return command, nil
}

func systemLauncher(socketPath string) Launcher {
	return Launcher{
		SocketPath: socketPath,
		Answers:    func() bool { return Ping(socketPath, LivenessTimeout) >= Starting },
		Pause:      pauseOrFail,
		Now:        time.Now,
	}
}

// CommandLauncher starts DevHub with the launch command, detached.
func CommandLauncher(socketPath string, command []string, env []string) Launcher {
	launcher := systemLauncher(socketPath)
	joined := strings.Join(command, " ")
	launcher.Description = joined
	launcher.CannotStart = func(reason string) string {
		return fmt.Sprintf("DevHub は動いておらず、起動もできませんでした: %s\n'devhub' ランチャーは %s で DevHub を起動します。DevHub を移したなら、%s をもう一度実行してください。", reason, joined, InstallCommandHint)
	}
	launcher.Open = func() error { return runDetached(command, env) }
	return launcher
}

// notListening says that no DevHub answers at socketPath.
func notListening(socketPath string) string {
	return fmt.Sprintf("DevHub が %s で待ち受けていません。", socketPath)
}

// noSocketNamed says that nothing here names the DevHub to ask.
func noSocketNamed() string {
	return fmt.Sprintf("%s が設定されていないので、ここから届く DevHub がありません。%s を実行して、これを設定するランチャーを書いてください。", ControlSocketVariable, InstallCommandHint)
}

// NoLauncher asks a DevHub that runs, and starts none: there is no launch
// command to start it with (why). DevHub's own askpass is run so
// (apps/desktop/src/main/secrets/ssh/sshSecrets.ts).
func NoLauncher(socketPath string, why error) Launcher {
	launcher := systemLauncher(socketPath)
	launcher.Description = "なし"
	launcher.CannotStart = func(reason string) string {
		return notListening(socketPath) + reason
	}
	launcher.Open = func() error { return why }
	return launcher
}

// ForwardedSocketLauncher is a host's: DevHub runs where the window is.
func ForwardedSocketLauncher(socketPath, machine string) Launcher {
	nothing := notListening(socketPath)
	launcher := systemLauncher(socketPath)
	launcher.Description = "なし (DevHub は " + machine + " では動きません)"
	launcher.CannotStart = func(string) string {
		return fmt.Sprintf("%s\nDevHub はこのウインドウのマシンで動き、転送したソケットで %s に届いているので、ここからは起動できません。DevHub が動いていて、%s のウインドウが開いたままか確かめてください。", nothing, machine, machine)
	}
	launcher.Open = func() error { return errors.New(nothing) }
	return launcher
}

// runDetached starts the command in a session of its own and returns once
// it has started — or, if it exits non-zero first, with that.
func runDetached(command []string, env []string) error {
	cmd := exec.Command(command[0], command[1:]...)
	cmd.Env = withoutVariable(env, "ELECTRON_RUN_AS_NODE")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	select {
	case err := <-exited:
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() > 0 {
			return fmt.Errorf("%s が終了コード %d で終わりました", command[0], exit.ExitCode())
		}
		return nil
	case <-time.After(LaunchTimeout):
		return nil
	}
}

func withoutVariable(env []string, name string) []string {
	out := make([]string, 0, len(env))
	for _, entry := range env {
		if !strings.HasPrefix(entry, name+"=") {
			out = append(out, entry)
		}
	}
	return out
}

// SendOrLaunch sends; if nobody is there, starts DevHub, waits for its
// socket to answer, and sends again. The socket answers from the first of the
// start: DevHub itself holds the request until it has started (Session.Held).
func SendOrLaunch(send func() (Response, error), launcher Launcher) (Response, error) {
	response, err := send()
	if !errors.Is(err, ErrNotRunning) {
		return response, err
	}
	if err := LaunchAndWait(launcher); err != nil {
		return Response{}, err
	}
	return send()
}

// LaunchAndWait starts DevHub and waits for the socket, whichever ends
// first: a start that failed, or an answer. A start that failed is said as
// soon as it fails, not at the next poll.
func LaunchAndWait(launcher Launcher) error {
	if launcher.Waiting != nil {
		launcher.Waiting()
	}
	failed := make(chan error, 1)
	go func() {
		if err := launcher.Open(); err != nil {
			failed <- errors.New(launcher.CannotStart(err.Error()))
		}
	}()
	deadline := launcher.Now().Add(LaunchTimeout)
	for {
		select {
		case err := <-failed:
			return err
		default:
		}
		if launcher.Answers() {
			return nil
		}
		if !launcher.Now().Before(deadline) {
			return fmt.Errorf("%s で DevHub を起動しましたが、%s で %d 秒以内に待ち受けが始まりませんでした。", launcher.Description, launcher.SocketPath, int(LaunchTimeout/time.Second))
		}
		if err := launcher.Pause(LaunchPoll, failed); err != nil {
			return err
		}
	}
}

// pauseOrFail waits the poll out, or returns at once with a start that
// failed meanwhile.
func pauseOrFail(poll time.Duration, failed <-chan error) error {
	timer := time.NewTimer(poll)
	defer timer.Stop()
	select {
	case err := <-failed:
		return err
	case <-timer.C:
		return nil
	}
}

func osEnvironment() map[string]string {
	env := map[string]string{}
	for _, entry := range os.Environ() {
		if name, value, ok := strings.Cut(entry, "="); ok {
			env[name] = value
		}
	}
	return env
}
