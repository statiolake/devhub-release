/**
 * The LSP trace's window (`docs/editor-extensions.md` "The LSP trace"): the
 * session has one `lspTrace` buffer, made the first time it is asked for;
 * `showLspTrace` goes to the current tab page's window that shows it, or
 * opens one in a split below the current window, as `:lsp info`'s table and
 * a list do. What it draws is the page's (`page/lspTrace/`): the hosts'
 * records are not the session's to keep.
 */

import {
  addEntry,
  currentTabPage,
  tabWindows,
  windowOf,
  type BufferNumber,
  type Session,
  type Step,
  type WindowId,
} from "./model";
import { goToWindow, splitWindow } from "./windows";

/** The session's `lspTrace` buffer, if it has made one. */
export function lspTraceBuffer(session: Session): BufferNumber | undefined {
  for (const entry of session.buffers.values())
    if (entry.kind === "lspTrace") return entry.number;
  return undefined;
}

/** The window of the current tab page that shows the trace, if one does. */
export function lspTraceWindow(session: Session): WindowId | undefined {
  const buffer = lspTraceBuffer(session);
  if (buffer === undefined) return undefined;
  return tabWindows(currentTabPage(session)).find(
    (window) => windowOf(session, window).buffer === buffer,
  );
}

/** Go to the trace's window, or open one below the current window. */
export function showLspTrace(session: Session): Step {
  const shown = lspTraceWindow(session);
  if (shown !== undefined) return goToWindow(session, shown);
  let s = session;
  let buffer = lspTraceBuffer(s);
  if (buffer === undefined) {
    const added = addEntry(s, { kind: "lspTrace", readOnly: true });
    s = added.session;
    buffer = added.buffer;
  }
  return splitWindow(s, { side: "below", buffer });
}
