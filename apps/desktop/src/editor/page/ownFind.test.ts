/** @vitest-environment jsdom */
/** An Editor window's own search as `find_in_page` (`ownFind.ts`). */

import { anEditorBinding } from "../../model/keybindings.testKit";
import { placeTables } from "./placeTables.testKit";
import { afterEach, expect, it, vi } from "vitest";
import type { PageFind } from "../../shell/find/finds";
import { pageUnderJsdom, TestEditor } from "./controller.testKit";
import { searchForward } from "../core/motions/search";
import { editBuffer } from "../session/buffers";
import { withOwnBuffer } from "../session/ownBuffers";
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
  const off = followOwnFind(e.controller);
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
      anEditorBinding({ keys: ["g", "s"], source: ["keybindings", 0] }),
    ],
    taken: [],
    places: placeTables(),
  });
  expect(registered.find?.open).toMatchObject({ own: { open: ["gs", "/"] } });
  // With no key of its own left, it is still found by.
  setPersonBindings({
    bindings: [
      anEditorBinding({ keys: ["/"], command: "", source: ["keybindings", 0] }),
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

  // A window that draws no text has none of this, nor a count of the last
  // search in the editor under what it draws.
  forgetPersonBindings();
  e.keys("/");
  e.drawLine().submit("one");
  expect(e.controller.chrome.now().windows[0]?.status).toHaveProperty("search");
  const text = e.controller.session.windows.get(1)!.buffer;
  const made = withOwnBuffer(e.controller.session, "lspTrace");
  e.controller.runStep(editBuffer(made.session, { buffer: made.buffer }));
  expect(registered.find).toBeUndefined();
  expect(e.controller.chrome.now().windows[0]?.status).not.toHaveProperty(
    "search",
  );
  e.controller.runStep(editBuffer(e.controller.session, { buffer: text }));
  expect(registered.find).toBeDefined();
  off();
  expect(registered.find).toBeUndefined();
});
