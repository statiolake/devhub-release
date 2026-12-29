package main

import (
	"fmt"
	"strconv"
	"strings"
)

// Usage is what `devhub --help` prints.
const Usage = `devhub — 動いている DevHub をターミナルから操作します。

使い方:
  devhub                           DevHub のターミナルの中なら、その上に空の
                                   エディタを開きます (閉じるとターミナルに
                                   戻ります)。それ以外では DevHub を前面に
                                   出します
  devhub <folder>                  フォルダをワークスペースにして表示し、
                                   DevHub を前面に出します
  devhub <file>                    ファイルを、それを含むワークスペースで
                                   開きます。どの開いているワークスペースにも
                                   入っていなければ Scratch エディタで開きます
  devhub -                         パイプで渡されたものを 'code -' と同じように
                                   エディタで開きます。開いているワークスペース
                                   に入っていないファイルと同じく Scratch に
                                   入ります
  devhub -w|--wait <file>          ファイルを開き、そのエディタが閉じられる
                                   まで戻りません。EDITOR に使えます。閉じると
                                   DevHub は元の表示に戻ります。- と --goto と
                                   一緒に使えます
  devhub -g|--goto <file:line[:col]>
                                   同じようにファイルを開き、カーソルをその
                                   行と列に置きます
  devhub --agent <profile> [-- <args>...]
                                   今いるフォルダを含むワークスペースに
                                   そのプロファイルのエージェントを追加して
                                   選びます。<args> はプロファイル自身の引数の
                                   あとに付きます。<args> を付けられるのは、
                                   DevHub のあるマシンで自分で開いた DevHub の
                                   ターミナルからだけです。エージェントが実行
                                   したら 'devhub --tell agent new --unmanaged'
                                   と同じ開始です

  devhub -v|--version              DevHub のバージョンとビルド元のコミットを
                                   出力します
  devhub --metrics                 動いている DevHub の負荷 (各プロセスの CPU
                                   とメモリ、DevHub がポーリングする頻度) を
                                   JSON で出力します。率を出すには、間隔が
                                   分かっている 2 回の読み取りを比べてください
  devhub --tell <subcommand> ...   ウインドウでできることを DevHub に頼みます:
                                   ワークスペースとエージェントの一覧、
                                   ワークスペースを開く、エージェントの起動、
                                   Issue を渡す、エージェントを読む・送る・
                                   答える。全部は 'devhub --tell help' で
                                   見られます
  devhub toolchain -- <cmd> [args...]
                                   今いるフォルダを含むワークスペースの
                                   ツールチェーンでコマンドを実行します:
                                   コンテナが付いていればその中、なければ
                                   このマシン。stdin・stdout・stderr と終了
                                   ステータスはそのまま通ります。語はシェル
                                   文字列ではなくコマンドの argv です
  devhub clipboard copy            パイプで渡されたものを DevHub の
                                   あるマシンのクリップボードに入れます。
                                   ホストのペーンからでも同じです
  devhub clipboard paste           DevHub のあるマシンのクリップボードを
                                   出力します
  devhub clipboard --as <tool> [--] <args>
                                   同じことを pbcopy・pbpaste・xclip・xsel・
                                   wl-copy・wl-paste のオプションで行います
  devhub -h|--help                 この説明を表示します

このコマンドは制御ソケットで DevHub と話します。DevHub が動いていなければ
先に起動し、そのあと頼まれたことをします。`

// Hint follows every refusal, so nobody has to guess where the list is.
const Hint = "devhub に渡せるものは 'devhub --help' で見られます。"

// Kind is what the arguments asked for.
type Kind int

const (
	KindUsage Kind = iota
	KindActivate
	KindOpenStdin
	KindInvalid
	KindOpen
	KindAddAgent
	KindVersion
	KindMetrics
	KindTell
	KindToolchain
)

// Position is where --goto puts the cursor, one-based.
type Position struct {
	Line   int `json:"line"`
	Column int `json:"column"`
}

// Command is one parsed command line.
type Command struct {
	Kind     Kind
	Message  string    // KindInvalid
	Path     string    // KindOpen
	Position *Position // KindOpen
	Wait     bool      // KindOpen, KindOpenStdin
	Profile  string    // KindAddAgent
	Args     []string  // KindAddAgent: the agent's; KindTell: everything after --tell; KindToolchain: the command's words
}

func invalid(message string) Command { return Command{Kind: KindInvalid, Message: message} }

// ParseArguments reads the command line:
// `--tell` first takes the rest verbatim (the app parses it), `--agent` must
// come first, and everything else is gathered in any order.
func ParseArguments(argv []string) Command {
	if len(argv) > 0 && argv[0] == "--tell" {
		return Command{Kind: KindTell, Args: append([]string{}, argv[1:]...)}
	}
	if AsksForHelp(argv) {
		return Command{Kind: KindUsage}
	}
	if len(argv) > 0 && argv[0] == "toolchain" {
		return parseToolchain(argv[1:])
	}
	args := splitAssignments(argv)
	if len(args) == 0 {
		return Command{Kind: KindActivate}
	}
	if args[0] == "--agent" {
		return parseAgent(args[1:])
	}
	return parseOptions(args)
}

// AsksForHelp is the one rule for help, as `--tell`'s words read it in the
// app (apps/desktop/src/model/argumentWords.ts): `--help` or `-h` before any `--`
// is help wherever it stands, never an argument. After `--` the words are
// the agent's or the toolchain command's.
func AsksForHelp(argv []string) bool {
	for _, arg := range argv {
		if arg == "--" {
			return false
		}
		if arg == "--help" || arg == "-h" {
			return true
		}
	}
	return false
}

// `--option=value` is `--option value`, up to a `--`: the words after it are
// another program's, as they were typed.
func splitAssignments(argv []string) []string {
	out := make([]string, 0, len(argv))
	for index, arg := range argv {
		if arg == "--" {
			return append(out, argv[index:]...)
		}
		equals := -1
		if strings.HasPrefix(arg, "--") {
			equals = strings.Index(arg, "=")
		}
		if equals > 2 {
			out = append(out, arg[:equals], arg[equals+1:])
		} else {
			out = append(out, arg)
		}
	}
	return out
}

func parseAgent(rest []string) Command {
	if len(rest) == 0 || strings.HasPrefix(rest[0], "-") {
		return invalid("--agent のあとにはエージェントのプロファイル名を付けてください。")
	}
	profile, args := rest[0], rest[1:]
	if len(args) == 0 {
		return Command{Kind: KindAddAgent, Profile: profile, Args: []string{}}
	}
	if args[0] != "--" {
		return invalid("エージェントへの引数は `--` のあとに付けてください。例: devhub --agent claude -- --model opus")
	}
	return Command{Kind: KindAddAgent, Profile: profile, Args: append([]string{}, args[1:]...)}
}

func parseOptions(args []string) Command {
	var paths []string
	var gotoSpec *string
	var stdin, wait, version, metrics bool
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch arg {
		case "-g", "--goto":
			index++
			if index >= len(args) || args[index] == "" {
				return invalid(arg + " のあとにはファイルを付けてください (:行:列 も付けられます)。")
			}
			value := args[index]
			gotoSpec = &value
		case "-w", "--wait":
			wait = true
		case "--metrics":
			metrics = true
		case "-v", "--version":
			version = true
		case "-":
			stdin = true
		default:
			if strings.HasPrefix(arg, "-") {
				return invalid(fmt.Sprintf("'%s' というオプションはありません。", arg))
			}
			paths = append(paths, arg)
		}
	}
	modes := 0
	for _, on := range []bool{version, metrics, gotoSpec != nil, stdin, len(paths) > 0} {
		if on {
			modes++
		}
	}
	if modes == 0 {
		if wait {
			return invalid("--wait はファイルが閉じられるのを待つので、開くファイルを付けてください。")
		}
		return invalid("何をするかを付けてください。")
	}
	if modes > 1 {
		return invalid("一度にできるのはこのうちひとつです。どれかひとつにしてください。")
	}
	switch {
	case metrics:
		return Command{Kind: KindMetrics}
	case version:
		return Command{Kind: KindVersion}
	case stdin:
		return Command{Kind: KindOpenStdin, Wait: wait}
	case gotoSpec != nil:
		path, position, err := ParseFileAndPosition(*gotoSpec)
		if err != nil {
			return invalid(err.Error())
		}
		return Command{Kind: KindOpen, Path: path, Position: position, Wait: wait}
	case len(paths) > 1:
		return invalid("一度に開けるパスはひとつです。ひとつにしてください。")
	}
	return Command{Kind: KindOpen, Path: paths[0], Wait: wait}
}

const gotoFormat = "--goto には FILE:LINE(:COLUMN) の形で付けてください。例: src/main.ts:42:7"

// ParseFileAndPosition splits FILE:LINE(:COLUMN). Segments that are not
// numbers belong to the path, so a path with colons in it survives; a
// missing column is column 1.
func ParseFileAndPosition(spec string) (string, *Position, error) {
	var path *string
	var line, column *float64
	for _, segment := range strings.Split(spec, ":") {
		number, ok := jsNumber(segment)
		switch {
		case !ok:
			if path == nil {
				s := segment
				path = &s
			} else {
				s := *path + ":" + segment
				path = &s
			}
		case line == nil:
			line = &number
		case column == nil:
			column = &number
		}
	}
	if path == nil || *path == "" {
		return "", nil, fmt.Errorf("%s", gotoFormat)
	}
	if line == nil {
		return *path, nil, nil
	}
	if !positiveInteger(*line) || (column != nil && !positiveInteger(*column)) {
		return "", nil, fmt.Errorf("%s", gotoFormat)
	}
	position := &Position{Line: int(*line), Column: 1}
	if column != nil {
		position.Column = int(*column)
	}
	return *path, position, nil
}

// jsNumber is JavaScript's Number(segment) followed by isFinite: what a
// segment of `devhub -g`'s <path>:<line>:<column> is a number by (an empty
// one is 0, not a path).
func jsNumber(segment string) (float64, bool) {
	trimmed := strings.TrimSpace(segment)
	if trimmed == "" {
		return 0, true
	}
	lower := strings.ToLower(trimmed)
	for _, prefix := range []string{"0x", "0o", "0b"} {
		if strings.HasPrefix(lower, prefix) {
			value, err := strconv.ParseInt(trimmed[2:], map[string]int{"0x": 16, "0o": 8, "0b": 2}[prefix], 64)
			return float64(value), err == nil
		}
	}
	if strings.ContainsAny(lower, "infa_") { // Infinity, NaN, hex floats, Go's 1_000
		return 0, false
	}
	value, err := strconv.ParseFloat(trimmed, 64)
	return value, err == nil
}

func positiveInteger(value float64) bool {
	return value >= 1 && value == float64(int64(value))
}
