package main

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type hubFrame struct {
	kind    byte
	id      uint32
	payload []byte
}

type hubHarness struct {
	t      *testing.T
	in     *io.PipeWriter
	frames chan hubFrame
	done   chan int
}

func startHub(t *testing.T) *hubHarness {
	t.Helper()
	inReader, inWriter := io.Pipe()
	outReader, outWriter := io.Pipe()
	h := &hubHarness{t: t, in: inWriter, frames: make(chan hubFrame, 256), done: make(chan int, 1)}
	go func() {
		h.done <- hubMain(inReader, outWriter)
		_ = outWriter.Close()
	}()
	go func() {
		reader := bufio.NewReader(outReader)
		var header [9]byte
		for {
			if _, err := io.ReadFull(reader, header[:]); err != nil {
				close(h.frames)
				return
			}
			payload := make([]byte, binary.BigEndian.Uint32(header[5:9]))
			if _, err := io.ReadFull(reader, payload); err != nil {
				close(h.frames)
				return
			}
			h.frames <- hubFrame{header[0], binary.BigEndian.Uint32(header[1:5]), payload}
		}
	}()
	hello := h.next()
	if hello.kind != frameHello || string(hello.payload) != HubProtocol {
		t.Fatalf("the first frame is %d %q, not the hello", hello.kind, hello.payload)
	}
	return h
}

func (h *hubHarness) send(kind byte, id uint32, payload []byte) {
	h.t.Helper()
	var header [9]byte
	header[0] = kind
	binary.BigEndian.PutUint32(header[1:5], id)
	binary.BigEndian.PutUint32(header[5:9], uint32(len(payload)))
	if _, err := h.in.Write(append(header[:], payload...)); err != nil {
		h.t.Fatal(err)
	}
}

func (h *hubHarness) start(id uint32, script, stdin string) {
	h.t.Helper()
	payload, _ := json.Marshal(hubStart{Script: script, Stdin: stdin})
	h.send(frameStart, id, payload)
}

func (h *hubHarness) next() hubFrame {
	h.t.Helper()
	select {
	case frame, ok := <-h.frames:
		if !ok {
			h.t.Fatal("the hub closed its output")
		}
		return frame
	case <-time.After(10 * time.Second):
		h.t.Fatal("no frame from the hub in 10 seconds")
	}
	return hubFrame{}
}

// until reads one child's frames to its exit: what it wrote, and how it ended.
func (h *hubHarness) until(id uint32) (stdout, stderr string, exit hubExit) {
	h.t.Helper()
	var out, errOut strings.Builder
	for {
		frame := h.next()
		if frame.id != id {
			continue
		}
		switch frame.kind {
		case frameStdout:
			out.Write(frame.payload)
		case frameStderr:
			errOut.Write(frame.payload)
		case frameFailed:
			h.t.Fatalf("child %d could not start: %s", id, frame.payload)
		case frameExit:
			if err := json.Unmarshal(frame.payload, &exit); err != nil {
				h.t.Fatal(err)
			}
			return out.String(), errOut.String(), exit
		}
	}
}

func TestHubRunsAChildAndSaysEverythingBeforeItsExit(t *testing.T) {
	h := startHub(t)
	h.start(1, "printf out; printf err >&2; exit 3", "none")
	stdout, stderr, exit := h.until(1)
	if stdout != "out" || stderr != "err" {
		t.Fatalf("stdout %q, stderr %q", stdout, stderr)
	}
	if exit.Code == nil || *exit.Code != 3 || exit.Signal != nil {
		t.Fatalf("exit %+v, not code 3", exit)
	}
}

func TestHubCarriesStdinToTheChild(t *testing.T) {
	h := startHub(t)
	h.start(7, "cat", "pipe")
	h.send(frameStdin, 7, []byte("hello "))
	h.send(frameStdin, 7, []byte("hub"))
	h.send(frameStdinEnd, 7, nil)
	stdout, _, exit := h.until(7)
	if stdout != "hello hub" || exit.Code == nil || *exit.Code != 0 {
		t.Fatalf("stdout %q, exit %+v", stdout, exit)
	}
}

func TestHubGoesOnWhileAChildDoesNotReadItsStdin(t *testing.T) {
	h := startHub(t)
	h.start(1, "exec sleep 30", "pipe")
	// Far more than a pipe holds.
	h.send(frameStdin, 1, make([]byte, 1<<20))
	h.start(2, "printf other", "none")
	stdout, _, _ := h.until(2)
	if stdout != "other" {
		t.Fatalf("the other child wrote %q", stdout)
	}
	h.send(frameKill, 1, []byte("SIGTERM"))
	_, _, exit := h.until(1)
	if exit.Signal == nil || *exit.Signal != "SIGTERM" {
		t.Fatalf("exit %+v after a kill", exit)
	}
}

func TestHubSaysWhatAChildHasTaken(t *testing.T) {
	h := startHub(t)
	h.start(3, "exec cat >/dev/null", "pipe")
	h.send(frameStdin, 3, make([]byte, 1<<20))
	if frame := h.next(); frame.kind != frameTaken || binary.BigEndian.Uint32(frame.payload) != 1<<20 {
		t.Fatalf("frame %d %v, not all of it taken", frame.kind, frame.payload)
	}
	h.send(frameStdinEnd, 3, nil)
	if _, _, exit := h.until(3); exit.Code == nil || *exit.Code != 0 {
		t.Fatalf("exit %+v", exit)
	}
}

func TestHubRunsChildrenAtTheSameTime(t *testing.T) {
	h := startHub(t)
	// The first waits for the second to have run: one at a time, it never ends.
	dir := t.TempDir()
	marker := filepath.Join(dir, "second-ran")
	h.start(1, "while [ ! -f '"+marker+"' ]; do sleep 0.05; done; printf first", "none")
	h.start(2, "touch '"+marker+"'; printf second", "none")
	seen := map[uint32]string{}
	for len(seen) < 2 {
		frame := h.next()
		if frame.kind == frameStdout {
			seen[frame.id] += string(frame.payload)
		}
	}
	if seen[1] != "first" || seen[2] != "second" {
		t.Fatalf("saw %v", seen)
	}
}

func TestHubKillEndsTheChildsWholeGroup(t *testing.T) {
	h := startHub(t)
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "pid")
	// A child of the child, as a stream's `tail` is of its script.
	h.start(4, "sleep 30 & echo $! > '"+pidFile+"'; wait", "pipe")
	deadline := time.Now().Add(5 * time.Second)
	for {
		if data, err := os.ReadFile(pidFile); err == nil && len(strings.TrimSpace(string(data))) > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the child did not start its own child")
		}
		time.Sleep(20 * time.Millisecond)
	}
	h.send(frameKill, 4, []byte("SIGTERM"))
	_, _, exit := h.until(4)
	if exit.Signal == nil && (exit.Code == nil || *exit.Code == 0) {
		t.Fatalf("exit %+v after a kill", exit)
	}
}

func TestHubSendsTheSignalItIsAskedFor(t *testing.T) {
	h := startHub(t)
	h.start(6, "trap 'exit 7' PIPE; echo ready; while :; do sleep 0.05; done", "none")
	if frame := h.next(); frame.kind != frameStdout {
		t.Fatalf("frame %d before the child was ready", frame.kind)
	}
	h.send(frameKill, 6, []byte("SIGPIPE"))
	_, _, exit := h.until(6)
	if exit.Code == nil || *exit.Code != 7 {
		t.Fatalf("exit %+v, not the child's own answer to SIGPIPE", exit)
	}
}

func TestHubEndsEveryChildWhenDevHubGoes(t *testing.T) {
	h := startHub(t)
	h.start(9, "sleep 30", "pipe")
	// Let it start before DevHub's side closes.
	time.Sleep(200 * time.Millisecond)
	_ = h.in.Close()
	select {
	case code := <-h.done:
		if code != 0 {
			t.Fatalf("the hub exited %d", code)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the hub outlived DevHub by 10 seconds: its children were not ended")
	}
}

func TestHubSaysAChildCouldNotStart(t *testing.T) {
	h := startHub(t)
	h.send(frameStart, 5, []byte("not json"))
	frame := h.next()
	if frame.kind != frameFailed || frame.id != 5 {
		t.Fatalf("frame %d for %d, not a failure for 5", frame.kind, frame.id)
	}
}
