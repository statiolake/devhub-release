/**
 * The stream of pushes, read with `fetch`: a browser's `EventSource` could not
 * send the page's header (`askDevHub`).
 */

import { throwUnhandled } from "../model/failure";
import {
  EVENTS_AT,
  STREAM_HAS,
  readStreamFrames,
  versionsSaid,
} from "../ipc/webWire";
import { askDevHub, type Fetch } from "./build";
import type { LinkStream } from "./link";

export function openEventStream(
  has: readonly string[],
  fetchImpl: Fetch = askDevHub,
): LinkStream {
  const abort = new AbortController();
  const source: LinkStream = {
    onmessage: null,
    onerror: null,
    close: () => {
      abort.abort();
    },
  };
  const read = async () => {
    const response = await fetchImpl(
      EVENTS_AT,
      { signal: abort.signal, cache: "no-store" },
      has.length === 0 ? {} : { [STREAM_HAS]: versionsSaid(has) },
    );
    // Why it was refused is found by asking how the page stands (`Link`).
    if (!response.ok || response.body === null) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let unread = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const { said, rest } = readStreamFrames(
        unread + decoder.decode(value, { stream: true }),
      );
      unread = rest;
      for (const data of said) {
        if (abort.signal.aborted) return;
        try {
          source.onmessage?.({ data });
        } catch (error: unknown) {
          // The page's own fault, and not the stream's: said as any other.
          throwUnhandled(error);
        }
      }
    }
  };
  // However it ended, but for being closed: it is lost.
  const over = () => {
    if (!abort.signal.aborted) source.onerror?.();
  };
  read().then(over, over);
  return source;
}
