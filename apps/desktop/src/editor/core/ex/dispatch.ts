/**
 * An ex command line run through the `defineEx` entries (`docs/editor.md`
 * "The command line", "Multiple cursors"): the commands `ex/parse.ts` reads,
 * each one's range resolved against the buffer as it is when that command
 * runs (the commands before it may have changed it), and the spans.
 *
 * The executor (`execute.ts`, `ChangeContext.runEx`) runs a line's
 * commands one after another in one undo step, and stops at the first that
 * fails.
 *
 * - **Addresses**: `N`, `.`, `$`, `'x` (E20 when not set), `/pat/` and
 *   `?pat?` (the next or previous line matching, from the line after or
 *   before the cursor's, around the buffer with 'wrapscan'; E486, and E384
 *   / E385 without it), `\/` `\?` `\&` (the last substitute pattern), each with
 *   `+N` / `-N`; `,` and `;` between them (with `;` the next counts from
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

import { lastVisual } from "../actions/visual";
import { fileMarks, isFileMark, markName, marks } from "../actions/marks";
import type { CommandContext, ExCommand } from "../context";
import { ignorecase, smartcase, wrapscan } from "../options/s1";
import { findMatch, lastSearch, patternMatchCase, regexError } from "../search";
import { lastSubstitute } from "./commands/substitute";
import type { Address, ParsedCommand, ParsedRange } from "./parse";

export { lineStart, parseExCommand, parseExLine } from "./parse";
export type { ParsedCommand } from "./parse";

export interface Span {
  readonly start: number;
  readonly end: number;
}

/** Where the addresses relative to the cursor and the visual marks count from. */
interface Slot {
  readonly line: number;
  /** The selection `'<` `'>` mean here, as lines; the marks' when `undefined`. */
  readonly visual?: Span;
}

type Resolved = { readonly line: number } | { readonly error: string };

/** The line of a pattern address, from `line`. */
function patternLine(
  ctx: CommandContext,
  typed: string | undefined,
  backwards: boolean,
  line: number,
  substitute = false,
): Resolved {
  const previous = ctx.get(lastSearch);
  if (substitute) {
    // `\&`: the last substitute pattern
    if (ctx.get(lastSubstitute) === undefined) {
      return { error: "E33: No previous substitute regular expression" };
    }
  }
  const pattern = substitute
    ? ctx.get(lastSubstitute)?.pattern
    : typed === undefined || typed === ""
      ? previous?.pattern
      : typed;
  if (pattern === undefined) {
    return { error: "E35: No previous regular expression" };
  }
  const invalid = regexError(pattern);
  if (invalid !== undefined) {
    return { error: `E383: Invalid search string: ${pattern} (${invalid})` };
  }
  if (typed !== undefined && typed !== "") {
    ctx.set(lastSearch, { pattern, backwards, offset: undefined });
  }
  const wrap = ctx.option(wrapscan);
  const from = backwards
    ? { lineNumber: line, column: 1 }
    : { lineNumber: line, column: ctx.buffer.getLineMaxColumn(line) };
  const found = findMatch(
    ctx.buffer,
    pattern,
    patternMatchCase(pattern, ctx.option(ignorecase), ctx.option(smartcase)),
    from,
    backwards,
    wrap,
  );
  if (found === undefined) {
    if (wrap) return { error: `E486: Pattern not found: ${pattern}` };
    return {
      error: backwards
        ? `E384: Search hit TOP without match for: ${pattern}`
        : `E385: Search hit BOTTOM without match for: ${pattern}`,
    };
  }
  return { line: found.match.start.lineNumber };
}

function markLine(ctx: CommandContext, char: string, slot: Slot): Resolved {
  if ((char === "<" || char === ">") && slot.visual) {
    return { line: char === "<" ? slot.visual.start : slot.visual.end };
  }
  const name = markName(char);
  if (name === undefined) return { error: "E78: Unknown mark" };
  if (isFileMark(name)) {
    const mark = ctx.get(fileMarks).get(name);
    if (!mark || mark.buffer !== ctx.buffer.id)
      return { error: "E20: Mark not set" };
    return { line: mark.pos.lineNumber };
  }
  const pos = ctx.get(marks).get(name);
  if (pos === undefined) {
    if (name === "'") return { line: 1 };
    return { error: "E20: Mark not set" };
  }
  return { line: Math.min(pos.lineNumber, ctx.buffer.getLineCount()) };
}

function addressLine(
  ctx: CommandContext,
  address: Address,
  current: number,
  slot: Slot,
): Resolved {
  const base = address.base;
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

const relative = (a: Address) => a.base.kind === "current" || a.semicolon;
const visualMark = (a: Address) =>
  a.base.kind === "mark" && (a.base.name === "<" || a.base.name === ">");

/** Where each span's addresses count from: one slot, one per cursor, or one per selection. */
function slotsOf(ctx: CommandContext, range: ParsedRange | undefined): Slot[] {
  const { cursors, primary } = ctx.cursors;
  const lines = cursors.map((c) => c.head.lineNumber);
  const primaryLine = lines[primary];
  if (range?.addresses.some(visualMark)) {
    const saved = ctx.get(lastVisual);
    if (saved && saved.selections.length > 1) {
      const last = ctx.buffer.getLineCount();
      return saved.selections.map((s, i) => {
        const a = Math.min(s.anchor.lineNumber, last);
        const b = Math.min(s.head.lineNumber, last);
        return {
          line:
            lines.length === saved.selections.length ? lines[i] : primaryLine,
          visual: { start: Math.min(a, b), end: Math.max(a, b) },
        };
      });
    }
  }
  if (!range || range.addresses.some(relative)) {
    return lines.map((line) => ({ line }));
  }
  return [{ line: primaryLine }];
}

/** Sorted, the overlapping ones merged. */
export function mergeSpans(spans: readonly Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Span[] = [];
  for (const span of sorted) {
    const last = out[out.length - 1];
    if (last && span.start <= last.end) {
      out[out.length - 1] = {
        start: last.start,
        end: Math.max(last.end, span.end),
      };
    } else {
      out.push(span);
    }
  }
  return out;
}

/** One slot's range: the last two addresses. */
function slotSpan(
  ctx: CommandContext,
  range: ParsedRange,
  slot: Slot,
): Span | { error: string } {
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
  const end = got[got.length - 1];
  const start = got.length > 1 ? got[got.length - 2] : end;
  return { start, end };
}

/**
 * A range of numbers that are not lines (`ExSpec.range` `"number"`): `N`
 * and `$` (`Infinity`) with their offsets, the last two of them, in order.
 * Any other address is E14.
 */
function numberRange(range: ParsedRange): Span | { readonly error: string } {
  const got: number[] = [];
  for (const address of range.addresses) {
    const base = address.base;
    if (base.kind !== "line" && base.kind !== "last") {
      return { error: "E14: Invalid address" };
    }
    const at = base.kind === "line" ? base.line : Infinity;
    got.push(at + address.offsets.reduce((a, b) => a + b, 0));
  }
  const end = got[got.length - 1];
  const start = got.length > 1 ? got[got.length - 2] : end;
  return start <= end ? { start, end } : { start: end, end: start };
}

/**
 * The command a parsed one is, with its spans, as the buffer and cursors
 * are now; or the error that stops it.
 */
export function resolveCommand(
  ctx: CommandContext,
  parsed: ParsedCommand,
): ExCommand | { readonly error: string } {
  const entry = parsed.entry;
  if (!entry) throw new Error("ex: resolving a command with no entry");
  const last = ctx.buffer.getLineCount();
  const onlyRange = entry.name === "";
  let spans: Span[] | undefined;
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
        return { error: "E16: Invalid range" };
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
    spans = from.map((s) => {
      const start = Math.max(s.end, 1);
      return {
        start,
        end: Math.min(start + (parsed.count as number) - 1, last),
      };
    });
  }
  if (parsed.machine && entry.machine !== true) {
    return { error: "E: :machine takes only a shell command" };
  }
  return {
    name: entry.name,
    bang: parsed.bang,
    ...(parsed.machine ? { machine: true } : {}),
    args: parsed.args,
    spans: spans && mergeSpans(spans),
    ...(parsed.register !== undefined ? { register: parsed.register } : {}),
    ...(parsed.count !== undefined ? { count: parsed.count } : {}),
  };
}

/**
 * A command's spans, or its default when no range was typed: `"."` is each
 * cursor's line (merged), `"%"` the whole buffer.
 */
export function exSpans(
  ctx: CommandContext,
  command: ExCommand,
  fallback: "." | "%",
): readonly Span[] {
  if (command.spans) return command.spans;
  if (fallback === "%") return [{ start: 1, end: ctx.buffer.getLineCount() }];
  return mergeSpans(
    ctx.cursors.cursors.map((c) => ({
      start: c.head.lineNumber,
      end: c.head.lineNumber,
    })),
  );
}
