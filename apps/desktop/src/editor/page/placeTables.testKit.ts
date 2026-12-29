import type { EditorKeybindings, Binding } from "../../model/keybindings";
import { PAGE_PLACE_NAMES } from "../../model/pagePlaces";

/** The page places' tables a test sends: the ones it names, every other empty. */
export function placeTables(
  given: Partial<EditorKeybindings["places"]> = {},
): EditorKeybindings["places"] {
  return {
    ...(Object.fromEntries<readonly Binding[]>(
      PAGE_PLACE_NAMES.map((place) => [place, []]),
    ) as EditorKeybindings["places"]),
    ...given,
  };
}
