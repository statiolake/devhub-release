/**
 * `:qa` (`docs/editor.md` "Buffers, windows, tab pages", decision 2).
 * `:q` and its rules are `closeWindow` (`windows.ts`).
 */

import { editBuffer } from "./buffers";
import {
  bufferName,
  currentWindow,
  emptySession,
  ok,
  windowOf,
  tabWindows,
  windowsShowing,
  type BufferEntry,
  type Effect,
  type Session,
  type Step,
} from "./model";
import { goToWindow } from "./windows";

/**
 * The first modified buffer, in Neovim's order (check_changed_any): the
 * current window's, then those of the current tab page's other windows,
 * then those of the other tab pages' windows, then the rest by number.
 */
export function quitBlocker(session: Session): BufferEntry | undefined {
  const order: number[] = [currentWindow(session).buffer];
  const tabs = [
    session.currentTab,
    ...session.tabPages
      .map((_, i) => i)
      .filter((i) => i !== session.currentTab),
  ];
  for (const i of tabs) {
    for (const w of tabWindows(session.tabPages[i])) {
      order.push(windowOf(session, w).buffer);
    }
  }
  order.push(...[...session.buffers.keys()].sort((a, b) => a - b));
  for (const number of order) {
    const entry = session.buffers.get(number);
    if (entry?.modified === true) return entry;
  }
  return undefined;
}

/** Neovim's message for a quit a modified buffer stops: E37, then E162 naming it. */
export function quitRefusal(name: string): string {
  return `E37: No write since last change  E162: No write since last change for buffer "${name}"`;
}

/**
 * `:qa` (`force`: `:qa!`). A modified buffer stops it (not with `force`):
 * the error is E37 / E162, and that buffer is made current, in the window
 * that shows it (going to its tab page), else in the current window. Once
 * nothing stops it the session returns to an empty editor: every window
 * and buffer goes (`force` drops the changes), and one tab page with one
 * window shows a new empty untitled buffer. The numbers carry on. It never
 * closes the Workspace.
 */
export function quitAll(
  session: Session,
  args: { readonly force?: boolean } = {},
): Step {
  // A write of a buffer is on its way (`:wqa`): quit once it has landed.
  if ([...session.buffers.values()].some((e) => e.writing === true)) {
    return ok(session, [
      { type: "quitAfterWrites", all: true, force: args.force === true },
    ]);
  }
  if (args.force !== true) {
    const blocker = quitBlocker(session);
    if (blocker) {
      const shown = windowsShowing(session, blocker.number);
      const step =
        shown.length > 0
          ? goToWindow(session, shown[0])
          : editBuffer(session, { buffer: blocker.number });
      return { ...step, error: quitRefusal(bufferName(session, blocker)) };
    }
  }
  const effects: Effect[] = [];
  for (const window of session.windows.keys()) {
    effects.push({ type: "closeWindow", window });
  }
  for (const entry of session.buffers.values()) {
    if (entry.loaded) {
      effects.push({
        type: "unloadBuffer",
        buffer: entry.number,
        discard: entry.modified,
      });
    }
  }
  for (const entry of session.buffers.values()) {
    effects.push({ type: "wipeBuffer", buffer: entry.number });
  }
  const fresh = emptySession(session.root, session.next);
  return { ...fresh, effects: [...effects, ...fresh.effects] };
}
