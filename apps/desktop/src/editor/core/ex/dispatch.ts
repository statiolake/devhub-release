/**
 * An ex command line (`ex/parse.ts` reads it) run through the `defineEx`
 * entries: each command's range is resolved against the buffer as it is when
 * that command runs (the commands before it may have changed it).
 * `ChangeContext.runEx` runs a line's commands one after another.
 * - **Addresses** are Vim's (`:help :range`). A pattern address is the last
 *   search pattern after, as Vim's.
 * - **Spans** (`docs/editor.md` "Multiple cursors"): a range with an address
 *   relative to the cursor (`.`, `+2`, `;` after one) is one span per cursor,
 *   one that names lines a single span.
 * - **Lines**: a line past the end or before the start is E16 (but a line that
 *   is only a range goes to the last line, `:999`, as Vim's), and a backwards
 *   range is turned around (Vim asks first).
 * - `;` in a range is where the next address counts from and no more: the
 *   cursor does not go there, and the address after `:m` counts from the cursor
 *   (Neovim's goes: `:2;+1y`, `:2;+1m .`).
 * - `/pat/+1` is one line below the match, and E16 past the last line (Neovim
 *   reads the search's offset, which stops at the last line).
 * - A command that is refused leaves the cursor where it is (Neovim's is on the
 *   range's last line already: `:9pu x` with nothing in `x`).
 */

import { ok, refused, type Result } from "../../../model/result";
import { lineEnd, lineWithin } from "../buffer";
import { primaryOf } from "../types";
import {
  cursorLines,
  fromEnds,
  type LineSpan,
  linesSelected,
  spanBetween,
  mergeSharing,
  spanHas,
  allLines,
} from "../lineSpans";
import {
  type EditorError,
  vimError,
  uncoded,
  coded,
} from "../../../model/vimErrors";
import { lastVisual } from "../actions/visual";
import { markAt, markName } from "../actions/marks";
import { toLastLineOf } from "../change";
import type { CommandContext, EditRef, ExCommand, ExContext } from "../context";
import { wrapscan } from "../options/search";
import {
  checkedPattern,
  findMatch,
  missedError,
  patternOf,
  casedFor,
  takePattern,
} from "../search";
import { lastSubstitute } from "./lastSubstitute";
import type { LineAddress, ParsedRange } from "../../../model/lineHead";
import type { ParsedCommand } from "./parse";
import { isBareRange } from "../registry";

export { lineStart, parseExCommand, parseExLine, readExLine } from "./parse";
export type { ActionLine, ParsedCommand } from "./parse";

/** Where the addresses relative to the cursor and the visual marks count from. */
interface Slot {
  readonly line: number;
  /** The selection `'<` `'>` mean here, as lines; the marks' when `undefined`. */
  readonly visual?: LineSpan;
}

/** A line. */
type Resolved = Result<number, EditorError>;

function patternLine(
  ctx: CommandContext,
  typed: string | undefined,
  backwards: boolean,
  line: number,
  substitute = false,
): Resolved {
  // `\&`: the last substitute pattern
  const substituted = substitute ? ctx.get(lastSubstitute) : undefined;
  if (substitute && substituted === undefined) {
    return refused(vimError.noPreviousSubstitute);
  }
  const wanted = substitute
    ? checkedPattern(substituted)
    : typed === undefined || typed === ""
      ? patternOf(ctx)
      : takePattern(ctx, typed, { backwards, offset: undefined });
  if (wanted.kind === "refused") return wanted;
  // `:0;/pat/` finds one in the first line too.
  const at = lineWithin(ctx.buffer, line);
  const from = backwards
    ? { lineNumber: at, column: 1 }
    : line < 1
      ? { lineNumber: 1, column: 0 }
      : lineEnd(ctx.buffer, at);
  const found = findMatch(
    ctx.buffer,
    casedFor(ctx, wanted.value),
    from,
    backwards,
    ctx.option(wrapscan),
  );
  if (found === undefined) {
    return refused(missedError(ctx, wanted.value, backwards));
  }
  return ok(found.match.startLineNumber);
}

export const MACHINE_SHELL_ONLY = uncoded(
  ":machine はシェルコマンドだけを受け付けます",
);

const isVisualMark = (char: string) => char === "<" || char === ">";

function markLine(ctx: CommandContext, char: string, slot: Slot): Resolved {
  if (isVisualMark(char) && slot.visual) {
    return ok(char === "<" ? slot.visual.start : slot.visual.end);
  }
  const name = markName(char);
  if (name === undefined) return refused(vimError.notAMark);
  const mark = markAt(ctx, name);
  if (mark?.bufferId !== ctx.buffer.id) return refused(vimError.markNotSet);
  return ok(lineWithin(ctx.buffer, mark.pos.lineNumber));
}

const offsetOf = ({ offsets }: LineAddress): number =>
  offsets.reduce((a, b) => a + b, 0);

function addressLine(
  ctx: CommandContext,
  address: LineAddress,
  current: number,
  slot: Slot,
): Resolved {
  const { base, from } = address;
  if (from !== undefined) {
    const first = addressLine(ctx, from, current, slot);
    if (first.kind === "refused") return first;
    current = first.value;
  }
  let at: Resolved;
  switch (base.kind) {
    case "current":
      at = ok(current);
      break;
    case "line":
      at = ok(base.line);
      break;
    case "last":
      at = ok(ctx.buffer.getLineCount());
      break;
    case "mark":
      at = markLine(ctx, base.name, slot);
      break;
    case "pattern":
      at = patternLine(ctx, base.pattern, base.backwards, current);
      break;
    case "lastPattern":
      at = patternLine(
        ctx,
        undefined,
        base.backwards,
        current,
        base.substitute,
      );
      break;
  }
  if (at.kind === "refused") return at;
  return ok(at.value + offsetOf(address));
}

const relative = (a: LineAddress) => a.base.kind === "current" || a.semicolon;
const visualMark = (a: LineAddress) =>
  a.base.kind === "mark" && isVisualMark(a.base.name);

/** One slot, one per cursor, or one per selection. */
function slotsOf(ctx: CommandContext, range: ParsedRange): Slot[] {
  const { cursors, primary } = ctx.cursors;
  const lines = cursors.map((c) => c.head.lineNumber);
  const primaryLine = lines[primary];
  if (range.addresses.some(visualMark)) {
    const saved = ctx.get(lastVisual);
    if (saved && saved.cursors.length > 1) {
      const last = ctx.buffer.getLineCount();
      return saved.cursors.map((s, i) => {
        const { start, end } = linesSelected(s);
        return {
          line: lines.length === saved.cursors.length ? lines[i] : primaryLine,
          visual: { start: Math.min(start, last), end: Math.min(end, last) },
        };
      });
    }
  }
  if (range.addresses.some(relative)) {
    return lines.map((line) => ({ line }));
  }
  return [{ line: primaryLine }];
}

/** What a range's addresses came to: the last two of them, or the one there is. */
function lastTwo(got: readonly number[]): LineSpan {
  const end = got[got.length - 1];
  return { start: got.length > 1 ? got[got.length - 2] : end, end };
}

function slotSpan(
  ctx: CommandContext,
  range: ParsedRange,
  slot: Slot,
): Result<LineSpan, EditorError> {
  let current = slot.line;
  const got: number[] = [];
  for (const address of range.addresses) {
    const at = addressLine(ctx, address, current, slot);
    if (at.kind === "refused") return at;
    got.push(at.value);
    // `;`: what follows counts from this one
    const next = range.addresses[got.length];
    if (next?.semicolon) current = at.value;
  }
  return ok(lastTwo(got));
}

/**
 * A range of numbers that are not lines (`ExSpec.range` `"number"`), in order;
 * `$` is `Infinity`. Any other address is E14.
 */
function numberRange(range: ParsedRange): Result<LineSpan, EditorError> {
  const got: number[] = [];
  for (const address of range.addresses) {
    const base = address.base;
    if (base.kind !== "line" && base.kind !== "last") {
      return refused(vimError.lineRange);
    }
    const at = base.kind === "line" ? base.line : Infinity;
    got.push(at + offsetOf(address));
  }
  const { start, end } = lastTwo(got);
  return ok(spanBetween(start, end));
}

/** As the buffer and cursors are now; or the error that stops it. */
export function resolveCommand(
  ctx: CommandContext,
  parsed: ParsedCommand,
): Result<ExCommand, EditorError> {
  const entry = parsed.entry;
  if (!entry) throw new Error("ex: resolving a command with no entry");
  const last = ctx.buffer.getLineCount();
  const onlyRange = isBareRange(entry);
  let spans: LineSpan[] | undefined;
  if (parsed.range && entry.range === "number") {
    const numbers = numberRange(parsed.range);
    if (numbers.kind === "refused") return numbers;
    spans = [numbers.value];
  } else if (parsed.range) {
    spans = [];
    for (const slot of slotsOf(ctx, parsed.range)) {
      const span = slotSpan(ctx, parsed.range, slot);
      if (span.kind === "refused") return span;
      let { start, end } = spanBetween(span.value.start, span.value.end);
      // The line to go to is the last one typed (`:9,3`: line 3).
      if (onlyRange) start = end = Math.min(span.value.end, last);
      if (start < 0 || end > last) {
        return refused(coded("E16", "範囲が正しくありません"));
      }
      if (entry.zero !== true) {
        start = Math.max(start, 1);
        end = Math.max(end, 1);
      }
      spans.push({ start, end });
    }
  }
  if (parsed.count !== undefined) {
    spans = fromEnds(spans ?? cursorLines(ctx.cursors), parsed.count, last);
  }
  if (parsed.machine && entry.machine !== true) {
    return refused(MACHINE_SHELL_ONLY);
  }
  return ok({
    name: entry.name,
    bang: parsed.bang,
    ...(parsed.machine ? { machine: true } : {}),
    args: parsed.args,
    spans: spans && mergeSharing(spans),
    ...((parsed.range?.addresses.length ?? 0) +
      (parsed.count === undefined ? 0 : 1) >
    1
      ? { fromTo: true }
      : {}),
    ...(parsed.register !== undefined ? { register: parsed.register } : {}),
    ...(parsed.count !== undefined ? { count: parsed.count } : {}),
  });
}

/** The number before a command's name, of one whose range is a number (`:3b`, `:20sp`): the last one of two, as Vim's count is. */
export const numberBefore = (
  command: Pick<ExCommand, "spans">,
): number | undefined => command.spans?.[0].end;

/** Refused, as `refusal` words it, for anything but digits. */
export function numberArgument(
  arg: string,
  refusal = vimError.trailing,
): Result<number | undefined, EditorError> {
  const digits = arg.trimEnd(); // a wide blank after a number is nothing
  if (digits === "") return ok(undefined);
  if (/^\d+$/u.test(digits)) return ok(Number(digits));
  return refused(refusal(arg));
}

/** Its spans, or its default when no range was typed. */
export function exSpans(
  ctx: CommandContext,
  command: ExCommand,
  fallback: "." | "%",
): readonly LineSpan[] {
  if (command.spans) return command.spans;
  if (fallback === "%") return [allLines(ctx.buffer)];
  return cursorLines(ctx.cursors);
}

/** The index of the span the primary cursor is in, else the first. */
export function primarySpan(
  ctx: CommandContext,
  spans: readonly LineSpan[],
): number {
  const line = primaryOf(ctx.cursors).head.lineNumber;
  const found = spans.findIndex((s) => spanHas(s, line));
  return Math.max(found, 0);
}

/** `edits` are those that put lines in at `spans`, in the same order. */
export function ontoInserted(
  ctx: ExContext,
  spans: readonly LineSpan[],
  edits: readonly EditRef[],
): void {
  ctx.placeCursors(edits.map(toLastLineOf), primarySpan(ctx, spans));
}
