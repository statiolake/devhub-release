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

/** A resident's id: `r` and eight of `a-z0-9`. */
export const RESIDENT_ID = /^r[a-z0-9]{8}$/u;

/** The words a pane's place is said in (`pane list`'s `where`). */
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

/** A selector, read: what names a pane before any pane is looked at. */
export type PaneSelector =
  | { readonly kind: "id"; readonly id: string }
  | { readonly kind: "focused" }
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
  if (RESIDENT_ID.test(text)) return { kind: "id", id: text };
  if (text === "focused") return { kind: "focused" };
  if (text === "self") return { kind: "self" };
  const tabbed = /^t([1-9][0-9]*)\/(.+)$/u.exec(text);
  const where = tabbed === null ? text : tabbed[2];
  if ((POSITIONS as readonly string[]).includes(where))
    return {
      kind: "position",
      where,
      ...(tabbed === null ? {} : { tab: Number(tabbed[1]) }),
    };
  return {
    error: `${text} names no pane: give its id (r…, from 'pane list'), focused, self, or where it is (${POSITIONS.join(", ")}; t2/right for another tab)`,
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

/** What runs in a new pane: a terminal (a command, or the shell), or a page that is not a pane yet. */
export type NewResident =
  | {
      readonly kind: "terminal";
      /** The command and its arguments; empty: the login shell. */
      readonly command: readonly string[];
      readonly cwd?: string;
      /** It stays, with its last screen and exit status, after it ends. */
      readonly keep: boolean;
    }
  | {
      readonly kind: "editor" | "browser" | "agent" | "page";
      readonly what: string;
    };

/** One `pane` or `term` line, read. */
export type PaneRequest =
  | { readonly kind: "list" }
  | {
      readonly kind: "split";
      readonly direction: Direction;
      readonly of: PaneSelector;
      readonly size?: SizeSpec;
      readonly focus: boolean;
      readonly resident: NewResident;
    }
  | {
      readonly kind: "tab-new";
      readonly focus: boolean;
      readonly resident: NewResident & { readonly kind: "terminal" };
    }
  | { readonly kind: "tab-select"; readonly tab: number | "next" | "prev" }
  | { readonly kind: "tab-move"; readonly to: number }
  | { readonly kind: "focus"; readonly pane: PaneSelector }
  | { readonly kind: "go"; readonly direction: Direction }
  | {
      readonly kind: "move";
      readonly pane: PaneSelector;
      readonly to: Direction | "new-tab" | { readonly tab: number };
    }
  | {
      readonly kind: "resize";
      readonly pane: PaneSelector;
      readonly width?: SizeSpec;
      readonly height?: SizeSpec;
    }
  | { readonly kind: "equalize" }
  | { readonly kind: "zoom"; readonly pane: PaneSelector }
  | { readonly kind: "close"; readonly pane: PaneSelector }
  | { readonly kind: "show"; readonly page: ShownPage; readonly focus: boolean }
  | { readonly kind: "hide" }
  | {
      readonly kind: "share";
      readonly pane: PaneSelector;
      readonly with: string;
    }
  | { readonly kind: "asks" }
  | {
      readonly kind: "answer";
      readonly ask: string;
      readonly answer: AskAnswer;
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
    "a pane: its id (r…), focused, self, or where it is (left, bottom-right, whole, …; t2/right)",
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

/** Every signature with the flags every one takes. */
const withCommon = (signatures: readonly Signature[]): readonly Signature[] =>
  signatures.map((signature) => ({
    ...signature,
    flags: [...(signature.flags ?? []), WORKSPACE],
  }));

const NOT_YET =
  "(not a pane yet: refused with the reason, docs/decisions/layout.md)";

export const PANE_DECLARATION: CommandDeclaration = {
  name: PANE_COMMAND,
  title: "A Workspace's panes: list, split, tabs, focus, move, resize, close",
  category: "ペイン",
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
        CWD,
        KEEP,
        flag("editor", `a file in the Editor ${NOT_YET}`, STRING),
        flag("browser", `a page in the browser ${NOT_YET}`, STRING),
        flag("agent", `an Agent's conversation ${NOT_YET}`, STRING),
        flag("page", `an extension's page ${NOT_YET}`, STRING),
      ],
    },
    {
      title: "A new tab with a terminal",
      positionals: [literal("tab"), word("new", "which"), command(true)],
      flags: [FOCUS, CWD, KEEP],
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
      title: "Move the tab on screen to place N",
      positionals: [
        literal("tab"),
        word("move", "which"),
        { name: "to", schema: { type: "number", integer: true, minimum: 1 } },
      ],
    },
    {
      title: "Give a pane the keyboard",
      positionals: [literal("focus"), selector()],
    },
    {
      title: "Give the keyboard to the pane beside the focused one",
      positionals: [
        literal("go"),
        { name: "direction", schema: enumOf(DIRECTIONS) },
      ],
    },
    {
      title: "Move a pane to an edge of its tab, or to a tab of its own",
      positionals: [
        literal("move"),
        selector(),
        { name: "to", schema: enumOf([...DIRECTIONS, "new-tab"]) },
      ],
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
      title: "Fill the tab with a pane, or put it back",
      positionals: [literal("zoom"), selector("pane", true)],
    },
    {
      title: "Close a pane (its program ends)",
      positionals: [literal("close"), selector()],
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
      title: "Hide the right area (what is in it runs on)",
      positionals: [literal("hide")],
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
        "Answer a waiting question: once, pane (this Agent, this pane) or deny",
      positionals: [
        literal("answer"),
        { name: "ask", schema: STRING },
        { name: "answer", schema: enumOf(ANSWERS) },
      ],
    },
  ]),
};

export const TERM_DECLARATION: CommandDeclaration = {
  name: TERM_COMMAND,
  title: "The terminal in a pane: type, keys, capture, wait, run, signal",
  category: "ペイン",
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
function terminal(invocation: Invocation): NewResident & { kind: "terminal" } {
  const cwd = invocation.flags.cwd;
  return {
    kind: "terminal",
    command: words(invocation.arguments.command),
    ...(typeof cwd === "string" ? { cwd } : {}),
    keep: invocation.flags.keep === true,
  };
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
        const others = (["editor", "browser", "agent", "page"] as const).filter(
          (kind) => f[kind] !== undefined,
        );
        if (others.length > 1)
          return {
            error: `one thing goes in a pane: ${others.map((kind) => `--${kind}`).join(" and ")}`,
          };
        const other = others[0];
        if (
          other !== undefined &&
          (words(a.command).length > 0 ||
            f.cwd !== undefined ||
            f.keep === true)
        )
          return {
            error: `--${other} puts no terminal in the pane: a command, --cwd and --keep are a terminal's`,
          };
        return {
          kind: "split",
          direction: a.direction as Direction,
          of,
          ...(size === undefined ? {} : { size }),
          focus: f.focus === true,
          resident:
            other === undefined
              ? terminal(invocation)
              : { kind: other, what: String(f[other]) },
        };
      }
      case "tab": {
        if (a.which === "new")
          return {
            kind: "tab-new",
            focus: f.focus === true,
            resident: terminal(invocation),
          };
        if (a.which === "next" || a.which === "prev")
          return { kind: "tab-select", tab: a.which };
        if (a.which === "move") return { kind: "tab-move", to: a.to as number };
        return { kind: "tab-select", tab: a.tab as number };
      }
      case "focus":
        return withPane((pane) => ({ kind: "focus", pane }));
      case "go":
        return { kind: "go", direction: a.direction as Direction };
      case "move":
        return withPane((pane) => ({
          kind: "move",
          pane,
          to:
            a.into === "tab"
              ? { tab: a.tab as number }
              : (a.to as Direction | "new-tab"),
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
      case "zoom":
        return a.pane === undefined
          ? { kind: "zoom", pane: { kind: "focused" } }
          : withPane((pane) => ({ kind: "zoom", pane }));
      case "close":
        return withPane((pane) => ({ kind: "close", pane }));
      case "show":
        return {
          kind: "show",
          page: a.page as ShownPage,
          focus: f.focus === true,
        };
      case "hide":
        return { kind: "hide" };
      case "share": {
        if (typeof f.with !== "string")
          return { error: "share needs --with <agent>: the Agent it is for" };
        const agent = f.with;
        return withPane((pane) => ({ kind: "share", pane, with: agent }));
      }
      case "asks":
        return { kind: "asks" };
      case "answer":
        return {
          kind: "answer",
          ask: String(a.ask),
          answer: a.answer as AskAnswer,
        };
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
      const resident = terminal(invocation);
      if (f.detach === true && f.timeout !== undefined)
        return {
          error:
            "--detach waits for nothing: --timeout is for a run that is waited for",
        };
      return {
        kind: "run",
        command: resident.command,
        ...(resident.cwd === undefined ? {} : { cwd: resident.cwd }),
        keep: resident.keep || f.detach === true,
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

/** A pane's place in its tab, in cells from the top left. */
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

/** A new resident's id: `r` and eight of `a-z0-9`. */
export function mintResidentId(random: () => number = Math.random): string {
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
  let id = "r";
  for (let i = 0; i < 8; i++)
    id += letters[Math.floor(random() * letters.length)];
  return id;
}
