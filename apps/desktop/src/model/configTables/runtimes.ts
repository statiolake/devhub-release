import { isArgument } from "../agentProfile.js";
import { isHomeOrAbsolutePath } from "../homePath.js";
import { isByPath } from "../pathNames.js";
import {
  setting,
  type ConfigTable,
  type ValueRefusal,
  type TableValues,
} from "./declare.js";

/** A program as the file names it: a name the PATH is searched for, an absolute path, or one from `~`. */
export function programRefusal(value: string): ValueRefusal | undefined {
  if (!isArgument(value)) return { code: "invalid_string" };
  const valid =
    isHomeOrAbsolutePath(value) || (value.length > 0 && !isByPath(value));
  return valid ? undefined : { code: "invalid_runtime" };
}

export const PROGRAM = ": 絶対パス、~/...、または PATH 上の名前";

/** A tmux socket's name (`tmux -L <name>`): no separator or space, which would make it another socket or another argument. */
const SOCKET_NAME_LENGTH = 64;

/** What a tmux socket's name is, in words. */
export const SOCKET_NAME = `英字、数字、ドット、ダッシュ、アンダースコアの ${String(SOCKET_NAME_LENGTH)} 文字まで`;

/** Whether `value` is `SOCKET_NAME`. */
export function isValidSocketName(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= SOCKET_NAME_LENGTH &&
    /^[A-Za-z0-9_.-]+$/.test(value)
  );
}

/** The arguments DevHub's tmux may be given, and what each does: any other could point it at another server. */
export const TMUX_ARGUMENTS: ReadonlyMap<string, string> = new Map([
  ["-u", "UTF-8 を強制"],
  ["-2", "256 色を強制"],
]);

export function isSafeTmuxArgument(argument: string): boolean {
  return TMUX_ARGUMENTS.has(argument);
}

/** `[runtimes]`: the programs DevHub runs, and its tmux server. */
export const RUNTIMES = {
  name: "runtimes",
  keys: {
    shell: {
      moved:
        "ターミナルで動くシェルは `[terminal] shell` に書きます（書かなければ、マシンのログインシェル）。このキーはターミナルのシェルを変えておらず、`/bin/zsh` は DevHub が既定として書いていた値です。",
    },
    git: setting(
      { type: "string" },
      {
        default: "git",
        rule: programRefusal,
        means: "DevHub が使う git。",
        typeNote: PROGRAM,
        example: "/usr/bin/git",
        machine: true,
        row: { label: "Git", name: "Git コマンド", mono: true },
      },
    ),
    /** The person's 1Password CLI (`main/secrets/sources/op.ts`). */
    op: setting(
      { type: "string" },
      {
        default: "op",
        rule: programRefusal,
        means:
          "op://… の参照と 1Password のログイン項目を読む 1Password CLI。DevHub は同梱しない（入れていなければ、op:// を使ったときにそう言って断る）。",
        typeNote: PROGRAM,
        example: "/opt/homebrew/bin/op",
        machine: true,
        row: {
          label: "1Password CLI",
          name: "1Password CLI コマンド",
          mono: true,
        },
      },
    ),
    /**
     * The one setting that is a decision rather than a value: DevHub's live
     * sessions are on this socket, and moving to another moves them, so its
     * row is the Terminal screen's own (`socketApply`).
     */
    tmux_socket_name: setting(
      { type: "string" },
      {
        default: "devhub",
        rule: (name) =>
          isValidSocketName(name) ? undefined : { code: "invalid_socket_name" },
        means:
          "DevHub のセッションがある tmux のソケット。既定でない DevHub プロファイルはいつも自分のものを使う。",
        typeNote: `: ${SOCKET_NAME}`,
        example: "devhub-work",
      },
    ),
    tmux_args: setting(
      { type: "list", of: { type: "string" } },
      {
        default: [],
        rule: (args) => {
          for (const [index, argument] of args.entries()) {
            const at = [index];
            if (!isArgument(argument)) return { code: "invalid_string", at };
            if (!isSafeTmuxArgument(argument))
              return { code: "forbidden_tmux_argument", at };
          }
          return undefined;
        },
        means: "DevHub が動かすすべての tmux に足す引数。",
        typeNote: "（-S/-L/-f は不可）",
        example: ["-2"],
      },
    ),
    tmux: {
      removed:
        "DevHub はアプリに入っている自分の tmux を使い（SSH ホストでも同じものを使います）、PATH 上の tmux は使いません。",
    },
    herdr: {
      removed:
        "エージェントは DevHub 自身のソケット上の tmux セッションなので、別のエージェントランタイムを指定する必要はありません。実行するプログラムは各プロファイルの `command` です。",
    },
  },
} as const satisfies ConfigTable;

export type RuntimeConfig = TableValues<typeof RUNTIMES>;
