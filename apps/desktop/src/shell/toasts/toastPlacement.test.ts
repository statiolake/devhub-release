/**
 * Where the notice stack is drawn, asserted against the stylesheet itself.
 *
 * jsdom computes no layout, so what is pinned here is the decision rather than
 * the result: the stack is **out of the flow and sized by its content**, at
 * the window's trailing bottom corner a margin in (where main once placed its
 * view, `toastsRect`), over every region (`--z-toast`); and it is anchored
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

  it("is at the window's trailing bottom corner, a margin in, over every region", () => {
    const stack = rule(toast, ".toast-stack");
    expect(stack).toContain("right: 12px");
    expect(stack).toContain("bottom: 12px");
    expect(stack).toContain("z-index: var(--z-toast)");
  });

  it("is sized by what it says, so the measurement is of the notices", () => {
    expect(rule(toast, ".toast-stack")).toContain("width: max-content");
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
    const notice = rule(toast, ".toast");
    expect(notice).toContain("display: grid");
    expect(notice).toContain('"mark summary close"');
    expect(notice).toContain('". detail ."');
    expect(notice).toContain('". actions actions"');
    expect(rule(toast, ".toast-detail")).toContain("grid-area: detail");
    const actions = rule(toast, ".toast-actions");
    expect(actions).toContain("flex-wrap: wrap");
    expect(actions).toContain("justify-content: flex-end");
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
