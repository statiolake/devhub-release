/**
 * Search highlights (`docs/editor.md` "Search"): 'hlsearch' draws every
 * match of the last search, 'incsearch' previews the match of the pattern
 * being typed, `CTRL-L` and `:nohlsearch` (`:noh`) switch the drawing off
 * until the next search. Monaco only draws: the ranges go to
 * `WindowView.setHighlights` as the `"search"` and `"incsearch"` kinds.
 *
 * What is here: the ranges (`searchHighlights`, `incsearchPreview`), the
 * drawing (`refreshHighlights`, `showIncsearch`, `endIncsearch`), `CTRL-L`
 * and `:noh`, and the hook that draws 'hlsearch' after every input the
 * engine handled (`inputDone`: after `/foo<CR>`, `n`, an edit, a mode
 * change, `:set hls`), only when what it would draw changed (the buffer's
 * version, the pattern, the case, on or off).
 *
 * `:noh` and `CTRL-L` remember the last search they switched off
 * (`switchedOff`); a search that makes a new last search (`/foo<CR>`), and
 * `n` `N`, draw again.
 */

import type { Lines } from "../buffer";
import type {
  HighlightKind,
  HookContext,
  OptionRef,
  OptionValue,
  Pos,
  Range,
  StateRef,
} from "../context";
import { ignorecase, smartcase, wrapscan } from "../options/s1";
import { hlsearch, incsearch } from "../options/s3";
import { defineAction, defineEx, defineHook, defineState } from "../registry";
import {
  findMatch,
  lastSearch,
  patternMatchCase,
  regexError,
  searchMatchCase,
  splitSearchOffset,
  type LastSearch,
  type Match,
} from "../search";

/** What the highlights read and draw on: every command context has it. */
export interface HighlightHost {
  readonly buffer: Lines;
  readonly view: {
    setHighlights(kind: HighlightKind, ranges: readonly Range[]): void;
  };
  option<T extends OptionValue>(ref: OptionRef<T>): T;
  get<T>(ref: StateRef<T>): T;
  /** With it, a direct draw tells the hook to draw again next time. */
  set?<T>(ref: StateRef<T>, value: T): void;
}

/** The last search that `:noh` or `CTRL-L` switched off, by identity. */
export const switchedOff = defineState<LastSearch | undefined>({
  id: "highlight.switchedOff",
  scope: "engine",
  init: () => undefined,
});

/** Every match of `pattern` in the buffer, in order, none overlapping and none empty. `pattern` must compile. */
export function allMatches(
  lines: Lines,
  pattern: string,
  matchCase: boolean,
): Match[] {
  const starts: number[] = [];
  const parts: string[] = [];
  let at = 0;
  for (let l = 1; l <= lines.getLineCount(); l++) {
    const text = lines.getLineContent(l);
    starts.push(at);
    parts.push(text);
    at += text.length + 1;
  }
  const value = parts.join("\n");
  const pos = (offset: number): Pos => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { lineNumber: lo + 1, column: offset - starts[lo] + 1 };
  };
  const regex = new RegExp(pattern, matchCase ? "gmu" : "gimu");
  const out: Match[] = [];
  for (let m = regex.exec(value); m; m = regex.exec(value)) {
    if (m[0] === "") {
      regex.lastIndex++;
      continue;
    }
    out.push({ start: pos(m.index), end: pos(m.index + m[0].length) });
  }
  return out;
}

function matchCaseOf(host: HighlightHost, pattern: string): boolean {
  return patternMatchCase(
    pattern,
    host.option(ignorecase),
    host.option(smartcase),
  );
}

function rangeOf(match: Match): Range {
  return {
    startLineNumber: match.start.lineNumber,
    startColumn: match.start.column,
    endLineNumber: match.end.lineNumber,
    endColumn: match.end.column,
  };
}

/**
 * The ranges 'hlsearch' draws: every match of the last search, or none
 * when the option is off, there is no last search, it does not compile, or
 * `:noh` switched it off.
 */
export function searchHighlights(host: HighlightHost): Range[] {
  const last = host.get(lastSearch);
  if (!host.option(hlsearch) || last === undefined) return [];
  if (host.get(switchedOff) === last) return [];
  if (last.pattern === "" || regexError(last.pattern) !== undefined) return [];
  return allMatches(
    host.buffer,
    last.pattern,
    searchMatchCase(last, host.option(ignorecase), host.option(smartcase)),
  ).map(rangeOf);
}

/** What the `"search"` highlights were drawn for last (`drawnFor`), or `undefined` when unknown. */
const drawn = defineState<string | undefined>({
  id: "highlight.drawn",
  scope: "engine",
  init: () => undefined,
});

/** What 'hlsearch' would draw depends on, as one key. */
function drawnFor(host: HookContext): string {
  const last = host.get(lastSearch);
  const on =
    host.option(hlsearch) &&
    last !== undefined &&
    host.get(switchedOff) !== last;
  if (!on) return "off";
  return JSON.stringify([
    host.buffer.id,
    host.buffer.getVersionId(),
    last.pattern,
    searchMatchCase(last, host.option(ignorecase), host.option(smartcase)),
  ]);
}

/** Draw 'hlsearch' (the hook does after every input; the command line's end calls it too). */
export function refreshHighlights(host: HighlightHost): void {
  host.view.setHighlights("search", searchHighlights(host));
  host.set?.(drawn, undefined);
}

/** After every input the engine handled: draw 'hlsearch' when what it shows changed. */
export const drawHighlights = defineHook({
  id: "drawHighlights",
  on: "inputDone",
  run(ctx) {
    const key = drawnFor(ctx);
    if (ctx.get(drawn) === key) return;
    ctx.view.setHighlights("search", searchHighlights(ctx));
    ctx.set(drawn, key);
  },
});

/**
 * What 'incsearch' shows for the command line `text` typed after `/`
 * (`delimiter` "/") or `?`, with the cursor at `from`: the match the search
 * would go to, and all matches (for 'hlsearch'). Nothing for an empty or
 * invalid pattern, or when no match is there (a half-typed pattern is not
 * an error; `<CR>` reports it).
 */
export function incsearchPreview(
  host: HighlightHost,
  text: string,
  delimiter: "/" | "?",
  from: Pos,
): { current: Range; all: Range[] } | undefined {
  const { pattern } = splitSearchOffset(text, delimiter);
  if (pattern === "" || regexError(pattern) !== undefined) return undefined;
  const matchCase = matchCaseOf(host, pattern);
  const found = findMatch(
    host.buffer,
    pattern,
    matchCase,
    from,
    delimiter === "?",
    host.option(wrapscan),
  );
  if (found === undefined) return undefined;
  return {
    current: rangeOf(found.match),
    all: allMatches(host.buffer, pattern, matchCase).map(rangeOf),
  };
}

/**
 * The command line's text changed: preview it. The match to go to is the
 * `"incsearch"` highlight; with 'hlsearch' on, the other matches of the
 * typed pattern are the `"search"` ones. Does nothing without 'incsearch'.
 * Returns the start of the match, to scroll to (`WindowView.reveal`), or
 * `undefined`.
 */
export function showIncsearch(
  host: HighlightHost,
  text: string,
  delimiter: "/" | "?",
  from: Pos,
): Pos | undefined {
  if (!host.option(incsearch)) return undefined;
  const preview = incsearchPreview(host, text, delimiter, from);
  host.view.setHighlights("incsearch", preview ? [preview.current] : []);
  if (host.option(hlsearch)) {
    host.view.setHighlights("search", preview ? preview.all : []);
    host.set?.(drawn, undefined);
  }
  return preview
    ? {
        lineNumber: preview.current.startLineNumber,
        column: preview.current.startColumn,
      }
    : undefined;
}

/** The command line ended (`<CR>` or `<Esc>`): drop the preview and draw 'hlsearch' for the last search. */
export function endIncsearch(host: HighlightHost): void {
  host.view.setHighlights("incsearch", []);
  refreshHighlights(host);
}

/** `CTRL-L`: clear the search highlights until the next search (as Neovim's default mapping). */
export const clearHighlights = defineAction({
  id: "clearHighlights",
  keys: ["<C-l>"],
  run(ctx) {
    ctx.set(switchedOff, ctx.get(lastSearch));
    refreshHighlights(ctx);
  },
});

/** `:nohlsearch`. */
export const noHighlight = defineEx({
  name: "nohlsearch",
  abbrev: "noh",
  args: "none",
  run(ctx) {
    ctx.set(switchedOff, ctx.get(lastSearch));
    refreshHighlights(ctx);
  },
});
