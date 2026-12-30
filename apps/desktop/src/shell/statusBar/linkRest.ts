/**
 * A link the pointer rests on is likely the next click: main is told
 * (`linkRested`), so the page the click opens does not wait for the name
 * lookup, the connection and its TLS. Read from the status bar's hint
 * (`registry.ts`), which has every link, whose source says whose tab's profile
 * the click loads it in. Sweeping across links says nothing: each move restarts
 * the wait.
 */

import { isWebUrl } from "../../model/outsideLinks.js";
import { hintKey, type HintSource } from "./hintSource";
import { watchHint } from "./registry";
import { SETTLED_MS } from "../../model/hand";

const REST_MS = SETTLED_MS;

export function installLinkRest(
  rested: (url: string, source: HintSource) => void,
): () => void {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let on: string | undefined;
  let from: string | undefined;
  const stop = watchHint((source, destination) => {
    if (source.kind === "keys") return;
    const key = hintKey(source);
    // One source letting go (the document's, as the pointer goes into a
    // page or a terminal) is not the pointer leaving another's link.
    if (destination === undefined && key !== from) return;
    if (destination === on && key === from) return;
    clearTimeout(waiting);
    waiting = undefined;
    on = destination;
    from = key;
    if (destination === undefined || !isWebUrl(destination)) return;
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
