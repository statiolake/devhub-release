import { DEFAULT_TERMINAL_GRANTS, TERMINAL_GRANTS } from "../grants.js";
import { agentAccess } from "./agentAccess.js";
import { PROGRAM, programRefusal } from "./runtimes.js";
import {
  setting,
  unreadableValueWords,
  type ConfigTable,
  type TableValues,
} from "./declare.js";

/** `[terminal]`: DevHub's own terminals. */
export const TERMINAL = {
  name: "terminal",
  docs: "docs/terminal-mode.md",
  keys: {
    /** Looked up by the terminal as it starts (`main/terminal/launchScripts.ts`). */
    shell: setting(
      { type: "string" },
      {
        default: "",
        rule: (shell) => (shell === "" ? undefined : programRefusal(shell)),
        means:
          "ターミナルで動くシェル。空: マシンのログインシェル。新しく開くターミナルから効く。このシェルがないマシン（SSH ホストなど）では、そう表示してログインシェルを使う。コンテナのターミナルはコンテナのユーザーのシェルで、これには従わない。",
        typeNote: PROGRAM,
        example: "/opt/homebrew/bin/fish",
        machine: true,
        row: {
          label: "シェル",
          name: "ターミナルのシェル",
          placeholder: "ログインシェル",
          emptyAtDefault: true,
          mono: true,
        },
      },
    ),
    /**
     * What macOS's Option key is in DevHub's own terminals: `false` (the default),
     * `true`, or `"left"`.
     *
     * On a Mac, Option is how a keyboard layout reaches its third level: Option+X
     * is `≈` on a US layout, Option+¥ is `\` on a Japanese one, and German, French
     * and the international layouts type `@`, `{`, `[` and `|` with it. A terminal
     * that read Option as Meta would take all of those away, so by default it does
     * not, and Option types what the layout says — which is also why a Neovim
     * `<A-e>` or `<A-p>` mapping never fired inside a DevHub terminal: on a US
     * layout Option+E is the dead key for `´` and Option+P is `π`, not `ESC e`
     * and `ESC p`.
     *
     * `true` sends `ESC` and the key for Option with a key — what `<A-…>` and
     * `<M-…>` mappings, readline's `M-b` and tmux's `M-` bindings read — as
     * iTerm2's and Ghostty's own switches do. `"left"` does that for the left
     * Option only and leaves the right one composing, which is what iTerm2
     * ("Left Option key: Esc+") and Ghostty (`macos-option-as-alt = left`) offer:
     * both, on one keyboard. No key is excepted from `true`: a JIS keyboard that
     * types `\` with Option+¥ uses `"left"` (the right Option composes) or
     * `false`; see `shell/surfaces/optionKey.ts`.
     *
     * DevHub's terminals only.
     */
    mac_option_is_meta: setting(
      { type: "enum", values: [false, true, "left"] },
      {
        default: false,
        refused: "invalid_mac_option_is_meta",
        means:
          'ターミナルでの macOS の Option: false は配列どおりの文字を入力し、true は ESC+キーを送り、"left" は左の Option だけ。',
        example: "left",
        row: {
          label: "Option キー",
          help: "Meta では Option で入力する文字（Option+¥ の \\ など）を打てなくなる。",
          values: {
            false: "文字を入力",
            left: "左 Option を Meta に",
            true: "両方を Meta に",
          },
        },
      },
    ),
    /**
     * How much of what a terminal's program wrote it keeps above the screen.
     * tmux holds the number (`history-limit`), one for every terminal, the
     * open ones too; a view has all of the history and keeps as much. A view reads the whole of it again whenever its size changes, and
     * a full 10,000 lines of 120 columns cost about 11 MB in the view, 5 MB in
     * tmux and a tenth of a second a reading: hence the most it takes.
     */
    history_lines: setting(
      { type: "number", integer: true, minimum: 0, maximum: 50_000 },
      {
        default: 10_000,
        means:
          "ターミナルが、画面の上に残す行数（さかのぼって読める長さ）。開いているターミナルにもすぐ効き、減らすと古い行から消える。",
        example: 30_000,
        row: {
          label: "さかのぼれる行数",
          help: "減らすと、開いているターミナルの古い行も消える。多いほどメモリを使い（1 万行で 1 つ約 15 MB）、大きさを変えたときの描き直しに時間がかかる。",
          unit: "行",
        },
      },
    ),
    /**
     * Whether a program on an SSH host may read this machine's clipboard:
     * `devhub clipboard paste` and the `pbpaste`/`xclip -o` DevHub puts on a
     * host's panes (and so an editor's paste there). Off, every read from a
     * host is refused and copies still go to the Mac (`docs/clipboard.md`,
     * "Security").
     */
    remote_clipboard_read: setting(
      { type: "boolean" },
      {
        default: true,
        means: `SSH ホストのプログラムがこのマシンのクリップボードを読める（docs/clipboard.md）。${unreadableValueWords("false", "読ませない")}`,
        example: false,
        permission: {
          closed: () => false,
          said: "読み取れないあいだは false として扱い、SSH ホストのプログラムにクリップボードを読ませません（DevHub の既定の true は使いません）。true か false を書いてください。既定に戻すにはキーを消してください。",
        },
        row: {
          label: "ホストからのペースト",
          help: "オン: ホスト上のあなたのプログラムがこのマシンのクリップボードを読める。",
        },
      },
    ),
    /**
     * What every terminal lets Agents do with it, but for the grants the
     * person checked or unchecked on it (`model/terminalAccess.ts`).
     */
    agent_access: agentAccess(TERMINAL_GRANTS, {
      default: DEFAULT_TERMINAL_GRANTS,
      // The level this key held before, a string.
      before:
        '以前の文字列はもう読みません: "off" は `[]`、"text" は `["read", "type"]`、"full" は `["read", "type", "run"]` と書いてください。',
      means:
        'ターミナルがエージェント（とマスター以外の devhub）に許可することの既定（[browser] agent_access と同じ仕組み）。ターミナルごとに、マスターがそのターミナルのステータスバーのターミナルの項目（またはコマンドラインの pane access --read|--type|--run on|off）でチェックを付け外しした許可はそのターミナルだけのもので（DevHub を終えるまで続き、保存されない）、ほかの許可はいつもこの値に従う（この値の変更は、動いているターミナルにもすぐ届く）: "read"（画面を読む: term capture、term wait。なくても、エージェントが自分で開いたペーンと任されたペーンは読める）、"type"（文字を打つ: 文字と、編集や移動だけのキー。実行するもの — Return、制御キー、コマンド — はまずマスターに聞く。なければ何も書き込めない）、"run"（確かめずに実行する: 実行するものも聞かない。"type" がなければ効かない）。マスター自身はいつでも入力・実行できる。以前の文字列（"off"、"text"、"full"）は読まない: "off" は []、"text" は ["read", "type"]、"full" は ["read", "type", "run"] と書く（docs/terminal-permission.md）。決めるのはマスター: エージェントは頼まれずにこのキーを書かない。',
      example: ["read", "type", "run"],
    }),
    tmux_control_mode: {
      removed:
        "DevHub のターミナルはいつも tmux のコントロールクライアントで、ペーンはすべて DevHub が描きます。選べる別のターミナルはありません（`docs/terminal-mode.md`）。",
    },
  },
} as const satisfies ConfigTable;

/** What `[terminal] mac_option_is_meta` holds. */
export type MacOptionIsMeta = TableValues<
  typeof TERMINAL
>["mac_option_is_meta"];
