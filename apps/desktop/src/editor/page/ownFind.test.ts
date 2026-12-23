/** @vitest-environment jsdom */
/** An Editor window's own search as `find_in_page` (`ownFind.ts`). */

import { placeTables } from "./placeTables.testKit";
import { afterEach, expect, it, vi } from "vitest";
import type { PageFind } from "../../shell/find/finds";
import { pageUnderJsdom, TestEditor } from "./controller.testKit";
import { searchForward } from "../core/motions/search";
import { followOwnFind } from "./ownFind";
import { forgetPersonBindings, setPersonBindings } from "./personKeymap";

const registered = vi.hoisted((): { find: PageFind | undefined } => ({
  find: undefined,
}));
vi.mock("../../shell/find/finds", () => ({
  registerFind: (find: PageFind) => {
    registered.find = find;
    return () => {
      if (registered.find === find) registered.find = undefined;
    };
  },
}));

pageUnderJsdom();
afterEach(() => {
  forgetPersonBindings();
});

it("tells the keys of its search as they are now, and searches when asked", async () => {
  const e = new TestEditor({ files: { "/w/a.txt": "one\ntwo\none\n" } });
  await e.open("/w/a.txt");
  const preview = { current: false };
  const off = followOwnFind(e.controller, preview);
  expect(registered.find?.open).toEqual({
    own: { open: ["/"], next: ["n"], previous: ["N"] },
  });

  // From insert mode as well: the line is asked for, nothing is typed.
  e.keys("i");
  registered.find?.act("open");
  expect(e.controller.windows.current?.engine.awaitedLine).toBe("/");
  expect(e.modified()).toBe(false);
  e.controller.line.cancelLine();

  setPersonBindings({
    bindings: [
      {
        keys: ["g", "s"],
        place: "normal",
        command: "motion:searchForward",
        args: [],
        source: ["keybindings", 0],
      },
    ],
    taken: [],
    places: placeTables(),
  });
  expect(registered.find?.open).toMatchObject({ own: { open: ["gs", "/"] } });
  // With no key of its own left, it is still found by.
  setPersonBindings({
    bindings: [
      {
        keys: ["/"],
        place: "normal",
        command: "",
        args: [],
        source: ["keybindings", 0],
      },
    ],
    taken: [],
    places: placeTables(),
  });
  expect(registered.find?.open).toMatchObject({ own: { open: [] } });
  registered.find?.act("open");
  expect(e.controller.windows.current?.engine.awaitedLine).toBe("/");
  e.controller.line.cancelLine();

  // Compared with the disk, the view over the text searches.
  const view = vi.spyOn(e.controller.diskDiff, "does").mockReturnValue(true);
  registered.find?.act("open");
  expect(view.mock.calls).toEqual([[searchForward]]);
  expect(e.controller.windows.current?.engine.awaitedLine).toBeUndefined();
  view.mockRestore();

  // On the Markdown preview the find bar is the find.
  preview.current = true;
  e.keys("j");
  expect(registered.find).toBeUndefined();
  preview.current = false;
  e.keys("k");
  expect(registered.find).toBeDefined();
  off();
  expect(registered.find).toBeUndefined();
});
