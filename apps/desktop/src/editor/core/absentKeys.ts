/**
 * The keys of Neovim's normal and visual mode that DevHub's Editor does not
 * have, and what a hand that knows them does here instead (`docs/editor.md`
 * "Feedback: what a modern editor says, and where").
 *
 * That none of them is a key of DevHub's is `absentKeys.test.ts`'s.
 */

import { USER_COMMANDS_FILE } from "../../model/keybindings";
import { displayKeys } from "../../model/keyNotation";
import { parseKeys } from "./keys";
import type { Key } from "./types";

/** Neovim's keys of windows and tabs: every one that begins with `CTRL-W`, but its diagnostics'. */
const PANE_KEYS = [
  "gt gT g<Tab>",
  ...[
    ..."wWtbphjklHJKLTxrR=+-_|^svnScqozPfFi]}",
    "<lt>",
    ">",
    "<Left>",
    "<Down>",
    "<Up>",
    "<Right>",
    ...[..."wsvnqohjkltbprxzfi"].map((key) => `<C-${key}>`),
    ...["t", "T", "f", "F", "]", "}", "<C-]>", "<Tab>"].map((key) => `g${key}`),
  ].map((key) => `<C-w>${key}`),
].join(" ");

/**
 * What a key takes after it: a motion or a text object (in visual mode the
 * selection is it), a mark's name, or a motion and then a shell command to its
 * `<CR>`. What the key says is said once that is whole or given up.
 */
export type Takes = "motion" | "mark" | "filter";

const FOLDS =
  "手動の折りたたみはありません。折りたたみはコードの構造で決まり、za で開閉します";
const COPIES = "zp と zy はありません。p と y を使います";

/** Keys, a space between two, what is said of them (keys in Vim's notation), and what they take. */
const ABSENT: readonly (readonly [keys: string, say: string, takes?: Takes])[] =
  [
    ["zf", FOLDS, "motion"],
    ["zF zd zD zE", FOLDS],
    [
      "zi zn zN zm zr zx zX",
      "折りたたみの段階や有効・無効の切り替えはありません。zM ですべて閉じ、zR ですべて開きます",
    ],
    [
      "zg zG zw zW zug zuG zuw zuW z= [s ]s [S ]S",
      "スペルチェックはありません",
    ],
    [
      "zh zl zH zL zs ze z<Left> z<Right>",
      "横スクロールのキーはありません。カーソルを動かすと表示が追いかけます",
    ],
    ["z+ z^", "z+ と z^ はありません。zt と zb で行を画面の端に寄せます"],
    ["zy", COPIES, "motion"],
    ["zp zP", COPIES],
    [
      PANE_KEYS,
      "ペーンとタブのキーは <D-q> のあとに押します。一覧は <D-q>? です",
    ],
    ["<C-w>d <C-w><C-d>", "カーソル位置の診断を表示するキーは gd です"],
    [
      "gH g<C-h> gV",
      "選択モードはありません。v や V で選択し、c で置き換えます",
    ],
    ["gf gF", "gf はありません。:e でファイルを開きます"],
    ["gx", "gx はありません"],
    [
      "!",
      "! で範囲を外部コマンドに通すキーはありません。:%!sort のように打ちます",
      "filter",
    ],
    ["ga g8", "文字コードを表示するキーはありません"],
    [
      "<C-g> g<C-g>",
      "ファイル名と位置を表示するキーはありません。ペーンの上とステータスバーに出ています",
    ],
    ["gQ", "Ex モードはありません。: で 1 行ずつ打ちます"],
    ["g+ g-", "時刻順の取り消しはありません。u と <C-r> を使います"],
    [
      "g@",
      `g@ はありません。独自の操作は ${USER_COMMANDS_FILE} か拡張で作ります`,
      "motion",
    ],
    ["gs", "gs はありません"],
    ["g<", "g< はありません"],
    ["g' g`", "g' と g` はありません。' と ` でマークへ移動します", "mark"],
    [
      "g] g<C-]> <C-t>",
      "タグはありません。<C-]> で定義へ移動し、<C-o> で戻ります",
    ],
    [
      "[i ]i [I ]I [<C-i> ]<C-i> [<C-d> ]<C-d>",
      "インクルードをたどる検索はありません。gr で参照を一覧にします",
    ],
    [
      "[q ]q [Q ]Q [l ]l [L ]L",
      "quickfix の一覧を移動するキーはありません。結果の一覧の行で <CR> を押します",
    ],
    ["[a ]a [A ]A [t ]t [T ]T", "引数リストとタグの一覧はありません"],
    [
      "[m ]m [M ]M [* ]* [/ ]/ [# ]# [' ]' [` ]`",
      "この移動キーはありません。gO でシンボルの一覧、[{ と ]} でブロックの端へ移動します",
    ],
    ["[<Space> ]<Space>", "空行を足すキーはありません。o と O を使います"],
    ["<C-h> <C-j> <C-k>", "h、j、k を使います"],
  ];

export interface AbsentKey {
  readonly keys: readonly Key[];
  readonly say: string;
  readonly takes?: Takes;
}

export type Absent =
  | { readonly kind: "none" }
  | { readonly kind: "prefix" }
  | { readonly kind: "absent"; readonly key: AbsentKey };

const NONE: Absent = { kind: "none" };
const table = new Map<string, Absent>();
for (const [keys, say, takes] of ABSENT)
  for (const one of keys.split(" ")) {
    const parsed = parseKeys(one);
    for (let n = 1; n < parsed.length; n++)
      table.set(parsed.slice(0, n).join("\0"), { kind: "prefix" });
    table.set(parsed.join("\0"), {
      kind: "absent",
      key: { keys: parsed, say, ...(takes === undefined ? {} : { takes }) },
    });
  }

export function everyAbsentKey(): readonly AbsentKey[] {
  return [...table.values()].flatMap((one) =>
    one.kind === "absent" ? [one.key] : [],
  );
}

export function absentKeys(keys: readonly Key[]): Absent {
  const found = table.get(keys.join("\0")) ?? NONE;
  return found.kind === "absent"
    ? {
        kind: "absent",
        key: { ...found.key, say: displayKeys(found.key.say) },
      }
    : found;
}
