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

import { SCREENSHOT_TYPES } from "./screenshotTypes.js";
import { nodeOfRef } from "./pageRef.js";
import { AGENT_CALLERS } from "./agentCallers.js";
import { grantLabel } from "./grants.js";
import { AGENT_DOWNLOADS } from "./browserFiles.js";
import {
  count,
  flag,
  list,
  oneOf,
  positional,
  toggle,
  type ReadsText,
} from "./tellArguments.js";
import { as, either, maybe, once, oneWord, turn } from "./verbForms.js";
import { Refusal } from "./refusal.js";
import { timeLength } from "./amounts.js";
import type { VerbCard } from "./verbCards.js";
import { splitList } from "./argumentWords.js";

/** The keys held through a click. */
const MODIFIERS = ["Alt", "Control", "Meta", "Shift"] as const;
export type Modifier = (typeof MODIFIERS)[number];

/** The longest a script may take, whatever `--timeout` says. */
export const SCRIPT_MAX_TIMEOUT_MS = 10 * 60_000;
/** How long one may take when `--timeout` does not say. */
export const SCRIPT_DEFAULT_TIMEOUT_MS = 60_000;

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
  if (nodeOfRef(text) === undefined)
    throw new Refusal(
      `${named} には snapshot の e12 のような ref を渡してください。`,
    );
  return text;
};

const modifiers: ReadsText<readonly Modifier[]> = (text, named) =>
  splitList(text).map((one) => oneOf(MODIFIERS)(one, named));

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

const TAB = flag("tab", { shown: "N", reads: tabIndex });
/** An element where one may be named; `such`: one, for the form. */
const aRef = <const T extends string>(such: T) =>
  flag("ref", { shown: such, reads: elementRef });
/** The element a verb works on. */
const theRef = <const T extends string>(such: T) =>
  flag("ref", {
    shown: such,
    reads: elementRef,
    required: "--ref を付けてください (snapshot の e12 のような ref)。",
  });
/** What the element is, in the Agent's words: for the log and the pane. */
const ELEMENT = flag("element", { shown: "…" });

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
  by: AGENT_CALLERS,
  instead:
    "ブラウザのコマンドは、実行したエージェント自身の許可で動きます。エージェント自身のペーンから実行してください。マスターは、ウインドウのブラウザのペーンを使ってください。",
  class: "act",
  held: true,
} as const;

/** When an Agent opens a URL, rather than walk to it from page to page. */
export const NAVIGATE_FOR =
  "サイトを最初に開くとき、渡された URL、ローカルの開発サーバー";

export const BROWSER_VERB_CARDS = {
  "browser-navigate": {
    spelled: "browser navigate",
    help: [
      {
        text: `browser_navigate: http(s)、about:blank (ローカルの HTML ファイルは、そのフォルダを http で配信して localhost で開く)。${NAVIGATE_FOR}のため: サイトの中は snapshot と click でたどり、URL を推測しない。答えの 1 行目が、いまいるページと、頼んだ URL と違うところ (サインイン画面など) に移されたかを言う`,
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
        text: "browser_navigate_back",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    takes: { flags: [TAB] },
  },
  "browser-navigate-forward": {
    spelled: "browser navigate-forward",
    help: [{}],
    for: ["help"],
    ...AN_AGENTS,
    takes: { flags: [TAB] },
  },
  "browser-reload": {
    spelled: "browser reload",
    help: [{}],
    for: ["help"],
    ...AN_AGENTS,
    takes: { flags: [TAB] },
  },
  "browser-snapshot": {
    spelled: "browser snapshot",
    help: [
      {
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
        form: [
          "ref",
          as("element", '"Sign in"'),
          "double",
          "button",
          turn(14),
          "modifiers",
          "tab",
        ],
        text: "browser_click: 要素を見える範囲に入れて、いまある所を押す。別のものに覆われていれば押さずに、何が覆っているかを言う",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    target: theElement,
    doing: (target) => `${target} をクリックしている`,
    takes: {
      flags: [
        theRef("e6"),
        ELEMENT,
        toggle("double", { absent: false }),
        flag("button", {
          reads: oneOf(["left", "right", "middle"]),
          absent: "left",
        }),
        flag("modifiers", { shown: "Shift,Alt", reads: modifiers, absent: [] }),
        TAB,
      ],
    },
  },
  "browser-type": {
    spelled: "browser type",
    help: [
      {
        form: ["ref", "text", "element", "submit", "slowly", "tab"],
        text: "browser_type (欄の中身を置き換える。--slowly は 1 キーずつ押して後ろに足す)",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    target: theElement,
    doing: (target) => `${target} に入力している`,
    takes: {
      flags: [
        theRef("e5"),
        ELEMENT,
        flag("text", {
          shown: "<text>",
          stdin: true,
          required: "--text を付けてください。",
        }),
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
        text: "browser_hover",
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    target: theElement,
    takes: { flags: [theRef("e6"), ELEMENT, TAB] },
  },
  "browser-drag": {
    spelled: "browser drag",
    help: [
      {
        form: [
          "start-ref",
          "end-ref",
          maybe("start-element", "end-element"),
          "tab",
        ],
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    takes: {
      flags: [
        flag("start-ref", {
          shown: "e1",
          reads: elementRef,
          required: "--start-ref を付けてください。",
        }),
        flag("end-ref", {
          shown: "e2",
          reads: elementRef,
          required: "--end-ref を付けてください。",
        }),
        flag("start-element", { shown: "…" }),
        flag("end-element", { shown: "…" }),
        TAB,
      ],
    },
  },
  "browser-select-option": {
    spelled: "browser select-option",
    help: [
      {
        form: [
          "ref",
          once("value", "a"),
          maybe(once("value", "b")),
          "element",
          "tab",
        ],
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    target: theElement,
    takes: {
      flags: [
        theRef("e7"),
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
        text: '[{"name","type","ref","value"}, …]',
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    doing: () => "フォームを埋めている",
    takes: {
      flags: [
        flag("fields", {
          shown: "<json>",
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
        text: "待つのはこれだけ: ほかの動詞は自分では待たない (--load: ページの読み込みが終わるまで)",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    doing: () => "ページを待っている",
    watches: "handedBack",
    takes: {
      flags: [
        flag("time", { shown: "S", reads: seconds }),
        flag("text", { shown: "<t>", stdin: true }),
        flag("text-gone", { shown: "T" }),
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
        form: ["url", maybe(either("incognito", "container")), "background"],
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
          shown: "<name>",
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
    help: [{}],
    for: ["help"],
    ...AN_AGENTS,
    takes: { positionals: [positional("index", { reads: tabIndex })] },
  },
  "browser-tabs-close": {
    spelled: "browser tabs close",
    help: [{}],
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
        form: ["type", "filename", maybe("ref", "element"), "full-page", "tab"],
        text: "表示範囲、ページ全体、または --ref の要素。F (なければ一時ファイル) に書き、答えが場所を言う。ホストからなら --json で中身を運ぶ",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    doing: () => "スクリーンショットを撮っている",
    takes: {
      flags: [
        flag("type", { reads: oneOf(SCREENSHOT_TYPES), absent: "png" }),
        flag("filename", { shown: "F" }),
        aRef("e6"),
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
        form: ["function", maybe("ref", "element"), "tab"],
      },
    ],
    for: ["help"],
    ...AN_AGENTS,
    doing: () => "ページでスクリプトを動かしている",
    takes: {
      flags: [
        flag("function", {
          shown: "<js>",
          stdin: true,
          required: "--function を付けてください。",
        }),
        aRef("e6"),
        ELEMENT,
        TAB,
      ],
    },
  },
  "browser-console-messages": {
    spelled: "browser console-messages",
    help: [{}],
    for: ["help"],
    ...AN_AGENTS,
    watches: true,
    takes: { flags: [TAB] },
  },
  "browser-network-requests": {
    spelled: "browser network-requests",
    help: [{}],
    for: ["help"],
    ...AN_AGENTS,
    watches: true,
    takes: { flags: [TAB] },
  },
  "browser-handle-dialog": {
    spelled: "browser handle-dialog",
    help: [
      {
        form: [oneWord("accept", "dismiss"), "prompt-text", "tab"],
        text: "ページが開いたダイアログ (alert・confirm・prompt、離れる前の確認) に答える。ダイアログはネイティブには出ず、答えの ### Modal state に出る。答えるまでそのページへのほかのコマンドは断られる。マスターがペーンで先に答えることもある",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    takes: {
      flags: [
        toggle("accept", { absent: false }),
        toggle("dismiss"),
        flag("prompt-text", { shown: "T" }),
        TAB,
      ],
    },
  },
  "browser-file-upload": {
    spelled: "browser file-upload",
    help: [
      {
        form: [once("path", "F"), maybe(once("path", "G")), "ref", "tab"],
        text: "ページが開いたファイル選択 (操作中はダイアログを出さない) か、--ref の input にファイルを送る。マスターが送信をエージェントに任せていなければマスターが承認する (任せていればワークスペースのフォルダの中のファイルだけ)。DevHub のあるマシンでだけ",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    target: ({ paths = [] }) => `${String(paths.length)} 個のファイル`,
    doing: () => "ページにファイルを送っている",
    takes: {
      flags: [
        flag("path", {
          key: "paths",
          gathers: list,
          required: "送るファイルごとに --path を付けてください。",
        }),
        aRef("e9"),
        TAB,
      ],
    },
  },
  "browser-downloads": {
    spelled: "browser downloads",
    help: [
      {
        text: `自分のダウンロード: どこに保存したか (ワークスペースの ${AGENT_DOWNLOADS}。ダイアログは出さない)、できなかったならなぜか。どの答えも、前回から終わったものを言う`,
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    watches: true,
    takes: {},
  },
  "browser-close": {
    spelled: "browser close",
    help: [{ text: "今のタブを閉じる" }],
    for: ["help"],
    ...AN_AGENTS,
    takes: { flags: [TAB] },
  },
  "browser-ask": {
    spelled: "browser ask",
    help: [
      {
        text: "ブラウザをマスターに渡し (2FA、captcha)、返されるまで待つ",
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    watches: true,
    takes: {
      text: true,
      flags: [
        flag("text", {
          shown: "<text>",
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
        text: `DevHub がログインフォームに ID とパスワードを入れる (あなたには値は渡らない)。入力のたびにマスターが承認する。--user なしで候補が複数ならマスターが選ぶ。欄は自動で見つけ、見つからなければ ref で指す。送信はしない (click か press-key Enter)。--otp: 直前に承認したログインのワンタイムパスワードを、コードの欄に入れる (${timeLength(LOGIN_CODE_MS)}以内)。許可「${grantLabel("fill_logins")}」が要る`,
      },
    ],
    for: ["anyone"],
    ...AN_AGENTS,
    target: ({ user }) => user,
    doing: asksToFill,
    takes: {
      flags: [
        flag("user", {
          shown: "<id>",
          reads: notBlank(
            "--user にはユーザー ID を渡してください (browser logins で見られます)。",
          ),
        }),
        flag("username-ref", { shown: "e3", reads: elementRef }),
        flag("password-ref", { shown: "e5", reads: elementRef }),
        toggle("otp", { absent: false }),
        TAB,
      ],
    },
  },
  "browser-fill-secret": {
    spelled: "browser fill-secret",
    help: [
      {
        form: ["ref", "element", "reference", "tab"],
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
      flags: [theRef("e7"), ELEMENT, TAB],
    },
  },
  "browser-status": {
    spelled: "browser status",
    help: [
      {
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
    help: [{ text: "自分がしたことの記録" }],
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
      positionals: [
        positional("filename", {
          brief: "<script.js>|-",
          shown: "<script.js>",
        }),
      ],
      flags: [
        flag("timeout", {
          shown: "<ms>",
          key: "timeoutMs",
          reads: count(1, SCRIPT_MAX_TIMEOUT_MS),
          absent: SCRIPT_DEFAULT_TIMEOUT_MS,
        }),
      ],
    },
  },
} as const satisfies Readonly<Record<string, VerbCard>>;
