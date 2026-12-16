/**
 * The bindings in effect, as the document has them: main's table of the
 * keys each line runs with (`AppSnapshotWire.keysByLine`), read from the
 * snapshot like every other fact of main's. Every key hint of DevHub's
 * reads it (`nameWithKeys`), so a key the person rebinds is the key each
 * one names, at once.
 */

import type { KeysByLine } from "../../model/keybindings";
import { useModel } from "./documentModel";

export function useKeysByLine(): KeysByLine | undefined {
  return useModel(["snapshot"], (model) => model.snapshot?.keysByLine);
}
