package main

// The host hub: one long-lived `ssh <host> devhub __hub` that runs every
// command and stream DevHub has for this host, so that one SSH session
// carries all of them instead of one session each.
//
// An Agent needs a stream for as long as it runs (the `tail -f` of its
// journal), and one more for every write to it. An SSH connection allows few
// sessions at once (sshd's MaxSessions is 10 by default): with a session for
// each, ten Agents would be the most a host could carry, and the ones held
// open would crowd out the short ones well before that.
//
// The protocol is frames both ways on the hub's stdin and stdout, in
// `apps/desktop/src/main/terminal/hubChild.ts`'s words:
//
//	type (1 byte) | id (4 bytes, big-endian) | length (4 bytes) | payload
//
// From DevHub: start (a JSON {script, stdin}), stdin bytes, stdin end, kill
// (a signal name). From the hub: hello (once, id 0), stdout and stderr bytes,
// exit (a JSON {code, signal}, after every byte of output), failed (it could
// not be started). Each child is `/bin/sh -c script` in a process group of
// its own; the script is the same one an ssh command line would have carried
// (`remoteScript`), so its environment and its refusals are the same too.
//
// When DevHub goes — its end of the connection closes, so the hub's stdin
// ends — every child's group is ended with it, as ssh's would have been.

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"sync"
	"syscall"
)

// What DevHub and the hub both know of each other (the word, the protocol, the
// frames) is the app's to say (main/terminal/hubChild.ts), and testdata/known.json
// holds these to it.

// HubCommand is the hidden word that starts the hub.
const HubCommand = "__hub"

// HubProtocol is what the hello says: a DevHub that speaks another refuses
// the hub and goes back to one ssh session per command.
const HubProtocol = "devhub-hub 1"

// Frame types. DevHub's own are below 10, the hub's from 10.
const (
	frameStart    byte = 1
	frameStdin    byte = 2
	frameStdinEnd byte = 3
	frameKill     byte = 4

	frameHello  byte = 10
	frameStdout byte = 11
	frameStderr byte = 12
	frameExit   byte = 13
	frameFailed byte = 14
)

// maxFramePayload bounds one frame, so that a corrupt length cannot make the
// hub allocate gigabytes. Output is cut into frames far smaller than this.
const maxFramePayload = 64 << 20

type hubStart struct {
	Script string `json:"script"`
	Stdin  string `json:"stdin"`
}

// What a child's stdin is: held open and written by stdin frames, or /dev/null.
const (
	stdinPipe = "pipe"
	stdinNone = "none"
)

type hubExit struct {
	Code   *int    `json:"code"`
	Signal *string `json:"signal"`
}

type hubChild struct {
	cmd   *exec.Cmd
	stdin io.WriteCloser
	// Guards stdin, which the reader writes and closes while the child's own
	// goroutine may close it too.
	mu        sync.Mutex
	stdinDone bool
}

type hub struct {
	out    *bufio.Writer
	outMu  sync.Mutex
	mu     sync.Mutex
	kids   map[uint32]*hubChild
	shell  string
	wg     sync.WaitGroup
	closed bool
}

// hubMain runs the hub on stdin and stdout until stdin ends.
func hubMain(stdin io.Reader, stdout io.Writer) int {
	h := &hub{
		out:   bufio.NewWriterSize(stdout, 64<<10),
		kids:  map[uint32]*hubChild{},
		shell: "/bin/sh",
	}
	if err := h.write(frameHello, 0, []byte(HubProtocol)); err != nil {
		return 1
	}
	err := h.read(bufio.NewReaderSize(stdin, 64<<10))
	h.endAll()
	h.wg.Wait()
	if err != nil && !errors.Is(err, io.EOF) {
		fmt.Fprintf(os.Stderr, "devhub hub: %s\n", err)
		return 1
	}
	return 0
}

// write sends one frame, whole, and flushes it: a frame is the unit a reader
// on the other side waits for, and one held in a buffer is one that never
// arrives.
func (h *hub) write(kind byte, id uint32, payload []byte) error {
	h.outMu.Lock()
	defer h.outMu.Unlock()
	var header [9]byte
	header[0] = kind
	binary.BigEndian.PutUint32(header[1:5], id)
	binary.BigEndian.PutUint32(header[5:9], uint32(len(payload)))
	if _, err := h.out.Write(header[:]); err != nil {
		return err
	}
	if _, err := h.out.Write(payload); err != nil {
		return err
	}
	return h.out.Flush()
}

func (h *hub) read(in *bufio.Reader) error {
	var header [9]byte
	for {
		if _, err := io.ReadFull(in, header[:]); err != nil {
			return err
		}
		kind := header[0]
		id := binary.BigEndian.Uint32(header[1:5])
		size := binary.BigEndian.Uint32(header[5:9])
		if size > maxFramePayload {
			return fmt.Errorf("a frame of %d bytes is past the limit", size)
		}
		payload := make([]byte, size)
		if _, err := io.ReadFull(in, payload); err != nil {
			return err
		}
		switch kind {
		case frameStart:
			h.start(id, payload)
		case frameStdin:
			if child := h.child(id); child != nil {
				child.mu.Lock()
				if !child.stdinDone && child.stdin != nil {
					// A child that stopped reading is its own answer; the write
					// failing says nothing the exit will not.
					_, _ = child.stdin.Write(payload)
				}
				child.mu.Unlock()
			}
		case frameStdinEnd:
			if child := h.child(id); child != nil {
				child.closeStdin()
			}
		case frameKill:
			if child := h.child(id); child != nil {
				child.signal(signalNamed(string(payload)))
			}
		default:
			return fmt.Errorf("a frame of an unknown type %d", kind)
		}
	}
}

func (h *hub) child(id uint32) *hubChild {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.kids[id]
}

func (h *hub) start(id uint32, payload []byte) {
	var request hubStart
	if err := json.Unmarshal(payload, &request); err != nil {
		_ = h.write(frameFailed, id, []byte("the start frame is not JSON: "+err.Error()))
		return
	}
	cmd := exec.Command(h.shell, "-c", request.Script)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	child := &hubChild{cmd: cmd}
	if request.Stdin == stdinPipe {
		pipe, err := cmd.StdinPipe()
		if err != nil {
			_ = h.write(frameFailed, id, []byte(err.Error()))
			return
		}
		child.stdin = pipe
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = h.write(frameFailed, id, []byte(err.Error()))
		return
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		_ = h.write(frameFailed, id, []byte(err.Error()))
		return
	}
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return
	}
	if err := cmd.Start(); err != nil {
		h.mu.Unlock()
		_ = h.write(frameFailed, id, []byte(err.Error()))
		return
	}
	h.kids[id] = child
	h.wg.Add(1)
	h.mu.Unlock()

	go func() {
		defer h.wg.Done()
		var pumps sync.WaitGroup
		pumps.Add(2)
		go h.pump(&pumps, frameStdout, id, stdout)
		go h.pump(&pumps, frameStderr, id, stderr)
		// Every byte first, then the exit: the exit is the last frame of a
		// child, and a reader may stop listening once it has it.
		pumps.Wait()
		waitErr := cmd.Wait()
		child.closeStdin()
		h.mu.Lock()
		delete(h.kids, id)
		h.mu.Unlock()
		_ = h.write(frameExit, id, exitPayload(cmd, waitErr))
	}()
}

// pump copies one of a child's pipes into frames until it closes.
func (h *hub) pump(done *sync.WaitGroup, kind byte, id uint32, from io.Reader) {
	defer done.Done()
	buffer := make([]byte, 32<<10)
	for {
		n, err := from.Read(buffer)
		if n > 0 {
			chunk := make([]byte, n)
			copy(chunk, buffer[:n])
			if h.write(kind, id, chunk) != nil {
				// DevHub is gone. Keep draining so that the child is not
				// blocked on a full pipe while it is being ended.
				_, _ = io.Copy(io.Discard, from)
				return
			}
		}
		if err != nil {
			return
		}
	}
}

func (c *hubChild) closeStdin() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.stdinDone || c.stdin == nil {
		c.stdinDone = true
		return
	}
	c.stdinDone = true
	_ = c.stdin.Close()
}

// signal ends the child's whole group: a script that started a `tail` beside
// a watchdog has two processes holding its pipes, and both must go.
func (c *hubChild) signal(sig syscall.Signal) {
	if c.cmd.Process == nil {
		return
	}
	if err := syscall.Kill(-c.cmd.Process.Pid, sig); err != nil {
		_ = c.cmd.Process.Signal(sig)
	}
}

// endAll ends every child, as the end of an ssh session would have: their
// stdin closes, and their groups are told to stop.
func (h *hub) endAll() {
	h.mu.Lock()
	h.closed = true
	kids := make([]*hubChild, 0, len(h.kids))
	for _, child := range h.kids {
		kids = append(kids, child)
	}
	h.mu.Unlock()
	for _, child := range kids {
		child.closeStdin()
		child.signal(syscall.SIGHUP)
		child.signal(syscall.SIGTERM)
	}
}

// signalNames are the signals the hub is asked for and says an end was by.
var signalNames = map[syscall.Signal]string{
	syscall.SIGKILL: "SIGKILL",
	syscall.SIGTERM: "SIGTERM",
	syscall.SIGINT:  "SIGINT",
	syscall.SIGHUP:  "SIGHUP",
	syscall.SIGPIPE: "SIGPIPE",
}

// signalNamed is the signal of a name; a name not among them is SIGTERM.
func signalNamed(name string) syscall.Signal {
	for signal, its := range signalNames {
		if its == name {
			return signal
		}
	}
	return syscall.SIGTERM
}

func exitPayload(cmd *exec.Cmd, waitErr error) []byte {
	var result hubExit
	state := cmd.ProcessState
	if state != nil {
		if status, ok := state.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			name := signalName(status.Signal())
			result.Signal = &name
		} else {
			code := state.ExitCode()
			result.Code = &code
		}
	} else {
		code := 127
		if waitErr == nil {
			code = 0
		}
		result.Code = &code
	}
	encoded, _ := json.Marshal(result)
	return encoded
}

func signalName(sig syscall.Signal) string {
	if name, ok := signalNames[sig]; ok {
		return name
	}
	return fmt.Sprintf("SIG%d", int(sig))
}
