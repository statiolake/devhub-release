package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

// WaitPoll is how often --wait looks at its marker: a stat, here.
const WaitPoll = 250 * time.Millisecond

// WaitPingEvery is how many marker looks there are to one ping. A ping is a
// connection to DevHub — on a host, a channel opened on the ssh connection
// and a round trip — so it is asked every two seconds, not with every look:
// a closed editor is still seen within WaitPoll, and a DevHub that went away
// within two seconds plus a ping.
const WaitPingEvery = 8

// WaitSilence is how long DevHub may leave the pings unanswered before the
// wait is over. A connection it does not take is a DevHub that is gone; one
// that is taken and stays silent is as well a DevHub that is busy, or whose
// computer sleeps or is off the network for a moment, and the file is still
// open in it: `git commit` must not give up what the person is writing.
const WaitSilence = time.Minute

func randomHex(bytes int) string {
	buffer := make([]byte, bytes)
	_, _ = rand.Read(buffer)
	return hex.EncodeToString(buffer)
}

// MarkerPath is the marker named by id under a temporary directory. The app
// takes no other name (protocol.ts), and testdata/requests.jsonl has this one.
func MarkerPath(temporaryDirectory, id string) string {
	return filepath.Join(temporaryDirectory, "devhub-wait-"+id, "marker")
}

// CreateMarker makes the file a --wait holds the terminal open for: the
// app deletes it once the editor is closed. It exists before the request
// that names it, so "not there" can only mean "closed".
func CreateMarker(temporaryDirectory string) (string, error) {
	marker := MarkerPath(temporaryDirectory, randomHex(6))
	if err := os.MkdirAll(filepath.Dir(marker), 0o700); err != nil {
		return "", err
	}
	file, err := os.OpenFile(marker, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return "", err
	}
	return marker, file.Close()
}

// RemoveMarker removes the marker's directory, however the wait ended.
func RemoveMarker(marker string) { _ = os.RemoveAll(filepath.Dir(marker)) }

// WaitWorld is what WaitForClose looks at, so tests can drive it.
type WaitWorld struct {
	MarkerExists func() bool
	// What a ping finds (Ping).
	Devhub     func() Presence
	SocketPath string
	Pause      func(time.Duration)
	Now        func() time.Time
}

// MarkerWorld is the real one.
func MarkerWorld(marker, socketPath string) WaitWorld {
	return WaitWorld{
		// One that cannot be looked at is not one that is gone.
		MarkerExists: func() bool {
			_, err := os.Stat(marker)
			return !errors.Is(err, fs.ErrNotExist)
		},
		Devhub:     func() Presence { return Ping(socketPath, LivenessTimeout) },
		SocketPath: socketPath,
		Pause:      time.Sleep,
		Now:        time.Now,
	}
}

// WaitForClose returns once the marker is gone, and fails if DevHub stops
// answering first: nobody is left to close the file.
func WaitForClose(world WaitWorld) error {
	answered := world.Now()
	for look := 0; ; look++ {
		if !world.MarkerExists() {
			return nil
		}
		gone := false
		if look%WaitPingEvery == 0 {
			switch world.Devhub() {
			case Running:
				answered = world.Now()
			case Silent:
				gone = world.Now().Sub(answered) >= WaitSilence
			// A DevHub that is starting is another run than the one that opened
			// the file: that one is gone.
			case Nobody, Starting:
				gone = true
			}
		}
		if gone {
			return errors.New(notListening(world.SocketPath) + "ファイルが開いたまま止まったので、ファイルは閉じられず、閉じることでの保存もされていません。")
		}
		world.Pause(WaitPoll)
	}
}

// SpoolStdin copies what is piped in to a new 0600 file for `devhub -`.
func SpoolStdin(source io.Reader, temporaryDirectory string) (string, error) {
	path := filepath.Join(temporaryDirectory, "devhub-stdin-"+randomHex(6))
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(file, source); err != nil {
		file.Close()
		return "", err
	}
	return path, file.Close()
}
