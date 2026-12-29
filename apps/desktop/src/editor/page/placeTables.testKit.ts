import type { EditorKeybindings } from "../../model/keybindings";
import { PAGE_PLACE_NAMES } from "../../model/pagePlaces";

/** The page places' tables a test sends: the ones it names, every other empty. */
export function placeTables(
  given: Partial<EditorKeybindings["places"]> = {},
): EditorKeybindings["places"] {
  return {
    ...(Object.fromEntries(
      PAGE_PLACE_NAMES.map((place) => [place, []]),
    ) as unknown as EditorKeybindings["places"]),
    ...given,
  };
}
