/**
 * The command line and the pager as pure reducers (`docs/editor.md` "The
 * command line, messages and status lines"). The page draws them (a real
 * `<input>` for the line: `page/CommandLine.tsx`, `page/Pager.tsx`) and
 * gives them the keys that are theirs (`isCmdlineKey`); plain text and IME
 * compositions go to the input itself, which reports its text back
 * (`cmdlineTyped`). The test harness and fed keys (`:normal`, a macro)
 * give every key here.
 *
 * The line's keys (`:help cmdline-editing`): `<CR>` (`CTRL-M`, `CTRL-J`)
 * runs it; `<Esc>` (`CTRL-C`, `CTRL-[`) and `<BS>` (`CTRL-H`) on an empty
 * line leave it; `<Up>` / `<Down>` walk the history by the text before the
 * caret when the walk began, `CTRL-P` / `CTRL-N` (`<S-Up>` `<S-Down>`
 * `<PageUp>` `<PageDown>`) all of it; `CTRL-R {reg}` inserts a register as
 * one line; `CTRL-W` deletes the word before the caret, `CTRL-U` all
 * before it; `CTRL-B` / `CTRL-E` (`<Home>` `<End>`) go to the ends; `<Tab>`
 * / `<S-Tab>` ask `CmdlineEnv.complete` (E7's); `<D-v>` pastes the
 * clipboard as one line.
 */

import { isPlainChar } from "./keys";
import { defineState } from "./registry";
import { graphemes } from "./text";
import type { Key } from "./types";

export type CmdlineKind = ":" | "/" | "?";

/** The `:` lines typed, oldest first, as `searchHistory` keeps `/` and `?`'s. */
export const exHistory = defineState<readonly string[]>({
  id: "cmdline.exHistory",
  scope: "engine",
  init: () => [],
});

interface Walk {
  /** What the entries must start with (`<Up>`), or `undefined` for all (`CTRL-P`). */
  readonly prefix: string;
  /** The line before the walk, shown again past the newest entry. */
  readonly original: string;
  readonly index: number;
  /** The line the walk put there: an edit after it starts a new walk. */
  readonly shown: string;
}

export interface CmdlineState {
  readonly kind: CmdlineKind;
  readonly text: string;
  /** The caret, as an index into `text` (UTF-16, as an `<input>`'s). */
  readonly caret: number;
  /** `CTRL-R` was typed: the next key names the register. */
  readonly awaitingRegister: boolean;
  readonly walk?: Walk;
}

/** What the reducer reads: the history, the registers, completion. */
export interface CmdlineEnv {
  /** The history of `kind`'s lines, oldest first. */
  history(kind: CmdlineKind): readonly string[];
  /** A register's text, or `undefined` when it is empty or no register. */
  register(name: string): string | undefined;
  /** `<Tab>` (`"next"`) and `<S-Tab>`: the line completed, or `undefined` (E7). */
  complete?(
    state: CmdlineState,
    direction: "next" | "previous",
  ): CmdlineState | undefined;
}

export interface CmdlineResult {
  readonly state: CmdlineState;
  /** The line is over: run it, or leave it. */
  readonly done?: "submit" | "cancel";
}

export function openCmdline(kind: CmdlineKind, text = ""): CmdlineState {
  return { kind, text, caret: text.length, awaitingRegister: false };
}

const SUBMIT = new Set<Key>(["<CR>", "<C-m>", "<C-j>", "<NL>"]);
const CANCEL = new Set<Key>(["<Esc>", "<C-c>", "<C-[>"]);
const BACKSPACE = new Set<Key>(["<BS>", "<C-h>"]);
const FILTERED = new Map<Key, -1 | 1>([
  ["<Up>", -1],
  ["<Down>", 1],
]);
const ALL = new Map<Key, -1 | 1>([
  ["<C-p>", -1],
  ["<C-n>", 1],
  ["<S-Up>", -1],
  ["<S-Down>", 1],
  ["<PageUp>", -1],
  ["<PageDown>", 1],
]);
/** Keys the input does as an editor does (the page lets them through). */
const NATIVE = new Set<Key>([
  "<Left>",
  "<Right>",
  "<Home>",
  "<End>",
  "<Del>",
  "<S-Left>",
  "<S-Right>",
  "<S-Home>",
  "<S-End>",
  "<M-Left>",
  "<M-Right>",
  "<M-BS>",
  "<D-Left>",
  "<D-Right>",
  "<D-a>",
  "<D-c>",
  "<D-x>",
  "<D-v>",
  "<D-z>",
  "<D-S-z>",
  // a blank typed with Shift held; Linux's GUI paste
  "<S-Space>",
  "<S-Insert>",
]);

/**
 * Whether the page gives `key` to the reducer rather than to the input:
 * `"reducer"` for the line's own keys, `"input"` for text and the keys an
 * input edits with, `"none"` for every other key (swallowed, as Vim does
 * nothing with it).
 */
export function cmdlineKeyRoute(
  state: CmdlineState,
  key: Key,
): "reducer" | "input" | "none" {
  if (state.awaitingRegister) return "reducer";
  if (BACKSPACE.has(key)) return state.text === "" ? "reducer" : "input";
  if (isPlainChar(key) || NATIVE.has(key)) return "input";
  if (
    SUBMIT.has(key) ||
    CANCEL.has(key) ||
    FILTERED.has(key) ||
    ALL.has(key) ||
    ["<C-r>", "<C-w>", "<C-u>", "<C-b>", "<C-e>", "<Tab>", "<S-Tab>"].includes(
      key,
    )
  ) {
    return "reducer";
  }
  return "none";
}

/** The input's text changed by itself (typed, pasted, a composition): a history walk starts over. */
export function cmdlineTyped(
  state: CmdlineState,
  text: string,
  caret: number,
): CmdlineState {
  const walk = state.walk && state.walk.shown === text ? state.walk : undefined;
  return { ...state, text, caret, ...(walk ? { walk } : { walk: undefined }) };
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const BLANK = /\s/u;

/** Where `c_CTRL-W` starts deleting: blanks before the caret, then a run of word characters or of other non-blanks. */
export function wordBeforeCaret(text: string, caret: number): number {
  const chars = Array.from(text.slice(0, caret));
  let i = chars.length;
  while (i > 0 && BLANK.test(chars[i - 1])) i--;
  if (i > 0) {
    const word = WORD_CHAR.test(chars[i - 1]);
    while (
      i > 0 &&
      !BLANK.test(chars[i - 1]) &&
      WORD_CHAR.test(chars[i - 1]) === word
    ) {
      i--;
    }
  }
  return chars.slice(0, i).join("").length;
}

/** A register's text as one line: without its last line break, the others as blanks. */
export function registerAsLine(text: string): string {
  return text.replace(/\r?\n$/u, "").replace(/\r?\n/gu, " ");
}

function edit(
  state: CmdlineState,
  from: number,
  to: number,
  text: string,
): CmdlineState {
  const next = state.text.slice(0, from) + text + state.text.slice(to);
  return cmdlineTyped(state, next, from + text.length);
}

/** Insert `text` at the caret. */
export function cmdlineInsert(state: CmdlineState, text: string): CmdlineState {
  return text === "" ? state : edit(state, state.caret, state.caret, text);
}

/** The grapheme boundary before (or after) `caret`. */
function graphemeStep(text: string, caret: number, dir: -1 | 1): number {
  let before = 0;
  for (const g of graphemes(text)) {
    const end = g.index + g.text.length;
    if (dir < 0 && end >= caret) return g.index < caret ? g.index : before;
    if (dir > 0 && g.index >= caret) return end;
    before = g.index;
  }
  return dir < 0 ? before : text.length;
}

function browse(
  state: CmdlineState,
  env: CmdlineEnv,
  dir: -1 | 1,
  filtered: boolean,
): CmdlineState {
  const entries = env.history(state.kind);
  const walk: Walk =
    state.walk && state.walk.shown === state.text
      ? state.walk
      : {
          prefix: state.text.slice(0, state.caret),
          original: state.text,
          index: entries.length,
          shown: state.text,
        };
  let i = walk.index;
  for (;;) {
    i += dir;
    // Vim beeps: nothing older, or nothing newer than the line itself
    if (i < 0) return state;
    if (i >= entries.length) {
      if (walk.index >= entries.length) return state;
      i = entries.length;
      break;
    }
    if (!filtered || entries[i].startsWith(walk.prefix)) break;
  }
  const text = i === entries.length ? walk.original : entries[i];
  return {
    ...state,
    text,
    caret: text.length,
    walk: { ...walk, index: i, shown: text },
  };
}

/** One key of the line's. */
export function cmdlineKey(
  state: CmdlineState,
  key: Key,
  env: CmdlineEnv,
): CmdlineResult {
  if (state.awaitingRegister) {
    const waited = { ...state, awaitingRegister: false };
    // A character names the register; anything else (`<Esc>`) only ends the wait.
    if (!isPlainChar(key) || [...key].length !== 1) return { state: waited };
    return {
      state: cmdlineInsert(waited, registerAsLine(env.register(key) ?? "")),
    };
  }
  if (SUBMIT.has(key)) return { state, done: "submit" };
  if (CANCEL.has(key)) return { state, done: "cancel" };
  if (BACKSPACE.has(key)) {
    if (state.text === "") return { state, done: "cancel" };
    const from = graphemeStep(state.text, state.caret, -1);
    return { state: edit(state, from, state.caret, "") };
  }
  const filtered = FILTERED.get(key);
  if (filtered !== undefined)
    return { state: browse(state, env, filtered, true) };
  const all = ALL.get(key);
  if (all !== undefined) return { state: browse(state, env, all, false) };
  const caretAt = (caret: number) => ({ state: { ...state, caret } });
  switch (key) {
    case "<C-r>":
      return { state: { ...state, awaitingRegister: true } };
    case "<C-w>":
      return {
        state: edit(
          state,
          wordBeforeCaret(state.text, state.caret),
          state.caret,
          "",
        ),
      };
    case "<C-u>":
      return { state: edit(state, 0, state.caret, "") };
    case "<C-b>":
    case "<Home>":
      return caretAt(0);
    case "<C-e>":
    case "<End>":
      return caretAt(state.text.length);
    case "<Left>":
      return caretAt(graphemeStep(state.text, state.caret, -1));
    case "<Right>":
      return caretAt(graphemeStep(state.text, state.caret, 1));
    case "<Del>":
      return {
        state: edit(
          state,
          state.caret,
          graphemeStep(state.text, state.caret, 1),
          "",
        ),
      };
    case "<D-v>":
      return {
        state: cmdlineInsert(state, registerAsLine(env.register("+") ?? "")),
      };
    case "<Tab>":
    case "<S-Tab>":
      return {
        state:
          env.complete?.(state, key === "<Tab>" ? "next" : "previous") ?? state,
      };
  }
  if (isPlainChar(key)) return { state: cmdlineInsert(state, key) };
  return { state };
}

// ---- the pager -----------------------------------------------------------------

/** Output longer than one line, shown over the bottom of the page (Vim's more and hit-enter prompts). */
export interface PagerState {
  readonly lines: readonly string[];
  /** The first line shown. */
  readonly top: number;
  /** The lines that fit. */
  readonly height: number;
}

export function openPager(text: string, height: number): PagerState {
  return { lines: text.split("\n"), top: 0, height: Math.max(1, height) };
}

export interface PagerResult {
  readonly state: PagerState;
  /** The pager closes; `then` is a key for the editor after it (`:`). */
  readonly close?: boolean;
  readonly then?: Key;
}

/** `<CR>` `<Esc>` `q` close; `j k <Space> b d u G g` and the arrows move; `:` closes and starts a command line. */
export function pagerKey(state: PagerState, key: Key): PagerResult {
  const last = Math.max(0, state.lines.length - state.height);
  const to = (top: number) => ({
    state: { ...state, top: Math.max(0, Math.min(last, top)) },
  });
  const half = Math.max(1, Math.floor(state.height / 2));
  switch (key) {
    case "<CR>":
    case "<Esc>":
    case "<C-c>":
    case "q":
      return { state, close: true };
    case ":":
      return { state, close: true, then: ":" };
    case "j":
    case "<Down>":
      return to(state.top + 1);
    case "k":
    case "<Up>":
      return to(state.top - 1);
    case " ":
    case "f":
    case "<PageDown>":
    case "<C-f>":
      return to(state.top + state.height);
    case "b":
    case "<PageUp>":
    case "<C-b>":
      return to(state.top - state.height);
    case "d":
      return to(state.top + half);
    case "u":
      return to(state.top - half);
    case "G":
      return to(last);
    case "g":
      return to(0);
  }
  return { state };
}
