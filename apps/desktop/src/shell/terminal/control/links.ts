/**
 * Links in a terminal pane (`docs/terminal-mode.md`, "Links"): a cell's OSC
 * 8 hyperlink, which the engine reads per cell and the frames carry
 * (`VtRow.links`), and a URL written as plain text, found on its row the
 * way Ghostty and iTerm find one. Which schemes DevHub hands to the system
 * is `openableLink`.
 *
 * Pure.
 */

import { findUrls } from "../../../model/urlText";
import type { FileRange } from "../../../ipc/conversation";
import {
  issueMentions,
  issueName,
  issueReferenceUrl,
  readIssueMentions,
  type IssueContext,
} from "../../../model/issueReferences";
import { linkSpans } from "../../conversation/textLinks";
import type { Cell, Rows } from "./selection";

/** A link's cells, both ends inclusive, in reading order, and its URI. */
export interface LinkSpan {
  readonly uri: string;
  readonly start: Cell;
  readonly end: Cell;
  /** `owner/repo#12`, for a reference resolved from its context (`plainIssueAt`). */
  readonly names?: string;
}

/**
 * The cells an OSC 8 link covers around `at`: the run of cells with its id,
 * on across soft wraps and rows the link goes on in (a link printed over
 * two lines is one link).
 */
export function linkSpan(
  rows: Rows,
  ids: (x: number, y: number) => number,
  uri: (id: number) => string | undefined,
  at: Cell,
): LinkSpan | undefined {
  const id = ids(at.x, at.y);
  const target = id === 0 ? undefined : uri(id);
  if (target === undefined) return undefined;
  const step = (c: Cell, by: 1 | -1): Cell | undefined => {
    const x = c.x + by;
    if (x >= 0 && x < rows.width) return { x, y: c.y };
    const y = c.y + by;
    if (y < 0 || y >= rows.height) return undefined;
    return { x: by > 0 ? 0 : rows.width - 1, y };
  };
  let start = at;
  for (
    let p = step(start, -1);
    p !== undefined && ids(p.x, p.y) === id;
    p = step(p, -1)
  )
    start = p;
  let end = at;
  for (
    let n = step(end, 1);
    n !== undefined && ids(n.x, n.y) === id;
    n = step(n, 1)
  )
    end = n;
  return { uri: target, start, end };
}

/**
 * A URL written as text over the cell `at` (no OSC 8 link): the row's text
 * and the soft-wrapped rows it goes on in, matched as a whole, so a URL
 * the terminal wrapped is found whole. Where it ends is DevHub's one rule
 * (`model/urlText.ts`): Japanese or a full-width bracket after it is not
 * its, and a `)` closes only a `(` it holds, as Ghostty takes
 * `https://en.wikipedia.org/wiki/Foo_(bar)`. Only what `openableLink`
 * opens is found: a `devhub:` link printed by a program is text here.
 */
export function plainUrlAt(rows: Rows, at: Cell): LinkSpan | undefined {
  const line = lineAround(rows, at);
  for (const url of findUrls(line.text)) {
    if (!openableLink(url.href)) continue;
    const cells = cellsOf(rows, line, url.start, url.end, at);
    if (cells !== undefined) return { uri: url.href, ...cells };
  }
  return undefined;
}

/** A file path written as text, its cells, and where in the file it points. */
export interface PathSpanCells {
  readonly path: string;
  readonly range: FileRange | undefined;
  readonly start: Cell;
  readonly end: Cell;
}

/**
 * A file path written as text over the cell `at`: a word that could name a
 * file, by the one rule the conversation reads paths by
 * (`shell/conversation/textLinks.ts`: `src/a.ts:12:5`, `~/x`, `/abs/y`), its
 * position included. Whether it names a file is main's to say, against the
 * terminal's own directory; a URL is never one.
 */
export function plainPathAt(rows: Rows, at: Cell): PathSpanCells | undefined {
  const line = lineAround(rows, at);
  for (const span of linkSpans(line.text)) {
    if (span.kind !== "path") continue;
    const cells = cellsOf(rows, line, span.start, span.end, at);
    if (cells !== undefined)
      return { path: span.path, range: span.range, ...cells };
  }
  return undefined;
}

/**
 * An Issue or pull request reference (`#12`, `repo#12`, `owner/repo#12`)
 * written as text over the cell `at`, as a link to it on GitHub: by the one
 * grammar and resolution every surface reads one by
 * (`model/issueReferences.ts`). What came before it is the rows the page
 * holds, the screen's from its top; a number nothing above it says anything
 * about is read by the rows under it. `undefined` for one that names
 * nothing.
 */
export function plainIssueAt(
  rows: Rows,
  at: Cell,
  context: IssueContext,
): LinkSpan | undefined {
  const here = lineAround(rows, at);
  const index = issueMentions(here.text).findIndex(
    (one) =>
      !one.url && cellsOf(rows, here, one.start, one.end, at) !== undefined,
  );
  if (index < 0) return undefined;
  const top = here.from[0]?.y ?? at.y;
  // Each line of the screen, in order; `first`: the mentions before `here`'s.
  let first = 0;
  const mentions = [];
  for (let y = 0; y < rows.height; ) {
    const line = y === top ? here : lineAround(rows, { x: 0, y });
    if (y === top) first = mentions.length;
    mentions.push(...issueMentions(line.text));
    y = lineEnd(rows, y) + 1;
  }
  const mention = mentions[first + index];
  const repository = readIssueMentions(mentions, context).resolutions[
    first + index
  ]?.repository;
  if (mention === undefined || repository === undefined) return undefined;
  // A terminal's text is not drawn as a link before it is pointed at, so
  // nothing says which it is: `/issues/12`, which GitHub sends on to the
  // pull request when 12 is one.
  const uri = issueReferenceUrl(repository, mention.number, undefined);
  const cells = cellsOf(rows, here, mention.start, mention.end, at);
  if (uri === undefined || cells === undefined) return undefined;
  return { uri, names: issueName(repository, mention.number), ...cells };
}

/** The last row of the line row `y` is in: the soft-wrapped rows it goes on in. */
function lineEnd(rows: Rows, y: number): number {
  let bottom = y;
  while (bottom + 1 < rows.height && rows.wrapped(bottom)) bottom++;
  return bottom;
}

/** The text of the row at `at` with the soft-wrapped rows it goes on in, and the cell of each UTF-16 unit. */
function lineAround(
  rows: Rows,
  at: Cell,
): { readonly text: string; readonly from: readonly Cell[] } {
  let top = at.y;
  while (top > 0 && rows.wrapped(top - 1)) top--;
  const bottom = lineEnd(rows, at.y);
  let text = "";
  const from: Cell[] = [];
  for (let y = top; y <= bottom; y++)
    for (let x = 0; x < rows.width; x++) {
      const c = rows.cell(x, y);
      if (c === "") continue;
      for (let i = 0; i < c.length; i++) from.push({ x, y });
      text += c;
    }
  return { text, from };
}

/** The cells of `start`..`end` of a line's text, when `at` is among them. */
function cellsOf(
  rows: Rows,
  line: { readonly from: readonly Cell[] },
  start: number,
  endAt: number,
  at: Cell,
): { readonly start: Cell; readonly end: Cell } | undefined {
  const first = line.from[start];
  const lastAt = line.from[endAt - 1];
  if (first === undefined || lastAt === undefined) return undefined;
  const inside =
    (at.y > first.y || (at.y === first.y && at.x >= first.x)) &&
    (at.y < lastAt.y ||
      (at.y === lastAt.y &&
        (at.x <= lastAt.x ||
          (at.x === lastAt.x + 1 && rows.cell(at.x, at.y) === ""))));
  if (!inside) return undefined;
  const end =
    lastAt.x + 1 < rows.width && rows.cell(lastAt.x + 1, lastAt.y) === ""
      ? { x: lastAt.x + 1, y: lastAt.y }
      : lastAt;
  return { start: first, end };
}

/**
 * Whether DevHub hands a terminal's link to the system: the web, mail and
 * FTP. Anything else (`file:`, a custom scheme an app registered) could
 * open or run something on this machine from text a program printed; it is
 * refused, and said.
 */
export function openableLink(uri: string): boolean {
  return /^(https?:\/\/|mailto:|ftp:\/\/)/i.test(uri);
}

/** The cells of a span, per row, to underline. */
export function spanRows(
  span: { readonly start: Cell; readonly end: Cell },
  width: number,
): { y: number; x0: number; x1: number }[] {
  const out: { y: number; x0: number; x1: number }[] = [];
  for (let y = span.start.y; y <= span.end.y; y++)
    out.push({
      y,
      x0: y === span.start.y ? span.start.x : 0,
      x1: y === span.end.y ? span.end.x : width - 1,
    });
  return out;
}
