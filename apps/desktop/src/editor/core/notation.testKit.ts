import { graphemes } from "../../model/graphemes";
import type { TextEdit } from "./types";
import type { Range } from "./types";
/**
 * The cursor notation of the editor's tests:
 * a buffer's text with its cursors written into it.
 *
 * - `|` is a cursor before the grapheme it is on (in insert mode, the caret
 *   between two characters). With several cursors the primary is `‖`; with
 *   no `‖` the first cursor is the primary.
 * - `[…]` is a visual selection, inclusive as Vim's: it holds every
 *   character the selection covers. A line end it covers is the `\n` itself
 *   (`[abc\n]` takes `abc` and its line end), and at the very end of a text
 *   with no final line end the selection may end at the end (`[abc|]`).
 * - Inside a selection one `|` (or `‖`) marks the head: before its first
 *   character (the head at the start, the anchor on the last character) or
 *   before its last one (the head on the last character, the anchor at the
 *   start). With no marker the head is on the last character.
 * - `\|`, `\‖`, `\[`, `\]` and `\\` are those characters in the text.
 *
 * `vim("he|llo")`, `vim("a‖b|c")`, `vim("[he|l]lo")`, `vim("[|hel]lo")`.
 */

import type { CursorPlace, CursorPlaces, Pos } from "./types";
import { comparePos } from "./types";

export interface Parsed {
  readonly text: string;
  readonly cursors: CursorPlaces;
  /** Whether any cursor was written as a selection. */
  readonly visual: boolean;
}

const SPECIAL = new Set(["\\", "|", "‖", "[", "]"]);

function posOf(text: string, offset: number): Pos {
  const before = text.slice(0, offset).split("\n");
  return {
    lineNumber: before.length,
    column: before[before.length - 1].length + 1,
  };
}

function offsetOf(text: string, p: Pos): number {
  const lines = text.split("\n");
  if (p.lineNumber < 1 || p.lineNumber > lines.length) {
    throw new Error(
      `notation: line ${String(p.lineNumber)} is not in the text`,
    );
  }
  const line = lines[p.lineNumber - 1];
  if (p.column < 1 || p.column > line.length + 1) {
    throw new Error(
      `notation: column ${String(p.column)} is not on line ${String(p.lineNumber)}`,
    );
  }
  let offset = 0;
  for (let i = 0; i < p.lineNumber - 1; i++) offset += lines[i].length + 1;
  return offset + p.column - 1;
}

interface Marker {
  readonly offset: number;
  readonly primary: boolean;
}

interface Written {
  readonly place: CursorPlace;
  readonly primary: boolean;
  readonly selection: boolean;
}

/** Read a notation: the text, and its cursors in normal form. */
export function parse(notation: string): Parsed {
  let text = "";
  const carets: Marker[] = [];
  const selections: { open: number; close: number; markers: Marker[] }[] = [];
  let open: { open: number; markers: Marker[] } | undefined;
  const chars = [...notation];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === "\\") {
      const next = chars[i + 1];
      if (next === undefined || !SPECIAL.has(next)) {
        throw new Error(
          `notation: "\\" must escape one of \\ | ‖ [ ] in ${JSON.stringify(notation)}`,
        );
      }
      text += next;
      i++;
    } else if (ch === "|" || ch === "‖") {
      const marker = { offset: text.length, primary: ch === "‖" };
      if (open) open.markers.push(marker);
      else carets.push(marker);
    } else if (ch === "[") {
      if (open)
        throw new Error(
          `notation: "[" inside a selection in ${JSON.stringify(notation)}`,
        );
      open = { open: text.length, markers: [] };
    } else if (ch === "]") {
      if (!open)
        throw new Error(
          `notation: "]" with no "[" in ${JSON.stringify(notation)}`,
        );
      selections.push({ ...open, close: text.length });
      open = undefined;
    } else {
      text += ch;
    }
  }
  if (open)
    throw new Error(
      `notation: "[" is never closed in ${JSON.stringify(notation)}`,
    );

  const written: Written[] = carets.map((m) => ({
    place: { head: posOf(text, m.offset), anchor: posOf(text, m.offset) },
    primary: m.primary,
    selection: false,
  }));
  for (const s of selections) {
    if (s.markers.length > 1) {
      throw new Error(
        `notation: a selection has more than one head in ${JSON.stringify(notation)}`,
      );
    }
    const slots = graphemes(text.slice(s.open, s.close)).map(
      (g) => s.open + g.index,
    );
    const marker = s.markers[0];
    if (
      marker &&
      marker.offset === text.length &&
      s.close === text.length &&
      !slots.includes(marker.offset)
    ) {
      slots.push(text.length); // the end of a text with no final line end
    }
    if (slots.length === 0) {
      throw new Error(
        `notation: an empty selection "[]" in ${JSON.stringify(notation)}`,
      );
    }
    const first = slots[0];
    const last = slots[slots.length - 1];
    let head = last;
    let anchor = first;
    if (marker) {
      if (marker.offset === first) {
        head = first;
        anchor = last;
      } else if (marker.offset !== last) {
        throw new Error(
          `notation: a selection's head goes before its first or its last character in ${JSON.stringify(notation)}`,
        );
      }
    }
    written.push({
      place: { head: posOf(text, head), anchor: posOf(text, anchor) },
      primary: marker?.primary ?? false,
      selection: true,
    });
  }
  if (written.length === 0)
    throw new Error(`notation: no cursor in ${JSON.stringify(notation)}`);
  written.sort((a, b) => comparePos(a.place.head, b.place.head));
  written.forEach((w, i) => {
    if (i > 0 && comparePos(written[i - 1].place.head, w.place.head) === 0) {
      throw new Error(
        `notation: two cursors at one place in ${JSON.stringify(notation)}`,
      );
    }
  });
  const primaries = written.filter((w) => w.primary);
  if (primaries.length > 1) {
    throw new Error(
      `notation: more than one primary "‖" in ${JSON.stringify(notation)}`,
    );
  }
  return {
    text,
    cursors: {
      cursors: written.map((w) => w.place),
      primary: primaries.length === 1 ? written.indexOf(primaries[0]) : 0,
    },
    visual: written.some((w) => w.selection),
  };
}

/**
 * Write `cursors` into `text`. In visual mode (`visual`) every cursor is a
 * selection; otherwise a cursor whose anchor is not its head is one.
 */
export function print(
  text: string,
  cursors: CursorPlaces,
  options: { readonly visual: boolean },
): string {
  const items: { offset: number; order: number; mark: string }[] = [];
  const many = cursors.cursors.length > 1;
  cursors.cursors.forEach((cursor, index) => {
    const mark = many && index === cursors.primary ? "‖" : "|";
    const head = offsetOf(text, cursor.head);
    const anchor = offsetOf(text, cursor.anchor);
    const base = index * 3;
    if (!options.visual && head === anchor) {
      items.push({ offset: head, order: base, mark });
      return;
    }
    const start = Math.min(head, anchor);
    const end = Math.max(head, anchor);
    if (end === text.length && head !== end && end > start) {
      throw new Error(
        "notation: a selection from the end of a text with no final line end cannot be written backwards; give the text a final line end",
      );
    }
    const lastSlot = graphemes(text.slice(end)).at(0)?.text.length ?? 0;
    items.push({ offset: start, order: base, mark: "[" });
    items.push({ offset: head, order: base + 1, mark });
    items.push({ offset: end + lastSlot, order: base + 2, mark: "]" });
  });
  items.sort((a, b) => a.offset - b.offset || a.order - b.order);
  let out = "";
  let at = 0;
  const escaped = (s: string) =>
    [...s].map((ch) => (SPECIAL.has(ch) ? `\\${ch}` : ch)).join("");
  for (const item of items) {
    out += escaped(text.slice(at, item.offset)) + item.mark;
    at = item.offset;
  }
  return out + escaped(text.slice(at));
}

export const p = (lineNumber: number, column: number): Pos => ({
  lineNumber,
  column,
});

export const edit = (range: Range, text: string): TextEdit => ({ range, text });
