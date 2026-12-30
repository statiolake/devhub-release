// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { scrollMatchIntoView } from "./conversation/findInTranscript";
import { ownBox, ownPixels } from "./cssZoom";
import { drawnAt } from "./cssZoom.testKit";

let undo: (() => void) | undefined;
afterEach(() => {
  undo?.();
  undo = undefined;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("gives a box, and a length, in the element's own pixels", () => {
  undo = drawnAt(2);
  const element = document.createElement("div");
  element.getBoundingClientRect = () => new DOMRect(100, 40, 600, 400);
  expect(ownBox(element)).toEqual({
    left: 50,
    top: 20,
    right: 350,
    bottom: 220,
    width: 300,
    height: 200,
  });
  expect(ownBox(element, new DOMRect(10, 20, 30, 40)).bottom).toBe(30);
  expect(ownPixels(element, 30)).toBe(15);
});

it("scrolls a match to the middle at once, however large the page is drawn", () => {
  undo = drawnAt(2);
  const scroller = document.createElement("div");
  scroller.style.overflowY = "auto";
  scroller.textContent = "word";
  document.body.append(scroller);
  Object.defineProperties(scroller, {
    scrollHeight: { value: 5000 },
    clientHeight: { value: 200 },
  });
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
  const match = document.createRange();
  match.selectNodeContents(scroller.firstChild!);
  // 700 of its own pixels down the page, each two of the window's.
  match.getBoundingClientRect = () =>
    new DOMRect(0, 2 * (700 - scroller.scrollTop), 40, 40);
  scrollMatchIntoView(match);
  expect(scroller.scrollTop).toBe(610);
  scrollMatchIntoView(match);
  expect(scroller.scrollTop).toBe(610);
});

it.each([
  "conversation/composer.css",
  "conversation/dock.css",
  "conversation/markdown.css",
  "conversation/requests.css",
  "conversation/settingPicker.css",
  "conversation/subagents.css",
  "pageHost/pageHost.css",
])(
  "%s, drawn in a zoomed region, takes its share of the window from --window-height",
  (sheet) => {
    const css = readFileSync(`src/shell/${sheet}`, "utf8");
    expect(css.match(/height:[^;]*\dvh/gu)).toBeNull();
  },
);

it("is told the window's height in every window, by the tokens each of them has", () => {
  const tokens = readFileSync("src/shell/styles/tokens.css", "utf8");
  expect(tokens).toMatch(/--window-height: 100vh;/u);
});
