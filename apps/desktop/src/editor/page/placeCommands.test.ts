/** A page place's one key, as a page reads it and says it (`personKeymap.ts`). */

import { aBinding } from "../../model/keybindings.testKit";
import { aKeyInput } from "../../model/vimKeys.testKit";
import { afterEach, describe, expect, it } from "vitest";
import type { KeyInput } from "../../model/vimKeys";
import { hostPlatform } from "../../model/keyNotation";
import { placeTables } from "./placeTables.testKit";
import {
  forgetPersonBindings,
  placeCommandOf,
  placeKeys,
  placeShortcuts,
  setPersonBindings,
} from "./personKeymap";

const MAC = hostPlatform() === "mac";

const press = (init: Partial<KeyInput>): KeyInput => aKeyInput({ ...init });

const own = (init: Partial<KeyInput>) =>
  press({ metaKey: MAC, ctrlKey: !MAC, ...init });

afterEach(forgetPersonBindings);

describe("a page place's key", () => {
  it("is its command, and any other key the page's own", () => {
    const m = { key: "M", code: "KeyM", shiftKey: true };
    expect(placeCommandOf("field", own(m))).toBe("dictate");
    expect(
      placeCommandOf("field", own({ ...m, shiftKey: false, key: "m" })),
    ).toBeUndefined();
    expect(
      placeCommandOf("field", own({ ...m, altKey: true, key: "Â" })),
    ).toBeUndefined();
    expect(
      placeCommandOf(
        "picker",
        press({ key: "Enter", code: "Enter", altKey: true }),
      ),
    ).toBe("makeDefault");
    expect(
      placeCommandOf(
        "move",
        press({ key: "ArrowUp", code: "ArrowUp", altKey: true }),
      ),
    ).toBe("up");
    expect(
      placeCommandOf("move", press({ key: "ArrowUp", code: "ArrowUp" })),
    ).toBeUndefined();
  });

  it("is the letter printed on the key where the layout types no ASCII", () => {
    expect(
      placeCommandOf("screen", own({ key: "Щ", code: "KeyO", shiftKey: true })),
    ).toBe("openLink");
  });

  it("is said, and written for assistive technology, from the binding the person made", () => {
    expect(placeShortcuts("field", "submit")).toBe(
      MAC ? "Meta+Enter" : "Control+Enter",
    );
    expect(placeShortcuts("move", "up", "reset")).toBe("Alt+ArrowUp Alt+Home");
    setPersonBindings({
      bindings: [],
      taken: [],
      places: placeTables({
        move: [
          aBinding({
            keys: ["<C-k>"],
            place: "move",
            command: "move:up",
            source: ["keybindings", 0],
          }),
        ],
      }),
    });
    expect(
      placeCommandOf("move", press({ key: "k", code: "KeyK", ctrlKey: true })),
    ).toBe("up");
    expect(
      placeCommandOf(
        "move",
        press({ key: "ArrowUp", code: "ArrowUp", altKey: true }),
      ),
    ).toBeUndefined();
    expect(placeShortcuts("move", "up")).toBe("Control+k");
    expect(placeKeys("move", "down")).toBeUndefined();
  });
});
