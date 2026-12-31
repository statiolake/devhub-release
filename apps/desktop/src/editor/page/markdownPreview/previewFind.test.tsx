// @vitest-environment jsdom

/** The find bar over a Markdown preview, by the Editor's own search. */

import { anEditorBinding } from "../../../model/keybindings.testKit";
import { personHas } from "../placeTables.testKit";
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
import { forgetPersonBindings } from "../personKeymap";
import { PreviewWindowsModel } from "./preview";
import { PreviewWindows, type PreviewWindowPorts } from "./PreviewWindows";
import { highlightsInJsdom } from "../../../shell/highlight.testKit.js";

beforeAll(() => {
  monacoUnderJsdom();
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10);
  highlightsInJsdom();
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
    e.openUnread({
      on: { kind: "buffer", bufferId: drawn.number },
      fromId: from,
    });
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
  personHas([
    anEditorBinding({ keys: ["g", "s"], source: { kind: "person", row: 0 } }),
  ]);
  typed("g", "s");
  expect(screen.getByRole("search")).toBeInTheDocument();
});

it("scrolls by its own keys and gives every other key on, a `g` held before it too", async () => {
  const e = new TestEditor({ files: { "/w/notes.md": "# Notes\n" } });
  const from = await e.open("/w/notes.md");
  const preview = new PreviewWindowsModel(e.controller);
  preview.toggle();
  const drawn = [...e.controller.session.buffers.values()].find(
    (one) => one.kind === "preview",
  )!;
  e.openUnread({
    on: { kind: "buffer", bufferId: drawn.number },
    fromId: from,
  });
  expect(preview.current).toBe(true);
  const given = (...keys: string[]) => keys.map((key) => preview.key(key));
  expect(given("j", "<C-d>", "G")).toEqual([[], [], []]);
  expect(given("g", "g")).toEqual([[], []]);
  expect(given("g", "t", "t")).toEqual([[], ["g", "t"], ["t"]]);
  expect(given("g", ":")).toEqual([[], ["g", ":"]]);
  expect(given("y", "<Esc>", "q")).toEqual([["y"], ["<Esc>"], ["q"]]);
  expect(given("g", "<Esc>")).toEqual([[], ["<Esc>"]]);
});
