/**
 * The jump list and the change list (`:help jumplist`, `:help changelist`;
 * `docs/editor.md` "Marks, jumps, macros"): the model, and the state
 * `actions/jumps.ts` and `ex/commands/jumps.ts` keep it in.
 *
 * Everything here is pure and immutable. The jump list is a window's: it
 * holds positions in any buffer (`JumpEntry.buffer`). The change list is a
 * buffer's, and the position in it is kept with it.
 */

import { defineState } from "./registry";
import type { BufferId, Pos } from "./types";
import type { Table, TableCell } from "./table";

/** Vim's `JUMPLISTSIZE` and the change list's size. */
export const MAX_JUMPS = 100;
export const MAX_CHANGES = 100;

export interface JumpEntry {
  readonly buffer: BufferId;
  readonly pos: Pos;
}

export interface JumpList {
  readonly entries: readonly JumpEntry[];
  /** Where `CTRL-O` / `CTRL-I` are; `entries.length` when no jump moved back since the last jump. */
  readonly idx: number;
}

export const emptyJumps: JumpList = { entries: [], idx: 0 };

/**
 * The window's jump list. It is engine state: an engine is one window's
 * (and one buffer's), so the page carries the value over when the window
 * comes to show another buffer (`docs/editor.md` "Buffers, windows, tab
 * pages").
 */
export const jumpList = defineState<JumpList>({
  id: "jumps.window",
  scope: "engine",
  init: () => emptyJumps,
});

/** Vim's `cleanup_jumplist`: of the entries on one line of one buffer only the last stays. */
export function cleanJumps(list: JumpList): JumpList {
  const kept: JumpEntry[] = [];
  let idx = list.idx;
  list.entries.forEach((entry, i) => {
    const later = list.entries
      .slice(i + 1)
      .some(
        (e) =>
          e.buffer === entry.buffer &&
          e.pos.lineNumber === entry.pos.lineNumber,
      );
    if (later) {
      if (i < list.idx) idx--;
    } else {
      kept.push(entry);
    }
  });
  return { entries: kept, idx };
}

/** `setpcmark`: `entry` goes to the end of the list, and the list is at its end. */
export function pushJump(list: JumpList, entry: JumpEntry): JumpList {
  const entries = [...list.entries, entry].slice(-MAX_JUMPS);
  return { entries, idx: entries.length };
}

export type JumpMove =
  | { readonly list: JumpList; readonly entry: JumpEntry }
  | undefined;

/**
 * `CTRL-O` (`count` < 0) and `CTRL-I` (`count` > 0), Vim's `movemark`: the
 * entry `count` away from the list's place, or `undefined` where there is
 * none. The first move after a jump puts `here` at the list's end first, so
 * `CTRL-I` can come back.
 */
export function moveJump(
  list: JumpList,
  count: number,
  here: JumpEntry,
): JumpMove {
  let l = cleanJumps(list);
  if (l.entries.length === 0) return undefined;
  if (l.idx + count < 0 || l.idx + count >= l.entries.length) return undefined;
  if (l.idx === l.entries.length) {
    l = cleanJumps(pushJump(l, here));
    // the new entry is skipped (it may have removed an older one on its line)
    l = { entries: l.entries, idx: l.entries.length - 1 };
    if (l.idx + count < 0) return undefined;
  }
  const idx = l.idx + count;
  return { list: { entries: l.entries, idx }, entry: l.entries[idx] };
}

export interface ChangeList {
  readonly entries: readonly Pos[];
  /** Where `g;` / `g,` are; `entries.length` after a change. */
  readonly idx: number;
  /** The next change starts a new undo step, so it may begin a new entry. */
  readonly newStep: boolean;
}

export const emptyChanges: ChangeList = { entries: [], idx: 0, newStep: true };

/** A buffer's change list. */
export const changeList = defineState<ChangeList>({
  id: "changes.buffer",
  scope: "buffer",
  init: () => emptyChanges,
});

/**
 * A change at `pos`: Vim's `changed_common`. A change that starts a new step
 * begins a new entry unless it is on the last entry's line and not `width`
 * columns away; any change overwrites the newest entry. The list is then at
 * its end.
 */
export function noteChange(
  list: ChangeList,
  pos: Pos,
  width: number,
): ChangeList {
  const last = list.entries[list.entries.length - 1];
  const entries = [...list.entries];
  if (
    list.newStep &&
    (last === undefined ||
      last.lineNumber !== pos.lineNumber ||
      last.column + width < pos.column ||
      pos.column + width < last.column)
  ) {
    entries.push(pos);
    if (entries.length > MAX_CHANGES) entries.shift();
  } else if (entries.length > 0) {
    entries[entries.length - 1] = pos;
  } else {
    entries.push(pos);
  }
  return { entries, idx: entries.length, newStep: false };
}

export type ChangeMove =
  | { readonly list: ChangeList; readonly pos: Pos }
  | { readonly error: string };

/** `g;` (`count` < 0) and `g,` (`count` > 0), as `nv_pcmark` clamps them. */
export function moveChange(list: ChangeList, count: number): ChangeMove {
  const len = list.entries.length;
  if (len === 0) return { error: "E664: Changelist is empty" };
  let n = list.idx;
  if (n + count < 0) {
    if (n === 0) return { error: "E662: At start of changelist" };
    n = 0;
  } else if (n + count >= len) {
    if (n === len - 1) return { error: "E663: At end of changelist" };
    n = len - 1;
  } else {
    n += count;
  }
  return { list: { ...list, idx: n }, pos: list.entries[n] };
}

// ---- `:jumps` and `:changes` -------------------------------------------------------

const pad = (n: number, width: number) => String(n).padStart(width, " ");

/** What `:jumps` shows (`ex_jumps`): `describe` is the line's text in this buffer, the buffer's name in another. */
export function formatJumps(
  list: JumpList,
  describe: (entry: JumpEntry) => string,
): string {
  const lines = [" jump line  col file/text"];
  list.entries.forEach((entry, i) => {
    const marker = i === list.idx ? ">" : " ";
    lines.push(
      `${marker} ${pad(Math.abs(i - list.idx), 2)} ${pad(entry.pos.lineNumber, 5)} ${pad(entry.pos.column - 1, 4)} ${describe(entry)}`,
    );
  });
  if (list.idx === list.entries.length) lines.push(">");
  return lines.join("\n");
}

/** What `:changes` shows (`ex_changes`): `describe` is the line's text. */
export function formatChanges(
  list: ChangeList,
  describe: (pos: Pos) => string,
): string {
  const lines = ["change line  col text"];
  list.entries.forEach((pos, i) => {
    const marker = i === list.idx ? ">" : " ";
    lines.push(
      `${marker} ${pad(Math.abs(i - list.idx), 3)} ${pad(pos.lineNumber, 5)} ${pad(pos.column - 1, 4)} ${describe(pos)}`,
    );
  });
  if (list.idx === list.entries.length) lines.push(">");
  return lines.join("\n");
}

/** `:jumps` as a table (decision 9): `describe` gives the line's text or another buffer's name. */
export function jumpsTable(
  list: JumpList,
  describe: (entry: JumpEntry) => TableCell,
): Table {
  return {
    title: "Jumps",
    columns: [
      { label: "Jump", align: "end" },
      { label: "Line", align: "end" },
      { label: "Col", align: "end" },
      { label: "File / Text" },
    ],
    rows: list.entries.map((entry, i) => ({
      cells: [
        String(Math.abs(i - list.idx)),
        String(entry.pos.lineNumber),
        String(entry.pos.column - 1),
        describe(entry),
      ],
      ...(i === list.idx ? { current: true } : {}),
    })),
  };
}

/** `:changes` as a table: `describe` is the line's text. */
export function changesTable(
  list: ChangeList,
  describe: (pos: Pos) => string,
): Table {
  return {
    title: "Changes",
    columns: [
      { label: "Change", align: "end" },
      { label: "Line", align: "end" },
      { label: "Col", align: "end" },
      { label: "Text" },
    ],
    rows: list.entries.map((pos, i) => ({
      cells: [
        String(Math.abs(i - list.idx)),
        String(pos.lineNumber),
        String(pos.column - 1),
        { text: describe(pos), mono: true },
      ],
      ...(i === list.idx ? { current: true } : {}),
    })),
  };
}
