/**
 * Where the notice stack is drawn, asserted against the stylesheet itself.
 *
 * jsdom computes no layout, so what is pinned here is the decision rather than
 * the result: the stack is **out of the flow and sized by its content**, at
 * the top right of the window's body, the gutter in, over every region (`--z-toast`) and under a dialog; and it is anchored
 * to nothing else — no rule here mentions the Sidebar.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function read(relative: string): string {
  return readFileSync(
    fileURLToPath(new URL(relative, import.meta.url)),
    "utf8",
  );
}

/** The declarations of one rule, as written. */
function rule(css: string, selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, `${selector} is in the sheet`).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("}", start));
}

describe("the notice stack's placement", () => {
  const toast = read("../styles/toast.css");

  it("is out of the flow, so nothing moves when a notice comes or goes", () => {
    const stack = rule(toast, ".toast-stack");
    expect(stack).toContain("position: fixed");
  });

  it("is at the top right of the window's body, the gutter in, over every region", () => {
    const stack = rule(toast, ".toast-stack");
    expect(stack).toContain(
      "top: calc(var(--titlebar-height) + var(--strip-height) + var(--gutter))",
    );
    expect(stack).toContain("right: var(--gutter)");
    expect(stack).not.toContain("bottom:");
    expect(stack).toContain("z-index: var(--z-toast)");
  });

  it("is the float's width, and never wider than the window", () => {
    const stack = rule(toast, ".toast-stack");
    expect(stack).toContain("width: var(--notice-width)");
    expect(stack).toContain("max-width: calc(100vw - 2 * var(--gutter))");
  });

  it("is the float, with no edge of its own and none by severity", () => {
    const notice = rule(toast, ".toast");
    expect(notice).toContain("box-shadow: var(--elevation-float)");
    expect(notice).not.toContain("border:");
    expect(toast).not.toContain("border-color");
  });

  it("is anchored to nothing in the window but its corner", () => {
    expect(toast).not.toContain("--sidebar-width");
    expect(toast).not.toContain(".sidebar");
  });

  it("is drawn once, by the window's document, and by no region", () => {
    expect(read("../AppShell.tsx")).not.toContain("<Toasts");
    expect(read("../components/shell/SurfaceViewport.tsx")).not.toContain(
      "<Toasts",
    );
    expect(read("./ToastsApp.tsx")).toContain("<ToastStack");
    expect(read("../window/ShellDocument.tsx")).toContain("<ToastsApp");
  });
});

describe("a notice's layout", () => {
  const toast = read("../styles/toast.css");

  it("gives the summary the whole width, the detail under it, and the actions a row at the foot", () => {
    // The parts' grid is the notice's, on screen and in the history alike.
    const notice = rule(toast, ".notice");
    expect(notice).toContain("display: grid");
    expect(notice).toContain('"mark summary end"');
    expect(notice).toContain('". detail ."');
    expect(notice).toContain('". actions actions"');
    expect(rule(toast, ".toast-detail")).toContain("grid-area: detail");
    const actions = rule(toast, ".toast-actions");
    // The row itself is the answers' one row (`Answers`, `.mac-answers`).
    expect(actions).toContain("grid-area: actions");
    expect(actions).not.toContain("display: flex");
  });

  it("lets the words be selected and shows the I-beam over them", () => {
    for (const selector of [".toast-summary", ".toast-detail"]) {
      const words = rule(toast, selector);
      expect(words).toContain("user-select: text");
      expect(words).toContain("cursor: text");
    }
    expect(toast).not.toContain("app-region");
  });
});
