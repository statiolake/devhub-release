package main

import (
	"fmt"
	"io"
	"strings"
	"time"
)

// TraceVariable set to 1 has the stages of the command timed
// (docs/devhub-cli.md, "Timing it"). testdata/trace.txt holds bench_cli.py to
// the line.
const TraceVariable = "DEVHUB_TRACE"

type traceMark struct {
	stage string
	at    time.Duration
}

type Tracer struct {
	start time.Time
	marks []traceMark
	asks  int
}

var trace *Tracer

func startTrace(env map[string]string, start time.Time) {
	if env[TraceVariable] == "1" {
		trace = &Tracer{start: start}
	} else {
		trace = nil
	}
}

// traceAsk starts a new request's stages.
func traceAsk() {
	if trace != nil {
		trace.asks++
	}
}

// traceStage marks the end of a stage of the current request.
func traceStage(stage string) {
	if trace == nil {
		return
	}
	if trace.asks > 1 {
		stage = fmt.Sprintf("%s#%d", stage, trace.asks)
	}
	trace.marks = append(trace.marks, traceMark{stage, time.Since(trace.start)})
}

func writeTrace(out io.Writer) {
	if trace == nil {
		return
	}
	trace.marks = append(trace.marks, traceMark{"exit", time.Since(trace.start)})
	fmt.Fprint(out, traceLine(trace.marks))
}

func traceLine(marks []traceMark) string {
	parts := make([]string, 0, len(marks))
	for _, mark := range marks {
		parts = append(parts, fmt.Sprintf("%s=%.2f", mark.stage, float64(mark.at.Microseconds())/1000))
	}
	return fmt.Sprintf("devhub-trace: %s\n", strings.Join(parts, " "))
}
