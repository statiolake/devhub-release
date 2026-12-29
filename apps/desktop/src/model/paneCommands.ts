/**
 * `pane` and `term` (`docs/decisions/layout.md`, step 1): a Workspace's
 * panes and the terminals in them, as two commands of the command line's
 * table (`commandLine.ts`). The same declarations are read wherever the
 * words come from — the `:` line, a `[[keybindings]]` entry's `args`, and
 * `devhub --tell pane …` / `devhub --tell term …`, whose words the app
 * reads against them (`readArgs`) — so the three cannot disagree about
 * what a line means.
 *
 * A pane is named by an id DevHub gave it (`r` and eight letters or
 * digits), never by the backend's own name for it, or by a selector:
 * `focused`, `self` (the pane the asking `devhub` runs in), or where it is
 * in the tab on screen (`left`, `bottom-right`, `whole`, …, as `pane list`
 * says it), optionally in another tab (`t2/right`).
 *
 * Pure: the declarations, and an invocation read into a request.
 */

import { CATEGORY_LABELS } from "./commands.js";
import type { BufferId } from "./editorIds.js";
import { tabTyped } from "./tabNames.js";
import { isOneOf } from "./oneOf.js";
import type { MoveTo } from "./layoutTree.js";
import type { SessionId } from "./ids.js";
import { AGENT_NAME_PROBLEMS, agentNameProblem } from "./agentName.js";
import type { AgentMeta } from "./agentMeta.js";
import { failureText } from "./failure.js";
import {
  DIRECTIONS,
  DIRECTION_WORDS,
  type LayoutDirection,
  type CellRect,
  type PaneSize,
} from "./layoutPlaces.js";
import {
  readArgs,
  type CommandDeclaration,
  type FlagParameter,
  type Invocation,
  type Parameter,
  type Signature,
  type PaneLine,
} from "./commandLine.js";
import {
  TERMINAL_GRANTS,
  TERMINAL_GRANT_LIST,
  type TerminalGrant,
  TERMINAL_GRANTS_ITEM,
} from "./grants.js";
import type { Schema } from "./schema.js";
import type { KeybindingSpec } from "./keybindings.js";
import {
  PAGE_KINDS,
  type PageKind,
  type KindPage,
  pageWritten,
} from "./pageKinds.js";
import {
  SWITCH_WORDS,
  TAB_STEPS,
  type SwitchWord,
  type TabStep,
} from "./layoutShape.js";
import type { PersonGives } from "./personGives.js";
import { isPageId, type PageId } from "./pageId.js";

const BESIDE = "その側に置く相手のペーン";

const OR_STANDARD_INPUT = "- なら標準入力から（-- の後の - は文字）";

/** The act on a tab, among the keys and on the tab's own button. */
export const CLOSE_TAB = "タブを閉じる";

/** Where a command on a question the window shows works, as its card says. */
export const ON_A_QUESTION = "DevHub のウインドウに出ている質問";

export const PANE_COMMAND = "pane";
export const TERM_COMMAND = "term";
/** How much of a terminal's text: its screen, all it has, or its last `lines`. */
export type TextRange = { readonly lines: number } | "screen" | "all";

export type PaneCommandName = typeof PANE_COMMAND | typeof TERM_COMMAND;

export function isPaneCommandName(name: string): name is PaneCommandName {
  return name === PANE_COMMAND || name === TERM_COMMAND;
}

export const SIGNALS = ["INT", "TERM", "HUP", "KILL"] as const;
export type PaneSignal = (typeof SIGNALS)[number];

/**
 * The keys that only edit or move, never run or stop anything, by Vim's
 * name, each with the word an Agent is told it by: pressed in a terminal
 * without asking the person.
 */
const EDIT_KEYS: Readonly<Record<string, string>> = {
  Up: "矢印",
  Down: "矢印",
  Left: "矢印",
  Right: "矢印",
  BS: "Backspace",
  Del: "Delete",
  Insert: "Insert",
  Tab: "Tab",
  Esc: "Esc",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
};

/** Whether the key Vim names `name` only edits or moves. */
export const isEditKey = (name: string): boolean =>
  Object.hasOwn(EDIT_KEYS, name);

/** Those keys, each once, in words. */
export const EDIT_KEY_WORDS = [...new Set(Object.values(EDIT_KEYS))].join("、");

export const SHOWN_PAGES = ["terminal", "browser", "editor"] as const;
export type ShownPage = (typeof SHOWN_PAGES)[number];

const ROWS = ["top", "middle", "bottom"] as const;
const COLUMNS = ["left", "middle", "right"] as const;

/** Where a pane is in its tab, as `paneWhere` says it and `pane list` lists it. */
type Position =
  | "whole"
  | (typeof ROWS)[number]
  | (typeof COLUMNS)[number]
  | `${(typeof ROWS)[number]}-${(typeof COLUMNS)[number]}`;

/** Every position: the whole tab, a side, or a row and a column of it (the middle of both is `middle`). */
const POSITIONS: readonly Position[] = [
  "whole",
  ...new Set<Position>([...COLUMNS, ...ROWS]),
  ...ROWS.flatMap((row) =>
    COLUMNS.map((column) => `${row}-${column}` as const),
  ).filter((one) => one !== "middle-middle"),
];

/**
 * Panes named by where they are from the focused one, in its tab's reading
 * order (tmux's `{next}`, `{previous}`, `{last}`; Vim's `CTRL-W w`, `W`,
 * `t`, `b`, `p`): the next and the previous one (round), the first, the
 * last, and `back`, the one that had the keyboard before.
 */
export const RELATIVES = ["next", "prev", "first", "last", "back"] as const;
export type Relative = (typeof RELATIVES)[number];

/** The panes a close takes, from the pane it names (`PaneRequest` `close`). */
export const CLOSE_SCOPES = ["pane", "tab", "kind"] as const;
export type CloseScope = (typeof CLOSE_SCOPES)[number];

/** A selector, read: what names a pane before any pane is looked at. */
export type PaneSelector =
  | { readonly kind: "id"; readonly id: PageId }
  | { readonly kind: "focused" }
  | { readonly kind: "relative"; readonly which: Relative }
  /** The pane that shows a page live (`editor:3`, `browser:12`). */
  | ({ readonly kind: "page" } & KindPage)
  | { readonly kind: "self" }
  | {
      readonly kind: "position";
      readonly where: string;
      /** The tab, by index; absent: the tab on screen. */
      readonly tab?: number;
    };

/** What names a pane but its page and its place, in words. */
const NAMED = `id（r…、pane list の）、focused、self、${RELATIVES.join("、")}`;

/** A selector as typed, read; or why it names nothing. */
export function readSelector(
  text: string,
): PaneSelector | { readonly error: string } {
  if (isPageId(text)) return { kind: "id", id: text };
  if (text === "focused") return { kind: "focused" };
  if (text === "self") return { kind: "self" };
  if (isOneOf(RELATIVES, text))
    return { kind: "relative", which: text as Relative };
  const shows = /^([a-z]+):(.+)$/u.exec(text);
  const kind = PAGE_KINDS.find((one) => one === shows?.[1]);
  const page = kind && pageWritten(kind, shows![2]!);
  if (page !== undefined) return { kind: "page", ...page };
  const tabbed = /^t([1-9][0-9]*)\/(.+)$/u.exec(text);
  const where = tabbed === null ? text : tabbed[2];
  if (isOneOf(POSITIONS, where))
    return {
      kind: "position",
      where,
      ...(tabbed === null ? {} : { tab: tabTyped(tabbed[1]) }),
    };
  return {
    error: `${text} はペーンを指していません。${NAMED}（フォーカスのあるものから）、<kind>:<page>（それを表示しているペーン、editor:3）、または場所（${POSITIONS.join(", ")}。別のタブなら t2/right）で指定してください`,
  };
}

/** A size as `pane resize` takes it: cells, a step either way, or a share. */
export type SizeSpec =
  | PaneSize
  /** So many cells more, or fewer. */
  | { readonly step: number };

export function readSize(text: string): SizeSpec | { readonly error: string } {
  const m = /^([+-]?)([0-9]+)(%?)$/u.exec(text);
  if (m === null)
    return {
      error: `${text} は大きさではありません。40（セル）、+5 か -5（セルを増減）、30%（タブに対して）で指定してください`,
    };
  const n = Number(m[2]);
  if (m[3] === "%") {
    if (m[1] !== "" || n < 1 || n > 99)
      return { error: `${text}: 割合は符号なしの 1% から 99% です` };
    return { percent: n };
  }
  if (m[1] === "") {
    if (n < 1) return { error: `${text}: ペーンは 1 セル以上です` };
    return { cells: n };
  }
  return { step: m[1] === "-" ? -n : n };
}

/**
 * What goes in a new pane, as `--kind` names it (`PAGE_KINDS`): a
 * terminal (a command, or the shell), a new page of another kind, or
 * what the person picks there (`--choose`: the picker).
 */
export type NewPage =
  | {
      readonly kind: "terminal";
      /** The command and its arguments; empty: the login shell. */
      readonly command: readonly string[];
      readonly cwd?: string;
      /** It stays, with its last screen and exit status, after it ends. */
      readonly keep: boolean;
    }
  | { readonly kind: "choose" }
  /** Another like the pane it is made from, as that pane's kind defines it (`PageKindPort.same`). */
  | { readonly kind: "same" }
  | {
      readonly kind: "agent";
      /**
       * What it starts from, as `agent new` names it: the profile, and
       * what goes with it. Absent: refused, a new Agent needs its profile
       * (`--profile`, or a row of `--choose`).
       */
      readonly start?: AgentStart;
    }
  | {
      readonly kind: "editor";
      /** The buffer the new window shows (its number); absent: the one it is split from, else a new empty one. */
      readonly buffer?: BufferId;
    }
  | { readonly kind: Exclude<PageKind, "terminal" | "agent" | "editor"> };

/**
 * A new Agent's start, as `agent new` names it: its profile, its name and
 * its model. Whether it is a GUI is its profile's kind's.
 *
 */
export interface AgentStart {
  readonly profile?: string;
  readonly name?: string;
  readonly model?: string;
  /**
   * An earlier session of the profile's CLI in the Workspace's folder, to
   * go on with instead of starting afresh: a past-session row of the picker
   * (`pane tab new --choose`).
   */
  readonly resume?: SessionId;
  /** What DevHub records on it from its first moment; never on the line. */
  readonly meta?: AgentMeta;
  /** Told what its start waits for, where that is the person's answer; never on the line. */
  readonly held?: (why: string) => void;
}

/** One `pane` or `term` line, read. */
export type PaneRequest =
  | { readonly kind: "list" }
  | {
      readonly kind: "split";
      readonly direction: LayoutDirection;
      readonly of: PaneSelector;
      readonly size?: PaneSize;
      readonly focus: boolean;
      /** The new pane and `of` are bound (`unitOf`, `model/layoutTree.ts`). */
      readonly bound?: true;
      readonly page: NewPage;
    }
  | {
      readonly kind: "tab-new";
      readonly focus: boolean;
      readonly page: NewPage;
    }
  | { readonly kind: "tab-rename"; readonly name: string }
  | {
      /** A tab's terminals take what is typed in any one of them, or stop. */
      readonly kind: "broadcast";
      readonly to: SwitchWord;
      /** The tab, by index; absent: the one on screen. */
      readonly tab?: number;
    }
  | { readonly kind: "tab-select"; readonly tab: number | TabStep }
  | { readonly kind: "tab-move"; readonly to: number | TabStep }
  | {
      /** All of tab `tab` into another: its panes as they are. */
      readonly kind: "tab-join";
      readonly tab: number;
      readonly side: LayoutDirection;
      /** Beside this pane; absent: along that whole side of the tab on screen. */
      readonly of?: PaneSelector;
    }
  | { readonly kind: "focus"; readonly pane: PaneSelector }
  /** The keyboard to a pane the person picks among every tab's (`--choose`). */
  | { readonly kind: "focus-choose" }
  /** A pane into a tab the person picks (`--choose`). */
  | { readonly kind: "move-choose"; readonly pane: PaneSelector }
  | { readonly kind: "go"; readonly direction: LayoutDirection }
  | {
      readonly kind: "move";
      readonly pane: PaneSelector;
      readonly to: /** In tab N with no side: beside its focused pane; else along that whole side of it. */
      | Exclude<MoveTo, { readonly beside: PageId }>
        /** Beside the pane `--of` names, on that side of it. */
        | { readonly beside: PaneSelector; readonly side: LayoutDirection };
    }
  | {
      readonly kind: "swap";
      readonly pane: PaneSelector;
      /** The other pane; absent: the next in its split (Vim's `CTRL-W x`). */
      readonly with?: PaneSelector;
    }
  | {
      readonly kind: "rotate";
      readonly pane: PaneSelector;
      /** The first child to the end, not the last to the front (`CTRL-W R`). */
      readonly reverse: boolean;
    }
  | {
      readonly kind: "resize";
      readonly pane: PaneSelector;
      readonly width?: SizeSpec;
      readonly height?: SizeSpec;
    }
  | { readonly kind: "equalize" }
  | {
      /** A pane keeps its size whatever becomes of the others, or stops (`PaneFixed`). */
      readonly kind: "fix";
      readonly pane: PaneSelector;
      readonly to: SwitchWord;
    }
  | { readonly kind: "zoom"; readonly pane: PaneSelector }
  | { readonly kind: "detach"; readonly pane: PaneSelector }
  | {
      /** A view shows another thing of its kind (a browser view, a web tab). */
      readonly kind: "switch";
      readonly pane: PaneSelector;
      readonly to: string;
    }
  | {
      readonly kind: "close";
      readonly pane: PaneSelector;
      /**
       * Which panes, from the pane named: it alone, its whole tab (`:tabclose`),
       * or every pane of its kind (`:qa`). All close or
       * none does.
       */
      readonly scope: CloseScope;
      /** End what it shows even when its kind says that would lose something. */
      readonly force: boolean;
      /**
       * Only what each pane shows ends: what it was opened over is shown
       * again (an Editor window over a terminal, `:q`).
       */
      readonly top: boolean;
      /**
       * It alone though bound: its partner stays, an ordinary pane (what
       * bound the two asks, to undo it: the Markdown preview turned off).
       */
      readonly alone: boolean;
    }
  | { readonly kind: "show"; readonly page: ShownPage; readonly focus: boolean }
  | {
      readonly kind: "share";
      readonly pane: PaneSelector;
      readonly with: string;
    }
  /**
   * What a terminal lets Agents do with it (`TERMINAL_GRANTS`): said, or
   * put back to the settings (`settings`), then each named grant checked
   * (`on`) or unchecked. Never an Agent's to set.
   */
  | {
      readonly kind: "access";
      readonly pane: PaneSelector;
      readonly settings: boolean;
      readonly set: readonly {
        readonly grant: TerminalGrant;
        readonly on: boolean;
      }[];
    }
  | { readonly kind: "asks" }
  | {
      readonly kind: "answer";
      readonly ask: string;
      /** One of the question's own words (`pane asks` lists them). */
      readonly answer: string;
    }
  | {
      readonly kind: "type";
      readonly pane: PaneSelector;
      readonly text: string;
      /** The text is what is piped in (`-`), put in its place where it runs. */
      readonly stdin?: true;
    }
  | {
      readonly kind: "keys";
      readonly pane: PaneSelector;
      readonly keys: readonly string[];
    }
  | {
      readonly kind: "paste";
      readonly pane: PaneSelector;
      readonly text: string;
      /** As `type`'s. */
      readonly stdin?: true;
    }
  | {
      readonly kind: "capture";
      readonly pane: PaneSelector;
      readonly range: TextRange;
      readonly ansi: boolean;
    }
  | {
      readonly kind: "wait";
      readonly pane: PaneSelector;
      readonly until:
        | { readonly kind: "text"; readonly pattern: string }
        | { readonly kind: "exit" }
        | { readonly kind: "idle"; readonly seconds: number };
      readonly timeoutSeconds: number;
    }
  | ({
      readonly kind: "run";
      readonly detach: boolean;
      readonly timeoutSeconds: number;
    } & Omit<Extract<NewPage, { kind: "terminal" }>, "kind">)
  | {
      readonly kind: "signal";
      readonly pane: PaneSelector;
      readonly signal: PaneSignal;
    };

/** Whether a request only reads (`pane list`, `term capture`, …): the CLI's verb class. */
export function readsOnly(request: PaneRequest): boolean {
  return (
    request.kind === "list" ||
    request.kind === "asks" ||
    request.kind === "capture" ||
    request.kind === "wait"
  );
}

/**
 * The requests that give a permission or answer for the person
 * (`personGives.ts`), taken only from the person's own hand: `access` when
 * it turns one on, `answer` when its row does not refuse.
 */
export const PANE_GIVES = {
  share: {
    what: "ペーンをエージェントに任せる",
    where: "DevHub のウインドウのコマンドライン（:pane share）",
  },
  access: {
    what: "ターミナルでエージェントに許可を与える",
    where: `そのターミナルを選んだときの、ステータスバー右の${TERMINAL_GRANTS_ITEM}`,
    anyone:
      "許可を外す（--read off、--type off、--run off）のは、どこからでもできます。",
  },
  answer: {
    what: "マスターへの質問に答える",
    where: ON_A_QUESTION,
    anyone: "断る答えは、どこからでもできます。",
  },
} as const satisfies Partial<Record<PaneRequest["kind"], PersonGives>>;

/** `term wait` and `term run`: how long by default, at most. */
export const DEFAULT_TERM_WAIT_SECONDS = 60;
export const MAX_TERM_WAIT_SECONDS = 3600;
/** How long after its start a terminal's program that ends has "ended at once". */
export const STARTING_SECONDS = 3;
/** `term capture`: the lines by default. */
export const DEFAULT_CAPTURE_LINES = 200;

// --- declarations ---------------------------------------------------------

const literal = (value: string, description?: string): Parameter => ({
  name: "action",
  schema: {
    type: "literal",
    value,
    ...(description === undefined ? {} : { description }),
  },
});
const word = (value: string, name: string): Parameter => ({
  name,
  schema: { type: "literal", value },
});
const SELECTOR: Schema = {
  type: "string",
  description: `ペーン: ${NAMED}、または場所（left、bottom-right、whole …。t2/right）`,
};
const selector = (name = "pane", optional = false): Parameter => ({
  name,
  schema: SELECTOR,
  ...(optional ? { optional: true } : {}),
});
const enumOf = (values: readonly string[], description?: string): Schema => ({
  type: "enum",
  values,
  ...(description === undefined ? {} : { description }),
});
const text = (name: string, description: string): Parameter => ({
  name,
  schema: { type: "string", description },
  many: true,
});
/** What `type` and `paste` send: words, or what is piped in. */
const SENT: Parameter = { ...text("text", "テキスト"), stdin: true };
const command = (optional: boolean): Parameter => ({
  name: "command",
  schema: {
    type: "string",
    description: "コマンドと引数（-- の後）。なければシェル",
  },
  many: true,
  ...(optional ? { optional: true } : {}),
});
const flag = (
  name: string,
  title: string,
  schema?: Schema,
  short?: string,
): FlagParameter => ({
  name,
  title,
  ...(schema === undefined ? {} : { schema }),
  ...(short === undefined ? {} : { short }),
});
const STRING: Schema = { type: "string" };
/** A tab as it is typed: 1 is the first (`tabTyped`). */
const TAB: Schema = { type: "number", integer: true, minimum: 1 };
const SECONDS: Schema = {
  type: "number",
  minimum: 0,
  maximum: MAX_TERM_WAIT_SECONDS,
};
/** Every line's: the Workspace (its id, name or folder); absent, the asker's, or the one in view. */
const WORKSPACE: FlagParameter = {
  name: "workspace",
  schema: { type: "string", candidates: "workspace" },
};
const FOCUS = flag("focus", "キーボードも渡す");
const CWD = flag("cwd", "このフォルダで始める", STRING);
const KEEP = flag(
  "keep",
  "コマンドが終わってもペーンを残す（最後の画面と終了ステータスつき）",
);
/** A new Agent's start (`--kind agent`), as `agent new` takes it. */
const AGENT_START = [
  flag(
    "profile",
    "新しいエージェントのプロファイル（agent new --profile と同じ）",
    STRING,
  ),
  flag("name", "新しいエージェントの名前（agent new --name と同じ）", STRING),
  flag(
    "model",
    "新しいエージェントのモデル（agent new --model と同じ）",
    STRING,
  ),
];

/** Every signature with the flags every one takes. */
const withCommon = (signatures: readonly Signature[]): readonly Signature[] =>
  signatures.map((signature) => ({
    ...signature,
    flags: [...(signature.flags ?? []), WORKSPACE],
  }));

/** A kind whose page is there already, and is not made by asking (`PageKindPort.make`). */
const ONLY_CHOSEN = "（断る: --choose で選ぶ）";
/** What `--kind` says of a kind that is started some way, is the one without it, or is refused. */
const KIND_NOTES: Partial<Record<PageKind, string>> = {
  terminal: "（既定）",
  agent: "（--profile が必須。--name、--model も）",
  editor: "（--buffer）",
  page: ONLY_CHOSEN,
  group: ONLY_CHOSEN,
  board: ONLY_CHOSEN,
};
const KIND = flag(
  "kind",
  `そこに置くもの: ${PAGE_KINDS.map((kind) => `${kind}${KIND_NOTES[kind] ?? ""}`).join("、")}`,
  enumOf(PAGE_KINDS),
);
const BUFFER = flag(
  "buffer",
  "新しいエディタのペーンのバッファ（:ls の番号）。既定は元のペーンのもの（エディタでなければ新しい空のもの）",
  { type: "number", integer: true, minimum: 1 },
);
const CHOOSE = flag(
  "choose",
  "そこに置くものをマスターに聞く: ピッカー（pane answer で答えられる）",
);
const SAME = flag(
  "same",
  "元のペーンと同じ種類のもの: 同じフォルダのターミナル、同じバッファのエディタ、同じプロファイルのエージェント、同じアドレスのブラウザ、同じ共有ページ",
);

export const PANE_DECLARATION: CommandDeclaration = {
  name: PANE_COMMAND,
  title: "ペーンの一覧、分割、移動、大きさ、閉じる",
  english: "A Workspace's panes: list, split, move, resize, close",
  category: CATEGORY_LABELS.Pane,
  needs: "nothing",
  signatures: withCommon([
    {
      title: "ワークスペースのすべてのペーンを、id と場所つきで",
      positionals: [literal("list")],
    },
    {
      title: "横に新しいペーン（フラグがなければターミナル）",
      positionals: [
        literal("split"),
        { name: "direction", schema: enumOf(DIRECTIONS) },
        command(true),
      ],
      flags: [
        flag("of", "このペーンの横に（既定: フォーカスのあるもの）", SELECTOR),
        flag("size", "新しいペーンの大きさ: 40（セル）か 30%", STRING),
        FOCUS,
        flag("bound", "横のペーンと結ぶ: 2 つは一緒に閉じ、動き、入れ替わる"),
        CWD,
        KEEP,
        KIND,
        BUFFER,
        CHOOSE,
        SAME,
        ...AGENT_START,
      ],
    },
    {
      title: "新しいタブ（--kind か --choose がなければターミナル）",
      positionals: [literal("tab"), word("new", "which"), command(true)],
      flags: [FOCUS, CWD, KEEP, KIND, BUFFER, CHOOSE, SAME, ...AGENT_START],
    },
    {
      title: "画面のタブに名前を付ける（空ならペーンのラベルに戻す）",
      positionals: [
        literal("tab"),
        word("rename", "which"),
        {
          ...text("name", "名前。なければペーンのラベルに戻す"),
          optional: true,
        },
      ],
    },
    {
      title: "次か前のタブを表示する",
      positionals: [
        literal("tab"),
        { name: "which", schema: enumOf(TAB_STEPS) },
      ],
    },
    {
      title: "タブ N を表示する（1 が最初）",
      positionals: [
        literal("tab"),
        {
          name: "tab",
          schema: TAB,
        },
      ],
    },
    {
      title: "画面のタブを N 番目に動かす",
      positionals: [
        literal("tab"),
        word("move", "which"),
        { name: "to", schema: TAB },
      ],
    },
    {
      title: "画面のタブを 1 つ先か後に動かす",
      positionals: [
        literal("tab"),
        word("move", "which"),
        { name: "to", schema: enumOf(TAB_STEPS) },
      ],
    },
    {
      title:
        "タブ N の全体を画面のタブのその辺に入れる（--of: 指したペーンのその側に）",
      positionals: [
        literal("tab"),
        word("join", "which"),
        { name: "tab", schema: TAB },
        { name: "side", schema: enumOf(DIRECTIONS) },
      ],
      flags: [flag("of", BESIDE, STRING)],
    },
    {
      title: "ペーンにキーボードを渡す",
      positionals: [literal("focus"), selector()],
    },
    {
      title: "マスターが選ぶペーン（どのタブでも）にキーボードを渡す",
      positionals: [literal("focus")],
      flags: [CHOOSE],
    },
    {
      title: "フォーカスのあるペーンの隣にキーボードを渡す",
      positionals: [
        literal("go"),
        { name: "direction", schema: enumOf(DIRECTIONS) },
      ],
    },
    {
      title:
        "ペーンをタブの端に動かす（--of: 指したペーンのその側に。--tab: タブ N のその端に）、または自分だけのタブに",
      positionals: [
        literal("move"),
        selector(),
        { name: "to", schema: enumOf([...DIRECTIONS, "new-tab"]) },
      ],
      flags: [
        flag("of", BESIDE, STRING),
        flag("tab", "端に置くタブ（1 が最初）", TAB),
      ],
    },
    {
      title: "マスターが選ぶタブにペーンを動かす",
      positionals: [literal("move"), selector()],
      flags: [CHOOSE],
    },
    {
      title: "ペーンをタブ N に動かす",
      positionals: [
        literal("move"),
        selector(),
        word("tab", "into"),
        { name: "tab", schema: TAB },
      ],
    },
    {
      title: "ペーンをほかのもの（--with）か、分割の次のものと入れ替える",
      positionals: [literal("swap"), selector()],
      flags: [flag("with", "入れ替える相手のペーン", STRING)],
    },
    {
      title: "ペーンを含む分割を回す: 子をそれぞれ 1 つ先に（--reverse: 後に）",
      positionals: [literal("rotate"), selector("pane", true)],
      flags: [flag("reverse", "代わりに最初の子を最後に")],
    },
    {
      title: "ペーンの大きさ: --width と --height に 40、+5、-5、30%",
      positionals: [literal("resize"), selector()],
      flags: [flag("width", "幅", STRING), flag("height", "高さ", STRING)],
    },
    {
      title:
        "画面のタブのペーンを等しくする（サイズを固定したペーンはそのまま）",
      positionals: [literal("equalize")],
    },
    {
      title:
        "ペーンのサイズを固定する: ほかのペーンを作る・閉じる・リサイズしても、このペーン自身を変えるまで幅（上下に並ぶなら高さ）を保つ（on、off、toggle）",
      positionals: [
        literal("fix"),
        { name: "to", schema: enumOf(SWITCH_WORDS) },
        selector("pane", true),
      ],
    },
    {
      title:
        "ペーンに、ワークスペースの同じ種類の別のものを表示する（ブラウザなら web タブを id で）",
      positionals: [
        literal("switch"),
        selector(),
        text("to", "表示するものの id"),
      ],
    },
    {
      title: "ほかのものの上に表示しているものを、右に自分のペーンとして出す",
      positionals: [literal("detach"), selector("pane", true)],
    },
    {
      title:
        "ブロードキャスト: タブの 1 つのターミナルに打ったものを、タブのすべてのターミナルに送る（on、off、toggle。--tab N、なければ画面のタブ）",
      positionals: [
        literal("broadcast"),
        { name: "to", schema: enumOf(SWITCH_WORDS) },
      ],
      flags: [flag("tab", "タブ、1 が最初（なければ画面のタブ）", TAB)],
    },
    {
      title: "ペーンでタブを埋める、または戻す",
      positionals: [literal("zoom"), selector("pane", true)],
    },
    {
      title:
        "ペーンを閉じる（持つものも終わる。何か失うなら --force がなければ断る）",
      positionals: [literal("close"), selector()],
      flags: [
        flag(
          "force",
          "表示しているものが何かを失っても閉じる（動いているプログラム、保存していないバッファ、エージェントの番）",
        ),
        flag(
          "scope",
          "どのペーンか: pane（それだけ、既定）、tab（そのタブ）、kind（同じ種類のすべて）",
          enumOf(CLOSE_SCOPES),
        ),
        flag(
          "top",
          "表示しているものだけ終える: 下にあったものが戻る（devhub <file> でターミナルの上に開いたエディタ）。下に何もなければペーンを閉じる",
        ),
        flag(
          "alone",
          "ほかのペーンと結んでいてもそれだけ閉じる（相手は普通のペーンとして残る）",
        ),
      ],
    },
    {
      title: "ワークスペースのターミナル、ブラウザ、エディタを表示する",
      positionals: [
        literal("show"),
        { name: "page", schema: enumOf(SHOWN_PAGES) },
      ],
      flags: [FOCUS],
    },
    {
      title:
        "自分のペーンで、エージェントがものを動かしたり止めたりできるようにする",
      positionals: [literal("share"), selector()],
      flags: [flag("with", "エージェント（id）", STRING)],
    },
    {
      // Said of a terminal, so what is read needs no naming.
      title:
        "ターミナルがエージェントに許可していること（読む、文字を打つ、確かめずに実行する）を言う。--read、--type、--run に on か off を付けると変え、--settings を付けると設定（[terminal] agent_access）に戻す（変えられるのはマスターだけ。変えたものは DevHub を終えるまで）。ペーンを省くとキーボードのあるペーン",
      positionals: [literal("access"), selector("pane", true)],
      flags: [
        ...TERMINAL_GRANT_LIST.map((one) =>
          flag(one.grant, `${one.label}: on か off`, enumOf(["on", "off"])),
        ),
        flag("settings", "このターミナルで変えた許可をすべて設定に戻す"),
      ],
    },
    {
      title: "マスターの答えを待っている質問",
      positionals: [literal("asks")],
    },
    {
      title:
        "待っている質問に、その言葉のどれかで答える（言葉は pane asks が並べる。ピッカーには種類）",
      positionals: [
        literal("answer"),
        { name: "ask", schema: STRING },
        { name: "answer", schema: STRING },
      ],
    },
  ]),
};

export const TERM_DECLARATION: CommandDeclaration = {
  name: TERM_COMMAND,
  title: "ペーンのターミナル: 入力、キー、取得、待ち、実行、シグナル",
  english: "The terminal in a pane: type, keys, capture, wait, run, signal",
  category: CATEGORY_LABELS.Pane,
  needs: "nothing",
  signatures: withCommon([
    {
      title: `テキストをそのまま入力する（Return なし）。${OR_STANDARD_INPUT}`,
      positionals: [literal("type"), selector(), SENT],
    },
    {
      title: "キーを押す（Vim の書き方: <CR> <C-c> <Up> <Esc> x）",
      positionals: [literal("keys"), selector(), text("keys", "キー")],
    },
    {
      title: `テキストを貼り付ける（プログラムが求めれば bracketed）。${OR_STANDARD_INPUT}`,
      positionals: [literal("paste"), selector(), SENT],
    },
    {
      title: "ターミナルの表示: 最後の行、画面、すべて",
      positionals: [literal("capture"), selector()],
      flags: [
        flag("lines", `最後の N 行（既定 ${String(DEFAULT_CAPTURE_LINES)}）`, {
          type: "number",
          integer: true,
          minimum: 1,
        }),
        flag("screen", "画面だけ"),
        flag("all", "持っているすべての行"),
        flag("ansi", "色と属性をエスケープシーケンスで付ける"),
      ],
    },
    {
      title: "テキストが出る、プログラムが終わる、出力が止まるまで待つ",
      positionals: [literal("wait"), selector()],
      flags: [
        flag("text", "待つ正規表現", STRING),
        flag("exit", "プログラムが終わるまで"),
        flag("idle", "この秒数だけ何も変わらなくなるまで", SECONDS),
        flag(
          "timeout",
          `この秒数であきらめる（既定 ${String(DEFAULT_TERM_WAIT_SECONDS)}）`,
          SECONDS,
        ),
      ],
    },
    {
      title: "自分の新しいペーンでコマンドを実行し、出力と終了ステータスを返す",
      positionals: [literal("run"), command(false)],
      flags: [
        CWD,
        KEEP,
        flag("detach", "すぐにペーンの id を返す（サーバー用）"),
        flag(
          "timeout",
          `この秒数で待つのをあきらめる（既定 ${String(DEFAULT_TERM_WAIT_SECONDS)}）`,
          SECONDS,
        ),
      ],
    },
    {
      title: "ペーンの前面で動くものにシグナルを送る",
      positionals: [
        literal("signal"),
        selector(),
        { name: "signal", schema: enumOf(SIGNALS) },
      ],
    },
  ]),
};

export const PANE_DECLARATIONS: readonly CommandDeclaration[] = [
  PANE_DECLARATION,
  TERM_DECLARATION,
];

export function paneDeclaration(name: PaneCommandName): CommandDeclaration {
  return name === PANE_COMMAND ? PANE_DECLARATION : TERM_DECLARATION;
}

// --- reading --------------------------------------------------------------

/**
 * What `args` (a binding's, a CLI's words) ask of `name`; or why they ask
 * nothing sound. What a line is — whether it only reads (`readsOnly`),
 * whether it wants what is piped in — is asked of this, never of a word's
 * place among them.
 */
export function readPaneArgs(
  name: PaneCommandName,
  args: readonly string[],
): PaneRequest | { readonly kind: "help" } | { readonly error: string } {
  const read = readArgs(paneDeclaration(name), args);
  if (read.kind === "refused") return { error: `${name}: ${read.message}` };
  if (read.kind === "help") return read;
  const request = paneRequest(read.invocation);
  return "error" in request ? { error: `${name}: ${request.error}` } : request;
}

type Read = PaneRequest | { readonly error: string };

const sel = (value: unknown): PaneSelector | { readonly error: string } =>
  readSelector(String(value));

/** The pane a flag names, a refusal of it under the flag's name; undefined where it is not given. */
const flagged = (
  { flags }: Invocation,
  name: string,
): ReturnType<typeof sel> | undefined => {
  if (flags[name] === undefined) return undefined;
  const pane = sel(flags[name]);
  return "error" in pane ? { error: `--${name}: ${pane.error}` } : pane;
};

const joined = (value: unknown): string =>
  ((value as readonly string[] | undefined) ?? []).join(" ");

const words = (value: unknown): readonly string[] =>
  (value as readonly string[] | undefined) ?? [];

/**
 * The workspace an invocation names (`--workspace`), when it names one:
 * it chooses where the request runs, not what it does.
 */
export function workspaceOf(invocation: Invocation): string | undefined {
  const value = invocation.flags.workspace;
  return typeof value === "string" ? value : undefined;
}

/** What a terminal in a new pane runs, from the flags `split`, `tab new` and `run` share. */
function terminal(invocation: Invocation): NewPage & { kind: "terminal" } {
  const cwd = invocation.flags.cwd;
  return {
    kind: "terminal",
    command: words(invocation.arguments.command),
    ...(typeof cwd === "string" ? { cwd } : {}),
    keep: invocation.flags.keep === true,
  };
}

/** A new Agent's start from its flags; undefined when none is given. */
function agentStart(invocation: Invocation): AgentStart | undefined {
  const f = invocation.flags;
  const start: AgentStart = {
    ...(typeof f.profile === "string" ? { profile: f.profile } : {}),
    ...(typeof f.name === "string" ? { name: f.name } : {}),
    ...(typeof f.model === "string" ? { model: f.model } : {}),
  };
  return Object.keys(start).length === 0 ? undefined : start;
}

/**
 * What goes in a new pane (`split`, `tab new`): a terminal unless `--kind`
 * or `--choose` says; a command, `--cwd` and `--keep` are a terminal's.
 */
function newPage(invocation: Invocation): NewPage | { readonly error: string } {
  const f = invocation.flags;
  const kind = typeof f.kind === "string" ? (f.kind as PageKind) : undefined;
  const choose = f.choose === true;
  const same = f.same === true;
  if ((choose ? 1 : 0) + (same ? 1 : 0) + (kind === undefined ? 0 : 1) > 1)
    return {
      error:
        "--kind は置くものを言い、--choose は聞き、--same はペーンと同じものにします。どれか 1 つにしてください",
    };
  const terminalOnly =
    words(invocation.arguments.command).length > 0 ||
    f.cwd !== undefined ||
    f.keep === true;
  if (
    (choose || same || (kind !== undefined && kind !== "terminal")) &&
    terminalOnly
  )
    return {
      error: `${choose ? "--choose" : same ? "--same" : `--kind ${String(kind)}`} ではこの行のターミナルを置きません。コマンド、--cwd、--keep はターミナル用です`,
    };
  const start = agentStart(invocation);
  if (start !== undefined && kind !== "agent")
    return {
      error:
        "--profile、--name、--model はエージェントを始めるもので、--kind agent と一緒に使います",
    };
  const nameless =
    start?.name === undefined ? undefined : agentNameProblem(start.name);
  if (nameless !== undefined)
    return { error: `--name: ${AGENT_NAME_PROBLEMS[nameless]}` };
  if (f.buffer !== undefined && kind !== "editor")
    return {
      error: "--buffer はエディタのペーン用で、--kind editor と一緒に使います",
    };
  if (choose) return { kind: "choose" };
  if (same) return { kind: "same" };
  if (kind === "editor")
    return f.buffer === undefined
      ? { kind }
      : { kind, buffer: f.buffer as number };
  if (kind === undefined || kind === "terminal") return terminal(invocation);
  if (kind === "agent") return start === undefined ? { kind } : { kind, start };
  return { kind };
}

/** How long a wait goes on: what `--timeout` said, else the standing one. */
const waitSeconds = (given: unknown): number =>
  (given as number | undefined) ?? DEFAULT_TERM_WAIT_SECONDS;

/** An invocation of `pane` or `term`, as a request; or why it asks nothing sound. */
export function paneRequest(invocation: Invocation): Read {
  const a = invocation.arguments;
  const f = invocation.flags;
  const action = a.action as string;
  /** The pane the line names; the focused one where it may name none. */
  const withPane = (make: (pane: PaneSelector) => PaneRequest): Read => {
    const pane =
      a.pane === undefined ? { kind: "focused" as const } : sel(a.pane);
    return "error" in pane ? pane : make(pane);
  };
  if (invocation.command.name === PANE_COMMAND) {
    switch (action) {
      case "list":
        return { kind: "list" };
      case "split": {
        const of = flagged(invocation, "of") ?? { kind: "focused" as const };
        if ("error" in of) return of;
        const size =
          f.size === undefined ? undefined : readSize(String(f.size));
        // What is no plain number is told what this size may be, not a resize's steps.
        if (
          size !== undefined &&
          ("step" in size || !/^[0-9]+%?$/u.test(String(f.size)))
        )
          return { error: "--size は新しいペーンの大きさです: 40 か 30%" };
        if (size !== undefined && "error" in size) return size;
        const page = newPage(invocation);
        if ("error" in page) return page;
        return {
          kind: "split",
          direction: a.direction as LayoutDirection,
          of,
          ...(size === undefined ? {} : { size }),
          focus: f.focus === true,
          ...(f.bound === true ? { bound: true as const } : {}),
          page,
        };
      }
      case "tab": {
        if (a.which === "new") {
          const page = newPage(invocation);
          if ("error" in page) return page;
          return { kind: "tab-new", focus: f.focus === true, page };
        }
        if (a.which === "rename")
          return { kind: "tab-rename", name: joined(a.name) };
        if (isOneOf(TAB_STEPS, a.which))
          return { kind: "tab-select", tab: a.which };
        if (a.which === "move")
          return {
            kind: "tab-move",
            to: isOneOf(TAB_STEPS, a.to) ? a.to : tabTyped(a.to),
          };
        if (a.which === "join") {
          const of = flagged(invocation, "of");
          if (of !== undefined && "error" in of) return of;
          return {
            kind: "tab-join",
            tab: tabTyped(a.tab),
            side: a.side as LayoutDirection,
            ...(of === undefined ? {} : { of }),
          };
        }
        return { kind: "tab-select", tab: tabTyped(a.tab) };
      }
      case "focus":
        if (a.pane === undefined)
          return f.choose === true
            ? { kind: "focus-choose" }
            : {
                error: "focus にはペーンか、選ぶなら --choose を付けてください",
              };
        return withPane((pane) => ({ kind: "focus", pane }));
      case "go":
        return { kind: "go", direction: a.direction as LayoutDirection };
      case "move": {
        if (a.to === undefined && a.into === undefined)
          return f.choose === true
            ? withPane((pane) => ({ kind: "move-choose", pane }))
            : {
                error:
                  "move には行き先を付けてください: 端、new-tab、tab N、またはタブを選ぶなら --choose",
              };
        const beside = flagged(invocation, "of");
        if (beside !== undefined) {
          if (a.into === "tab" || a.to === "new-tab")
            return {
              error: `--of には側を付けてください: ${DIRECTIONS.join("、")}`,
            };
          if (f.tab !== undefined)
            return {
              error:
                "--of はペーン、--tab はタブを指します。どちらかにしてください",
            };
          if ("error" in beside) return beside;
          return withPane((pane) => ({
            kind: "move",
            pane,
            to: { beside, side: a.to as LayoutDirection },
          }));
        }
        if (f.tab !== undefined) {
          const tab = tabTyped(f.tab);
          if (a.into === "tab" || a.to === "new-tab")
            return {
              error: `--tab には側を付けてください: ${DIRECTIONS.join("、")}`,
            };
          return withPane((pane) => ({
            kind: "move",
            pane,
            to: { tab, side: a.to as LayoutDirection },
          }));
        }
        return withPane((pane) => ({
          kind: "move",
          pane,
          to:
            a.into === "tab"
              ? { tab: tabTyped(a.tab) }
              : (a.to as LayoutDirection | "new-tab"),
        }));
      }
      case "swap": {
        const other = flagged(invocation, "with");
        if (other !== undefined && "error" in other) return other;
        return withPane((pane) => ({
          kind: "swap",
          pane,
          ...(other === undefined ? {} : { with: other }),
        }));
      }
      case "rotate":
        return withPane((pane) => ({
          kind: "rotate",
          pane,
          reverse: f.reverse === true,
        }));
      case "resize": {
        const width =
          f.width === undefined ? undefined : readSize(String(f.width));
        const height =
          f.height === undefined ? undefined : readSize(String(f.height));
        if (width !== undefined && "error" in width)
          return { error: `--width: ${width.error}` };
        if (height !== undefined && "error" in height)
          return { error: `--height: ${height.error}` };
        if (width === undefined && height === undefined)
          return {
            error: "resize には --width か --height（か両方）を付けてください",
          };
        return withPane((pane) => ({
          kind: "resize",
          pane,
          ...(width === undefined ? {} : { width }),
          ...(height === undefined ? {} : { height }),
        }));
      }
      case "equalize":
        return { kind: "equalize" };
      case "fix":
        return withPane((pane) => ({
          kind: "fix",
          pane,
          to: a.to as SwitchWord,
        }));
      case "broadcast":
        return {
          kind: "broadcast",
          to: a.to as SwitchWord,
          ...(f.tab === undefined ? {} : { tab: tabTyped(f.tab) }),
        };
      case "zoom":
        return withPane((pane) => ({ kind: "zoom", pane }));
      case "switch":
        return withPane((pane) => ({
          kind: "switch",
          pane,
          to: joined(a.to),
        }));
      case "detach":
        return withPane((pane) => ({ kind: "detach", pane }));
      case "close":
        return withPane((pane) => ({
          kind: "close",
          pane,
          scope: (f.scope as CloseScope | undefined) ?? "pane",
          force: f.force === true,
          top: f.top === true,
          alone: f.alone === true,
        }));
      case "show":
        return {
          kind: "show",
          page: a.page as ShownPage,
          focus: f.focus === true,
        };
      case "share": {
        if (typeof f.with !== "string")
          return {
            error:
              "share には --with <agent> を付けてください: 許す相手のエージェントです",
          };
        const agent = f.with;
        return withPane((pane) => ({ kind: "share", pane, with: agent }));
      }
      case "access": {
        const set = TERMINAL_GRANTS.flatMap((grant) =>
          f[grant] === "on" || f[grant] === "off"
            ? [{ grant, on: f[grant] === "on" }]
            : [],
        );
        return withPane((pane) => ({
          kind: "access",
          pane,
          settings: f.settings === true,
          set,
        }));
      }
      case "asks":
        return { kind: "asks" };
      case "answer":
        return { kind: "answer", ask: String(a.ask), answer: String(a.answer) };
    }
    return { error: `pane に ${action} はありません` };
  }
  switch (action) {
    case "type":
      return withPane((pane) => ({
        kind: "type",
        pane,
        text: joined(a.text),
        ...(invocation.stdin === true ? { stdin: true } : {}),
      }));
    case "keys":
      return withPane((pane) => ({ kind: "keys", pane, keys: words(a.keys) }));
    case "paste":
      return withPane((pane) => ({
        kind: "paste",
        pane,
        text: joined(a.text),
        ...(invocation.stdin === true ? { stdin: true } : {}),
      }));
    case "capture": {
      const ranges = [
        f.lines !== undefined,
        f.screen === true,
        f.all === true,
      ].filter(Boolean).length;
      if (ranges > 1)
        return {
          error:
            "capture に付けられるのは --lines、--screen、--all のどれか 1 つだけです",
        };
      return withPane((pane) => ({
        kind: "capture",
        pane,
        range:
          f.screen === true
            ? "screen"
            : f.all === true
              ? "all"
              : {
                  lines:
                    (f.lines as number | undefined) ?? DEFAULT_CAPTURE_LINES,
                },
        ansi: f.ansi === true,
      }));
    }
    case "wait": {
      const kinds = [
        f.text !== undefined,
        f.exit === true,
        f.idle !== undefined,
      ].filter(Boolean).length;
      if (kinds !== 1)
        return {
          error:
            "wait には --text <regex>、--exit、--idle <seconds> のどれか 1 つを付けてください",
        };
      if (typeof f.text === "string") {
        try {
          new RegExp(f.text, "u");
        } catch (error) {
          return { error: `--text: ${failureText(error)}` };
        }
      }
      const until =
        typeof f.text === "string"
          ? { kind: "text" as const, pattern: f.text }
          : f.exit === true
            ? { kind: "exit" as const }
            : { kind: "idle" as const, seconds: f.idle as number };
      return withPane((pane) => ({
        kind: "wait",
        pane,
        until,
        timeoutSeconds: waitSeconds(f.timeout),
      }));
    }
    case "run": {
      const page = terminal(invocation);
      if (f.detach === true && f.timeout !== undefined)
        return {
          error: "--detach は何も待ちません。--timeout は待つ run 用です",
        };
      return {
        kind: "run",
        command: page.command,
        ...(page.cwd === undefined ? {} : { cwd: page.cwd }),
        keep: page.keep || f.detach === true,
        detach: f.detach === true,
        timeoutSeconds: waitSeconds(f.timeout),
      };
    }
    case "signal":
      return withPane((pane) => ({
        kind: "signal",
        pane,
        signal: a.signal as PaneSignal,
      }));
  }
  return { error: `term に ${action} はありません` };
}

// --- where a pane is ------------------------------------------------------

/** `top-left`, `bottom`, `right`, `whole`: where a pane is in its tab. */
export function paneWhere(pane: CellRect, tab: readonly CellRect[]): Position {
  const right = Math.max(...tab.map((one) => one.left + one.width));
  const bottom = Math.max(...tab.map((one) => one.top + one.height));
  const minLeft = Math.min(...tab.map((one) => one.left));
  const minTop = Math.min(...tab.map((one) => one.top));
  /** Which of three `one` is by its two ends; none where it is all three. */
  const third = <const T>(
    [first, middle, last]: readonly [T, T, T],
    atStart: boolean,
    atEnd: boolean,
  ): T | undefined =>
    atStart ? (atEnd ? undefined : first) : atEnd ? last : middle;
  const row = third(ROWS, pane.top <= minTop, pane.top + pane.height >= bottom);
  const column = third(
    COLUMNS,
    pane.left <= minLeft,
    pane.left + pane.width >= right,
  );
  if (row === undefined || column === undefined)
    return row ?? column ?? "whole";
  return row === "middle" && column === "middle"
    ? "middle"
    : `${row}-${column}`;
}

// --- the Editor's commands that are every pane's --------------------------

/**
 * The Editor's ex commands that are every pane's
 * (`docs/keybindings.md`, "Three ways to open"), by name: typed in an
 * Editor they are the Editor's (its count, its file argument); where no
 * Editor has the keys, DevHub runs these `pane` words on the focused pane
 * (`CommandDeclaration.pane`, `whoRuns`). `force`: `!` adds `--force`.
 */
export const PANE_EX: Readonly<Record<string, PaneLine>> = {
  split: { words: ["split", "down", "--same", "--focus"] },
  vsplit: { words: ["split", "right", "--same", "--focus"] },
  tabnew: { words: ["tab", "new", "--same", "--focus"] },
  close: { words: ["close", "focused"], force: true },
  quit: { words: ["close", "focused"], force: true },
  tabclose: { words: ["close", "focused", "--scope", "tab"], force: true },
  terminal: { words: ["split", "down", "--focus"] },
  tabnext: { words: ["tab", "next"] },
  tabprevious: { words: ["tab", "prev"] },
};

// --- default keys ---------------------------------------------------------

/**
 * DevHub's default keys for `pane` lines (`docs/keybindings.md`, "The
 * prefix"): rows of the one table (`KeybindingSpec`, so one may name its
 * platforms with `on`), bindings like any other (`[[keybindings]]` replaces or removes
 * them), their args read against the same declarations as the `:` line and
 * `devhub --tell pane`. Each is one key after the prefix, the same
 * whatever kind of pane has the keyboard: `h j k l` go, `H J K L` move the
 * pane to an edge, `v s c` ask what opens right, below, in a new tab
 * (the picker), `V S C` open "the same" there, and the rest arrange.
 * Each line's title is what the keyboard screen and the key help call it
 * (`keyLineName`).
 *
 * Close (`<D-q>x`), rename (`<D-q>r`) and the next and previous tab
 * (`<D-q>n`, `<D-q>p`) are DevHub's commands that act on what has the
 * focus (`model/commands.ts`), not lines of their own.
 */
/** How many cells one press of a key that sizes a pane moves its edge by. */
export const RESIZE_STEP_CELLS = 5;

const PANE_KEYS: readonly {
  readonly title: string;
  readonly spec: KeybindingSpec;
}[] = (() => {
  const vim: readonly [string, LayoutDirection][] = [
    ["h", "left"],
    ["j", "down"],
    ["k", "up"],
    ["l", "right"],
  ];
  const step = String(RESIZE_STEP_CELLS);
  const pane = (keys: string, title: string, ...args: string[]) => ({
    title,
    spec: { keys: `<D-q>${keys}`, in: ["global"], command: PANE_COMMAND, args },
  });
  return [
    ...vim.map(([key, direction]) =>
      pane(key, `${DIRECTION_WORDS[direction]}のペーンに移る`, "go", direction),
    ),
    pane(
      "v",
      `${DIRECTION_WORDS.right}に分ける…`,
      "split",
      "right",
      "--choose",
      "--focus",
    ),
    pane(
      "s",
      `${DIRECTION_WORDS.down}に分ける…`,
      "split",
      "down",
      "--choose",
      "--focus",
    ),
    pane("z", "ペーンのズームを切り替える", "zoom"),
    pane(
      "V",
      `${DIRECTION_WORDS.right}に分けて同じものを開く`,
      "split",
      "right",
      "--same",
      "--focus",
    ),
    pane(
      "S",
      `${DIRECTION_WORDS.down}に分けて同じものを開く`,
      "split",
      "down",
      "--same",
      "--focus",
    ),
    pane("c", "新しいタブを開く…", "tab", "new", "--choose", "--focus"),
    pane("C", "新しいタブで同じものを開く", "tab", "new", "--same", "--focus"),
    pane("N", "タブを 1 つ後ろに動かす", "tab", "move", "next"),
    pane("P", "タブを 1 つ前に動かす", "tab", "move", "prev"),
    pane("X", CLOSE_TAB, "close", "focused", "--scope", "tab"),
    ...vim.map(([key, direction]) =>
      pane(
        key.toUpperCase(),
        `ペーンを${DIRECTION_WORDS[direction]}端に動かす`,
        "move",
        "focused",
        direction,
      ),
    ),
    pane("T", "ペーンを新しいタブに動かす", "move", "focused", "new-tab"),
    pane("o", "次のペーンに移る", "focus", "next"),
    pane("w", "選んだペーンに移る…", "focus", "--choose"),
    pane("m", "ペーンを選んだタブに動かす…", "move", "focused", "--choose"),
    pane("=", "ペーンの大きさをそろえる", "equalize"),
    pane("F", "ペーンの大きさの固定を切り替える", "fix", "toggle"),
    pane(
      "<Left>",
      "ペーンの幅を狭める",
      "resize",
      "focused",
      "--width",
      `-${step}`,
    ),
    pane(
      "<Right>",
      "ペーンの幅を広げる",
      "resize",
      "focused",
      "--width",
      `+${step}`,
    ),
    pane(
      "<Up>",
      "ペーンを高くする",
      "resize",
      "focused",
      "--height",
      `+${step}`,
    ),
    pane(
      "<Down>",
      "ペーンを低くする",
      "resize",
      "focused",
      "--height",
      `-${step}`,
    ),
    pane("<D-x>", "次のペーンと入れ替える", "swap", "focused"),
    pane("<D-o>", "ペーンの並びを回す", "rotate"),
    pane("<M-o>", "ペーンの並びを逆に回す", "rotate", "--reverse"),
  ];
})();

export const PANE_DEFAULT_KEYS: readonly KeybindingSpec[] = PANE_KEYS.map(
  ({ spec }) => spec,
);

/**
 * What a `pane` line of DevHub's own keys does, in words, whatever key it is
 * on; undefined for a line only the person wrote.
 */
export function paneLineTitle(args: readonly string[]): string | undefined {
  const line = args.join("\u0000");
  return PANE_KEYS.find(({ spec }) => spec.args.join("\u0000") === line)?.title;
}

/** The same of a line that is among them: what another way to the act (the Editor's window actions) is titled. */
export function paneActTitle(...args: readonly string[]): string {
  const title = paneLineTitle(args);
  if (title === undefined)
    throw new Error(`no default pane key for ${args.join(" ")}`);
  return title;
}

/**
 * The words of the `pane` line the default key `key` after the prefix
 * runs: what a control that does what the key does dispatches (the tab
 * strip's new tab is `C`), so the two are one line, stated once.
 */
export function paneKeyWords(key: string): readonly string[] {
  const bound = PANE_DEFAULT_KEYS.find((one) => one.keys === `<D-q>${key}`);
  if (bound === undefined) throw new Error(`no default pane key ${key}`);
  return bound.args;
}
