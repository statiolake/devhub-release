/**
 * Opening a file where it is asked for: in a window, in a new place beside
 * it or in a new tab (the layout tree's: `pane` effects). Wave P's pickers
 * (`<CR>`, `<C-v>`, `<C-x>`), the file tree, and `:e` `:sp {file}` `:tabe
 * {file}` come here.
 */

import type { CursorPlaces, Pos } from "../core/types";
import { addBuffer, bufferForPath, editBuffer } from "./buffers";
import {
  bufferOf,
  normalisePath,
  ok,
  andThen,
  windowOf,
  windowsShowing,
  withBuffer,
  withWindow,
  type Effect,
  type Session,
  type Step,
  type WindowId,
} from "./model";
import { splitWindow, tabWindow, type Side } from "./windows";

/**
 * Open the file `path` (Wave P's pickers, `:e`, `:sp {file}`, `:tabe
 * {file}`): in `window` (default: the current one), or in a new place on
 * `split` of it, or in a new tab (`tab`; also when no window is current:
 * the tree has no Editor place). `at` puts the cursor there (the
 * `placeCursor` effect too, for a window that showed the buffer already
 * and keeps its engine; a new window starts there, as `window` remembers
 * it for the buffer and the window it is split from is copied). A window on an empty untitled buffer that no
 * other window shows takes the file in that buffer, as Vim's buflist_new
 * reuses it: the number stays, and no `[No Name]` is left behind.
 */
export function openPath(
  session: Session,
  args: {
    readonly path: string;
    /** `toolchain`: `path` is a container file's (`:e container:/…`, a server's answer). */
    readonly on?: "toolchain";
    readonly window?: WindowId;
    readonly split?: Side;
    /** The new place's extent along the split, in the tree's cells (`:{N}sp {file}`). */
    readonly size?: number;
    readonly tab?: boolean;
    readonly at?: Pos;
  },
): Step {
  // No window to open it in (the tree has no Editor place yet): a new tab.
  const window =
    args.window ??
    (session.current !== undefined && session.windows.has(session.current)
      ? session.current
      : undefined);
  if (window === undefined && args.tab !== true)
    return openPath(session, { ...args, split: undefined, tab: true });
  const existing = bufferForPath(session, args.path, args.on);
  const here =
    window === undefined
      ? undefined
      : bufferOf(session, windowOf(session, window).buffer);
  const at = args.at;
  const elsewhere = args.split !== undefined || args.tab === true;
  let step: Step;
  if (
    here !== undefined &&
    existing === undefined &&
    args.split === undefined &&
    args.tab !== true &&
    here.kind === "untitled" &&
    !here.modified &&
    windowsShowing(session, here.number).length === 1
  ) {
    const path = normalisePath(
      args.on === undefined ? session.root : "/",
      args.path,
    );
    const effects: Effect[] = here.loaded
      ? [{ type: "unloadBuffer", buffer: here.number, discard: false }]
      : [];
    effects.push({ type: "loadBuffer", buffer: here.number });
    const s = withBuffer(session, {
      number: here.number,
      kind: "file",
      path,
      ...(args.on === undefined ? {} : { on: args.on }),
      listed: true,
      loaded: true,
      modified: false,
    });
    step = ok(s, effects);
  } else {
    const added = addBuffer(session, args.path, args.on);
    const s =
      at === undefined || !elsewhere
        ? added.session
        : startAt(added.session, window, added.buffer, at);
    if (args.tab === true) {
      step = tabWindow(s, { buffer: added.buffer });
    } else if (window === undefined) {
      throw new Error("openPath: no window to open it in");
    } else if (args.split !== undefined) {
      step = splitWindow(s, {
        window,
        side: args.split,
        buffer: added.buffer,
        ...(args.size === undefined ? {} : { size: args.size }),
      });
    } else {
      step = editBuffer(s, { window, buffer: added.buffer });
    }
  }
  if (at === undefined || elsewhere || window === undefined) return step;
  return andThen(step, (s) => {
    const win = windowOf(s, window);
    const cursors: CursorPlaces = {
      cursors: [{ head: at, anchor: at }],
      primary: 0,
    };
    const cursorsByBuffer = new Map(win.cursorsByBuffer);
    cursorsByBuffer.set(win.buffer, cursors);
    return ok(
      withBuffer(withWindow(s, { ...win, cursorsByBuffer }), {
        ...bufferOf(s, win.buffer),
        lastCursor: at,
      }),
      [{ type: "placeCursor", window: win.id, at }],
    );
  });
}

/**
 * `buffer`'s cursor at `at` for a window to be made from `window` (none:
 * a new tab's): the buffer's last known one, and where `window` would come
 * back to in it, which the new window copies (`openWindow`).
 */
function startAt(
  session: Session,
  window: WindowId | undefined,
  buffer: number,
  at: Pos,
): Session {
  const lastCursor = withBuffer(session, {
    ...bufferOf(session, buffer),
    lastCursor: at,
  });
  if (window === undefined) return lastCursor;
  const win = windowOf(session, window);
  const cursorsByBuffer = new Map(win.cursorsByBuffer);
  cursorsByBuffer.set(buffer, {
    cursors: [{ head: at, anchor: at }],
    primary: 0,
  });
  return withWindow(lastCursor, { ...win, cursorsByBuffer });
}

/**
 * The buffer of the file `path` for a window the tree is making for it
 * (`devhub <file>` over a terminal): the one it has, else a new one; with
 * `line` (and `column`), where a new window on it starts.
 */
export function fileBufferAt(
  session: Session,
  file: {
    readonly path: string;
    readonly line?: number;
    readonly column?: number;
  },
): { readonly session: Session; readonly buffer: number } {
  const added = addBuffer(session, file.path);
  if (file.line === undefined) return added;
  return {
    session: startAt(added.session, undefined, added.buffer, {
      lineNumber: Math.max(1, file.line),
      column: Math.max(1, file.column ?? 1),
    }),
    buffer: added.buffer,
  };
}
