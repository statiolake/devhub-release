/**
 * The verbs of `devhub --tell browser …`, by their cards (`verbCards.ts`):
 * Playwright MCP's tools with the `browser_` taken off and `_` as `-`, their
 * arguments as flags of the same names, so an Agent that knows Playwright MCP
 * reads them without a table (`docs/browser.md`, "How Agents drive it: the
 * CLI"). What the browser is asked is read from here as well
 * (`main/browser/verbs.ts`). Pure.
 *
 * Every verb that works on a tab takes `--tab N` (by index, from 0), and the
 * asking Agent's current tab is the default.
 */

import {
  count,
  flag,
  list,
  oneOf,
  positional,
  toggle,
  type ReadsText,
} from "./tellArguments.js";
import { Refusal } from "./refusal.js";
import { timeLength } from "./amounts.js";
import type { VerbCard } from "./verbCards.js";

/** The keys held through a click. */
const MODIFIERS = ["Alt", "Control", "Meta", "Shift"] as const;
export type Modifier = (typeof MODIFIERS)[number];

/** The longest a script may take, whatever `--timeout` says. */
export const SCRIPT_MAX_TIMEOUT_MS = 10 * 60_000;
const SCRIPT_DEFAULT_TIMEOUT_MS = 60_000;

/** How long after an approved login its one-time code may be filled, without asking again. */
export const LOGIN_CODE_MS = 2 * 60_000;

const FIELD_TYPES = [
  "textbox",
  "checkbox",
  "radio",
  "combobox",
  "slider",
] as const;

/** One field of `fill-form`. */
export interface FilledField {
  readonly name: string;
  readonly type: (typeof FIELD_TYPES)[number];
  readonly ref: string;
  readonly value: string;
}

// --- what a text is ----------------------------------------------------------

/** A tab, by its place in `tabs list`. */
const tabIndex: ReadsText<number> = (text, named) => {
  if (!/^\d+$/u.test(text))
    throw new Refusal(
      `${named} にはタブの番号 (0 からの整数。browser tabs list で見られます) を渡してください。`,
    );
  return Number(text);
};

/** An element, as a snapshot names it. */
const elementRef: ReadsText<string> = (text, named) => {
  if (!/^e\d+$/u.test(text))
    throw new Refusal(
      `${named} には snapshot の e12 のような ref を渡してください。`,
    );
  return text;
};

const modifiers: ReadsText<readonly Modifier[]> = (text, named) =>
  text
    .split(",")
    .filter((one) => one !== "")
    .map((one) => oneOf(MODIFIERS)(one, named));

const formFields: ReadsText<readonly FilledField[]> = (text, named) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (!Array.isArray(parsed) || parsed.length === 0)
    throw new Refusal(
      `${named} にはフィールドのリストを JSON で渡してください: [{"name", "type", "ref", "value"}, …]。`,
    );
  return parsed.map((raw: unknown) => {
    const { name, type, ref, value } = (raw ?? {}) as Readonly<
      Record<string, unknown>
    >;
    const known = FIELD_TYPES.find((one) => one === type);
    if (
      typeof name !== "string" ||
      typeof ref !== "string" ||
      typeof value !== "string" ||
      known === undefined
    )
      throw new Refusal(
        `フィールドはそれぞれ {"name": string, "type": ${FIELD_TYPES.join("|")}, "ref": "eN", "value": string} にしてください。`,
      );
    return {
      name,
      type: known,
      ref: elementRef(ref, "フィールドの ref"),
      value,
    };
  });
};

const seconds: ReadsText<number> = (text, named) => {
  if (!/^\d+(\.\d+)?$/u.test(text))
    throw new Refusal(`${named} には秒数を渡してください。`);
  return Number(text);
};

/** A text that says something: a blank one is refused with `why`. */
function notBlank(why: string): ReadsText<string> {
  return (text) => {
    if (text.trim() === "") throw new Refusal(why);
    return text.trim();
  };
}

// --- what several take --------------------------------------------------------

const TAB = flag("tab", { reads: tabIndex });
/** An element where one may be named. */
const ON = flag("ref", { reads: elementRef });
/** The element a verb works on. */
const REF = flag("ref", {
  reads: elementRef,
  required: "--ref を付けてください (snapshot の e12 のような ref)。",
});
/** What the element is, in the Agent's words: for the log and the pane. */
const ELEMENT = flag("element");

const ASK_WHAT =
  'マスターに頼むことを --text で渡してください: devhub --tell browser ask --text "認証アプリのコードを入れてください"。';

/** What a command took, as far as what it acts on is read off it (`VerbCard.target`). */
export interface BrowserTaken {
  readonly verb: string;
  readonly url?: string | undefined;
  readonly element?: string | undefined;
  readonly ref?: string | undefined;
  readonly key?: string | undefined;
  readonly filename?: string | undefined;
  readonly user?: string | undefined;
  readonly reference?: string | undefined;
  readonly paths?: readonly string[] | undefined;
}

/** An element, in the Agent's words where it gave them. */
const theElement = ({ element, ref }: BrowserTaken) => element ?? ref;
const theUrl = ({ url }: BrowserTaken) => url;
const theScript = ({ filename }: BrowserTaken) => filename;

/** While the person is asked whether to fill a login or a secret in. */
const asksToFill = () => "ログイン情報の入力の承認を待っている";

/**
 * What every one of them says. Each is an Agent's own: what it reaches is as
 * far as that Agent's grants go (`main/browser/policy.ts`). None only reads,
 * one that answers what is there included: any of them may be what makes the
 * Workspace's browser, or loads a tab kept from the last run.
 */
const AN_AGENTS = {
  by: ["leader", "member", "agent"],
  instead:
    "ブラウザのコマンドは、実行したエージェント自身の許可で動きます。エージェント自身のペーンから実行してください。マスターは、ウインドウのブラウザのペーンを使ってください。",
  class: "act",
  held: true,
} as const;

export const BROWSER_VERB_CARDS = {
  "browser-navigate": {
    spelled: "browser navigate",
    help: [
      {
        synopsis: "browser navigate <url> [--tab N]",
        text: "browser_navigate: http(s)、about:blank (ローカルの HTML ファイルは、そのフォルダを http で配信して localhost で開く)。サイトを最初に開くとき、渡された URL、ローカルの開発サーバーのため: サイトの中は snapshot と click でたどり、URL を推測しない。答えの 1 行目が、いまいるページと、頼んだ URL と違うところ (サインイン画面など) に移されたかを言う",
      },
    ],
    for: ["leader", "member", "anyone"],
    ...AN_AGENTS,
    target: theUrl,
    doing: (target) => `${target} を開いている`,
    takes: { positionals: [positional("url")], flags: [TAB] },
  },
  "browser-navigate-back": {
    spelled: "browser navigate-back",
    help: [
      {
        synopsis: "browser navigate-back [--tab N]",
        text: "browser_navigate_back",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    takes: { flags: [TAB] },
  },
  "browser-navigate-forward": {
    spelled: "browser navigate-forward",
    help: [{ synopsis: "browser navigate-forward [--tab N]" }],
    for: ["help"],
    ...AN_AGENTS,
    takes: { flags: [TAB] },
  },
  "browser-reload": {
    spelled: "browser reload",
    help: [{ synopsis: "browser reload [--tab N]" }],
    for: ["help"],
    ...AN_AGENTS,
    takes: { flags: [TAB] },
  },
  "browser-snapshot": {
    spelled: "browser snapshot",
    help: [
      {
        synopsis: "browser snapshot [--tab N]",
        text: "browser_snapshot: ページのアクセシビリティツリー。各要素に [ref=eN] が付く (要素がある間 ref は変わらない)",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    doing: () => "ページを読んでいる",
    takes: { flags: [TAB] },
  },
  "browser-click": {
    spelled: "browser click",
    help: [
      {
        synopsis: `browser click --ref e6 [--element "Sign in"] [--double] [--button left|right|middle]
              [--modifiers Shift,Alt] [--tab N]`,
        text: "browser_click: 要素を見える範囲に入れて、いまある所を押す。別のものに覆われていれば押さずに、何が覆っているかを言う",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    target: theElement,
    doing: (target) => `${target} をクリックしている`,
    takes: {
      flags: [
        REF,
        ELEMENT,
        toggle("double", { absent: false }),
        flag("button", {
          reads: oneOf(["left", "right", "middle"]),
          absent: "left",
        }),
        flag("modifiers", { reads: modifiers, absent: [] }),
        TAB,
      ],
    },
  },
  "browser-type": {
    spelled: "browser type",
    help: [
      {
        synopsis:
          "browser type --ref e5 --text <text>|- [--element …] [--submit] [--slowly] [--tab N]",
        text: "browser_type (欄の中身を置き換える。--slowly は 1 キーずつ押して後ろに足す)",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    target: theElement,
    doing: (target) => `${target} に入力している`,
    takes: {
      flags: [
        REF,
        ELEMENT,
        flag("text", { stdin: true, required: "--text を付けてください。" }),
        toggle("submit", { absent: false }),
        toggle("slowly", { absent: false }),
        TAB,
      ],
    },
  },
  "browser-press-key": {
    spelled: "browser press-key",
    help: [
      {
        synopsis: "browser press-key <key> [--tab N]",
        text: "browser_press_key: Enter、a、Control+a",
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    target: ({ key }) => key,
    doing: (target) => `${target} を押している`,
    takes: { positionals: [positional("key")], flags: [TAB] },
  },
  "browser-hover": {
    spelled: "browser hover",
    help: [
      {
        synopsis: "browser hover --ref e6 [--element …] [--tab N]",
        text: "browser_hover",
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    target: theElement,
    takes: { flags: [REF, ELEMENT, TAB] },
  },
  "browser-drag": {
    spelled: "browser drag",
    help: [
      {
        synopsis:
          "browser drag --start-ref e1 --end-ref e2 [--start-element … --end-element …] [--tab N]",
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    takes: {
      flags: [
        flag("start-ref", {
          reads: elementRef,
          required: "--start-ref を付けてください。",
        }),
        flag("end-ref", {
          reads: elementRef,
          required: "--end-ref を付けてください。",
        }),
        flag("start-element"),
        flag("end-element"),
        TAB,
      ],
    },
  },
  "browser-select-option": {
    spelled: "browser select-option",
    help: [
      {
        synopsis:
          "browser select-option --ref e7 --value a [--value b] [--element …] [--tab N]",
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    target: theElement,
    takes: {
      flags: [
        REF,
        ELEMENT,
        flag("value", {
          key: "values",
          gathers: list,
          required: "選ぶ値ごとに --value を付けてください。",
        }),
        TAB,
      ],
    },
  },
  "browser-fill-form": {
    spelled: "browser fill-form",
    help: [
      {
        synopsis: "browser fill-form --fields <json>|- [--tab N]",
        text: '[{"name","type","ref","value"}, …]',
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    doing: () => "フォームを埋めている",
    takes: {
      flags: [
        flag("fields", {
          reads: formFields,
          stdin: true,
          required: "--fields を付けてください。",
        }),
        TAB,
      ],
    },
  },
  "browser-wait-for": {
    spelled: "browser wait-for",
    help: [
      {
        synopsis:
          "browser wait-for [--time S] [--text <t>|-] [--text-gone T] [--load] [--handed-back] [--tab N]",
        text: "待つのはこれだけ: ほかの動詞は自分では待たない (--load: ページの読み込みが終わるまで)",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    doing: () => "ページを待っている",
    watches: "handedBack",
    takes: {
      flags: [
        flag("time", { reads: seconds }),
        flag("text", { stdin: true }),
        flag("text-gone"),
        toggle("load", { absent: false }),
        toggle("handed-back", { absent: false }),
        TAB,
      ],
    },
  },
  "browser-tabs-list": {
    spelled: "browser tabs list",
    help: [
      {
        synopsis: "browser tabs list",
        text: "browser_tabs: 開いているタブと、その番号",
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    watches: true,
    takes: {},
  },
  "browser-tabs-new": {
    spelled: "browser tabs new",
    help: [
      {
        synopsis:
          "browser tabs new [<url>] [--incognito | --container <name>] [--background]",
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    target: theUrl,
    takes: {
      positionals: [
        positional("url", { optional: true, absent: "about:blank" }),
      ],
      flags: [
        toggle("incognito", { absent: false }),
        // A container of the Agent's own by name (made when it has none of
        // that name), or `full`, the full session.
        flag("container", {
          reads: notBlank(
            "--container には自分で決めた名前 (英数字、'.'、'_'、'-') か full (完全なセッション) を渡してください。",
          ),
        }),
        toggle("background", { absent: false }),
      ],
    },
  },
  "browser-tabs-select": {
    spelled: "browser tabs select",
    help: [{ synopsis: "browser tabs select <index>" }],
    for: ["help"],
    ...AN_AGENTS,
    takes: { positionals: [positional("index", { reads: tabIndex })] },
  },
  "browser-tabs-close": {
    spelled: "browser tabs close",
    help: [{ synopsis: "browser tabs close [<index>]" }],
    for: ["help"],
    ...AN_AGENTS,
    takes: {
      positionals: [positional("index", { reads: tabIndex, optional: true })],
    },
  },
  "browser-take-screenshot": {
    spelled: "browser take-screenshot",
    help: [
      {
        synopsis:
          "browser take-screenshot [--type png|jpeg] [--filename F] [--ref e6 --element …] [--full-page] [--tab N]",
        text: "表示範囲、ページ全体、または --ref の要素。F (なければ一時ファイル) に書き、答えが場所を言う。ホストからなら --json で中身を運ぶ",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    doing: () => "スクリーンショットを撮っている",
    takes: {
      flags: [
        flag("type", { reads: oneOf(["png", "jpeg"]), absent: "png" }),
        flag("filename"),
        ON,
        ELEMENT,
        toggle("full-page", { absent: false }),
        TAB,
      ],
    },
  },
  "browser-evaluate": {
    spelled: "browser evaluate",
    help: [
      {
        synopsis:
          "browser evaluate --function <js>|- [--ref e6 --element …] [--tab N]",
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    doing: () => "ページでスクリプトを動かしている",
    takes: {
      flags: [
        flag("function", {
          stdin: true,
          required: "--function を付けてください。",
        }),
        ON,
        ELEMENT,
        TAB,
      ],
    },
  },
  "browser-console-messages": {
    spelled: "browser console-messages",
    help: [{ synopsis: "browser console-messages [--tab N]" }],
    for: ["help"],
    ...AN_AGENTS,
    watches: true,
    takes: { flags: [TAB] },
  },
  "browser-network-requests": {
    spelled: "browser network-requests",
    help: [{ synopsis: "browser network-requests [--tab N]" }],
    for: ["help"],
    ...AN_AGENTS,
    watches: true,
    takes: { flags: [TAB] },
  },
  "browser-handle-dialog": {
    spelled: "browser handle-dialog",
    help: [
      {
        synopsis:
          "browser handle-dialog --accept|--dismiss [--prompt-text T] [--tab N]",
        text: "ページが開いたダイアログ (alert・confirm・prompt、離れる前の確認) に答える。ダイアログはネイティブには出ず、答えの ### Modal state に出る。答えるまでそのページへのほかのコマンドは断られる。マスターがペーンで先に答えることもある",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    takes: {
      flags: [
        toggle("accept", { absent: false }),
        toggle("dismiss"),
        flag("prompt-text"),
        TAB,
      ],
    },
  },
  "browser-file-upload": {
    spelled: "browser file-upload",
    help: [
      {
        synopsis:
          "browser file-upload --path F [--path G] [--ref e9] [--tab N]",
        text: "ページが開いたファイル選択 (操作中はダイアログを出さない) か、--ref の input にファイルを送る。マスターが送信をエージェントに任せていなければマスターが承認する (任せていればワークスペースのフォルダの中のファイルだけ)。DevHub のあるマシンでだけ",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    target: ({ paths = [] }) => `${String(paths.length)} file(s)`,
    doing: () => "ページにファイルを送っている",
    takes: {
      flags: [
        flag("path", {
          key: "paths",
          gathers: list,
          required: "送るファイルごとに --path を付けてください。",
        }),
        ON,
        TAB,
      ],
    },
  },
  "browser-downloads": {
    spelled: "browser downloads",
    help: [
      {
        synopsis: "browser downloads",
        text: "自分のダウンロード: どこに保存したか (ワークスペースの .devhub/downloads。ダイアログは出さない)、できなかったならなぜか。どの答えも、前回から終わったものを言う",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    watches: true,
    takes: {},
  },
  "browser-close": {
    spelled: "browser close",
    help: [{ synopsis: "browser close [--tab N]", text: "今のタブを閉じる" }],
    for: ["help"],
    ...AN_AGENTS,
    takes: { flags: [TAB] },
  },
  "browser-ask": {
    spelled: "browser ask",
    help: [
      {
        synopsis: "browser ask --text <text>|-",
        text: "ブラウザをマスターに渡し (2FA、captcha)、返されるまで待つ",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    watches: true,
    takes: {
      form: "devhub --tell browser ask --text <text>|-",
      flags: [
        flag("text", {
          reads: notBlank(ASK_WHAT),
          stdin: true,
          required: ASK_WHAT,
        }),
      ],
    },
  },
  "browser-logins": {
    spelled: "browser logins",
    help: [
      {
        synopsis: "browser logins [--tab N]",
        text: "今のタブのページに合うログイン情報: ユーザー ID、出どころ、ヒント (値は出さない)。ヒントで使う ID を選ぶ",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    watches: true,
    takes: { flags: [TAB] },
  },
  "browser-fill-login": {
    spelled: "browser fill-login",
    help: [
      {
        synopsis:
          "browser fill-login [--user <id>] [--username-ref e3] [--password-ref e5] [--otp] [--tab N]",
        text: `DevHub がログインフォームに ID とパスワードを入れる (あなたには値は渡らない)。入力のたびにマスターが承認する。--user なしで候補が複数ならマスターが選ぶ。欄は自動で見つけ、見つからなければ ref で指す。送信はしない (click か press-key Enter)。--otp: 直前に承認したログインのワンタイムパスワードを、コードの欄に入れる (${timeLength(LOGIN_CODE_MS)}以内)。許可「ログイン情報を入力する」が要る`,
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    target: ({ user }) => user,
    doing: asksToFill,
    takes: {
      flags: [
        flag("user", {
          reads: notBlank(
            "--user にはユーザー ID を渡してください (browser logins で見られます)。",
          ),
        }),
        flag("username-ref", { reads: elementRef }),
        flag("password-ref", { reads: elementRef }),
        toggle("otp", { absent: false }),
        TAB,
      ],
    },
  },
  "browser-fill-secret": {
    spelled: "browser fill-secret",
    help: [
      {
        synopsis:
          "browser fill-secret --ref e7 [--element …] <reference> [--tab N]",
        text: "マスターが [secrets] for_agents に書いた参照の値を 1 つの欄に入れる (PIN、API キーなど)。承認と許可は fill-login と同じ",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    target: (taken) => `${taken.reference ?? ""} → ${theElement(taken) ?? ""}`,
    doing: asksToFill,
    takes: {
      wants:
        "fill-secret には入れるシークレットの参照を 1 つ付けてください: browser fill-secret --ref e7 devhub://local/staging-pin (マスターが [secrets] for_agents に書いたものだけ)。",
      positionals: [positional("reference")],
      flags: [REF, ELEMENT, TAB],
    },
  },
  "browser-status": {
    spelled: "browser status",
    help: [
      {
        synopsis: "browser status",
        text: "自分の許可と、だれが操作しているか",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    watches: true,
    aboutItself: true,
    takes: {},
  },
  "browser-log": {
    spelled: "browser log",
    help: [{ synopsis: "browser log", text: "自分がしたことの記録" }],
    for: ["anyone"],
    ...AN_AGENTS,
    watches: true,
    aboutItself: true,
    takes: {},
  },
  "browser-cdp-endpoint": {
    spelled: "browser cdp-endpoint",
    help: [
      {
        synopsis: "browser cdp-endpoint",
        text: "Playwright の connectOverCDP でつなぐ先。DevHub のあるマシンでだけ",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    watches: true,
    takes: {},
  },
  "browser-run": {
    spelled: "browser run",
    help: [
      {
        synopsis: "browser run <script.js>|- [--timeout <ms>]",
        text: `Playwright の API に対するスクリプト (page、browser、context がグローバル。最上位で await できる。返したものが返る)。暗黙の待ちはない。既定のタイムアウトは ${String(SCRIPT_DEFAULT_TIMEOUT_MS)} ms`,
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    target: theScript,
    doing: (target) => `${target} を動かしている`,
    takes: {
      wants:
        "run にはスクリプトを 1 つ付けてください: browser run sign-in.js、標準入力から読むなら browser run -。",
      positionals: [positional("filename", { shown: "<script.js>" })],
      flags: [
        flag("timeout", {
          key: "timeoutMs",
          reads: count(1, SCRIPT_MAX_TIMEOUT_MS),
          absent: SCRIPT_DEFAULT_TIMEOUT_MS,
        }),
      ],
    },
  },
} as const satisfies Readonly<Record<string, VerbCard>>;
