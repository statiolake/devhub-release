/** The part of a page's bridge a terminal surface reads (`TerminalSurfaceBridge`). */

import type { TerminalSurfaceBridge } from "../../ipc/contract";
import { pageBridge } from "../bridge";

/** What the surface is called where its preload is missing. */
export const SURFACE = "terminal surface";

export function surfaceBridge(): TerminalSurfaceBridge {
  return pageBridge<TerminalSurfaceBridge>(SURFACE);
}
