/**
 * What the diagrams frame (`mermaidFrame.ts`) answers: an ask from the
 * window that holds it, at DevHub's own origin, and nothing else. Apart
 * from the frame's entry so that it is tested without running it.
 */

import type { MermaidAsk } from "./mermaid";
import { SHELL_ORIGIN } from "../../model/origins";

/** The ask `event` carries, or a fault when it is not the holding window's, from DevHub's origin. */
export function askOf(
  event: Pick<MessageEvent, "source" | "origin" | "data">,
  parent: Window,
): MermaidAsk {
  if (event.source !== parent || event.origin !== SHELL_ORIGIN)
    throw new Error(`the diagrams frame was asked from ${event.origin}`);
  return event.data as MermaidAsk;
}
