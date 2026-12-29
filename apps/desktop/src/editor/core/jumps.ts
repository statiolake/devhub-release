/**
 * The jump list and the change list (`:help jumplist`, `:help changelist`;
 * `docs/editor.md` "Marks, jumps, macros"): the model, and the state
 * `actions/jumps.ts` and `ex/commands/jumps.ts` keep it in.
 *
 * Everything here is pure and immutable. The jump list is a window's: it
 * holds positions in any buffer (`BufferPlace.buffer`). The change list is a
 * buffer's, and the position in it is kept with it.
 */

import { lineWithin } from "./buffer";
import { bufferName } from "../session/model";
import type { ExContext } from "./context";
import { type EditorFailure, vimError } from "../../model/vimErrors";
import { defineState } from "./registry";
import { withoutIndent } from "./text";
import type { BufferId, Pos } from "./types";

/** Vim's `JUMPLISTSIZE` and the change list's size. */
export const MAX_JUMPS = 100;
export const MAX_CHANGES = 100;

/** A place in a buffer: where a jump or an uppercase mark leads. */
export interface BufferPlace {
  readonly buffer: BufferId;
  readonly pos: Pos;
}

/** A place as a list shows it (`:marks`, `:jumps`, `:changes`): in the window's own buffer its line's text, else that buffer's name; or that the buffer is gone (`:bw`). */
export function describePlace(ctx: ExContext, place: BufferPlace): string {
  if (place.buffer !== ctx.buffer.id) {
    const { state } = ctx.session;
    const entry = state.buffers.get(place.buffer);
    return entry ? bufferName(state, entry) : "（バッファはもうありません）";
  }
  const line = lineWithin(ctx.buffer, place.pos.lineNumber);
  return withoutIndent(ctx.buffer.getLineContent(line));
}

/** Places, the oldest first, and where in them the person is. */
interface PlaceList<E> {
  readonly entries: readonly E[];
  /** Where the keys that go through them are; `entries.length` when none moved back since the last was added. */
  readonly idx: number;
}

/** What `CTRL-O` and `CTRL-I` go through. */
export type JumpList = PlaceList<BufferPlace>;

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
  const kept: BufferPlace[] = [];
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
export function pushJump(list: JumpList, entry: BufferPlace): JumpList {
  const entries = [...list.entries, entry].slice(-MAX_JUMPS);
  return { entries, idx: entries.length };
}

export type JumpMove =
  | { readonly list: JumpList; readonly entry: BufferPlace }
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
  here: BufferPlace,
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

/** What `g;` and `g,` go through. */
export interface ChangeList extends PlaceList<Pos> {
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
  | EditorFailure;

/** `g;` (`count` < 0) and `g,` (`count` > 0), as `nv_pcmark` clamps them. */
export function moveChange(list: ChangeList, count: number): ChangeMove {
  const len = list.entries.length;
  if (len === 0) return { error: vimError.noChanges };
  let n = list.idx;
  if (n + count < 0) {
    if (n === 0) return { error: vimError.changesStart };
    n = 0;
  } else if (n + count >= len) {
    if (n === len - 1) return { error: vimError.changesEnd };
    n = len - 1;
  } else {
    n += count;
  }
  return { list: { ...list, idx: n }, pos: list.entries[n] };
}

// ---- `:jumps` and `:changes` -------------------------------------------------------

const pad = (n: number, width: number) => String(n).padStart(width, " ");

/** A list of places as its command shows it: how many steps each is from where the list stands (in `steps` columns), marked `>`, and where. */
function listed<E>(
  heading: string,
  steps: number,
  list: PlaceList<E>,
  of: (entry: E) => { readonly pos: Pos; readonly said: string },
): string {
  const lines = [heading];
  list.entries.forEach((entry, i) => {
    const { pos, said } = of(entry);
    lines.push(
      `${i === list.idx ? ">" : " "} ${pad(Math.abs(i - list.idx), steps)} ${pad(pos.lineNumber, 5)} ${pad(pos.column - 1, 4)} ${said}`,
    );
  });
  if (list.idx === list.entries.length) lines.push(">");
  return lines.join("\n");
}

/** What `:jumps` shows (`ex_jumps`): `describe` is the line's text in this buffer, the buffer's name in another. */
export function formatJumps(
  list: JumpList,
  describe: (entry: BufferPlace) => string,
): string {
  return listed(" jump line  col file/text", 2, list, (entry) => ({
    pos: entry.pos,
    said: describe(entry),
  }));
}

/** What `:changes` shows (`ex_changes`): `describe` is the line's text. */
export function formatChanges(
  list: ChangeList,
  describe: (pos: Pos) => string,
): string {
  return listed("change line  col text", 3, list, (pos) => ({
    pos,
    said: describe(pos),
  }));
}
