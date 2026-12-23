/**
 * The keys typed of a sequence that waits for its next one: `⌘Q …`, in the
 * title bar, and with the title bar hidden in the band over the Sidebar. A
 * key pressed after a prefix goes to DevHub and not to what has the keyboard,
 * which nothing else on screen would say.
 */

import type { ChordKeysWire } from "../ipc/window";
import { displayKeys } from "../model/keyNotation";
import { useModel } from "./model/documentModel";
import { useWaitSaid } from "./motion";

/**
 * The keys so far, once the person has paused on them looking for the next
 * one: a chord typed through changes nothing on screen.
 */
export function useChordKeys(): ChordKeysWire | undefined {
  const keys = useModel(["chordKeys"], (model) => model.chordKeys);
  return useWaitSaid(keys !== undefined) ? keys : undefined;
}

export function ChordKeys() {
  const armed = useChordKeys();
  if (armed === undefined) return null;
  return (
    <span className="chord-keys" role="status">
      {`${displayKeys(armed.keys)} …`}
    </span>
  );
}
