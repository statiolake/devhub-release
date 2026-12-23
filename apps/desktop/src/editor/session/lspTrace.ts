/**
 * The LSP trace's window (`docs/language-servers.md` "The LSP trace"):
 * `showLspTrace` goes to the window that shows the session's `lspTrace`
 * buffer (`ownBuffers.ts`), or opens one in a place below the current
 * window's, as `:lsp info`'s table and a list do. What it draws is the
 * page's (`page/lspTrace/`): the hosts' records are not the session's to
 * keep.
 */

import type { Session, SessionStep } from "./model";
import { ownWindow, withOwnBuffer } from "./ownBuffers";
import { goToWindow, splitWindow } from "./windows";

/** Go to the trace's window, or open one below the current window. */
export function showLspTrace(session: Session): SessionStep {
  const shown = ownWindow(session, "lspTrace");
  if (shown !== undefined) return goToWindow(session, shown);
  const made = withOwnBuffer(session, "lspTrace");
  return splitWindow(made.session, { side: "below", buffer: made.buffer });
}
