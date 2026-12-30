/** The keys typed of a sequence that waits for its next one, as `⌘Q …`. */

import type { ChordKeysWire } from "../ipc/window";
import { displayKeys } from "../model/keyNotation";
import { useModel } from "./model/documentModel";
import { useWaitSaid } from "./motion";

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
