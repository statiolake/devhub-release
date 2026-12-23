import type { EditorKeybindingsWire } from "../../ipc/editor";
import { PAGE_PLACE_NAMES } from "../../model/pagePlaces";

/** The page places' tables a test sends: the ones it names, every other empty. */
export function placeTables(
  given: Partial<EditorKeybindingsWire["places"]> = {},
): EditorKeybindingsWire["places"] {
  return {
    ...(Object.fromEntries(
      PAGE_PLACE_NAMES.map((place) => [place, []]),
    ) as unknown as EditorKeybindingsWire["places"]),
    ...given,
  };
}
