package main

// `devhub clipboard copy` and `devhub clipboard paste`: this Mac's clipboard
// from wherever the command runs — a pane on this Mac, a pane on an SSH host
// over the socket forwarded there, a script, a TUI (docs/clipboard.md).
//
// `devhub clipboard --as <tool> [--] <args>` is the same, spoken as a
// clipboard tool speaks: pbcopy, pbpaste, xclip, xsel, wl-copy, wl-paste.
// DevHub puts a small script of each name in front of a pane's PATH that
// runs this (`terminal/clipboardShims.ts`), so a TUI, a git editor, a script
// or an editor's own provider detection that looks for one of them reaches
// the Mac's clipboard. Only the options those tools are run with for text
// are understood; a selection or register (`-selection primary`, `-p`,
// `"*`) is the one clipboard there is.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"
)

// MaxClipboardBytes is the most the command moves either way: the app's
// limit (testdata/known.json), kept here too: a copy over it is
// refused before anything is sent, so a stray `cat big.log | pbcopy` does
// not hold the ssh connection a host's panes share.
const MaxClipboardBytes = 16 << 20

// clipboardTimeout bounds one request: 16 MiB over a slow link included.
const clipboardTimeout = 2 * time.Minute

// ClipboardTools are the names DevHub writes a script for (testdata/known.json).
var ClipboardTools = []string{"pbcopy", "pbpaste", "xclip", "xsel", "wl-copy", "wl-paste"}

// ClipboardOp is what one invocation does.
type ClipboardOp struct {
	// "copy", "paste", or "" for nothing to do (a version, a list of types
	// printed already).
	Op string
	// Copy: the text given in the arguments rather than on stdin (wl-copy's
	// words, xclip's files read), when Given.
	Text  string
	Given bool
	// Copy: one trailing newline dropped (wl-copy -n, xclip -rmlastnl).
	TrimNewline bool
	// Copy: the clipboard's text with stdin after it (xsel -a).
	Append bool
	// Copy: stdin echoed to stdout too (xclip -f).
	Filter bool
	// Paste: a newline after text that does not end in one (wl-paste
	// without -n).
	AddNewline bool
	// Printed instead of doing anything (wl-paste -l, xclip -o -t TARGETS).
	Print string
}

// isClipboardCommand says whether the words are `clipboard copy|paste|--as`.
func isClipboardCommand(argv []string) bool {
	if len(argv) < 2 || argv[0] != "clipboard" {
		return false
	}
	switch argv[1] {
	case "copy", "paste", "--as":
		return true
	}
	return false
}

// ParseClipboard reads the words after `clipboard`.
func ParseClipboard(args []string, stdinTerminal bool) (ClipboardOp, error) {
	if len(args) > 0 && args[0] == "--as" {
		if len(args) < 2 {
			return ClipboardOp{}, errors.New("--as のあとにはクリップボードのツール名を付けてください: " + strings.Join(ClipboardTools, ", "))
		}
		rest := args[2:]
		if len(rest) > 0 && rest[0] == "--" {
			rest = rest[1:]
		}
		return parseTool(args[1], rest, stdinTerminal)
	}
	op := args[0]
	for index := 1; index < len(args); index++ {
		switch arg := args[index]; {
		case arg == "-r" || arg == "--register" || arg == "--selection":
			// Any register or selection is the Mac's one clipboard.
			index++
			if index >= len(args) {
				return ClipboardOp{}, fmt.Errorf("%s のあとには名前を付けてください", arg)
			}
		case strings.HasPrefix(arg, "--register=") || strings.HasPrefix(arg, "--selection="):
		default:
			return ClipboardOp{}, fmt.Errorf("devhub clipboard %s に '%s' は付けられません", op, arg)
		}
	}
	return ClipboardOp{Op: op}, nil
}

// parseTool reads a clipboard tool's command line.
func parseTool(tool string, args []string, stdinTerminal bool) (ClipboardOp, error) {
	switch tool {
	case "pbcopy":
		return ClipboardOp{Op: "copy"}, nil
	case "pbpaste":
		return ClipboardOp{Op: "paste"}, nil
	case "xclip":
		return parseXclip(args)
	case "xsel":
		return parseXsel(args, stdinTerminal)
	case "wl-copy":
		return parseWlCopy(args)
	case "wl-paste":
		return parseWlPaste(args)
	}
	return ClipboardOp{}, fmt.Errorf("--as に %q は使えません。%s のどれかにしてください", tool, strings.Join(ClipboardTools, ", "))
}

// textTarget says whether an X target or a MIME type names text.
func textTarget(target string) bool {
	switch strings.ToLower(target) {
	case "utf8_string", "text", "string", "compound_text", "text/plain", "text/plain;charset=utf-8":
		return true
	}
	return strings.HasPrefix(strings.ToLower(target), "text/")
}

// textTargets is what the clipboard is offered as, asked by xclip or wl-paste.
const textTargets = "UTF8_STRING\nTEXT\nSTRING\ntext/plain;charset=utf-8\ntext/plain\n"

// xclip takes any unambiguous prefix of an option, with one dash.
func xclipOption(arg string, names ...string) bool {
	if len(arg) < 2 || arg[0] != '-' {
		return false
	}
	word := strings.TrimLeft(arg, "-")
	for _, name := range names {
		if word != "" && strings.HasPrefix(name, word) {
			return true
		}
	}
	return false
}

func parseXclip(args []string) (ClipboardOp, error) {
	op := ClipboardOp{Op: "copy"}
	target := ""
	stdin := false
	var files []string
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "-o" || xclipOption(arg, "out"):
			op.Op = "paste"
		case arg == "-i" || xclipOption(arg, "in"):
			op.Op = "copy"
		case xclipOption(arg, "selection", "target", "display", "loops"):
			index++
			if index >= len(args) {
				return op, fmt.Errorf("xclip: %s のあとには値を付けてください", arg)
			}
			if xclipOption(arg, "target") {
				target = args[index]
			}
		case xclipOption(arg, "rmlastnl"):
			op.TrimNewline = true
		case xclipOption(arg, "filter"):
			op.Filter = true
		case xclipOption(arg, "version"):
			return ClipboardOp{Print: "xclip version 0.13 (DevHub: this Mac's clipboard)\n"}, nil
		case xclipOption(arg, "help"):
			return ClipboardOp{Print: "DevHub の xclip: -i (既定) で標準入力か指定したファイルをコピー、-o で貼り付け。どの selection も DevHub のあるマシンのクリップボードです。\n"}, nil
		case xclipOption(arg, "quiet", "silent", "verbose", "noutf8", "sensitive", "alt-text", "wait"):
			if xclipOption(arg, "alt-text", "wait") {
				index++
			}
		case arg == "-":
			stdin = true
		case strings.HasPrefix(arg, "-"):
			return op, fmt.Errorf("xclip: DevHub の xclip に %s はありません", arg)
		default:
			files = append(files, arg)
		}
	}
	if op.Op == "paste" && target != "" {
		if target == "TARGETS" {
			return ClipboardOp{Print: textTargets}, nil
		}
		if !textTarget(target) {
			return op, fmt.Errorf("xclip: Error: target %s not available", target)
		}
	}
	if op.Op == "copy" && target != "" && !textTarget(target) {
		return op, fmt.Errorf("xclip: DevHub がコピーするのはテキストだけです (%s は扱えません)", target)
	}
	if op.Op == "copy" && len(files) > 0 {
		if stdin {
			return op, errors.New("xclip: 標準入力 (-) とファイルは一緒に渡せません。どちらかにしてください")
		}
		var text bytes.Buffer
		for _, file := range files {
			read, err := os.ReadFile(file)
			if err != nil {
				return op, fmt.Errorf("xclip: %s: %w", file, err)
			}
			text.Write(read)
		}
		op.Text, op.Given = text.String(), true
	}
	return op, nil
}

func parseXsel(args []string, stdinTerminal bool) (ClipboardOp, error) {
	input, output, appendTo, clear := false, false, false, false
	flags := splitShortFlags(args)
	for index := 0; index < len(flags); index++ {
		switch arg := flags[index]; arg {
		case "-i", "--input":
			input = true
		case "-o", "--output":
			output = true
		case "-a", "--append":
			input, appendTo = true, true
		case "-c", "--clear", "-d", "--delete":
			clear = true
		case "-p", "--primary", "-s", "--secondary", "-b", "--clipboard", "-k", "--keep",
			"-x", "--exchange", "-f", "--follow", "-z", "--zeroflag", "-n", "--nodetach",
			"-v", "--verbose", "--trim":
		case "-t", "--selectionTimeout":
			// Its value: how long to wait for another's selection.
			index++
			if index >= len(flags) {
				return ClipboardOp{}, fmt.Errorf("xsel: %s のあとには値を付けてください", arg)
			}
		case "--version":
			return ClipboardOp{Print: "xsel version 1.2.1 (DevHub: this Mac's clipboard)\n"}, nil
		case "-h", "--help":
			return ClipboardOp{Print: "DevHub の xsel: -i で標準入力をコピー、-a で追記、-o で貼り付け、-c で消去。どの selection も DevHub のあるマシンのクリップボードです。\n"}, nil
		default:
			return ClipboardOp{}, fmt.Errorf("xsel: DevHub の xsel に %s はありません", arg)
		}
	}
	switch {
	case clear:
		return ClipboardOp{Op: "copy", Given: true}, nil
	case input && !output:
		return ClipboardOp{Op: "copy", Append: appendTo}, nil
	case output && !input:
		return ClipboardOp{Op: "paste"}, nil
	case input && output:
		return ClipboardOp{}, errors.New("xsel: -i と -o は一緒に使えません。どちらかにしてください")
	}
	// xsel's own rule: input when stdin is not a terminal, else output.
	if !stdinTerminal {
		return ClipboardOp{Op: "copy"}, nil
	}
	return ClipboardOp{Op: "paste"}, nil
}

// splitShortFlags turns `-ib` into `-i -b`; long options stay as they are.
func splitShortFlags(args []string) []string {
	var out []string
	for _, arg := range args {
		if len(arg) > 2 && arg[0] == '-' && arg[1] != '-' {
			for _, letter := range arg[1:] {
				out = append(out, "-"+string(letter))
			}
			continue
		}
		out = append(out, arg)
	}
	return out
}

func parseWlCopy(args []string) (ClipboardOp, error) {
	op := ClipboardOp{Op: "copy"}
	var words []string
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--":
			words = append(words, args[index+1:]...)
			index = len(args)
		case arg == "-n" || arg == "--trim-newline":
			op.TrimNewline = true
		case arg == "-c" || arg == "--clear":
			return ClipboardOp{Op: "copy", Given: true}, nil
		case arg == "-t" || arg == "--type" || arg == "-s" || arg == "--seat":
			index++
			if index >= len(args) {
				return op, fmt.Errorf("wl-copy: %s のあとには値を付けてください", arg)
			}
			if (arg == "-t" || arg == "--type") && !textTarget(args[index]) {
				return op, fmt.Errorf("wl-copy: DevHub がコピーするのはテキストだけです (%s は扱えません)", args[index])
			}
		case strings.HasPrefix(arg, "--type="):
			if !textTarget(strings.TrimPrefix(arg, "--type=")) {
				return op, fmt.Errorf("wl-copy: DevHub がコピーするのはテキストだけです (%s は扱えません)", strings.TrimPrefix(arg, "--type="))
			}
		case arg == "-p" || arg == "--primary" || arg == "-o" || arg == "--paste-once" ||
			arg == "-f" || arg == "--foreground" || arg == "--regular" || arg == "--sensitive":
		case arg == "-v" || arg == "--version":
			return ClipboardOp{Print: wlVersion}, nil
		case arg == "-h" || arg == "--help":
			return ClipboardOp{Print: "DevHub の wl-copy: 標準入力か引数の語をコピーします。どの selection も DevHub のあるマシンのクリップボードです。\n"}, nil
		case strings.HasPrefix(arg, "-") && arg != "-":
			return op, fmt.Errorf("wl-copy: DevHub の wl-copy に %s はありません", arg)
		default:
			words = append(words, arg)
		}
	}
	if len(words) > 0 {
		op.Text, op.Given = strings.Join(words, " "), true
	}
	return op, nil
}

func parseWlPaste(args []string) (ClipboardOp, error) {
	op := ClipboardOp{Op: "paste", AddNewline: true}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "-n" || arg == "--no-newline":
			op.AddNewline = false
		case arg == "-l" || arg == "--list-types":
			return ClipboardOp{Print: textTargets}, nil
		case arg == "-t" || arg == "--type" || arg == "-s" || arg == "--seat":
			index++
			if index >= len(args) {
				return op, fmt.Errorf("wl-paste: %s のあとには値を付けてください", arg)
			}
			if (arg == "-t" || arg == "--type") && !textTarget(args[index]) {
				return op, errors.New("No suitable type of content copied")
			}
		case arg == "-p" || arg == "--primary":
		case arg == "-w" || arg == "--watch":
			return op, errors.New("wl-paste: DevHub の wl-paste に --watch はありません")
		case arg == "-v" || arg == "--version":
			return ClipboardOp{Print: wlVersion}, nil
		case arg == "-h" || arg == "--help":
			return ClipboardOp{Print: "DevHub の wl-paste: DevHub のあるマシンのクリップボードを出力します。-n で末尾の改行なし。\n"}, nil
		default:
			return op, fmt.Errorf("wl-paste: DevHub の wl-paste に %s はありません", arg)
		}
	}
	return op, nil
}

// wlVersion is what the wl-clipboard stand-ins answer --version with.
const wlVersion = "wl-clipboard 2.2.1 (DevHub: this Mac's clipboard)\n"

// ClipboardData is the data of the app's answer to a paste.
type ClipboardData struct {
	Text string `json:"text"`
}

// RunClipboard is `devhub clipboard …`, with the words after `clipboard`.
func RunClipboard(args []string, env map[string]string, io_ IO) int {
	op, err := ParseClipboard(args, io_.StdinTerminal)
	if err != nil {
		fmt.Fprintf(io_.Stderr, "devhub: clipboard: %s\n", err)
		return 2
	}
	if op.Print != "" {
		io_.Stdout.Write([]byte(op.Print))
		return 0
	}
	socketPath := env[ControlSocketVariable]
	if socketPath == "" {
		fmt.Fprintf(io_.Stderr, "devhub: clipboard: %s\n", noSocketNamed())
		return 1
	}
	request := Request{Kind: RequestClipboardPaste}
	if op.Op == "copy" {
		text := op.Text
		if !op.Given {
			read, err := io.ReadAll(io.LimitReader(io_.Stdin, MaxClipboardBytes+1))
			if err != nil {
				fmt.Fprintf(io_.Stderr, "devhub: clipboard: %s\n", err)
				return 1
			}
			text = string(read)
			if op.Filter && len(read) <= MaxClipboardBytes {
				io_.Stdout.Write(read)
			}
		}
		if op.TrimNewline {
			text = strings.TrimSuffix(text, "\n")
		}
		if op.Append {
			before, code := askClipboard(socketPath, Request{Kind: RequestClipboardPaste}, io_)
			if code != 0 {
				return code
			}
			text = before + text
		}
		if len(text) > MaxClipboardBytes {
			fmt.Fprintf(io_.Stderr, "devhub: clipboard: テキストが %s を超えているので、何もコピーしませんでした\n", megabytes(MaxClipboardBytes))
			return 1
		}
		request = Request{Kind: RequestClipboardCopy, Text: &text}
	}
	text, code := askClipboard(socketPath, request, io_)
	if code != 0 || op.Op != "paste" {
		return code
	}
	if op.AddNewline && text != "" && !strings.HasSuffix(text, "\n") {
		text += "\n"
	}
	io_.Stdout.Write([]byte(text))
	return 0
}

// askClipboard sends one clipboard request; the pasted text, or the exit
// status of a failure it has said.
func askClipboard(socketPath string, request Request, io_ IO) (string, int) {
	session, err := Dial(socketPath)
	if err != nil {
		fmt.Fprintf(io_.Stderr, "devhub: clipboard: %s\n", err)
		return "", 1
	}
	defer session.Close()
	_ = session.connection.SetDeadline(time.Now().Add(clipboardTimeout))
	response, err := session.Ask(request)
	if err != nil {
		fmt.Fprintf(io_.Stderr, "devhub: clipboard: %s\n", err)
		return "", 1
	}
	if !response.OK {
		fmt.Fprintf(io_.Stderr, "devhub: clipboard: %s\n", response.Message)
		return "", 1
	}
	if request.Kind != RequestClipboardPaste {
		return "", 0
	}
	var data ClipboardData
	if err := json.Unmarshal(response.Data, &data); err != nil {
		fmt.Fprintf(io_.Stderr, "devhub: clipboard: DevHub answered a paste without its text: %s\n", err)
		return "", 1
	}
	return data.Text, 0
}
