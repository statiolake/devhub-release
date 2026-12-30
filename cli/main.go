// Command devhub drives the running DevHub from a terminal
// (docs/devhub-cli.md).
package main

import (
	"os"
	"time"
)

func main() {
	start := time.Now()
	if len(os.Args) == 2 && os.Args[1] == HubCommand {
		os.Exit(hubMain(os.Stdin, os.Stdout))
	}
	if len(os.Args) == 2 && os.Args[1] == PeerCommand {
		os.Exit(peerMain(os.Stdout, os.Stderr))
	}
	os.Exit(devhubMain(os.Args[1:], osEnvironment(), start))
}
