/**
 * An ex command line run through the `defineEx` entries (`docs/editor.md`
 * "The command line", "Multiple cursors"): the commands `ex/parse.ts` reads,
 * each one's range resolved against the buffer as it is when that command
 * runs (the commands before it may have changed it), and the spans.
 *
 * A command's context (`run.ts`, `ChangeContext.runEx`) runs a line's
 * commands one after another in one undo step, and stops at the first that
 * fails.
 *
 * - **Addresses**: `N`, `.`, `$`, `'x` (E20 when not set), `/pat/` and
 *   `?pat?` (the next or previous line matching, from the line after or
 *   before the cursor's, around the buffer with `editor.wrap_scan`; E486, and E384
 *   / E385 without it), `\/` `\?` `\&` (the last substitute pattern), each with
 *   `+N` / `-N` (a bare number adds: `.5`, `3 5`); a pattern right after a
 *   pattern is searched from its line (`/a//b/`); `,` and `;` between them (with `;` the next counts from
 *   the one before), `%` and `*`. A pattern address is the last search
 *   pattern after, as Vim's.
 * - **Spans**: a range that names lines is one span. A range with an
 *   address relative to the cursor (`.`, `+2`, `;` after one) is one span
 *   per cursor. `'<` `'>` with a last visual mode of N selections are one
 *   span per selection. The spans are sorted, and those that overlap are
 *   merged, so each line is in one.
 * - **Lines**: a line past the end or before the start is E16 (but a line
 *   that is only a range goes to the last line, `:999`, as Vim's), a 0 is
 *   1 unless the command takes it (`ExSpec.zero`), and a backwards range is
 *   turned around (Vim asks first).
 */

import { lineEnd, lineWithin } from "../buffer";
import { primaryOf } from "../types";
import {
  fromEnds,
  type LineSpan,
  linesSelected,
  mergeSharing,
  spanHas,
  allLines,
} from "../lineSpans";
import {
  type EditorFailure,
  vimError,
  uncoded,
  coded,
} from "../../../model/vimErrors";
import { lastVisual } from "../actions/visual";
import { markAt, markName } from "../actions/marks";
import type { CommandContext, ExCommand, ExContext } from "../context";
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

export { lineStart, parseExCommand, parseExLine, readExLine } from "./parse";
export type { ActionLine, ParsedCommand } from "./parse";

/** Where the addresses relative to the cursor and the visual marks count from. */
interface Slot {
  readonly line: number;
  /** The selection `'<` `'>` mean here, as lines; the marks' when `undefined`. */
  readonly visual?: LineSpan;
}

type Resolved = { readonly line: number } | EditorFailure;

/** The line of a pattern address, from `line`. */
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
    return { error: vimError.noPreviousSubstitute };
  }
  const wanted = substitute
    ? checkedPattern(substituted)
    : typed === undefined || typed === ""
      ? patternOf(ctx)
      : takePattern(ctx, typed, { backwards, offset: undefined });
  if ("error" in wanted) return wanted;
  const from = backwards
    ? { lineNumber: line, column: 1 }
    : lineEnd(ctx.buffer, line);
  const found = findMatch(
    ctx.buffer,
    casedFor(ctx, wanted),
    from,
    backwards,
    ctx.option(wrapscan),
  );
  if (found === undefined) {
    return { error: missedError(ctx, wanted, backwards) };
  }
  return { line: found.match.startLineNumber };
}

export const MACHINE_SHELL_ONLY = uncoded(
  ":machine はシェルコマンドだけを受け付けます",
);

/** Whether `'<char>` is where the last selection begins or ends. */
const isVisualMark = (char: string) => char === "<" || char === ">";

function markLine(ctx: CommandContext, char: string, slot: Slot): Resolved {
  if (isVisualMark(char) && slot.visual) {
    return { line: char === "<" ? slot.visual.start : slot.visual.end };
  }
  const name = markName(char);
  if (name === undefined) return { error: vimError.notAMark };
  const mark = markAt(ctx, name);
  if (mark?.buffer !== ctx.buffer.id) return { error: vimError.markNotSet };
  return { line: lineWithin(ctx.buffer, mark.pos.lineNumber) };
}

function addressLine(
  ctx: CommandContext,
  address: LineAddress,
  current: number,
  slot: Slot,
): Resolved {
  const { base, from } = address;
  if (from !== undefined) {
    const first = addressLine(ctx, from, current, slot);
    if ("error" in first) return first;
    current = first.line;
  }
  let at: Resolved;
  switch (base.kind) {
    case "current":
      at = { line: current };
      break;
    case "line":
      at = { line: base.line };
      break;
    case "last":
      at = { line: ctx.buffer.getLineCount() };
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
  if ("error" in at) return at;
  return { line: at.line + address.offsets.reduce((a, b) => a + b, 0) };
}

const relative = (a: LineAddress) => a.base.kind === "current" || a.semicolon;
const visualMark = (a: LineAddress) =>
  a.base.kind === "mark" && isVisualMark(a.base.name);

/** Where each span's addresses count from: one slot, one per cursor, or one per selection. */
function slotsOf(ctx: CommandContext, range: ParsedRange | undefined): Slot[] {
  const { cursors, primary } = ctx.cursors;
  const lines = cursors.map((c) => c.head.lineNumber);
  const primaryLine = lines[primary];
  if (range?.addresses.some(visualMark)) {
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
  if (!range || range.addresses.some(relative)) {
    return lines.map((line) => ({ line }));
  }
  return [{ line: primaryLine }];
}

/** What a range's addresses came to: the last two of them, or the one there is. */
function lastTwo(got: readonly number[]): LineSpan {
  const end = got[got.length - 1];
  return { start: got.length > 1 ? got[got.length - 2] : end, end };
}

/** One slot's range: the last two addresses. */
function slotSpan(
  ctx: CommandContext,
  range: ParsedRange,
  slot: Slot,
): LineSpan | EditorFailure {
  let current = slot.line;
  const got: number[] = [];
  for (const address of range.addresses) {
    const at = addressLine(ctx, address, current, slot);
    if ("error" in at) return at;
    got.push(at.line);
    // `;`: what follows counts from this one
    const next = range.addresses[got.length];
    if (next?.semicolon) current = at.line;
  }
  return lastTwo(got);
}

/**
 * A range of numbers that are not lines (`ExSpec.range` `"number"`): `N`
 * and `$` (`Infinity`) with their offsets, the last two of them, in order.
 * Any other address is E14.
 */
function numberRange(range: ParsedRange): LineSpan | EditorFailure {
  const got: number[] = [];
  for (const address of range.addresses) {
    const base = address.base;
    if (base.kind !== "line" && base.kind !== "last") {
      return { error: vimError.lineRange };
    }
    const at = base.kind === "line" ? base.line : Infinity;
    got.push(at + address.offsets.reduce((a, b) => a + b, 0));
  }
  const { start, end } = lastTwo(got);
  return start <= end ? { start, end } : { start: end, end: start };
}

/**
 * The command a parsed one is, with its spans, as the buffer and cursors
 * are now; or the error that stops it.
 */
export function resolveCommand(
  ctx: CommandContext,
  parsed: ParsedCommand,
): ExCommand | EditorFailure {
  const entry = parsed.entry;
  if (!entry) throw new Error("ex: resolving a command with no entry");
  const last = ctx.buffer.getLineCount();
  const onlyRange = entry.name === "";
  let spans: LineSpan[] | undefined;
  if (parsed.range && entry.range === "number") {
    const numbers = numberRange(parsed.range);
    if ("error" in numbers) return numbers;
    spans = [numbers];
  } else if (parsed.range) {
    spans = [];
    for (const slot of slotsOf(ctx, parsed.range)) {
      const span = slotSpan(ctx, parsed.range, slot);
      if ("error" in span) return span;
      let { start, end } = span;
      if (onlyRange) {
        start = Math.min(start, last);
        end = Math.min(end, last);
      }
      if (Math.min(start, end) < 0 || Math.max(start, end) > last) {
        return { error: coded("E16", "範囲が正しくありません") };
      }
      if (start > end) [start, end] = [end, start];
      if (entry.zero !== true) {
        start = Math.max(start, 1);
        end = Math.max(end, 1);
      }
      spans.push({ start, end });
    }
  }
  if (parsed.count !== undefined) {
    const from =
      spans ??
      slotsOf(ctx, undefined).map((s) => ({ start: s.line, end: s.line }));
    spans = fromEnds(from, parsed.count, last);
  }
  if (parsed.machine && entry.machine !== true) {
    return { error: MACHINE_SHELL_ONLY };
  }
  return {
    name: entry.name,
    bang: parsed.bang,
    ...(parsed.machine ? { machine: true } : {}),
    args: parsed.args,
    spans: spans && mergeSharing(spans),
    ...(parsed.count === undefined && (parsed.range?.addresses.length ?? 0) > 1
      ? { fromTo: true }
      : {}),
    ...(parsed.register !== undefined ? { register: parsed.register } : {}),
    ...(parsed.count !== undefined ? { count: parsed.count } : {}),
  };
}

/** A command's argument that is a count (`:bn [N]`, `:tabn [N]`): `undefined` when there is none, `"refused"` (said) for anything but digits. */
export function countArgument(
  ctx: ExContext,
  arg: string,
): number | undefined | "refused" {
  if (arg === "") return undefined;
  if (/^\d+$/u.test(arg)) return Number(arg);
  ctx.error(vimError.trailing(arg));
  return "refused";
}

/**
 * A command's spans, or its default when no range was typed: `"."` is each
 * cursor's line (merged), `"%"` the whole buffer.
 */
export function exSpans(
  ctx: CommandContext,
  command: ExCommand,
  fallback: "." | "%",
): readonly LineSpan[] {
  if (command.spans) return command.spans;
  if (fallback === "%") return [allLines(ctx.buffer)];
  return mergeSharing(
    ctx.cursors.cursors.map((c) => ({
      start: c.head.lineNumber,
      end: c.head.lineNumber,
    })),
  );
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
