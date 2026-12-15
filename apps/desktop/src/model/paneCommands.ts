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

import {
  readArgs,
  type CommandDeclaration,
  type FlagParameter,
  type Invocation,
  type Parameter,
  type Signature,
} from "./commandLine.js";
import type { Schema } from "./schema.js";
import { PAGE_KINDS, type PageKind } from "./layoutTree.js";

export const PANE_COMMAND = "pane";
export const TERM_COMMAND = "term";
export type PaneCommandName = typeof PANE_COMMAND | typeof TERM_COMMAND;

export function isPaneCommandName(name: string): name is PaneCommandName {
  return name === PANE_COMMAND || name === TERM_COMMAND;
}

export const DIRECTIONS = ["left", "right", "up", "down"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const SIGNALS = ["INT", "TERM", "HUP", "KILL"] as const;
export type PaneSignal = (typeof SIGNALS)[number];

export const ANSWERS = ["once", "pane", "deny"] as const;
export type AskAnswer = (typeof ANSWERS)[number];

export const SHOWN_PAGES = ["terminal", "browser", "editor"] as const;
export type ShownPage = (typeof SHOWN_PAGES)[number];

/** A page's id: `r` and eight of `a-z0-9`. */
export const PAGE_ID = /^r[a-z0-9]{8}$/u;

/** The words a pane's position is said in (`pane list`'s `where`). */
export const POSITIONS = [
  "whole",
  "left",
  "right",
  "top",
  "bottom",
  "middle",
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
  "top-middle",
  "bottom-middle",
  "middle-left",
  "middle-right",
] as const;

/**
 * Panes named by where they are from the focused one, in its tab's reading
 * order (tmux's `{next}`, `{previous}`, `{last}`; Vim's `CTRL-W w`, `W`,
 * `t`, `b`, `p`): the next and the previous one (round), the first, the
 * last, and `back`, the one that had the keyboard before.
 */
export const RELATIVES = ["next", "prev", "first", "last", "back"] as const;
export type Relative = (typeof RELATIVES)[number];

/** The panes a close takes, from the pane it names (`PaneRequest` `close`). */
/** `pane broadcast`'s word: on, off, or the other of what it is. */
export const BROADCAST_WORDS = ["on", "off", "toggle"] as const;
export type BroadcastWord = (typeof BROADCAST_WORDS)[number];

export const CLOSE_SCOPES = ["pane", "tab", "kind"] as const;
export type CloseScope = (typeof CLOSE_SCOPES)[number];

/** A selector, read: what names a pane before any pane is looked at. */
export type PaneSelector =
  | { readonly kind: "id"; readonly id: string }
  | { readonly kind: "focused" }
  | { readonly kind: "relative"; readonly which: Relative }
  /** The pane that shows a page live (`editor:3`, `browser:12`). */
  | {
      readonly kind: "page";
      readonly of: PageKind;
      readonly page: string;
    }
  | { readonly kind: "self" }
  | {
      readonly kind: "position";
      readonly where: string;
      /** The tab, 1 first; absent: the tab on screen. */
      readonly tab?: number;
    };

/** A selector as typed, read; or why it names nothing. */
export function readSelector(
  text: string,
): PaneSelector | { readonly error: string } {
  if (PAGE_ID.test(text)) return { kind: "id", id: text };
  if (text === "focused") return { kind: "focused" };
  if (text === "self") return { kind: "self" };
  if ((RELATIVES as readonly string[]).includes(text))
    return { kind: "relative", which: text as Relative };
  const shows = /^([a-z]+):(.+)$/u.exec(text);
  if (shows !== null && (PAGE_KINDS as readonly string[]).includes(shows[1]!))
    return {
      kind: "page",
      of: shows[1] as PageKind,
      page: shows[2]!,
    };
  const tabbed = /^t([1-9][0-9]*)\/(.+)$/u.exec(text);
  const where = tabbed === null ? text : tabbed[2];
  if ((POSITIONS as readonly string[]).includes(where))
    return {
      kind: "position",
      where,
      ...(tabbed === null ? {} : { tab: Number(tabbed[1]) }),
    };
  return {
    error: `${text} names no pane: give its id (r…, from 'pane list'), focused, self, ${RELATIVES.join(", ")} (from the focused one), <kind>:<page> (the pane showing it, editor:3), or where it is (${POSITIONS.join(", ")}; t2/right for another tab)`,
  };
}

/** A size as `pane resize` takes it: cells, a step either way, or a share. */
export type SizeSpec =
  | { readonly kind: "cells"; readonly cells: number }
  | { readonly kind: "step"; readonly cells: number }
  | { readonly kind: "percent"; readonly percent: number };

export function readSize(text: string): SizeSpec | { readonly error: string } {
  const m = /^([+-]?)([0-9]+)(%?)$/u.exec(text);
  if (m === null)
    return {
      error: `${text} is no size: 40 (cells), +5 or -5 (cells more or fewer), or 30% (of the tab)`,
    };
  const n = Number(m[2]);
  if (m[3] === "%") {
    if (m[1] !== "" || n < 1 || n > 99)
      return { error: `${text}: a share is 1% to 99%, without a sign` };
    return { kind: "percent", percent: n };
  }
  if (m[1] === "") {
    if (n < 1) return { error: `${text}: a pane is at least one cell` };
    return { kind: "cells", cells: n };
  }
  return { kind: "step", cells: m[1] === "-" ? -n : n };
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
      readonly buffer?: number;
    }
  | { readonly kind: Exclude<PageKind, "terminal" | "agent" | "editor"> };

/**
 * A new Agent's start, as `agent new` names it: its profile, and with it
 * its presentation (`--gui`/`--tui`; absent: the profile's own), its name
 * and its model.
 */
export interface AgentStart {
  readonly profile?: string;
  readonly presentation?: "gui" | "tui";
  readonly name?: string;
  readonly model?: string;
  /**
   * An earlier session of the profile's CLI in the Workspace's folder, to
   * go on with instead of starting afresh: a past-session row of the picker
   * (`pane tab new --choose`).
   */
  readonly resume?: string;
}

/** One `pane` or `term` line, read. */
export type PaneRequest =
  | { readonly kind: "list" }
  | {
      readonly kind: "split";
      readonly direction: Direction;
      readonly of: PaneSelector;
      readonly size?: SizeSpec;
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
      readonly to: BroadcastWord;
      /** The tab, 1 first; absent: the one on screen. */
      readonly tab?: number;
    }
  | { readonly kind: "tab-select"; readonly tab: number | "next" | "prev" }
  | { readonly kind: "tab-move"; readonly to: number | "next" | "prev" }
  | {
      /** All of tab `tab` (1 first) into another: its panes as they are. */
      readonly kind: "tab-join";
      readonly tab: number;
      readonly side: Direction;
      /** Beside this pane; absent: along that whole side of the tab on screen. */
      readonly of?: PaneSelector;
    }
  | { readonly kind: "focus"; readonly pane: PaneSelector }
  /** The keyboard to a pane the person picks among every tab's (`--choose`). */
  | { readonly kind: "focus-choose" }
  /** A pane into a tab the person picks (`--choose`). */
  | { readonly kind: "move-choose"; readonly pane: PaneSelector }
  | { readonly kind: "go"; readonly direction: Direction }
  | {
      readonly kind: "move";
      readonly pane: PaneSelector;
      readonly to:
        | Direction
        | "new-tab"
        /** Into tab N: beside its focused pane, or along a whole side of it. */
        | { readonly tab: number; readonly side?: Direction }
        /** Beside the pane `--of` names, on that side of it. */
        | { readonly beside: PaneSelector; readonly side: Direction };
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
    }
  | {
      readonly kind: "capture";
      readonly pane: PaneSelector;
      readonly range: { readonly lines: number } | "screen" | "all";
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
  | {
      readonly kind: "run";
      readonly command: readonly string[];
      readonly cwd?: string;
      readonly keep: boolean;
      readonly detach: boolean;
      readonly timeoutSeconds: number;
    }
  | {
      readonly kind: "signal";
      readonly pane: PaneSelector;
      readonly signal: PaneSignal;
    };

/** Whether a request only reads (`pane list`, `term capture`, …). */
export function readsOnly(request: PaneRequest): boolean {
  return (
    request.kind === "list" ||
    request.kind === "asks" ||
    request.kind === "capture" ||
    request.kind === "wait"
  );
}

/** The verbs of a line, by its first two words, that only read: for the CLI's verb classes. */
export function wordsReadOnly(
  name: PaneCommandName,
  words: readonly string[],
): boolean {
  const action = words[0];
  return name === PANE_COMMAND
    ? action === "list" || action === "asks"
    : action === "capture" || action === "wait";
}

/** `term wait` and `term run`: how long by default, at most. */
export const DEFAULT_WAIT_SECONDS = 60;
export const MAX_WAIT_SECONDS = 3600;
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
  description:
    "a pane: its id (r…), focused, self, next, prev, first, last, back, or where it is (left, bottom-right, whole, …; t2/right)",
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
const command = (optional: boolean): Parameter => ({
  name: "command",
  schema: {
    type: "string",
    description: "the command and its arguments (after --); none: the shell",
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
const SECONDS: Schema = {
  type: "number",
  minimum: 0,
  maximum: MAX_WAIT_SECONDS,
};
/** Every line's: the Workspace (its id, name or folder); absent, the asker's, or the one in view. */
const WORKSPACE: FlagParameter = {
  name: "workspace",
  schema: { type: "string", candidates: "workspace" },
};
const FOCUS = flag("focus", "and give it the keyboard");
const CWD = flag("cwd", "start it in this folder", STRING);
const KEEP = flag(
  "keep",
  "keep the pane, with its last screen and exit status, once its command ends",
);
/** A new Agent's start (`--kind agent`), as `agent new` takes it. */
const AGENT_START = [
  flag("profile", "a new Agent's profile, as 'agent new --profile'", STRING),
  flag("gui", "a new Agent in DevHub's conversation view"),
  flag("tui", "a new Agent in a terminal"),
  flag("name", "a new Agent's name, as 'agent new --name'", STRING),
  flag("model", "a new Agent's model, as 'agent new --model'", STRING),
];

/** Every signature with the flags every one takes. */
const withCommon = (signatures: readonly Signature[]): readonly Signature[] =>
  signatures.map((signature) => ({
    ...signature,
    flags: [...(signature.flags ?? []), WORKSPACE],
  }));

const KIND = flag(
  "kind",
  "what goes there: terminal (the default), agent (its start: --profile, --gui/--tui, --name, --model; else the person is asked), editor (a window: --buffer), browser, page, group or board",
  enumOf(PAGE_KINDS),
);
const BUFFER = flag(
  "buffer",
  "a new Editor window's buffer, by its number (:ls); default: the one of the window it is split from",
  { type: "number", integer: true, minimum: 1 },
);
const CHOOSE = flag(
  "choose",
  "ask the person what goes there: the picker (answerable with 'pane answer')",
);
const SAME = flag(
  "same",
  "another like the pane it is made from, as its kind defines it: a terminal in the same folder, a window on the same buffer, an Agent of the same profile, a browser at the same address, the same shared page",
);

export const PANE_DECLARATION: CommandDeclaration = {
  name: PANE_COMMAND,
  title: "A Workspace's panes: list, split, tabs, focus, move, resize, close",
  category: "ペーン",
  needs: "nothing",
  signatures: withCommon([
    {
      title: "Every pane of the Workspace, with its id and where it is",
      positionals: [literal("list")],
    },
    {
      title: "A new pane beside one, a terminal unless another flag says",
      positionals: [
        literal("split"),
        { name: "direction", schema: enumOf(DIRECTIONS) },
        command(true),
      ],
      flags: [
        flag("of", "beside this pane (default: focused)", SELECTOR),
        flag("size", "the new pane's size: 40 (cells) or 30%", STRING),
        FOCUS,
        flag(
          "bound",
          "bound to the pane it is made beside: the two close, move and swap as one",
        ),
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
      title: "A new tab, a terminal unless --kind or --choose says",
      positionals: [literal("tab"), word("new", "which"), command(true)],
      flags: [FOCUS, CWD, KEEP, KIND, BUFFER, CHOOSE, SAME, ...AGENT_START],
    },
    {
      title: "Name the tab on screen (empty: its pane's label again)",
      positionals: [
        literal("tab"),
        word("rename", "which"),
        {
          ...text("name", "the name; none: its pane's label again"),
          optional: true,
        },
      ],
    },
    {
      title: "Show the next or the previous tab",
      positionals: [
        literal("tab"),
        { name: "which", schema: enumOf(["next", "prev"]) },
      ],
    },
    {
      title: "Show tab N (1 is the first)",
      positionals: [
        literal("tab"),
        {
          name: "tab",
          schema: { type: "number", integer: true, minimum: 1 },
        },
      ],
    },
    {
      title: "Move the tab on screen to pane N",
      positionals: [
        literal("tab"),
        word("move", "which"),
        { name: "to", schema: { type: "number", integer: true, minimum: 1 } },
      ],
    },
    {
      title: "Move the tab on screen one pane on or back",
      positionals: [
        literal("tab"),
        word("move", "which"),
        { name: "to", schema: enumOf(["next", "prev"]) },
      ],
    },
    {
      title:
        "Put all of tab N into the tab on screen, along that side of it (--of: on that side of the pane named)",
      positionals: [
        literal("tab"),
        word("join", "which"),
        { name: "tab", schema: { type: "number", integer: true, minimum: 1 } },
        { name: "side", schema: enumOf(DIRECTIONS) },
      ],
      flags: [flag("of", "the pane it goes beside, on that side", STRING)],
    },
    {
      title: "Give a pane the keyboard",
      positionals: [literal("focus"), selector()],
    },
    {
      title: "Give the keyboard to a pane the person picks, of any tab",
      positionals: [literal("focus")],
      flags: [CHOOSE],
    },
    {
      title: "Give the keyboard to the pane beside the focused one",
      positionals: [
        literal("go"),
        { name: "direction", schema: enumOf(DIRECTIONS) },
      ],
    },
    {
      title:
        "Move a pane to an edge of its tab (--of: to that side of the pane named; --tab: to that edge of tab N), or to a tab of its own",
      positionals: [
        literal("move"),
        selector(),
        { name: "to", schema: enumOf([...DIRECTIONS, "new-tab"]) },
      ],
      flags: [
        flag("of", "the pane it goes beside, on that side", STRING),
        flag("tab", "the tab whose edge it goes to (1 first)", STRING),
      ],
    },
    {
      title: "Move a pane into a tab the person picks",
      positionals: [literal("move"), selector()],
      flags: [CHOOSE],
    },
    {
      title: "Move a pane into tab N",
      positionals: [
        literal("move"),
        selector(),
        word("tab", "into"),
        { name: "tab", schema: { type: "number", integer: true, minimum: 1 } },
      ],
    },
    {
      title:
        "Swap a pane with another (--with), or with the next one in its split",
      positionals: [literal("swap"), selector()],
      flags: [flag("with", "the pane it swaps with", STRING)],
    },
    {
      title:
        "Rotate the split that holds a pane: each child one pane on (--reverse: back)",
      positionals: [literal("rotate"), selector("pane", true)],
      flags: [flag("reverse", "the first child to the end instead")],
    },
    {
      title: "Size a pane: --width and --height take 40, +5, -5 or 30%",
      positionals: [literal("resize"), selector()],
      flags: [
        flag("width", "its width", STRING),
        flag("height", "its height", STRING),
      ],
    },
    {
      title: "Make the panes of the tab on screen equal",
      positionals: [literal("equalize")],
    },
    {
      title:
        "Show another of the Workspace's things of its kind in a pane (a browser view: a web tab, by its id)",
      positionals: [
        literal("switch"),
        selector(),
        text("to", "the thing's id"),
      ],
    },
    {
      title:
        "Make what a pane shows over another thing a pane of its own, to the right",
      positionals: [literal("detach"), selector("pane", true)],
    },
    {
      title:
        "Broadcast: what the person types in one terminal of a tab goes to every terminal of it (on, off, toggle; --tab N, else the tab on screen)",
      positionals: [
        literal("broadcast"),
        { name: "to", schema: enumOf(BROADCAST_WORDS) },
      ],
      flags: [
        flag("tab", "the tab, 1 first (none: the tab on screen)", {
          type: "number",
          integer: true,
          minimum: 1,
        }),
      ],
    },
    {
      title: "Fill the tab with a pane, or put it back",
      positionals: [literal("zoom"), selector("pane", true)],
    },
    {
      title:
        "Close a pane (what it owns ends; refused while that would lose something, unless --force)",
      positionals: [literal("close"), selector()],
      flags: [
        flag(
          "force",
          "close it even while what it shows would lose something (a program running, an unsaved buffer, an Agent's turn)",
        ),
        flag(
          "scope",
          "which panes: pane (it alone, the default), tab (its tab), kind (every pane of its kind)",
          enumOf(CLOSE_SCOPES),
        ),
        flag(
          "top",
          "end only what it shows: what it was opened over comes back (an editor opened over a terminal by 'devhub <file>'); a pane with nothing under closes",
        ),
        flag(
          "alone",
          "close it alone though it is bound to another pane, which stays as an ordinary pane",
        ),
      ],
    },
    {
      title: "Show the Workspace's terminal, browser or Editor",
      positionals: [
        literal("show"),
        { name: "page", schema: enumOf(SHOWN_PAGES) },
      ],
      flags: [FOCUS],
    },
    {
      title: "Let an Agent run and stop things in one of your panes",
      positionals: [literal("share"), selector()],
      flags: [flag("with", "the Agent (its id)", STRING)],
    },
    {
      title: "The questions waiting for the person's answer",
      positionals: [literal("asks")],
    },
    {
      title:
        "Answer a waiting question with one of its words ('pane asks' lists them: once, pane, deny; a kind for the picker)",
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
  title: "The terminal in a pane: type, keys, capture, wait, run, signal",
  category: "ペーン",
  needs: "nothing",
  signatures: withCommon([
    {
      title: "Type text, literally (no Return); - reads it from stdin",
      positionals: [literal("type"), selector(), text("text", "the text")],
    },
    {
      title: "Press keys, in Vim notation: <CR> <C-c> <Up> <Esc> x",
      positionals: [literal("keys"), selector(), text("keys", "the keys")],
    },
    {
      title: "Paste text (bracketed when the program asked); - reads stdin",
      positionals: [literal("paste"), selector(), text("text", "the text")],
    },
    {
      title: "What the terminal shows: the last lines, the screen, or all",
      positionals: [literal("capture"), selector()],
      flags: [
        flag(
          "lines",
          `the last N lines (default ${String(DEFAULT_CAPTURE_LINES)})`,
          { type: "number", integer: true, minimum: 1 },
        ),
        flag("screen", "the screen only"),
        flag("all", "every line it has"),
        flag("ansi", "with colours and attributes, as escape sequences"),
      ],
    },
    {
      title: "Wait until text shows, the program ends, or output stops",
      positionals: [literal("wait"), selector()],
      flags: [
        flag("text", "a regular expression to wait for", STRING),
        flag("exit", "until its program ends"),
        flag("idle", "until nothing changes for this many seconds", SECONDS),
        flag(
          "timeout",
          `give up after this many seconds (default ${String(DEFAULT_WAIT_SECONDS)})`,
          SECONDS,
        ),
      ],
    },
    {
      title:
        "Run a command in a new pane of your own, and say its output and exit status",
      positionals: [literal("run"), command(false)],
      flags: [
        CWD,
        KEEP,
        flag("detach", "return at once with the pane's id (a server)"),
        flag(
          "timeout",
          `give up waiting after this many seconds (default ${String(DEFAULT_WAIT_SECONDS)})`,
          SECONDS,
        ),
      ],
    },
    {
      title: "Signal what runs in front in the pane",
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

/** Why `args` (a binding's, or a CLI's words) ask nothing sound of `name`; none when they do. */
export function paneArgsProblem(
  name: PaneCommandName,
  args: readonly string[],
): string | undefined {
  const read = readArgs(paneDeclaration(name), args);
  if (read.kind === "refused") return `${name}: ${read.message}`;
  if (read.kind === "help") return undefined;
  const request = paneRequest(read.invocation);
  return "error" in request ? `${name}: ${request.error}` : undefined;
}

type Read = PaneRequest | { readonly error: string };

const sel = (value: unknown): PaneSelector | { readonly error: string } =>
  readSelector(String(value));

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
function agentStart(
  invocation: Invocation,
): AgentStart | { readonly error: string } | undefined {
  const f = invocation.flags;
  if (f.gui === true && f.tui === true)
    return { error: "--gui and --tui: one of them" };
  const start: AgentStart = {
    ...(typeof f.profile === "string" ? { profile: f.profile } : {}),
    ...(f.gui === true ? { presentation: "gui" as const } : {}),
    ...(f.tui === true ? { presentation: "tui" as const } : {}),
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
        "--kind says what goes there, --choose asks and --same takes the pane's own: one of them",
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
      error: `${choose ? "--choose" : same ? "--same" : `--kind ${String(kind)}`} puts no terminal of the line's there: a command, --cwd and --keep are a terminal's`,
    };
  const start = agentStart(invocation);
  if (start !== undefined && "error" in start) return start;
  if (start !== undefined && kind !== "agent")
    return {
      error:
        "--profile, --gui, --tui, --name and --model start an Agent: they go with --kind agent",
    };
  if (f.buffer !== undefined && kind !== "editor")
    return {
      error: "--buffer is an Editor window's: it goes with --kind editor",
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

/** An invocation of `pane` or `term`, as a request; or why it asks nothing sound. */
export function paneRequest(invocation: Invocation): Read {
  const a = invocation.arguments;
  const f = invocation.flags;
  const action = a.action as string;
  const withPane = (
    make: (pane: PaneSelector) => PaneRequest,
    name = "pane",
  ): Read => {
    const pane = sel(a[name]);
    return "error" in pane ? pane : make(pane);
  };
  if (invocation.command.name === PANE_COMMAND) {
    switch (action) {
      case "list":
        return { kind: "list" };
      case "split": {
        const of =
          f.of === undefined ? { kind: "focused" as const } : sel(f.of);
        if ("error" in of) return of;
        const size =
          f.size === undefined ? undefined : readSize(String(f.size));
        if (size !== undefined && "error" in size) return size;
        if (size?.kind === "step")
          return { error: "--size is the new pane's size: 40 or 30%" };
        const page = newPage(invocation);
        if ("error" in page) return page;
        return {
          kind: "split",
          direction: a.direction as Direction,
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
        if (a.which === "next" || a.which === "prev")
          return { kind: "tab-select", tab: a.which };
        if (a.which === "move")
          return { kind: "tab-move", to: a.to as number | "next" | "prev" };
        if (a.which === "join") {
          const of = f.of === undefined ? undefined : sel(f.of);
          if (of !== undefined && "error" in of)
            return { error: `--of: ${of.error}` };
          return {
            kind: "tab-join",
            tab: a.tab as number,
            side: a.side as Direction,
            ...(of === undefined ? {} : { of }),
          };
        }
        return { kind: "tab-select", tab: a.tab as number };
      }
      case "focus":
        if (a.pane === undefined)
          return f.choose === true
            ? { kind: "focus-choose" }
            : { error: "focus needs a pane, or --choose to pick one" };
        return withPane((pane) => ({ kind: "focus", pane }));
      case "go":
        return { kind: "go", direction: a.direction as Direction };
      case "move":
        if (a.to === undefined && a.into === undefined)
          return f.choose === true
            ? withPane((pane) => ({ kind: "move-choose", pane }))
            : {
                error:
                  "move needs where: an edge, new-tab, 'tab N', or --choose to pick a tab",
              };
        if (f.of !== undefined) {
          if (a.into === "tab" || a.to === "new-tab")
            return { error: "--of goes with a side: left, right, up or down" };
          if (f.tab !== undefined)
            return { error: "--of names a pane and --tab a tab: give one" };
          const beside = readSelector(String(f.of));
          if ("error" in beside) return { error: `--of: ${beside.error}` };
          return withPane((pane) => ({
            kind: "move",
            pane,
            to: { beside, side: a.to as Direction },
          }));
        }
        if (f.tab !== undefined) {
          const tab = Number(f.tab);
          if (a.into === "tab" || a.to === "new-tab")
            return { error: "--tab goes with a side: left, right, up or down" };
          if (!Number.isInteger(tab) || tab < 1)
            return { error: "--tab: a tab's number, 1 first" };
          return withPane((pane) => ({
            kind: "move",
            pane,
            to: { tab, side: a.to as Direction },
          }));
        }
        return withPane((pane) => ({
          kind: "move",
          pane,
          to:
            a.into === "tab"
              ? { tab: a.tab as number }
              : (a.to as Direction | "new-tab"),
        }));
      case "swap": {
        let other: PaneSelector | undefined;
        if (f.with !== undefined) {
          const read = readSelector(String(f.with));
          if ("error" in read) return { error: `--with: ${read.error}` };
          other = read;
        }
        return withPane((pane) => ({
          kind: "swap",
          pane,
          ...(other === undefined ? {} : { with: other }),
        }));
      }
      case "rotate":
        return a.pane === undefined
          ? {
              kind: "rotate",
              pane: { kind: "focused" },
              reverse: f.reverse === true,
            }
          : withPane((pane) => ({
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
          return { error: "resize needs --width or --height (or both)" };
        return withPane((pane) => ({
          kind: "resize",
          pane,
          ...(width === undefined ? {} : { width }),
          ...(height === undefined ? {} : { height }),
        }));
      }
      case "equalize":
        return { kind: "equalize" };
      case "broadcast":
        return {
          kind: "broadcast",
          to: a.to as BroadcastWord,
          ...(typeof f.tab === "number" ? { tab: f.tab } : {}),
        };
      case "zoom":
        return a.pane === undefined
          ? { kind: "zoom", pane: { kind: "focused" } }
          : withPane((pane) => ({ kind: "zoom", pane }));
      case "switch":
        return withPane((pane) => ({
          kind: "switch",
          pane,
          to: joined(a.to),
        }));
      case "detach":
        return a.pane === undefined
          ? { kind: "detach", pane: { kind: "focused" } }
          : withPane((pane) => ({ kind: "detach", pane }));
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
          return { error: "share needs --with <agent>: the Agent it is for" };
        const agent = f.with;
        return withPane((pane) => ({ kind: "share", pane, with: agent }));
      }
      case "asks":
        return { kind: "asks" };
      case "answer":
        return { kind: "answer", ask: String(a.ask), answer: String(a.answer) };
    }
    return { error: `pane has no ${action}` };
  }
  switch (action) {
    case "type":
      return withPane((pane) => ({ kind: "type", pane, text: joined(a.text) }));
    case "keys":
      return withPane((pane) => ({ kind: "keys", pane, keys: words(a.keys) }));
    case "paste":
      return withPane((pane) => ({
        kind: "paste",
        pane,
        text: joined(a.text),
      }));
    case "capture": {
      const ranges = [
        f.lines !== undefined,
        f.screen === true,
        f.all === true,
      ].filter(Boolean).length;
      if (ranges > 1)
        return { error: "capture takes one of --lines, --screen and --all" };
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
            "wait takes one of --text <regex>, --exit and --idle <seconds>",
        };
      if (typeof f.text === "string") {
        try {
          new RegExp(f.text, "u");
        } catch (error) {
          return { error: `--text: ${(error as Error).message}` };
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
        timeoutSeconds:
          (f.timeout as number | undefined) ?? DEFAULT_WAIT_SECONDS,
      }));
    }
    case "run": {
      const page = terminal(invocation);
      if (f.detach === true && f.timeout !== undefined)
        return {
          error:
            "--detach waits for nothing: --timeout is for a run that is waited for",
        };
      return {
        kind: "run",
        command: page.command,
        ...(page.cwd === undefined ? {} : { cwd: page.cwd }),
        keep: page.keep || f.detach === true,
        detach: f.detach === true,
        timeoutSeconds:
          (f.timeout as number | undefined) ?? DEFAULT_WAIT_SECONDS,
      };
    }
    case "signal":
      return withPane((pane) => ({
        kind: "signal",
        pane,
        signal: a.signal as PaneSignal,
      }));
  }
  return { error: `term has no ${action}` };
}

// --- where a pane is ------------------------------------------------------

/** A pane's rectangle in its tab, in cells from the top left. */
export interface PaneRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** `top-left`, `bottom`, `right`, `whole`: where a pane is in its tab. */
export function paneWhere(pane: PaneRect, tab: readonly PaneRect[]): string {
  const right = Math.max(...tab.map((one) => one.left + one.width));
  const bottom = Math.max(...tab.map((one) => one.top + one.height));
  const minLeft = Math.min(...tab.map((one) => one.left));
  const minTop = Math.min(...tab.map((one) => one.top));
  const across = (start: number, size: number, min: number, end: number) => {
    const first = start <= min;
    const last = start + size >= end;
    if (first && last) return undefined;
    return first ? "first" : last ? "last" : "middle";
  };
  const column = across(pane.left, pane.width, minLeft, right);
  const row = across(pane.top, pane.height, minTop, bottom);
  const vertical =
    row === undefined
      ? undefined
      : row === "first"
        ? "top"
        : row === "last"
          ? "bottom"
          : "middle";
  const horizontal =
    column === undefined
      ? undefined
      : column === "first"
        ? "left"
        : column === "last"
          ? "right"
          : "middle";
  const words = [vertical, horizontal].filter(
    (word): word is string => word !== undefined,
  );
  if (words.length === 0) return "whole";
  if (words.length === 2 && words[0] === "middle" && words[1] === "middle")
    return "middle";
  return words.join("-");
}

/** A new page's id: `r` and eight of `a-z0-9`. */
export function mintPageId(random: () => number = Math.random): string {
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
  let id = "r";
  for (let i = 0; i < 8; i++)
    id += letters[Math.floor(random() * letters.length)];
  return id;
}

// --- the Editor's commands that are every pane's --------------------------

/**
 * The Editor's ex commands that are every pane's
 * (`docs/keybindings.md`, "Three ways to open"), by name: typed in an
 * Editor they are the Editor's (its count, its file argument); where no
 * Editor has the keys, DevHub runs these `pane` words on the focused pane
 * (`CommandDeclaration.pane`, `whoRuns`). `force`: `!` adds `--force`.
 */
export const PANE_EX: Readonly<
  Record<string, { readonly words: readonly string[]; readonly force?: true }>
> = {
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
 * prefix"): bindings like any other (`[[keybindings]]` replaces or removes
 * them), their args read against the same declarations as the `:` line and
 * `devhub --tell pane`. Each is one key after the prefix, the same
 * whatever kind of pane has the keyboard: `h j k l` go, `H J K L` move the
 * pane to an edge, `v s c` open "the same" right, below, in a new tab,
 * `V S C` ask what opens there, and the rest arrange.
 *
 * Close (`<D-q>x`), rename (`<D-q>r`) and the next and previous tab
 * (`<D-q>n`, `<D-q>p`) are DevHub's commands that act on what has the
 * focus (`model/commands.ts`), not lines of their own.
 */
export const PANE_DEFAULT_KEYS: readonly {
  readonly keys: string;
  readonly command: PaneCommandName;
  readonly args: readonly string[];
}[] = (() => {
  const vim: readonly [string, Direction][] = [
    ["h", "left"],
    ["j", "down"],
    ["k", "up"],
    ["l", "right"],
  ];
  const pane = (keys: string, ...args: string[]) => ({
    keys: `<D-q>${keys}`,
    command: PANE_COMMAND as PaneCommandName,
    args,
  });
  return [
    ...vim.map(([key, direction]) => pane(key, "go", direction)),
    ...vim.map(([key, direction]) =>
      pane(key.toUpperCase(), "move", "focused", direction),
    ),
    pane("v", "split", "right", "--same", "--focus"),
    pane("s", "split", "down", "--same", "--focus"),
    pane("V", "split", "right", "--choose", "--focus"),
    pane("S", "split", "down", "--choose", "--focus"),
    pane("c", "tab", "new", "--same", "--focus"),
    pane("C", "tab", "new", "--choose", "--focus"),
    pane("N", "tab", "move", "next"),
    pane("P", "tab", "move", "prev"),
    pane("X", "close", "focused", "--scope", "tab"),
    pane("z", "zoom"),
    pane("T", "move", "focused", "new-tab"),
    pane("o", "focus", "next"),
    pane("w", "focus", "--choose"),
    pane("m", "move", "focused", "--choose"),
    pane("=", "equalize"),
    pane("<Left>", "resize", "focused", "--width", "-5"),
    pane("<Right>", "resize", "focused", "--width", "+5"),
    pane("<Up>", "resize", "focused", "--height", "+5"),
    pane("<Down>", "resize", "focused", "--height", "-5"),
    pane("<D-x>", "swap", "focused"),
    pane("<D-o>", "rotate"),
    pane("<M-o>", "rotate", "--reverse"),
  ];
})();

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
