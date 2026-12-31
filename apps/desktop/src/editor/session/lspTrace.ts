/**
 * The LSP trace's window: `docs/language-servers.md` "The LSP trace". What it
 * draws is the page's (`page/lspTrace/`).
 */

import type { Session, SessionStep } from "./model";
import { ownWindow, withOwnBuffer } from "./ownBuffers";
import { goToWindow, splitWindow } from "./windows";

export function showLspTrace(session: Session): SessionStep {
  const shown = ownWindow(session, "lspTrace");
  if (shown !== undefined) return goToWindow(session, shown);
  const made = withOwnBuffer(session, "lspTrace");
  return splitWindow(made.session, {
    side: "down",
    on: { kind: "buffer", bufferId: made.bufferId },
  });
}
