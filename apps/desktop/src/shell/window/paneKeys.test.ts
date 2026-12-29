// @vitest-environment jsdom
/**
 * Whether a pane has the keys (`paneKeys.ts`): one answer, read by a
 * terminal's cursor and the Editor's caret alike.
 */

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasKeys, KEYS_ATTRIBUTE, markKeys, watchKeys } from "./paneKeys";

function pane(): { element: HTMLElement; input: HTMLTextAreaElement } {
  const element = document.createElement("div");
  const input = document.createElement("textarea");
  element.append(input);
  document.body.append(element);
  return { element, input };
}

const settle = () => new Promise<void>((done) => queueMicrotask(done));

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("a pane's keys", () => {
  it("are the pane's while the document has the focus inside it, and no other's", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const one = pane();
    const two = pane();
    one.input.focus();
    expect(hasKeys(one.element)).toBe(true);
    expect(hasKeys(two.element)).toBe(false);
    two.input.focus();
    expect(hasKeys(one.element)).toBe(false);
    expect(hasKeys(two.element)).toBe(true);
  });

  it("are no pane's while the window is in the background, wherever the focus was left", () => {
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const one = pane();
    one.input.focus();
    focused.mockReturnValue(false);
    expect(hasKeys(one.element)).toBe(false);
  });

  it("marks the pane data-keys as they come and go, the focus moving to another pane or the window losing it", async () => {
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const one = pane();
    const two = pane();
    const stop = markKeys(one.element);
    expect(one.element.hasAttribute("data-keys")).toBe(false);
    one.input.focus();
    await settle();
    expect(one.element.hasAttribute("data-keys")).toBe(true);
    two.input.focus();
    await settle();
    expect(one.element.hasAttribute("data-keys")).toBe(false);
    one.input.focus();
    await settle();
    expect(one.element.hasAttribute("data-keys")).toBe(true);
    focused.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    expect(one.element.hasAttribute("data-keys")).toBe(false);
    stop();
    focused.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    expect(one.element.hasAttribute("data-keys")).toBe(false);
  });

  it("tells a watcher the answer at once and then only its changes", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const one = pane();
    const two = pane();
    const heard: boolean[] = [];
    const stop = watchKeys(one.element, (has) => heard.push(has));
    one.input.focus();
    await settle();
    two.input.focus();
    await settle();
    two.input.blur();
    await settle();
    stop();
    expect(heard).toEqual([false, true, false]);
  });

  it("draws a terminal's cursor and the Editor's caret from it, as the same hollow block without them", () => {
    const terminal = readFileSync(
      "src/shell/terminal/control/control.css",
      "utf8",
    );
    const editor = readFileSync("src/editor/monaco/view.css", "utf8");
    // The terminal reads the mark, not the DOM's own focus.
    expect(terminal).toContain(
      `.control-terminal:not([${KEYS_ATTRIBUTE}]) .control-cursor`,
    );
    expect(terminal).not.toContain(":focus-within");
    // The Editor's, of whatever view of it has none of the keys.
    expect(editor).toContain(
      ".devhub-own-carets:not(.devhub-has-keys) .devhub-caret",
    );
    // One hollow block: a hairline inside the cell, in the cursor's colour.
    const hollow = (sheet: string) =>
      [...sheet.matchAll(/box-shadow: (.*) var\(--[a-z-]+\);/gu)]
        .map((one) => one[1])
        .filter((one) => one.startsWith("inset 0 0 0 "));
    expect(hollow(terminal)).toContain("inset 0 0 0 var(--hairline)");
    expect(hollow(editor)).toContain("inset 0 0 0 var(--hairline)");
  });
});
