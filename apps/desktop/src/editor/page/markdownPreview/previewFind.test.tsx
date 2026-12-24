// @vitest-environment jsdom

/** The find bar over a Markdown preview, by the Editor's own search. */

import { placeTables } from "../placeTables.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { monacoUnderJsdom } from "../../monaco/jsdom.testKit";
import { settled, TestEditor } from "../controller.testKit";
import { forgetPersonBindings, setPersonBindings } from "../personKeymap";
import { PreviewWindowsModel } from "./preview";
import { PreviewWindows, type PreviewWindowPorts } from "./PreviewWindows";

beforeAll(() => {
  monacoUnderJsdom();
  Element.prototype.checkVisibility = () => true;
  Element.prototype.scrollIntoView = () => undefined;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10);
  // jsdom has no CSS Custom Highlight API.
  globalThis.Highlight = class extends Set<Range> {
    constructor(...ranges: Range[]) {
      super(ranges);
    }
  } as unknown as typeof Highlight;
  Object.defineProperty(CSS, "highlights", {
    value: new Map(),
    configurable: true,
  });
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

// What the page's own waits run on (`settled`); the search is not timed.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  cleanup();
  forgetPersonBindings();
  vi.useRealTimers();
});

it("opens over the drawing with the Editor's search keys, and is closed with Esc", async () => {
  const e = new TestEditor({
    files: { "/w/notes.md": "# Notes\n\none word, another word\n" },
  });
  const from = await e.open("/w/notes.md");
  const preview = new PreviewWindowsModel(e.controller);
  preview.toggle();
  const drawn = [...e.controller.session.buffers.values()].find(
    (one) => one.kind === "preview",
  )!;
  render(
    <PreviewWindows
      controller={e.controller}
      preview={preview}
      ports={{} as PreviewWindowPorts}
    />,
  );
  await act(async () => {
    e.openUnread({ buffer: drawn.number, from });
    await settled();
  });
  const typed = (...keys: string[]) => {
    act(() => {
      for (const key of keys) {
        e.controller.target.handleKey(key);
        preview.search();
      }
    });
  };
  typed("/");
  expect(e.controller.line.lineOpen()).toBe(false);
  vi.useRealTimers();
  const field = screen.getByRole("textbox", { name: "検索" });
  expect(field).toHaveFocus();
  fireEvent.change(field, { target: { value: "word" } });
  await screen.findByText("1 / 2");
  fireEvent.keyDown(field, { key: "Escape" });
  expect(screen.queryByRole("search")).toBeNull();
  // Whatever keys the person has for them.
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
  typed("g", "s");
  expect(screen.getByRole("search")).toBeInTheDocument();
});

it("scrolls by its own keys and gives every other key on, a `g` held before it too", async () => {
  const e = new TestEditor({ files: { "/w/notes.md": "# Notes\n" } });
  await e.open("/w/notes.md");
  const preview = new PreviewWindowsModel(e.controller);
  preview.toggle();
  const window = [...e.controller.session.windows.values()].find(
    (one) => e.controller.session.buffers.get(one.buffer)?.kind === "preview",
  )!.id;
  e.controller.goToWindowOf(window);
  expect(preview.current).toBe(true);
  const given = (...keys: string[]) => keys.map((key) => preview.key(key));
  expect(given("j", "<C-d>", "G")).toEqual([[], [], []]);
  expect(given("g", "g")).toEqual([[], []]);
  expect(given("g", "t", "t")).toEqual([[], ["g", "t"], ["t"]]);
  expect(given("g", ":")).toEqual([[], ["g", ":"]]);
  expect(given("y", "<Esc>", "q")).toEqual([["y"], ["<Esc>"], ["q"]]);
  expect(given("g", "<Esc>")).toEqual([[], ["<Esc>"]]);
});
