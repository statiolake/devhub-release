/**
 * Opening a file where it is asked for: in a window, a split or a new tab
 * page. Wave P's pickers (`<CR>`, `<C-v>`, `<C-x>`), the file tree, and
 * `:e` `:sp {file}` `:tabe {file}` come here.
 */

import type { CursorPlaces, Pos } from "../core/types";
import { addBuffer, addPage, bufferForPath, editBuffer } from "./buffers";
import {
  bufferOf,
  currentTabPage,
  currentWindow,
  currentWindowId,
  normalisePath,
  ok,
  andThen,
  windowOf,
  windowsShowing,
  withBuffer,
  withWindow,
  tabWindows,
  type Effect,
  type PageContent,
  type Session,
  type Step,
  type WindowId,
} from "./model";
import { tabNew } from "./tabs";
import { goToWindow, splitWindow, type Side } from "./windows";

/**
 * Open the file `path` (Wave P's pickers, `:e`, `:sp {file}`, `:tabe
 * {file}`): in `window` (default: the current one), or in a new split on
 * `split` of it, or in a new tab page after the current one (`tab`). `at`
 * puts the cursor there (the `placeCursor` effect too, for a window that
 * showed the buffer already and keeps its engine). A window on an empty untitled buffer that no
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
    readonly tab?: boolean;
    /** With `tab`: where the new tab page goes, as `tabNew`'s `at`. */
    readonly tabAt?: number;
    readonly at?: Pos;
  },
): Step {
  const window = args.window ?? currentWindowId(session);
  const existing = bufferForPath(session, args.path, args.on);
  const here = bufferOf(session, windowOf(session, window).buffer);
  let step: Step;
  if (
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
    const s = added.session;
    if (args.tab === true) {
      step = tabNew(s, { buffer: added.buffer, at: args.tabAt });
    } else if (args.split !== undefined) {
      step = splitWindow(s, { window, side: args.split, buffer: added.buffer });
    } else {
      step = editBuffer(s, { window, buffer: added.buffer });
    }
  }
  const at = args.at;
  if (at === undefined) return step;
  return andThen(step, (s) => {
    const win =
      args.split !== undefined || args.tab === true
        ? currentWindow(s)
        : windowOf(s, window);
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
 * Open an extension's page (`show_page`, an Editor extension's `:{Ex}`;
 * the page renderer): its buffer (one per extension) beside the current
 * window, in a vertical split right of it, as the Markdown preview opens
 * (`togglePreview`); the current window keeps the keys. A window of this
 * tab page already showing it is used: nothing opens or moves.
 */
export function openPage(session: Session, page: PageContent): Step {
  const added = addPage(session, page);
  const s = added.session;
  const shown = tabWindows(currentTabPage(s)).some(
    (window) => windowOf(s, window).buffer === added.buffer,
  );
  if (shown) return ok(s);
  const from = currentWindowId(s);
  return andThen(splitWindow(s, { side: "right", buffer: added.buffer }), (t) =>
    goToWindow(t, from),
  );
}
