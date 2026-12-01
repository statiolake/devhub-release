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
import {
  closeWindow,
  goToWindow,
  moveWindowToEdge,
  splitWindow,
  type Side,
} from "./windows";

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
    readonly window?: WindowId;
    readonly split?: Side;
    readonly tab?: boolean;
    /** With `tab`: where the new tab page goes, as `tabNew`'s `at`. */
    readonly tabAt?: number;
    readonly at?: Pos;
  },
): Step {
  const window = args.window ?? currentWindowId(session);
  const existing = bufferForPath(session, args.path);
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
    const path = normalisePath(session.root, args.path);
    const effects: Effect[] = here.loaded
      ? [{ type: "unloadBuffer", buffer: here.number, discard: false }]
      : [];
    effects.push({ type: "loadBuffer", buffer: here.number });
    const s = withBuffer(session, {
      number: here.number,
      kind: "file",
      path,
      listed: true,
      loaded: true,
      modified: false,
    });
    step = ok(s, effects);
  } else {
    const added = addBuffer(session, args.path);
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
 * `toggle_page` of an Editor extension (decision 13): with `show` false and
 * its page on screen in this tab page, hide it (its window closes, its
 * buffer and the part stay); else show it as `openPage` does.
 */
export function togglePage(
  session: Session,
  page: PageContent,
  mode: "show" | "toggle",
): Step {
  if (mode === "toggle") {
    const s = session;
    const shown = tabWindows(currentTabPage(s)).find(
      (window) =>
        bufferOf(s, windowOf(s, window).buffer).page?.extension ===
        page.extension,
    );
    if (shown !== undefined) return closeWindow(s, { window: shown });
  }
  return openPage(session, page);
}

/**
 * Open an extension's page (`:ext open`, its `:{Ex}`, its palette entry;
 * XT6): its buffer (one per extension) in a vertical split at the far left,
 * as FT1's tree is placed; a window of this tab page already showing it is
 * gone to instead.
 */
export function openPage(session: Session, page: PageContent): Step {
  const added = addPage(session, page);
  const s = added.session;
  const shown = tabWindows(currentTabPage(s)).find(
    (window) => windowOf(s, window).buffer === added.buffer,
  );
  if (shown !== undefined) return goToWindow(s, shown);
  return andThen(splitWindow(s, { side: "left", buffer: added.buffer }), (t) =>
    moveWindowToEdge(t, "left"),
  );
}
