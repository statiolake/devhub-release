// @vitest-environment jsdom

/** The window's own focus, as one attribute of the page's root. */

import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { installWindowKey } from "./windowKey";
import { shellBridgeOf } from "./bridge.testKit.js";

const ATTRIBUTE = "data-window-not-key";
const root = document.documentElement;

afterEach(() => {
  delete window.devhub;
  root.removeAttribute(ATTRIBUTE);
});

it("stands while the window is not the key one, whatever the page's own focus", () => {
  let tell: (key: boolean) => void = () => undefined;
  window.devhub = shellBridgeOf({
    onWindowKey: (listener: (key: boolean) => void) => {
      tell = listener;
      return vi.fn();
    },
  });
  installWindowKey(document);
  expect(root.hasAttribute(ATTRIBUTE)).toBe(false);

  // The keys to a web page beside it in the same window: still the key one.
  window.dispatchEvent(new Event("blur"));
  expect(root.hasAttribute(ATTRIBUTE)).toBe(false);

  tell(false);
  expect(root.hasAttribute(ATTRIBUTE)).toBe(true);
  tell(true);
  expect(root.hasAttribute(ATTRIBUTE)).toBe(false);
});

it("is what takes the focus edge from the pane", () => {
  const css = readFileSync("src/shell/pane/panePage.css", "utf8");
  expect(css).toMatch(
    /:root:is\([^)]*\[data-window-not-key\]\)\s+\.pane-edge\[data-focused\]\s*\{\s*box-shadow: 0 0 0 var\(--hairline\) var\(--level-edge\);/u,
  );
});
