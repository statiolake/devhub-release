/** Search highlights (`docs/editor.md` "Search"), `CTRL-L` and `:nohlsearch`. */

import type { CommandContext } from "../context";
import { firstHolding } from "../../../model/firstHolding";
import type { SearchKind } from "../cmdline";
import { allLines, type LineSpan, spanHas } from "../lineSpans";
import type { Lines, TextBuffer } from "../buffer";
import type { ExecutorServices } from "../services";
import type { View, WindowView } from "../view";
import type { ChangeContext, Pos, Range } from "../context";
import { wrapscan } from "../options/search";
import { hlsearch, incsearch } from "../options/hlsearch";
import { defineAction, defineEx, defineHook, defineState } from "../registry";
import { comparePos, posEquals, rangeStart } from "../types";
import {
  findMatch,
  lastSearch,
  matchesIn,
  typedCount,
  casedFor,
  patternShown,
  splitSearchOffset,
  type SearchCount,
  type TypedCount,
  type LastSearch,
  isSearchable,
  type CasedPattern,
} from "../search";
import { isSpanIn } from "../../../model/textParts";

/** With `set`, a direct draw tells the hook to draw again next time. */
export interface HighlightHost
  extends Pick<CommandContext, "option" | "get">,
    Partial<Pick<CommandContext, "set">> {
  readonly buffer: Lines & Pick<TextBuffer, "id" | "getVersionId">;
  readonly view: Pick<
    View,
    "visibleViewLines" | "viewLineCount" | "viewLineRange"
  > &
    Pick<WindowView, "setHighlights">;
}

/** For a draw outside a command: its engine's own. */
export function highlightHost(
  {
    options,
    state,
    windowId: window,
  }: Pick<ExecutorServices, "options" | "state" | "windowId">,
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

/** By identity, so a new last search is drawn again. */
export const switchedOff = defineState<LastSearch | undefined>({
  id: "highlight.switchedOff",
  scope: "engine",
  init: () => undefined,
});

function searchOn(host: Pick<HighlightHost, "get">): LastSearch | undefined {
  const last = host.get(lastSearch);
  return last === undefined ||
    host.get(switchedOff) === last ||
    !isSearchable(last.pattern)
    ? undefined
    : last;
}

const searchDrawn = (host: HighlightHost): LastSearch | undefined =>
  host.option(hlsearch) ? searchOn(host) : undefined;

/**
 * In order, none overlapping and none empty. The pattern of `search` must
 * compile.
 */
export function allMatches(lines: Lines, search: CasedPattern): Range[] {
  return matchesIn(lines, search, allLines(lines));
}

/** The model lines view lines `first` to `last` show. */
const linesOfRows = (
  view: HighlightHost["view"],
  first: number,
  last: number,
): LineSpan => ({
  start: view.viewLineRange(first).startLineNumber,
  end: view.viewLineRange(last).endLineNumber,
});

function visibleLines(view: HighlightHost["view"]): LineSpan {
  const { first, last } = view.visibleViewLines();
  return linesOfRows(view, first, last);
}

/**
 * One window's height more above and below, so a small scroll draws nothing
 * new.
 */
export function shownLines(view: HighlightHost["view"]): LineSpan {
  const { first, last } = view.visibleViewLines();
  const rows = Math.max(1, last - first + 1);
  const top = Math.max(1, first - rows);
  const bottom = Math.min(view.viewLineCount(), last + rows);
  return linesOfRows(view, top, bottom);
}

export function searchHighlights(
  host: HighlightHost,
  lines: LineSpan = shownLines(host.view),
): Range[] {
  const last = searchDrawn(host);
  if (last === undefined) return [];
  return matchesIn(host.buffer, casedFor(host, last), lines);
}

/**
 * What the `"search"` highlights were drawn for last, or `undefined` when they
 * are to be drawn again.
 */
const drawn = defineState<
  { readonly key: string; readonly lines: LineSpan } | undefined
>({
  id: "highlight.drawn",
  scope: "engine",
  init: () => undefined,
});

function drawnFor(host: HighlightHost): string {
  const last = searchDrawn(host);
  if (last === undefined) return "off";
  return JSON.stringify([
    host.buffer.id,
    host.buffer.getVersionId(),
    casedFor(host, last),
  ]);
}

export function refreshHighlights(host: HighlightHost): void {
  host.view.setHighlights("search", searchHighlights(host));
  host.set?.(drawn, undefined);
}

function drawIfChanged(host: HighlightHost): void {
  const key = drawnFor(host);
  const was = host.get(drawn);
  if (was?.key === key) {
    if (key === "off") return;
    if (isSpanIn(visibleLines(host.view), was.lines)) return;
  }
  const lines = shownLines(host.view);
  host.view.setHighlights("search", searchHighlights(host, lines));
  host.set?.(drawn, { key, lines });
}

export const drawHighlights = defineHook({
  id: "drawHighlights",
  on: "inputDone",
  run(ctx) {
    drawIfChanged(ctx);
  },
});

export function followScroll(host: HighlightHost): void {
  drawIfChanged(host);
}

/** The match `<CR>` would go to from `from`. */
const searched = (
  host: Pick<HighlightHost, "buffer" | "option">,
  search: CasedPattern,
  from: Pos,
  delimiter: SearchKind,
) =>
  findMatch(
    host.buffer,
    search,
    from,
    delimiter === "?",
    host.option(wrapscan),
  );

/**
 * What the command line `text` typed after `/` or `?` shows: the match the
 * search would go to, and all matches. Nothing when no match is there: a
 * half-typed pattern is not an error; `<CR>` reports it.
 */
export function incsearchPreview(
  host: HighlightHost,
  text: string,
  delimiter: SearchKind,
  from: Pos,
): { current: Range; all: Range[] } | undefined {
  const { pattern } = splitSearchOffset(text, delimiter);
  if (!isSearchable(pattern)) return undefined;
  const search = casedFor(host, { pattern });
  const found = searched(host, search, from, delimiter);
  if (found === undefined) return undefined;
  // The others where the view will be: around the match it scrolls to.
  const at = found.match.startLineNumber;
  const shown = shownLines(host.view);
  const lines = spanHas(shown, at)
    ? shown
    : {
        start: Math.max(1, at - (shown.end - shown.start)),
        end: Math.min(
          host.buffer.getLineCount(),
          at + (shown.end - shown.start),
        ),
      };
  return {
    current: found.match,
    all: matchesIn(host.buffer, search, lines),
  };
}

/** Past this many lines a search line counts nothing (each keystroke would read the whole file). */
const SEARCH_COUNT_LINES = 200_000;

/**
 * What a search line typed so far finds, for its field (`docs/editor.md`
 * "Feedback").
 */
export function typedSearchCount(
  host: Pick<HighlightHost, "buffer" | "option">,
  text: string,
  delimiter: SearchKind,
  from: Pos,
): TypedCount | undefined {
  const { pattern } = splitSearchOffset(text, delimiter);
  return typedCount(pattern, () => {
    if (host.buffer.getLineCount() > SEARCH_COUNT_LINES) return undefined;
    const search = casedFor(host, { pattern });
    const all = allMatches(host.buffer, search);
    if (all.length === 0) return { index: 0, total: 0 };
    const found = searched(host, search, from, delimiter);
    const index =
      found === undefined
        ? 0
        : all.findIndex((m) =>
            posEquals(rangeStart(m), rangeStart(found.match)),
          ) + 1;
    return { index, total: all.length };
  });
}

const counted = new WeakMap<
  object,
  {
    readonly key: string;
    readonly starts: readonly Pos[];
  }
>();

/** The status bar's count of the last search (`docs/editor.md` "Search"). */
export function activeSearchCount(
  host: Pick<HighlightHost, "buffer" | "option" | "get">,
  head: Pos,
): SearchCount | undefined {
  const last = searchOn(host);
  if (last === undefined) return undefined;
  if (host.buffer.getLineCount() > SEARCH_COUNT_LINES) return undefined;
  const search = casedFor(host, last);
  const key = JSON.stringify([host.buffer.getVersionId(), search]);
  let kept = counted.get(host.buffer);
  if (kept?.key !== key) {
    kept = {
      key,
      starts: allMatches(host.buffer, search).map(rangeStart),
    };
    counted.set(host.buffer, kept);
  }
  const starts = kept.starts;
  const index = firstHolding(
    0,
    starts.length,
    (at) => comparePos(starts[at]!, head) > 0,
  );
  return { pattern: patternShown(last), index, total: starts.length };
}

/**
 * Preview the command line's text as it is typed. Returns the start of the
 * match, to scroll to (`WindowView.reveal`).
 */
export function showIncsearch(
  host: HighlightHost,
  text: string,
  delimiter: SearchKind,
  from: Pos,
): Pos | undefined {
  if (!host.option(incsearch)) return undefined;
  const preview = incsearchPreview(host, text, delimiter, from);
  host.view.setHighlights("incsearch", preview ? [preview.current] : []);
  if (host.option(hlsearch)) {
    host.view.setHighlights("search", preview ? preview.all : []);
    host.set?.(drawn, undefined);
  }
  return preview ? rangeStart(preview.current) : undefined;
}

export function endIncsearch(host: HighlightHost): void {
  host.view.setHighlights("incsearch", []);
  refreshHighlights(host);
}

function switchOff(ctx: ChangeContext): void {
  ctx.set(switchedOff, ctx.get(lastSearch));
  refreshHighlights(ctx);
}

const CLEARS_HIGHLIGHTS = "検索の強調表示を消す";

/** `CTRL-L`, as Neovim's default mapping. */
export const clearHighlights = defineAction({
  id: "clearHighlights",
  title: CLEARS_HIGHLIGHTS,
  english: "Clear Search Highlights",
  keys: ["<C-l>"],
  run: switchOff,
});

export const noHighlight = defineEx({
  name: "nohlsearch",
  title: CLEARS_HIGHLIGHTS,
  english: "Clear the search highlight",
  abbreviation: "noh",
  args: "none",
  run: switchOff,
});
