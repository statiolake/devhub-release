/**
 * A surface's view in the pty host, as the surface's parts reach it
 * (`terminalController.ts`, which attaches it and holds its receipt).
 */

import type { PageToControl } from "../../../ipc/terminalControl";

export interface ViewPort {
  /** Whether there is a view: one is attached and has not ended. */
  readonly attached: () => boolean;
  /**
   * Everything a surface says to its view, what the person types first of
   * all: there is no other way to it. Whether it was taken: sent, or held
   * for the view that is coming. One that was not goes nowhere, and what it
   * would have moved (the selection, the view, the preedit) stays.
   */
  readonly send: (message: PageToControl) => boolean;
}
