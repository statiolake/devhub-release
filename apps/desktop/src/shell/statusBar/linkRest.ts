/**
 * A link the pointer rests on is likely the next click: once it has rested
 * there `REST_MS`, main is told (`linkRested`) and opens a connection to its
 * origin, so the page the click opens does not wait for the name lookup,
 * the connection and its TLS. Read from the status bar's hint
 * (`registry.ts`), the one fact of where the link under the pointer leads:
 * a link of the document (`linkHint.ts`), a terminal's, or one in a browser
 * tab's page (said with its source, whose tab's profile the click loads
 * it in). Sweeping across
 * links says nothing: each move restarts the wait, and only a pointer that
 * stays on one link reaches main. Nothing is fetched: no page, no prerender.
 */

import { watchHint } from "./registry";
import { SETTLED_MS } from "../../model/hand";

/** How long the pointer stays on a link before its origin is connected. */
const REST_MS = SETTLED_MS;

/** Whose hint is the pointer's: the document's links, a terminal's cells, a tab's page. */
function pointers(source: string): boolean {
  return (
    source === "pointer" ||
    source.startsWith("terminal:") ||
    source.startsWith("browser:")
  );
}

function web(destination: string): boolean {
  return (
    destination.startsWith("https://") || destination.startsWith("http://")
  );
}

export function installLinkRest(
  rested: (url: string, source: string) => void,
): () => void {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let on: string | undefined;
  let from: string | undefined;
  const stop = watchHint((source, destination) => {
    if (!pointers(source)) return;
    // One source letting go (the document's, as the pointer goes into a
    // page or a terminal) is not the pointer leaving another's link.
    if (destination === undefined && source !== from) return;
    if (destination === on && source === from) return;
    clearTimeout(waiting);
    waiting = undefined;
    on = destination;
    from = source;
    if (destination === undefined || !web(destination)) return;
    waiting = setTimeout(() => {
      waiting = undefined;
      rested(destination, source);
    }, REST_MS);
  });
  return () => {
    clearTimeout(waiting);
    stop();
  };
}
