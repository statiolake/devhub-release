/**
 * Search highlights (`docs/editor.md` "Search"): `editor.highlight_search` draws every
 * match of the last search, `editor.incremental_search` previews the match of the pattern
 * being typed, `CTRL-L` and `:nohlsearch` (`:noh`) switch the drawing off
 * until the next search. Monaco only draws: the ranges go to
 * `WindowView.setHighlights` as the `"search"` and `"incsearch"` kinds.
 *
 * What is here: the ranges (`searchHighlights`, `incsearchPreview`), the
 * drawing (`refreshHighlights`, `showIncsearch`, `endIncsearch`), `CTRL-L`
 * and `:noh`, and the hook that draws `editor.highlight_search` after every input the
 * engine handled (`inputDone`: after `/foo<CR>`, `n`, an edit, a mode
 * change, `:set editor.highlight_search true`), only when what it would draw changed (the buffer's
 * version, the pattern, the case, on or off, the rows on screen).
 *
 * The matches drawn are those on screen and one window's height above and
 * below it (`shownLines`), as VS Code's find draws what the view shows: an
 * edit or a scroll costs the lines on screen, not the buffer. A scroll that
 * leaves those lines draws again (`followScroll`, the page calls it).
 *
 * `:noh` and `CTRL-L` remember the last search they switched off
 * (`switchedOff`); a search that makes a new last search (`/foo<CR>`), and
 * `n` `N`, draw again.
 */

import type { LineSpan } from "../lineSpans";
import type { Lines, TextBuffer } from "../buffer";
import type { ExecutorServices } from "../services";
import type { View } from "../view";
import type {
  HighlightKind,
  OptionRef,
  OptionValue,
  Pos,
  Range,
  StateRef,
} from "../context";
import { ignorecase, smartcase, wrapscan } from "../options/search";
import { hlsearch, incsearch } from "../options/hlsearch";
import { defineAction, defineEx, defineHook, defineState } from "../registry";
import { comparePos, range } from "../types";
import {
  findMatch,
  lastSearch,
  matchesIn,
  patternMatchCase,
  regexError,
  searchMatchCase,
  splitSearchOffset,
  type LastSearch,
  type Match,
} from "../search";

/** What the highlights read and draw on: every command context has it. */
export interface HighlightHost {
  readonly buffer: Lines & Pick<TextBuffer, "id" | "getVersionId">;
  readonly view: Pick<
    View,
    "visibleViewLines" | "viewLineCount" | "viewLineRange"
  > & {
    setHighlights(kind: HighlightKind, ranges: readonly Range[]): void;
  };
  option<T extends OptionValue>(ref: OptionRef<T>): T;
  get<T>(ref: StateRef<T>): T;
  /** With it, a direct draw tells the hook to draw again next time. */
  set?<T>(ref: StateRef<T>, value: T): void;
}

/** What the highlights of `buffer` in `view` read and draw on, outside a command: its engine's own. */
export function highlightHost(
  {
    options,
    state,
    window,
  }: Pick<ExecutorServices, "options" | "state" | "window">,
  buffer: HighlightHost["buffer"] & TextBuffer,
  view: HighlightHost["view"],
): HighlightHost {
  return {
    buffer,
    view,
    option: (ref) => options.get(ref.key, buffer, window) as never,
    get: (ref) => state.get(ref, buffer.id),
    set: (ref, value) => {
      state.set(ref, buffer.id, value);
    },
  };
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
  return matchesIn(lines, pattern, matchCase, 1, lines.getLineCount());
}

/** The model lines on screen in the window. */
function visibleLines(view: HighlightHost["view"]): LineSpan {
  const { first, last } = view.visibleViewLines();
  return {
    start: view.viewLineRange(first).startLineNumber,
    end: view.viewLineRange(last).endLineNumber,
  };
}

/**
 * The model lines the highlights cover: those on screen, and one window's
 * height of rows above and below them, so a small scroll draws nothing new.
 */
export function shownLines(view: HighlightHost["view"]): LineSpan {
  const { first, last } = view.visibleViewLines();
  const rows = Math.max(1, last - first + 1);
  const top = Math.max(1, first - rows);
  const bottom = Math.min(view.viewLineCount(), last + rows);
  return {
    start: view.viewLineRange(top).startLineNumber,
    end: view.viewLineRange(bottom).endLineNumber,
  };
}

function matchCaseOf(
  host: Pick<HighlightHost, "option">,
  pattern: string,
): boolean {
  return patternMatchCase(
    pattern,
    host.option(ignorecase),
    host.option(smartcase),
  );
}

function rangeOf(match: Match): Range {
  return range(match.start, match.end);
}

/**
 * The ranges `editor.highlight_search` draws: every match of the last search on `lines`
 * (the lines shown, `shownLines`, by default), or none when the option is
 * off, there is no last search, it does not compile, or `:noh` switched it
 * off.
 */
export function searchHighlights(
  host: HighlightHost,
  lines: LineSpan = shownLines(host.view),
): Range[] {
  const last = host.get(lastSearch);
  if (!host.option(hlsearch) || last === undefined) return [];
  if (host.get(switchedOff) === last) return [];
  if (last.pattern === "" || regexError(last.pattern) !== undefined) return [];
  return matchesIn(
    host.buffer,
    last.pattern,
    searchMatchCase(last, host.option(ignorecase), host.option(smartcase)),
    lines.start,
    lines.end,
  ).map(rangeOf);
}

/** What the `"search"` highlights were drawn for last (`drawnFor`) and on which lines, or `undefined` when unknown. */
const drawn = defineState<
  { readonly key: string; readonly lines: LineSpan } | undefined
>({
  id: "highlight.drawn",
  scope: "engine",
  init: () => undefined,
});

/** What `editor.highlight_search` would draw depends on, as one key (the lines aside). */
function drawnFor(host: HighlightHost): string {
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

/** Draw `editor.highlight_search` (the hook does after every input; the command line's end calls it too). */
export function refreshHighlights(host: HighlightHost): void {
  host.view.setHighlights("search", searchHighlights(host));
  host.set?.(drawn, undefined);
}

/**
 * Draw `editor.highlight_search` when what it shows changed: the key, or the lines on
 * screen are no longer all among the lines drawn.
 */
function drawIfChanged(host: HighlightHost): void {
  const key = drawnFor(host);
  const was = host.get(drawn);
  if (was?.key === key) {
    if (key === "off") return;
    const now = visibleLines(host.view);
    if (now.start >= was.lines.start && now.end <= was.lines.end) return;
  }
  const lines = shownLines(host.view);
  host.view.setHighlights("search", searchHighlights(host, lines));
  host.set?.(drawn, { key, lines });
}

/** After every input the engine handled: draw `editor.highlight_search` when what it shows changed. */
export const drawHighlights = defineHook({
  id: "drawHighlights",
  on: "inputDone",
  run(ctx) {
    drawIfChanged(ctx);
  },
});

/** The window scrolled (the wheel, a click): draw `editor.highlight_search` for the lines now on screen, if they were not drawn. */
export function followScroll(host: HighlightHost): void {
  drawIfChanged(host);
}

/**
 * What `editor.incremental_search` shows for the command line `text` typed after `/`
 * (`delimiter` "/") or `?`, with the cursor at `from`: the match the search
 * would go to, and all matches (for `editor.highlight_search`). Nothing for an empty or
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
  // The others where the view will be: around the match it scrolls to.
  const at = found.match.start.lineNumber;
  const shown = shownLines(host.view);
  const lines =
    at >= shown.start && at <= shown.end
      ? shown
      : {
          start: Math.max(1, at - (shown.end - shown.start)),
          end: Math.min(
            host.buffer.getLineCount(),
            at + (shown.end - shown.start),
          ),
        };
  return {
    current: rangeOf(found.match),
    all: matchesIn(host.buffer, pattern, matchCase, lines.start, lines.end).map(
      rangeOf,
    ),
  };
}

/** Past this many lines a search line counts nothing (each keystroke would read the whole file). */
const SEARCH_COUNT_LINES = 200_000;

/**
 * What a search line typed so far finds, for its field (`docs/editor.md`
 * "Feedback"): the match it would go to among all of them (`3/17`),
 * `0/0` when there is none, `invalid` for a pattern that does not compile.
 * Nothing for an empty line, or a buffer too long to count.
 */
export function typedSearchCount(
  host: Pick<HighlightHost, "buffer" | "option">,
  text: string,
  delimiter: "/" | "?",
  from: Pos,
):
  | { readonly kind: "count"; readonly index: number; readonly total: number }
  | { readonly kind: "invalid"; readonly reason: string }
  | undefined {
  const { pattern } = splitSearchOffset(text, delimiter);
  if (pattern === "") return undefined;
  const why = regexError(pattern);
  if (why !== undefined) return { kind: "invalid", reason: why };
  if (host.buffer.getLineCount() > SEARCH_COUNT_LINES) return undefined;
  const matchCase = matchCaseOf(host, pattern);
  const all = allMatches(host.buffer, pattern, matchCase);
  if (all.length === 0) return { kind: "count", index: 0, total: 0 };
  const found = findMatch(
    host.buffer,
    pattern,
    matchCase,
    from,
    delimiter === "?",
    host.option(wrapscan),
  );
  const index =
    found === undefined
      ? 0
      : all.findIndex((m) => comparePos(m.start, found.match.start) === 0) + 1;
  return { kind: "count", index, total: all.length };
}

/** The matches the status bar last counted, per buffer: counted again only when the buffer, the pattern or its case changed. */
const counted = new WeakMap<
  object,
  {
    readonly key: string;
    readonly starts: readonly Pos[];
  }
>();

/**
 * The status bar's count of the last search (`docs/editor.md` "Search"),
 * while it is on (a last search that `:noh` or `CTRL-L` did not switch
 * off): how many matches the buffer has and which of them the cursor is at
 * (`12/24`): the last that starts at or before `head`, 0 before the first.
 * Nothing with no last search, an invalid pattern, or a buffer too long
 * to count (`SEARCH_COUNT_LINES`). Counted once per buffer version and
 * pattern; the cursor's place among the matches is a binary search.
 */
export function activeSearchCount(
  host: Pick<HighlightHost, "buffer" | "option" | "get">,
  head: Pos,
):
  | {
      readonly pattern: string;
      readonly index: number;
      readonly total: number;
    }
  | undefined {
  const last = host.get(lastSearch);
  if (last === undefined || host.get(switchedOff) === last) return undefined;
  if (last.pattern === "" || regexError(last.pattern) !== undefined)
    return undefined;
  if (host.buffer.getLineCount() > SEARCH_COUNT_LINES) return undefined;
  const matchCase = searchMatchCase(
    last,
    host.option(ignorecase),
    host.option(smartcase),
  );
  const key = JSON.stringify([
    host.buffer.getVersionId(),
    last.pattern,
    matchCase,
  ]);
  let kept = counted.get(host.buffer);
  if (kept?.key !== key) {
    kept = {
      key,
      starts: allMatches(host.buffer, last.pattern, matchCase).map(
        (m) => m.start,
      ),
    };
    counted.set(host.buffer, kept);
  }
  const starts = kept.starts;
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (comparePos(starts[mid]!, head) <= 0) low = mid + 1;
    else high = mid;
  }
  return { pattern: last.pattern, index: low, total: starts.length };
}

/**
 * The command line's text changed: preview it. The match to go to is the
 * `"incsearch"` highlight; with `editor.highlight_search` on, the other matches of the
 * typed pattern are the `"search"` ones. Does nothing without `editor.incremental_search`.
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

/** The command line ended (`<CR>` or `<Esc>`): drop the preview and draw `editor.highlight_search` for the last search. */
export function endIncsearch(host: HighlightHost): void {
  host.view.setHighlights("incsearch", []);
  refreshHighlights(host);
}

/** `CTRL-L`: clear the search highlights until the next search (as Neovim's default mapping). */
export const clearHighlights = defineAction({
  id: "clearHighlights",
  title: "検索の強調表示を消す",
  english: "Clear Search Highlights",
  keys: ["<C-l>"],
  run(ctx) {
    ctx.set(switchedOff, ctx.get(lastSearch));
    refreshHighlights(ctx);
  },
});

/** `:nohlsearch`. */
export const noHighlight = defineEx({
  name: "nohlsearch",
  title: "検索の強調表示を消す",
  english: "Clear the search highlight",
  abbreviation: "noh",
  args: "none",
  run(ctx) {
    ctx.set(switchedOff, ctx.get(lastSearch));
    refreshHighlights(ctx);
  },
});
