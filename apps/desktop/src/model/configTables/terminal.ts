import { CLIPBOARD_WORDS } from "../clipboardWords.js";
import {
  DEFAULT_TERMINAL_GRANTS,
  TERMINAL_GRANTS,
  OWN_SCREENS_READ,
} from "../grants.js";
import { agentAccess } from "./agentAccess.js";
import { PROGRAM, programRefusal } from "./runtimes.js";
import {
  setting,
  type ConfigTable,
  type TableValues,
  BACK_TO_DEFAULT,
  closedWhileUnread,
} from "./declare.js";

const LEVELS_NOW =
  '"off" は `[]`、"text" は `["read", "type"]`、"full" は `["read", "type", "run"]` と書';

export const TERMINAL = {
  kind: "table",
  name: "terminal",
  docs: "docs/terminal-mode.md",
  keys: {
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
    mac_option_is_meta: setting(
      { type: "enum", values: [false, true, "left"] },
      {
        default: false,
        refused: "invalid_mac_option_is_meta",
        means: "ターミナルでの macOS の Option キー。Meta は ESC+キーを送る。",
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
    history_lines: setting(
      { type: "number", integer: true, minimum: 0, maximum: 50_000 },
      {
        default: 10_000,
        means:
          "ターミナルが画面の上に残す行数（さかのぼって読める長さ）。開いているターミナルにもすぐ効く。",
        example: 30_000,
        row: {
          label: "さかのぼれる行数",
          help: "減らすと、開いているターミナルの古い行も消える。多いほどメモリを使い（1 万行で 1 つ約 16 MB）、大きさを変えたときの描き直しに時間がかかる。",
          unit: "行",
        },
      },
    ),
    remote_clipboard_read: setting(
      { type: "boolean" },
      {
        default: true,
        means: "docs/clipboard.md を参照。",
        example: false,
        permission: {
          closed: () => false,
          said: `${closedWhileUnread("false として扱い、SSH ホストのプログラムにクリップボードを読ませません")}true か false を書いてください。${BACK_TO_DEFAULT}`,
        },
        row: {
          label: `ホストからの${CLIPBOARD_WORDS.paste}`,
          help: "SSH ホスト上のあなたのプログラムが、このマシンのクリップボードを読める。",
        },
      },
    ),
    agent_access: agentAccess(TERMINAL_GRANTS, {
      default: DEFAULT_TERMINAL_GRANTS,
      before: `以前の文字列はもう読みません: ${LEVELS_NOW}いてください。`,
      of: "ターミナルがエージェント（とマスター以外の devhub）に許可することの既定",
      commands: "コマンドラインの pane access --read|--type|--run on|off",
      besides: `"read" がなくても、エージェントが${OWN_SCREENS_READ}。"type" がなければ何も書き込めず、"run" も効かない。以前の文字列は読まない: ${LEVELS_NOW.replaceAll("`", "")}く（docs/terminal-permission.md）。`,
      example: [...TERMINAL_GRANTS],
    }),
    tmux_control_mode: {
      kind: "removed",
      removed:
        "DevHub のターミナルはいつも tmux のコントロールクライアントで、ペーンはすべて DevHub が描きます。選べる別のターミナルはありません（`docs/terminal-mode.md`）。",
    },
  },
} as const satisfies ConfigTable;

export type MacOptionIsMeta = TableValues<
  typeof TERMINAL
>["mac_option_is_meta"];
